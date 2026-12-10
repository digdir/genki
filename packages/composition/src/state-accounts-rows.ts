import { hasher } from '@genai/crypto-policy/node';
import { appendVersion, platformScope, type ConfigEntryStore } from './config-store.js';
import type { GuardedRequest } from './exchange-rates.js';
import {
  accountsYearUrl,
  csvFields,
  fetchZip,
  firstAccountsYear,
  latestAccounts,
  unzippedChunks,
} from './state-accounts.js';
import {
  parseMilli,
  type AccountsCode,
  type AccountsRow,
  type AppropriationRow,
  type CodeKind,
  type StateAccountsStore,
  type StoredYear,
} from './state-accounts-store.js';
import { staleAfterNights } from './state-register.js';

/** Every row of DFØ's yearly accounts and the appropriations, kept in the platform's store (ADR 0082). */

export const appropriationsUrl =
  'https://statsregnskapet.dfo.no/nedlasting/bevilgninger_full_historikk.zip';

const syncKind = 'state-accounts-sync';
const syncId = 'rows';
const worker = 'worker';
const batchSize = 2000;
/** A read with fewer rows than this share of the stored year's is short, and changes nothing. */
const shortShare = 0.9;

export interface AccountsSync {
  /** When the last sync that read every open year and the appropriations finished. */
  lastGood?: string;
  /** Nights in a row the sync has failed since the last good one. */
  failedNights: number;
  error?: string;
}

/**
 * DFØ confirms December at the end of April the year after: a read from 1 May (UTC) on, of a file
 * that has December, is final (ADR 0082).
 */
export const isFinalRead = (year: number, at: Date, lastPeriod: number) =>
  lastPeriod === year * 100 + 12 && at.getTime() >= Date.UTC(year + 1, 4, 1);

const hashOf = (bytes: Uint8Array) => hasher('content').update(bytes).digest('hex');

const accountColumns = [
  'Periode',
  'Fagdepartement_id',
  'Fagdepartement',
  'Kapittel_id',
  'Kapittel',
  'Post_id',
  'Post',
  'Kontoklasse_id',
  'Kontoklasse',
  'Kontogruppe_id',
  'Kontogruppe',
  'Artskonto_id',
  'Artskonto',
  'Fagdepartement_Virksomhet_id',
  'Fagdepartement_Virksomhet',
  'Virksomhet_id',
  'Virksomhet',
  'Beløp',
] as const;

const appropriationColumns = [
  'År',
  'Tildelings_periode',
  'Fagdepartement_id',
  'Kapittel_id',
  'Post_id',
  'Bevilgning_beløp',
  'Bevilgning_overføres_beløp',
  'Bevilgning_overført_beløp',
  'Bevilgning',
] as const;

/** The CSV's lines, decoded as latin1 piece by piece. */
async function* csvLines(zip: Uint8Array): AsyncIterable<string> {
  const decoder = new TextDecoder('latin1');
  let rest = '';
  for await (const chunk of unzippedChunks(zip)) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) if (line.trim() !== '') yield line;
  }
  const last = rest + decoder.decode();
  if (last.trim() !== '') yield last;
}

/** The header's columns by name; a file without one of `needed` has another layout and is refused. */
const columnsOf = (header: string, needed: readonly string[], what: string) => {
  const columns = Object.fromEntries(csvFields(header).map((f, i) => [f.trim(), i]));
  // DFØ spells the agency's ministry with a small v in its column description, a capital one in the files.
  for (const [k, v] of Object.entries(columns)) columns[k.toLowerCase()] ??= v;
  for (const name of needed)
    if (columns[name] === undefined && columns[name.toLowerCase()] === undefined)
      throw new Error(`the ${what} file has no ${name} column: its layout changed`);
  return (fields: string[], name: string) =>
    (fields[columns[name] ?? columns[name.toLowerCase()] ?? -1] ?? '').trim();
};

const digits = (text: string, length: number) =>
  new RegExp(`^\\d{${length}}$`).test(text) ? text : undefined;

