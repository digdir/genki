import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { accountsYearUrl, syncAccounts } from './state-accounts.js';
import {
  appropriationsUrl,
  latestAccountsSync,
  syncAccountRows,
  type AccountsSync,
} from './state-accounts-rows.js';
import { MemoryStateAccounts, kroner } from './state-accounts-store.js';
import {
  accountsFile,
  appropriationLine,
  appropriationLines,
  appropriationsFile,
  dfoFiles,
  dfoGuard,
  p154023,
  rows2024,
} from './state-accounts.test-utils.js';
import { zipOf } from './state-register.test-utils.js';

const years = [2023, 2024, 2025];

/** The worker's order: the ministry map stores the latest month, then the rows are read. */
const setup = async (files = dfoFiles()) => {
  const configEntries = new InMemoryConfigEntryStore();
  const store = new MemoryStateAccounts();
  const { guard } = dfoGuard(files);
  await syncAccounts({
    configEntries,
    guard,
    now: () => new Date('2026-11-17T01:45:00Z'),
    years: [],
  });
  return { configEntries, store };
};

const night = async (
  ctx: { configEntries: InMemoryConfigEntryStore; store: MemoryStateAccounts },
  iso: string,
  files = dfoFiles(),
  opts: { failing?: Set<string>; onStale?: (s: AccountsSync) => void; missingOnly?: boolean } = {},
) => {
  const { guard, asked } = dfoGuard(files, opts.failing);
  const result = await syncAccountRows({
    ...ctx,
    guard,
    now: () => new Date(iso),
    years,
    ...(opts.onStale ? { onStale: opts.onStale } : {}),
    ...(opts.missingOnly ? { missingOnly: true } : {}),
  });
  return { result, asked };
};

const snapshot = (store: MemoryStateAccounts) => ({
  rows: [...store.rows.entries()],
  // A read that finds the same file moves readAt only.
  years: [...store.stored.values()].map(({ readAt: _, ...y }) => y),
  appropriations: [...store.appropriationRows],
});

