import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresStores, LocalKeyWrapper, PostgresStateAccounts } from './index.js';
import { stopPostgres } from './testing/index.js';

let container: StartedPostgreSqlContainer;
let owner: pg.Pool;
let stores: Awaited<ReturnType<typeof createPostgresStores>>;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  owner = new pg.Pool({ connectionString: container.getConnectionUri() });
  stores = await createPostgresStores(owner, new LocalKeyWrapper(randomBytes(32)));
}, 120_000);

afterAll(async () => {
  await stores?.close();
  await stopPostgres(container, [stores?.runtimePool, owner].filter(Boolean) as pg.Pool[]);
});

const row = (
  period: number,
  agency: string,
  chapter: number | undefined,
  post: number | undefined,
  account: string,
  milli: bigint,
) => ({
  period,
  agency,
  agencyMinistry: '15',
  budgetMinistry: chapter ? '15' : '',
  ...(chapter ? { chapter } : {}),
  ...(post ? { post } : {}),
  account,
  group: account.slice(0, 2),
  accountClass: account.slice(0, 1),
  milli,
});

const rows2024 = [
  row(202401, '991825827', 1540, 154001, '670', 1_200_000_330n),
  row(202402, '991825827', 1540, 154023, '671', 3_400_000_670n),
  row(202402, '991825827', 1540, 154023, '671', -100_000_000n),
  row(202412, '991825827', 4540, 454003, '310', -37_138_585_620n),
  row(202407, '889640782', 2530, 253070, '501', 27_300_000_000_000n),
  row(202401, '960885406', undefined, undefined, '238', -4_459_227_088_440n),
  // 0.001 kr a hundred thousand times would drift in floating point.
  ...Array.from({ length: 3 }, () => row(202412, '991825827', 1540, 154001, '670', 1n)),
];

const year = (y: number, rows: number) => ({
  year: y,
  period: y * 100 + 12,
  readAt: '2025-11-17T01:50:00.000Z',
  hash: `h${y}`,
  rows,
  final: true,
});

async function* batches<T>(rows: T[], fail = false): AsyncIterable<T[]> {
  yield rows.slice(0, 2);
  if (fail) throw new Error('the zip failed its checksum');
  yield rows.slice(2);
}

const store = () => stores.stateAccounts;