/** One year's rows in batches, and its codes once read; a bad row or a changed layout throws. */
export const readAccountRows = (zip: Uint8Array, year: number) => {
  const codes = new Map<string, AccountsCode>();
  const seen = { rows: 0, period: 0 };
  const code = (kind: CodeKind, value: string, name: string) => {
    if (value && name) codes.set(`${kind}:${value}`, { year, kind, code: value, name });
  };
  async function* batches(): AsyncIterable<AccountsRow[]> {
    let at: ReturnType<typeof columnsOf> | undefined;
    let batch: AccountsRow[] = [];
    for await (const line of csvLines(zip)) {
      const fields = csvFields(line);
      if (!at) {
        at = columnsOf(line, accountColumns, 'accounts');
        continue;
      }
      const get = (name: string) => (at as ReturnType<typeof columnsOf>)(fields, name);
      const period = Number(get('Periode'));
      if (!/^\d{6}$/.test(get('Periode')) || Math.floor(period / 100) !== year)
        throw new Error(
          `a row of the ${year} accounts has period ${JSON.stringify(get('Periode'))}`,
        );
      const chapter = digits(get('Kapittel_id'), 4);
      const post = digits(get('Post_id'), 6);
      const row: AccountsRow = {
        period,
        agency: get('Virksomhet_id'),
        agencyMinistry: get('Fagdepartement_Virksomhet_id'),
        budgetMinistry: get('Fagdepartement_id'),
        ...(chapter ? { chapter: Number(chapter) } : {}),
        ...(chapter && post ? { post: Number(post) } : {}),
        account: get('Artskonto_id'),
        group: get('Kontogruppe_id'),
        accountClass: get('Kontoklasse_id'),
        milli: parseMilli(get('Beløp')),
      };
      code('agency', row.agency, get('Virksomhet'));
      code('agency_ministry', row.agencyMinistry, get('Fagdepartement_Virksomhet'));
      code('budget_ministry', row.budgetMinistry, get('Fagdepartement'));
      if (chapter) code('chapter', chapter, get('Kapittel'));
      if (chapter && post) code('post', post, get('Post'));
      code('artskonto', row.account, get('Artskonto'));
      code('kontogruppe', row.group, get('Kontogruppe'));
      code('kontoklasse', row.accountClass, get('Kontoklasse'));
      seen.rows += 1;
      if (period > seen.period) seen.period = period;
      batch.push(row);
      if (batch.length >= batchSize) {
        yield batch;
        batch = [];
      }
    }
    if (!at) throw new Error(`the ${year} accounts file is empty`);
    if (batch.length > 0) yield batch;
  }
  return { batches, codes: () => [...codes.values()], seen };
};

/** Every row of the appropriations file; a bad row or a changed layout throws. */
export const readAppropriations = async (zip: Uint8Array): Promise<AppropriationRow[]> => {
  let at: ReturnType<typeof columnsOf> | undefined;
  const rows: AppropriationRow[] = [];
  for await (const line of csvLines(zip)) {
    const fields = csvFields(line);
    if (!at) {
      at = columnsOf(line, appropriationColumns, 'appropriations');
      continue;
    }
    const get = (name: string) => (at as ReturnType<typeof columnsOf>)(fields, name);
    const chapter = digits(get('Kapittel_id'), 4);
    const post = digits(get('Post_id'), 6);
    if (!/^\d{4}$/.test(get('År')) || !chapter || !post)
      throw new Error(`a row of the appropriations file has no year, chapter or post`);
    rows.push({
      year: Number(get('År')),
      grantPeriod: Number(get('Tildelings_periode')) || 0,
      budgetMinistry: get('Fagdepartement_id'),
      chapter: Number(chapter),
      post: Number(post),
      decision: get('Bevilgning'),
      milli: parseMilli(get('Bevilgning_beløp')),
      carryOutMilli: parseMilli(get('Bevilgning_overføres_beløp')),
      carryInMilli: parseMilli(get('Bevilgning_overført_beløp')),
    });
  }
  if (rows.length === 0) throw new Error('the appropriations file has no rows');
  return rows;
};

/** The years a sync reads: 2014 to the latest month's year, which the ministry sync stored first. */
const openYears = async (configEntries: ConfigEntryStore, years?: number[]) => {
  const month = await latestAccounts(configEntries, 'month');
  if (!month) throw new Error('the latest month of the state accounts is not stored yet');
  const last = Number(month.period.slice(0, 4));
  const all: number[] = [];
  for (let y = firstAccountsYear; y <= last; y += 1) all.push(y);
  return years ? all.filter((y) => years.includes(y)) : all;
};

/** One year: kept as it was when the file is the same, replaced at once when it changed (ADR 0082). */
const syncYear = async (
  deps: { store: StateAccountsStore; guard: GuardedRequest; now: () => Date },
  year: number,
  kept: StoredYear | undefined,
) => {
  const zip = await fetchZip(deps.guard, accountsYearUrl(year));
  const at = deps.now();
  const hash = hashOf(zip);
  if (kept?.hash === hash) {
    await deps.store.markRead(year, at.toISOString(), isFinalRead(year, at, kept.period));
    return 'same' as const;
  }
  const read = readAccountRows(zip, year);
  const minimum = kept ? Math.ceil(kept.rows * shortShare) : 1;
  async function* checked(): AsyncIterable<AccountsRow[]> {
    yield* read.batches();
    // Thrown inside the store's replace, so the year's rows stay as they were.
    if (read.seen.rows < minimum)
      throw new Error(
        `the ${year} accounts file has ${read.seen.rows} rows, fewer than ${minimum}: a short read`,
      );
    if (kept && read.seen.period < kept.period)
      throw new Error(
        `the ${year} accounts file ends at ${read.seen.period}, before ${kept.period}`,
      );
  }
  await deps.store.replaceYear(year, checked(), () => ({
    year: {
      year,
      period: read.seen.period,
      readAt: at.toISOString(),
      hash,
      rows: read.seen.rows,
      final: isFinalRead(year, at, read.seen.period),
    },
    codes: read.codes(),
  }));
  return 'replaced' as const;
};

