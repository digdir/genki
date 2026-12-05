import { appendVersion, platformScope, type ConfigEntryStore } from './config-store.js';
import type { GuardedRequest } from './exchange-rates.js';
import { staleAfterNights } from './state-register.js';
import type {
  StortingetCase,
  StortingetQuestion,
  StortingetStore,
  StoredSession,
} from './stortinget-store.js';

/** Stortinget's cases and written questions, from data.stortinget.no into the store (ADR 0082). */

export const stortingetHost = 'data.stortinget.no';
export const stortingetBase = `https://${stortingetHost}/eksport/`;
export const firstSession = '2011-2012';

/** Stortinget allows 100 calls a minute and answers 429 above it: one call per 650 ms stays under. */
export const callGapMs = 650;
/** After a 429, wait a minute before the same call again, this many times. */
const retryWaitMs = 60_000;
const retries = 5;
/** A list with fewer ids than this share of the stored session's is short, and changes nothing. */
const shortShare = 0.9;
const maxResponseBytes = 32 * 1024 * 1024;

const syncKind = 'stortinget-sync';
const syncId = 'sessions';

export interface StortingetSync {
  /** When the last nightly sync that read the current and the previous session finished. */
  lastGood?: string;
  /** Nights in a row the sync has failed since the last good one. */
  failedNights: number;
  error?: string;
}

export interface StortingetSyncDeps {
  configEntries: ConfigEntryStore;
  store: StortingetStore;
  guard: GuardedRequest;
  now: () => Date;
  /** Waits this long; a fake in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Only the sessions the store lacks, newest first, as at worker start. */
  missingOnly?: boolean;
  onStale?: (sync: StortingetSync) => void;
  onSession?: (session: string, result: { ok: boolean; error?: string }) => void;
  /** False once this replica has lost the lease: the sync stops before its next call. */
  held?: () => boolean | Promise<boolean>;
}

/** The lease was lost: another replica may start a sync of its own. */
class LeaseLost extends Error {
  constructor() {
    super('stopped: this replica lost the lease, so another may sync');
  }
}

const realSleep = (ms: number) =>
  new Promise<void>((done) => setTimeout(done, ms).unref?.() ?? undefined);