describe('the state accounts rows', () => {
  it('keeps every row of each year it reads, with exact decimal amounts', async () => {
    const ctx = await setup();

    await night(ctx, '2025-11-17T01:50:00Z');

    expect(ctx.store.rows.get(2024)).toHaveLength(rows2024.length);
    expect(ctx.store.rows.get(2024)?.map((r) => r.milli)).toContain(1200000330n);
    expect(kroner(-4459227088440n)).toBe('-4459227088.44');
    expect((await ctx.store.years()).map((y) => [y.year, y.period, y.rows])).toEqual([
      [2023, 202312, 4],
      [2024, 202412, rows2024.length],
      [2025, 202509, 2],
    ]);
  });

  it('a failed or short read leaves the stored rows as they were', async () => {
    const ctx = await setup();
    await night(ctx, '2025-11-17T01:50:00Z');
    const before = snapshot(ctx.store);

    const failed = await night(ctx, '2025-11-18T01:50:00Z', dfoFiles(), {
      failing: new Set([accountsYearUrl(2025)]),
    });
    const short = await night(ctx, '2025-11-19T01:50:00Z', {
      ...dfoFiles(),
      [accountsYearUrl(2025)]: zipOf('s.csv', accountsFile([])),
    });
    const files = dfoFiles();
    const bytes = files[accountsYearUrl(2025)] as Uint8Array;
    const cut = await night(ctx, '2025-11-20T01:50:00Z', {
      ...files,
      [accountsYearUrl(2025)]: bytes.slice(0, bytes.length - 40),
    });

    expect(failed.result.ok).toBe(false);
    expect(short.result).toEqual({ ok: false, error: expect.stringContaining('a short read') });
    expect(cut.result.ok).toBe(false);
    expect(snapshot(ctx.store)).toEqual(before);
  });

  it('a changed column layout leaves the stored rows as they were', async () => {
    const ctx = await setup();
    await night(ctx, '2025-11-17T01:50:00Z');
    const before = snapshot(ctx.store);
    const renamed = (header: string) => header.replace('Artskonto_id', 'Art_id');

    const accounts = await night(ctx, '2025-11-18T01:50:00Z', {
      ...dfoFiles(),
      [accountsYearUrl(2025)]: zipOf(
        'a.csv',
        accountsFile([]).replace(/^[^\r]*/, (h) => renamed(h)) + 'x',
      ),
    });
    const appropriations = await night(ctx, '2025-11-19T01:50:00Z', {
      ...dfoFiles(),
      [appropriationsUrl]: zipOf(
        'b.csv',
        appropriationsFile().replace('"Bevilgning_overføres_beløp"', '"Overføres"'),
      ),
    });

    expect(accounts.result).toEqual({
      ok: false,
      error: expect.stringContaining('layout changed'),
    });
    expect(appropriations.result).toEqual({
      ok: false,
      error: expect.stringContaining('layout changed'),
    });
    expect(snapshot(ctx.store)).toEqual(before);
  });

  it('a year is read every night until a read after 30 April the year after is stored', async () => {
    const ctx = await setup();

    await night(ctx, '2025-04-30T01:50:00Z');
    const april = (await ctx.store.years()).find((y) => y.year === 2024);
    const may = await night(ctx, '2025-05-01T01:50:00Z');
    const after = await night(ctx, '2025-05-02T01:50:00Z');

    expect(april?.final).toBe(false);
    expect(may.asked).toContain(accountsYearUrl(2024));
    expect((await ctx.store.years()).find((y) => y.year === 2024)?.final).toBe(true);
    expect(after.asked).not.toContain(accountsYearUrl(2024));
    expect(after.asked).toContain(accountsYearUrl(2025));
  });

  it('replaces a year when DFØ changed its file, not only when its last month changed', async () => {
    const ctx = await setup();
    await night(ctx, '2025-01-10T01:50:00Z');
    const corrected = rows2024.map((r, i) => (i === 0 ? { ...r, amount: '1200001,000' } : r));

    await night(ctx, '2025-01-11T01:50:00Z', {
      ...dfoFiles(),
      [accountsYearUrl(2024)]: zipOf('c.csv', accountsFile(corrected)),
    });

    expect(ctx.store.rows.get(2024)?.[0]?.milli).toBe(1200001000n);
  });

  it('appropriations keep one row per file row and are swapped in one transaction only when the file changed', async () => {
    const ctx = await setup();
    await night(ctx, '2025-11-17T01:50:00Z');
    const first = ctx.store.appropriationRows;

    await night(ctx, '2025-11-18T01:50:00Z');
    const unchanged = ctx.store.appropriationRows;
    await night(ctx, '2025-11-19T01:50:00Z', {
      ...dfoFiles(),
      [appropriationsUrl]: zipOf(
        'b.csv',
        appropriationsFile([
          ...appropriationLines,
          appropriationLine(
            '2024',
            '202411',
            p154023,
            ['1000,000', ',000', ',000'],
            'Prp: p15/24-25',
          ),
        ]),
      ),
    });

    expect(first).toHaveLength(appropriationLines.length);
    expect(unchanged).toBe(first);
    expect(ctx.store.appropriationRows).toHaveLength(appropriationLines.length + 1);
    expect(ctx.store.appropriationsMeta?.readAt).toBe('2025-11-19T01:50:00.000Z');
  });

  it('at worker start reads only the years the store lacks', async () => {
    const ctx = await setup();
    await night(ctx, '2025-11-17T01:50:00Z');
    ctx.store.stored.delete(2023);
    ctx.store.rows.delete(2023);

    const start = await night(ctx, '2025-11-17T09:00:00Z', dfoFiles(), { missingOnly: true });

    expect(start.asked).toEqual([accountsYearUrl(2023)]);
    expect(ctx.store.rows.get(2023)).toHaveLength(4);
  });

  it('after two failed nights it says the rows are stale, with lastGood and failedNights', async () => {
    const ctx = await setup();
    await night(ctx, '2025-11-17T01:50:00Z');
    const stale: AccountsSync[] = [];
    const failing = new Set([appropriationsUrl]);

    await night(ctx, '2025-11-18T01:50:00Z', dfoFiles(), {
      failing,
      onStale: (s) => stale.push(s),
    });
    const once = stale.length;
    await night(ctx, '2025-11-19T01:50:00Z', dfoFiles(), {
      failing,
      onStale: (s) => stale.push(s),
    });

    expect(once).toBe(0);
    expect(stale).toEqual([
      {
        lastGood: '2025-11-17T01:50:00.000Z',
        failedNights: 2,
        error: expect.stringContaining('503'),
      },
    ]);
    expect((await latestAccountsSync(ctx.configEntries))?.failedNights).toBe(2);
  });
});