describe('the state accounts in Postgres', () => {
  it('keeps every row in a platform table with exact decimal amounts', async () => {
    await store().replaceYear(2024, batches(rows2024), () => ({
      year: year(2024, rows2024.length),
      codes: [{ year: 2024, kind: 'artskonto', code: '670', name: 'Konsulenttjenester' }],
    }));

    const kept = await owner.query<{ n: number; amounts: string[] }>(
      `select count(*)::integer as n, array_agg(amount::text order by amount) as amounts
         from state_accounts_rows where year = 2024`,
    );
    const sum = await store().sum({
      from: 202401,
      to: 202412,
      filters: { agency: ['991825827'], artskonto: ['670', '671'] },
      limit: 20,
    });

    expect(kept.rows[0]?.n).toBe(rows2024.length);
    expect(kept.rows[0]?.amounts).toContain('-4459227088.440');
    expect(kept.rows[0]?.amounts).toContain('0.001');
    expect(sum.expensesMilli).toBe(1_200_000_330n + 3_400_000_670n - 100_000_000n + 3n);
    expect(await store().codes([2024], ['artskonto'])).toEqual([
      { year: 2024, kind: 'artskonto', code: '670', name: 'Konsulenttjenester' },
    ]);
  });

  it("a sum equals the sum of the file's own rows for the same filters", async () => {
    await store().replaceYear(2024, batches(rows2024), () => ({
      year: year(2024, rows2024.length),
      codes: [],
    }));
    const of = (keep: (r: (typeof rows2024)[number]) => boolean) =>
      rows2024.filter((r) => r.chapter !== undefined && keep(r)).reduce((t, r) => t + r.milli, 0n);

    const all = await store().sum({ from: 202401, to: 202412, filters: {}, limit: 20 });
    const posts = await store().sum({
      from: 202401,
      to: 202412,
      filters: { post: ['154023', '454003'] },
      groupBy: 'post',
      limit: 1,
    });

    expect(all.expensesMilli).toBe(of((r) => (r.chapter ?? 0) < 3000));
    expect(all.incomeMilli).toBe(of((r) => (r.chapter ?? 0) >= 3000));
    expect(all.noChapterRows).toBe(1);
    expect(posts.groups).toEqual([
      { key: '454003', expensesMilli: 0n, incomeMilli: -37_138_585_620n, rows: 1 },
    ]);
    expect(posts.groupCount).toBe(2);
  });

  it('a failed or short read leaves the stored rows as they were', async () => {
    await store().replaceYear(2024, batches(rows2024), () => ({
      year: year(2024, rows2024.length),
      codes: [],
    }));
    const before = await store().sum({ from: 202401, to: 202412, filters: {}, limit: 20 });

    await expect(
      store().replaceYear(2024, batches(rows2024.slice(0, 4), true), () => ({
        year: year(2024, 4),
        codes: [],
      })),
    ).rejects.toThrow('checksum');

    expect(await store().sum({ from: 202401, to: 202412, filters: {}, limit: 20 })).toEqual(before);
    expect((await store().years()).find((y) => y.year === 2024)?.rows).toBe(rows2024.length);
  });

  it('a sum runs under a statement timeout', async () => {
    const slow = new PostgresStateAccounts(stores.runtimePool, { sumTimeoutMs: 200 });
    const locker = await owner.connect();
    try {
      await locker.query('begin');
      await locker.query('lock table state_accounts_rows in access exclusive mode');

      await expect(slow.sum({ from: 202401, to: 202412, filters: {}, limit: 20 })).rejects.toThrow(
        /statement timeout/,
      );
    } finally {
      await locker.query('rollback');
      locker.release();
    }
  });

  it('appropriations keep one row per file row and are swapped in one transaction', async () => {
    const decision = (text: string, milli: bigint, carryOut = 0n, carryIn = 0n) => ({
      year: 2024,
      grantPeriod: 202401,
      budgetMinistry: '15',
      chapter: 1540,
      post: 154023,
      decision: text,
      milli,
      carryOutMilli: carryOut,
      carryInMilli: carryIn,
    });
    const rows = [
      decision('2024.01.01 Saldert budsjett 2024', 422_308_000_000n),
      decision('2024.01.01 Saldert budsjett 2024', 422_308_000_000n),
      decision('Overfores til 2025', 0n, 67_625_000_000n),
    ];

    await store().replaceAppropriations(
      { readAt: '2025-11-17T01:50:00.000Z', hash: 'a', rows: 3 },
      rows,
    );

    expect(await store().appropriations({ year: 2024, post: [154023] })).toHaveLength(3);
    expect(await store().appropriationsRead()).toEqual({
      readAt: '2025-11-17T01:50:00.000Z',
      hash: 'a',
      rows: 3,
    });
    expect(await store().appropriations({ year: 2024, chapter: [9999] })).toEqual([]);
  });

  it('adds the state accounts table only with create table if not exists', () => {
    const schema = readFileSync(join(import.meta.dirname, 'schema.ts'), 'utf8');
    const statements = schema
      .split('`')
      .filter((s) => /state_(accounts|appropriations)/.test(s) && /\btable\b/.test(s));

    expect(statements.length).toBeGreaterThan(0);
    for (const s of statements)
      expect(s.replace(/\s+/g, ' ').trim()).toMatch(/^create (table|index) if not exists /);
  });

  it('chapters and posts under 1000 keep their four and six digits', async () => {
    const rows = [
      row(202403, '971524960', 20, 2001, '670', 1_000_000n),
      row(202404, '971524960', 20, 2001, '670', 250_500n),
    ];
    await store().replaceYear(2024, batches(rows), () => ({ year: year(2024, 2), codes: [] }));

    const chapter = await store().sum({
      from: 202401,
      to: 202412,
      filters: { chapter: ['0020'] },
      groupBy: 'chapter',
      limit: 20,
    });
    const post = await store().sum({
      from: 202401,
      to: 202412,
      filters: { post: ['002001'] },
      groupBy: 'post',
      limit: 20,
    });

    expect(chapter.groups).toEqual([
      { key: '0020', expensesMilli: 1_250_500n, incomeMilli: 0n, rows: 2 },
    ]);
    expect(post.groups?.map((g) => g.key)).toEqual(['002001']);
  });

  it('rows with a chapter and no post group under an empty post', async () => {
    const rows = [
      row(202403, '991825827', 1540, undefined, '670', 5_000n),
      row(202403, '991825827', 1540, 154001, '670', 5_000n),
    ];
    await store().replaceYear(2024, batches(rows), () => ({ year: year(2024, 2), codes: [] }));

    const posts = await store().sum({
      from: 202401,
      to: 202412,
      filters: {},
      groupBy: 'post',
      limit: 20,
    });

    expect(posts.groups?.map((g) => g.key)).toEqual(['', '154001']);
  });

  it('refuses a filter or a group that is not its own, such as toString', async () => {
    const sum = (q: object) =>
      store().sum({ from: 202401, to: 202412, filters: {}, limit: 20, ...q } as Parameters<
        PostgresStateAccounts['sum']
      >[0]);

    await expect(sum({ groupBy: 'toString' })).rejects.toThrow('unknown group toString');
    await expect(sum({ filters: { constructor: ['1'] } })).rejects.toThrow(
      'unknown filter constructor',
    );
  });

  it('a failed appropriations swap leaves the stored appropriations as they were', async () => {
    const decision = (chapter: number) => ({
      year: 2024,
      grantPeriod: 202401,
      budgetMinistry: '15',
      chapter,
      post: chapter * 100 + 1,
      decision: '2024.01.01 Saldert budsjett 2024',
      milli: 1_000n,
      carryOutMilli: 0n,
      carryInMilli: 0n,
    });
    await store().replaceAppropriations(
      { readAt: '2025-11-17T01:50:00.000Z', hash: 'kept', rows: 1 },
      [decision(1540)],
    );

    await expect(
      store().replaceAppropriations({ readAt: '2025-11-18T01:50:00.000Z', hash: 'new', rows: 2 }, [
        decision(1541),
        // Too large for the chapter column: the insert fails inside the transaction.
        decision(70000),
      ]),
    ).rejects.toThrow();

    expect((await store().appropriationsRead())?.hash).toBe('kept');
    expect((await store().appropriations({ year: 2024 })).map((r) => r.chapter)).toEqual([1540]);
  });

  it('a failed rollback keeps the error that caused it and drops the connection', async () => {
    const released: unknown[] = [];
    const client = {
      query: async (sql: string) => {
        if (sql === 'rollback') throw new Error('the connection was lost');
        return { rows: [] };
      },
      release: (destroy?: unknown) => released.push(destroy),
    };
    const pool = { connect: async () => client } as unknown as pg.Pool;

    await expect(
      new PostgresStateAccounts(pool).replaceYear(2024, batches(rows2024, true), () => ({
        year: year(2024, 4),
        codes: [],
      })),
    ).rejects.toThrow('checksum');
    expect(released).toEqual([true]);
  });
});