/** Reads JSON from data.stortinget.no at most once per `callGapMs`, waiting after a 429. */
const stortingetClient = (deps: Pick<StortingetSyncDeps, 'guard' | 'now' | 'sleep' | 'held'>) => {
  const sleep = deps.sleep ?? realSleep;
  let last = Number.NEGATIVE_INFINITY;
  const get = async (path: string, query: Record<string, string>): Promise<unknown> => {
    const url = `${stortingetBase}${path}?${new URLSearchParams({ ...query, format: 'json' })}`;
    for (let attempt = 0; ; attempt += 1) {
      const wait = last + callGapMs - deps.now().getTime();
      if (wait > 0) await sleep(wait);
      if (deps.held && !(await deps.held())) throw new LeaseLost();
      last = deps.now().getTime();
      const response = await deps.guard.request([{ host: stortingetHost, port: 443 }], url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        maxResponseBytes,
        timeoutMs: 120_000,
      });
      if (response.status === 429 && attempt < retries) {
        await sleep(retryWaitMs);
        continue;
      }
      if (response.status !== 200)
        throw new Error(`data.stortinget.no answered HTTP ${response.status} for ${path}`);
      try {
        return JSON.parse(response.body) as unknown;
      } catch {
        throw new Error(`data.stortinget.no answered ${path} with something that is not JSON`);
      }
    }
  };
  return { get };
};

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null;
const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** Stortinget's "/Date(1745329165227+0200)/" as an ISO time. */
export const stortingetDate = (v: unknown): string | null => {
  const match = typeof v === 'string' ? /\/Date\((-?\d+)/.exec(v) : null;
  return match ? new Date(Number(match[1])).toISOString() : null;
};

/** "13.01.2026 00:00:00" as 2026-01-13; Stortinget's "01.01.0001" means no date. */
const dayOf = (v: unknown) => {
  const match = typeof v === 'string' ? /^(\d{2})\.(\d{2})\.(\d{4})/.exec(v) : null;
  return match && match[3] !== '0001' ? `${match[3]}-${match[2]}-${match[1]}` : null;
};

/** The text as Stortinget publishes it, with its <br/> as line breaks and no other markup. */
export const plainText = (v: unknown): string | null => {
  const t = text(v);
  if (!t) return null;
  let stripped = t.replace(/<br\s*\/?>/gi, '\n');
  // Until nothing changes, so nested markup such as <b<i>> leaves no tag behind.
  for (let before = ''; before !== stripped;) {
    before = stripped;
    stripped = stripped.replace(/<[^<>]*>/g, '');
  }
  return stripped
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
};

const listOf = (answer: unknown, key: string, what: string, idKey = 'id'): Json[] => {
  const list = isObject(answer) ? answer[key] : undefined;
  if (!Array.isArray(list) || !list.every((x) => isObject(x) && typeof x[idKey] === 'number'))
    throw new Error(`the ${what} list has no ${key} with ids: its layout changed`);
  return list as Json[];
};

const minister = (id: unknown, title: unknown) =>
  text(id) && text(title) ? { id: String(id), title: String(title) } : null;

const caseOf = (session: string, listed: Json, detail: unknown, votes: unknown): StortingetCase => {
  if (!isObject(detail) || detail.id !== listed.id || !text(detail.tittel))
    throw new Error(
      `case ${String(listed.id)} came back without its id or title: its layout changed`,
    );
  const voteList = listOf(
    votes,
    'sak_votering_liste',
    `votes of case ${String(listed.id)}`,
    'votering_id',
  );
  const committee = isObject(detail.komite) ? detail.komite : null;
  const count = (v: unknown) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
  const steps = (
    isObject(detail.saksgang) && Array.isArray(detail.saksgang.saksgang_steg_liste)
      ? detail.saksgang.saksgang_steg_liste
      : []
  ).flatMap((step: unknown) =>
    isObject(step) && Array.isArray(step.saksgang_hendelse_liste)
      ? step.saksgang_hendelse_liste.flatMap((event: unknown) => {
          const date = isObject(event) ? dayOf(event.dato) : null;
          return date && isObject(event)
            ? [{ step: String(step.navn ?? ''), event: String(event.id ?? ''), date }]
            : [];
        })
      : [],
  );
  return {
    id: Number(listed.id),
    session,
    title: String(detail.tittel),
    shortTitle: text(detail.korttittel) ?? String(detail.tittel),
    reference: text(detail.henvisning),
    committee:
      committee && text(committee.id)
        ? { id: String(committee.id), name: String(committee.navn ?? committee.id) }
        : null,
    done: detail.ferdigbehandlet === true,
    updated: stortingetDate(listed.sist_oppdatert_dato),
    innstilling: plainText(detail.innstillingstekst),
    decisionSummary: plainText(detail.kortvedtak),
    decisionText: plainText(detail.vedtakstekst),
    publications: (Array.isArray(detail.publikasjon_referanse_liste)
      ? detail.publikasjon_referanse_liste
      : []
    ).flatMap((p: unknown) =>
      isObject(p) && text(p.lenke_tekst) && text(p.lenke_url)
        ? [
            {
              title: String(p.lenke_tekst),
              url: String(p.lenke_url).replace(/^\/\//, 'https://'),
            },
          ]
        : [],
    ),
    steps,
    votes: voteList.map((v) => {
      const counts = {
        for: count(v.antall_for),
        against: count(v.antall_mot),
        absent: count(v.antall_ikke_tilstede),
      };
      return {
        topic: String(v.votering_tema ?? ''),
        adopted: v.vedtatt === true,
        result: text(v.votering_resultat_type_tekst),
        at: stortingetDate(v.votering_tid),
        ...(counts.for !== undefined ? { for: counts.for } : {}),
        ...(counts.against !== undefined ? { against: counts.against } : {}),
        ...(counts.absent !== undefined ? { absent: counts.absent } : {}),
      };
    }),
    topics: (Array.isArray(detail.emne_liste) ? detail.emne_liste : []).flatMap((t: unknown) =>
      isObject(t) && text(t.navn) ? [String(t.navn)] : [],
    ),
  };
};

const questionOf = (session: string, listed: Json, detail: unknown): StortingetQuestion => {
  if (!isObject(detail) || detail.id !== listed.id || typeof detail.sporsmal_nummer !== 'number')
    throw new Error(
      `question ${String(listed.id)} came back without its id or number: its layout changed`,
    );
  // Null is an empty field; a missing one is another layout, which must not erase the stored text.
  const missing = ['tittel', 'sporsmal', 'svar'].filter((field) => !(field in detail));
  if (missing.length > 0)
    throw new Error(
      `question ${String(listed.id)} came back without ${missing.join(', ')}: its layout changed`,
    );
  const from = isObject(detail.sporsmal_fra) ? detail.sporsmal_fra : null;
  const party = from && isObject(from.parti) ? text(from.parti.id) : null;
  return {
    id: Number(listed.id),
    number: detail.sporsmal_nummer,
    session,
    title: plainText(detail.tittel) ?? '',
    question: plainText(detail.sporsmal),
    reasons: plainText(detail.begrunnelse),
    answer: plainText(detail.svar),
    // A representative's id, name and party only: never the birth date Stortinget also sends.
    askedBy:
      from && text(from.id)
        ? {
            id: String(from.id),
            name: [text(from.fornavn), text(from.etternavn)].filter(Boolean).join(' '),
            party,
          }
        : null,
    to: minister(detail.sporsmal_til_minister_id, detail.sporsmal_til_minister_tittel),
    answeredBy: minister(detail.besvart_av_minister_id, detail.besvart_av_minister_tittel),
    onBehalfOf: text(detail.besvart_pa_vegne_av_minister_tittel),
    dated: stortingetDate(detail.datert_dato),
    answered: stortingetDate(detail.besvart_dato),
  };
};

const startYear = (session: string) => Number(session.slice(0, 4));

/** The sessions from 2011-2012 to the current one, newest first, as Stortinget lists them. */
const sessionsToKeep = async (client: ReturnType<typeof stortingetClient>) => {
  const answer = await client.get('sesjoner', {});
  const current =
    isObject(answer) && isObject(answer.innevaerende_sesjon)
      ? text(answer.innevaerende_sesjon.id)
      : null;
  const list = isObject(answer) ? answer.sesjoner_liste : undefined;
  if (!current || !/^\d{4}-\d{4}$/.test(current) || !Array.isArray(list))
    throw new Error('the session list names no current session: its layout changed');
  const keep = list
    .map((s: unknown) => (isObject(s) ? text(s.id) : null))
    .filter((s): s is string => !!s && /^\d{4}-\d{4}$/.test(s))
    .filter((s) => startYear(s) >= startYear(firstSession) && startYear(s) <= startYear(current));
  const previous = `${startYear(current) - 1}-${startYear(current)}`;
  const needed = startYear(previous) >= startYear(firstSession) ? [current, previous] : [current];
  const left = needed.filter((s) => !keep.includes(s));
  if (left.length > 0)
    throw new Error(`the session list leaves out ${left.join(' and ')}: it is incomplete`);
  return [...new Set(keep)].sort((a, b) => b.localeCompare(a));
};

/** One session: its lists, the cases and questions that changed, applied in one transaction. */
const syncSession = async (
  deps: StortingetSyncDeps,
  client: ReturnType<typeof stortingetClient>,
  session: string,
  kept: StoredSession | undefined,
) => {
  const caseList = listOf(
    await client.get('saker', { sesjonid: session }),
    'saker_liste',
    `${session} case`,
  );
  const questionList = listOf(
    await client.get('skriftligesporsmal', { sesjonid: session }),
    'sporsmal_liste',
    `${session} written question`,
  );
  if (kept) {
    for (const [what, read, stored] of [
      ['cases', caseList.length, kept.cases],
      ['written questions', questionList.length, kept.questions],
    ] as const) {
      const minimum = Math.ceil(stored * shortShare);
      if (read < minimum)
        throw new Error(
          `${session} lists ${read} ${what}, fewer than ${minimum}: a short read keeps the ${stored} stored`,
        );
    }
  }
  const stamps = kept ? await deps.store.stamps(session) : undefined;
  const cases: StortingetCase[] = [];
  for (const listed of caseList) {
    const id = Number(listed.id);
    const updated = stortingetDate(listed.sist_oppdatert_dato);
    if (stamps?.cases.has(id) && stamps.cases.get(id) === updated) continue;
    const detail = await client.get('sak', { sakid: String(id) });
    const votes = await client.get('voteringer', { sakid: String(id) });
    cases.push(caseOf(session, listed, detail, votes));
  }
  const questions: StortingetQuestion[] = [];
  for (const listed of questionList) {
    const id = Number(listed.id);
    const answered = stortingetDate(listed.besvart_dato);
    if (stamps?.questions.has(id) && stamps.questions.get(id) === answered) continue;
    // The list's id is NSporsmalId: the old sporsmalid redirects to another question.
    const detail = await client.get('enkeltsporsmal', { NSporsmalId: String(id) });
    questions.push(questionOf(session, listed, detail));
  }
  await deps.store.applySession({
    record: {
      session,
      readAt: deps.now().toISOString(),
      cases: caseList.length,
      questions: questionList.length,
    },
    caseIds: caseList.map((c) => Number(c.id)),
    questionIds: questionList.map((q) => Number(q.id)),
    cases,
    questions,
  });
};

export const latestStortingetSync = async (
  configEntries: ConfigEntryStore,
): Promise<StortingetSync | undefined> => {
  const entry = (await configEntries.latest({ kind: syncKind, scope: platformScope })).find(
    (e) => e.id === syncId && !e.deleted,
  );
  return entry ? (entry.spec as StortingetSync) : undefined;
};

const saveSync = (configEntries: ConfigEntryStore, sync: StortingetSync, at: Date) =>
  appendVersion<StortingetSync>(configEntries, {
    kind: syncKind,
    scope: platformScope,
    id: syncId,
    spec: sync,
    deleted: false,
    by: 'worker',
    reason: sync.error ? `stortinget sync failed: ${sync.error}` : 'stortinget synced',
    at: at.toISOString(),
  });

/** Nightly, or with `missingOnly` the sessions not stored; ADR 0082 says what fails a night. */
export const syncStortinget = async (
  deps: StortingetSyncDeps,
): Promise<{ ok: true; read: string[]; failed?: string[] } | { ok: false; error: string }> => {
  const client = stortingetClient(deps);
  const read: string[] = [];
  const errors: string[] = [];
  const oldErrors: string[] = [];
  const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
  try {
    const sessions = await sessionsToKeep(client);
    const stored = new Map((await deps.store.sessions()).map((s) => [s.session, s]));
    const open = deps.missingOnly ? [] : sessions.slice(0, 2);
    const todo = [...open, ...sessions.filter((s) => !open.includes(s) && !stored.has(s))];
    for (const session of todo) {
      try {
        await syncSession(deps, client, session, stored.get(session));
        read.push(session);
        deps.onSession?.(session, { ok: true });
      } catch (error) {
        if (error instanceof LeaseLost) throw error;
        (open.includes(session) || deps.missingOnly ? errors : oldErrors).push(
          `${session}: ${message(error)}`,
        );
        deps.onSession?.(session, { ok: false, error: message(error) });
      }
    }
  } catch (error) {
    if (error instanceof LeaseLost) return { ok: false, error: error.message };
    errors.push(message(error));
  }
  if (errors.length > 0) {
    const error = errors.join('; ');
    // A fill at worker start is not a night: only the nightly sync counts toward stale.
    if (deps.missingOnly) return { ok: false, error };
    const status = await latestStortingetSync(deps.configEntries);
    const sync: StortingetSync = {
      ...(status?.lastGood ? { lastGood: status.lastGood } : {}),
      failedNights: (status?.failedNights ?? 0) + 1,
      error,
    };
    await saveSync(deps.configEntries, sync, deps.now());
    if (sync.failedNights >= staleAfterNights) deps.onStale?.(sync);
    return { ok: false, error };
  }
  if (deps.missingOnly) return { ok: true, read };
  const at = deps.now();
  await saveSync(deps.configEntries, { lastGood: at.toISOString(), failedNights: 0 }, at);
  return { ok: true, read, ...(oldErrors.length > 0 ? { failed: oldErrors } : {}) };
};