export const latestAccountsSync = async (
  configEntries: ConfigEntryStore,
): Promise<AccountsSync | undefined> => {
  const entry = (await configEntries.latest({ kind: syncKind, scope: platformScope })).find(
    (e) => e.id === syncId && !e.deleted,
  );
  return entry ? (entry.spec as AccountsSync) : undefined;
};

const saveSync = (configEntries: ConfigEntryStore, sync: AccountsSync, at: Date) =>
  appendVersion<AccountsSync>(configEntries, {
    kind: syncKind,
    scope: platformScope,
    id: syncId,
    spec: sync,
    deleted: false,
    by: worker,
    reason: sync.error ? `state accounts rows failed: ${sync.error}` : 'state accounts rows synced',
    at: at.toISOString(),
  });

/**
 * Every year not yet final, then the appropriations. A failed, short or changed-layout read leaves
 * what is stored as it was, and the other years and the appropriations are still read; after two
 * failed nights in a row `onStale` tells operators (ADR 0082).
 */
export const syncAccountRows = async (deps: {
  configEntries: ConfigEntryStore;
  store: StateAccountsStore;
  guard: GuardedRequest;
  now: () => Date;
  years?: number[];
  /** Only the years the store lacks, as at worker start (ADR 0082). */
  missingOnly?: boolean;
  onStale?: (sync: AccountsSync) => void;
}): Promise<{ ok: true; replaced: number[] } | { ok: false; error: string }> => {
  const replaced: number[] = [];
  const errors: string[] = [];
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    const stored = new Map((await deps.store.years()).map((y) => [y.year, y]));
    for (const year of await openYears(deps.configEntries, deps.years)) {
      const kept = stored.get(year);
      if (kept?.final || (deps.missingOnly && kept)) continue;
      // One year's failure leaves that year as stored and goes on to the next.
      try {
        if ((await syncYear(deps, year, kept)) === 'replaced') replaced.push(year);
      } catch (error) {
        errors.push(`${year}: ${message(error)}`);
      }
    }
    if (!deps.missingOnly || !(await deps.store.appropriationsRead()))
      await syncAppropriations(deps).catch((error: unknown) => {
        errors.push(`appropriations: ${message(error)}`);
      });
  } catch (error) {
    errors.push(message(error));
  }
  if (errors.length > 0) {
    const error = errors.join('; ');
    // A fill at worker start is not a night: only the nightly sync counts toward stale.
    if (deps.missingOnly) return { ok: false, error };
    const status = await latestAccountsSync(deps.configEntries);
    const sync: AccountsSync = {
      ...(status?.lastGood ? { lastGood: status.lastGood } : {}),
      failedNights: (status?.failedNights ?? 0) + 1,
      error,
    };
    await saveSync(deps.configEntries, sync, deps.now());
    if (sync.failedNights >= staleAfterNights) deps.onStale?.(sync);
    return { ok: false, error: sync.error ?? '' };
  }
  if (deps.missingOnly) return { ok: true, replaced };
  const at = deps.now();
  await saveSync(deps.configEntries, { lastGood: at.toISOString(), failedNights: 0 }, at);
  return { ok: true, replaced };
};

/** The whole appropriations file each night, swapped at once only when it changed (ADR 0082). */
const syncAppropriations = async (deps: {
  store: StateAccountsStore;
  guard: GuardedRequest;
  now: () => Date;
}) => {
  const zip = await fetchZip(deps.guard, appropriationsUrl);
  const at = deps.now().toISOString();
  const hash = hashOf(zip);
  const kept = await deps.store.appropriationsRead();
  if (kept?.hash === hash) return deps.store.markAppropriationsRead(at);
  const rows = await readAppropriations(zip);
  if (kept && rows.length < Math.ceil(kept.rows * shortShare))
    throw new Error(
      `the appropriations file has ${rows.length} rows, fewer than ${Math.ceil(kept.rows * shortShare)}: a short read`,
    );
  await deps.store.replaceAppropriations({ readAt: at, hash, rows: rows.length }, rows);
};
