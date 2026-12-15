import type { Pool, PoolClient } from 'pg';

/**
 * DFØ's state accounts and appropriations, every row, in platform tables (ADR 0082). The data is
 * open and the same for every organisation, so the tables have no tenant, like currency_rates.
 * The shapes mirror @genai/composition's StateAccountsStore, which this class implements.
 */

interface AccountsRow {
  period: number;
  agency: string;
  agencyMinistry: string;
  budgetMinistry: string;
  chapter?: number;
  post?: number;
  account: string;
  group: string;
  accountClass: string;
  milli: bigint;
}

interface AppropriationRow {
  year: number;
  grantPeriod: number;
  budgetMinistry: string;
  chapter: number;
  post: number;
  decision: string;
  milli: bigint;
  carryOutMilli: bigint;
  carryInMilli: bigint;
}

type CodeKind =
  | 'agency'
  | 'agency_ministry'
  | 'budget_ministry'
  | 'chapter'
  | 'post'
  | 'artskonto'
  | 'kontogruppe'
  | 'kontoklasse';

interface AccountsCode {
  year: number;
  kind: CodeKind;
  code: string;
  name: string;
}

interface StoredYear {
  year: number;
  period: number;
  readAt: string;
  hash: string;
  rows: number;
  final: boolean;
}

interface StoredAppropriations {
  readAt: string;
  hash: string;
  rows: number;
}

type Filter =
  | 'agency'
  | 'agency_ministry'
  | 'budget_ministry'
  | 'chapter'
  | 'post'
  | 'artskonto'
  | 'kontogruppe';

interface SumTotals {
  expensesMilli: bigint;
  incomeMilli: bigint;
  rows: number;
}

/** A sum may take this long; a slower one is stopped rather than hold a connection. */
export const stateAccountsSumTimeoutMs = 10_000;

/** Each filter's fixed column and type: nothing the model sends becomes SQL. */
const filterColumns: Record<Filter, { column: string; type: string; number: boolean }> = {
  agency: { column: 'agency', type: 'text[]', number: false },
  agency_ministry: { column: 'agency_ministry', type: 'text[]', number: false },
  budget_ministry: { column: 'budget_ministry', type: 'text[]', number: false },
  chapter: { column: 'chapter', type: 'smallint[]', number: true },
  post: { column: 'post', type: 'integer[]', number: true },
  artskonto: { column: 'artskonto', type: 'text[]', number: false },
  kontogruppe: { column: 'kontogruppe', type: 'text[]', number: false },
};

/** Chapters and posts as four and six digits, as in DFØ's files: chapter 20 is "0020". */
const groupColumns: Record<Filter | 'year' | 'month', string> = {
  year: 'year::text',
  month: 'period::text',
  agency: 'agency',
  agency_ministry: 'agency_ministry',
  budget_ministry: 'budget_ministry',
  chapter: `coalesce(lpad(chapter::text, 4, '0'), '')`,
  post: `coalesce(lpad(post::text, 6, '0'), '')`,
  artskonto: 'artskonto',
  kontogruppe: 'kontogruppe',
};

/** Thousandths of a krone as Postgres numeric text, exactly. */
const numeric = (milli: bigint) => {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  return `${negative ? '-' : ''}${abs / 1000n}.${(abs % 1000n).toString().padStart(3, '0')}`;
};

/** Postgres numeric text to thousandths of a krone, exactly. */
const milli = (text: string | null) => {
  if (!text) return 0n;
  const negative = text.startsWith('-');
  const [whole = '0', part = ''] = text.replace('-', '').split('.');
  const value = BigInt(whole) * 1000n + BigInt(part.padEnd(3, '0').slice(0, 3));
  return negative ? -value : value;
};

const transaction = async <T>(pool: Pool, work: (client: PoolClient) => Promise<T>) => {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    // A failed rollback must not hide the error that caused it; the connection is then dropped.
    await client.query('rollback').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
};

const byWeight = (a: SumTotals & { key: string }, b: SumTotals & { key: string }) => {
  const abs = (n: bigint) => (n < 0n ? -n : n);
  const d = abs(b.expensesMilli) + abs(b.incomeMilli) - abs(a.expensesMilli) - abs(a.incomeMilli);
  return d > 0n ? 1 : d < 0n ? -1 : a.key.localeCompare(b.key);
};

export class PostgresStateAccounts {
  constructor(
    private readonly pool: Pool,
    private readonly options: { sumTimeoutMs?: number } = {},
  ) {}

  async years(): Promise<StoredYear[]> {
    const { rows } = await this.pool.query<{
      year: number;
      period: number;
      read_at: Date;
      hash: string;
      rows: number;
      final: boolean;
    }>('select year, period, read_at, hash, rows, final from state_accounts_years order by year');
    return rows.map((r) => ({
      year: r.year,
      period: r.period,
      readAt: r.read_at.toISOString(),
      hash: r.hash,
      rows: r.rows,
      final: r.final,
    }));
  }

  /** Deletes and inserts the year in one transaction: if `rows` throws, nothing changed. */
  async replaceYear(
    year: number,
    rows: AsyncIterable<AccountsRow[]>,
    finish: () => { year: StoredYear; codes: AccountsCode[] },
  ): Promise<void> {
    await transaction(this.pool, async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('state-accounts'), $1)`, [year]);
      await client.query('delete from state_accounts_rows where year = $1', [year]);
      for await (const batch of rows) {
        if (batch.length === 0) continue;
        await client.query(
          `insert into state_accounts_rows (year, period, agency, agency_ministry, budget_ministry,
             chapter, post, artskonto, kontogruppe, kontoklasse, amount)
           select $1, * from unnest($2::integer[], $3::text[], $4::text[], $5::text[], $6::smallint[],
             $7::integer[], $8::text[], $9::text[], $10::text[], $11::numeric[])`,
          [
            year,
            batch.map((r) => r.period),
            batch.map((r) => r.agency),
            batch.map((r) => r.agencyMinistry),
            batch.map((r) => r.budgetMinistry),
            batch.map((r) => r.chapter ?? null),
            batch.map((r) => r.post ?? null),
            batch.map((r) => r.account),
            batch.map((r) => r.group),
            batch.map((r) => r.accountClass),
            batch.map((r) => numeric(r.milli)),
          ],
        );
      }
      const done = finish();
      await client.query('delete from state_accounts_codes where year = $1', [year]);
      if (done.codes.length > 0)
        await client.query(
          `insert into state_accounts_codes (year, kind, code, name)
           select $1, * from unnest($2::text[], $3::text[], $4::text[])`,
          [
            year,
            done.codes.map((c) => c.kind),
            done.codes.map((c) => c.code),
            done.codes.map((c) => c.name),
          ],
        );
      await client.query(
        `insert into state_accounts_years (year, period, read_at, hash, rows, final)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (year) do update set period = excluded.period, read_at = excluded.read_at,
           hash = excluded.hash, rows = excluded.rows, final = excluded.final`,
        [year, done.year.period, done.year.readAt, done.year.hash, done.year.rows, done.year.final],
      );
    });
  }

  async markRead(year: number, readAt: string, final: boolean): Promise<void> {
    await this.pool.query(
      'update state_accounts_years set read_at = $2, final = final or $3 where year = $1',
      [year, readAt, final],
    );
  }

  async sum(query: {
    from: number;
    to: number;
    filters: Partial<Record<Filter, readonly string[]>>;
    groupBy?: Filter | 'year' | 'month';
    limit: number;
  }): Promise<
    SumTotals & {
      noChapterRows: number;
      groups?: (SumTotals & { key: string })[];
      groupCount?: number;
    }
  > {
    const params: unknown[] = [
      Math.floor(query.from / 100),
      Math.floor(query.to / 100),
      query.from,
      query.to,
    ];
    const where = ['year between $1 and $2', 'period between $3 and $4'];
    for (const [filter, values] of Object.entries(query.filters) as [Filter, string[]][]) {
      if (!Object.hasOwn(filterColumns, filter)) throw new Error(`unknown filter ${filter}`);
      const spec = filterColumns[filter];
      params.push(spec.number ? values.map(Number) : values);
      where.push(`${spec.column} = any($${params.length}::${spec.type})`);
    }
    const sums = `coalesce(sum(amount) filter (where chapter < 3000), 0)::text as expenses,
      coalesce(sum(amount) filter (where chapter >= 3000), 0)::text as income,
      count(*) filter (where chapter is not null)::integer as rows`;
    return transaction(this.pool, async (client) => {
      await client.query(
        `set local statement_timeout = ${Math.max(1, Math.floor(this.options.sumTimeoutMs ?? stateAccountsSumTimeoutMs))}`,
      );
      const total = await client.query<{
        expenses: string;
        income: string;
        rows: number;
        no_chapter: number;
      }>(
        `select ${sums}, count(*) filter (where chapter is null)::integer as no_chapter
           from state_accounts_rows where ${where.join(' and ')}`,
        params,
      );
      const t = total.rows[0];
      const result = {
        expensesMilli: milli(t?.expenses ?? null),
        incomeMilli: milli(t?.income ?? null),
        rows: t?.rows ?? 0,
        noChapterRows: t?.no_chapter ?? 0,
      };
      if (!query.groupBy) return result;
      if (!Object.hasOwn(groupColumns, query.groupBy))
        throw new Error(`unknown group ${query.groupBy}`);
      const key = groupColumns[query.groupBy];
      const grouped = await client.query<{
        key: string;
        expenses: string;
        income: string;
        rows: number;
      }>(
        `select ${key} as key, ${sums} from state_accounts_rows
          where ${where.join(' and ')} and chapter is not null group by 1`,
        params,
      );
      const groups = grouped.rows.map((g) => ({
        key: g.key,
        expensesMilli: milli(g.expenses),
        incomeMilli: milli(g.income),
        rows: g.rows,
      }));
      return {
        ...result,
        groups: groups.sort(byWeight).slice(0, query.limit),
        groupCount: groups.length,
      };
    });
  }

  async codes(years: readonly number[], kinds?: readonly CodeKind[]): Promise<AccountsCode[]> {
    const { rows } = await this.pool.query<AccountsCode>(
      `select year, kind, code, name from state_accounts_codes
        where year = any($1::smallint[]) and ($2::text[] is null or kind = any($2::text[]))
        order by year, kind, code`,
      [years, kinds ?? null],
    );
    return rows;
  }

  async appropriationsRead(): Promise<StoredAppropriations | undefined> {
    const { rows } = await this.pool.query<{ read_at: Date; hash: string; rows: number }>(
      'select read_at, hash, rows from state_appropriations_read',
    );
    const r = rows[0];
    return r ? { readAt: r.read_at.toISOString(), hash: r.hash, rows: r.rows } : undefined;
  }

  /** The whole file at once: the old rows stay until the new ones are in. */
  async replaceAppropriations(read: StoredAppropriations, rows: AppropriationRow[]): Promise<void> {
    await transaction(this.pool, async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('state-appropriations'))`);
      await client.query('delete from state_appropriations');
      for (let i = 0; i < rows.length; i += 5000) {
        const batch = rows.slice(i, i + 5000);
        await client.query(
          `insert into state_appropriations (year, grant_period, budget_ministry, chapter, post,
             decision, amount, carry_out, carry_in)
           select * from unnest($1::smallint[], $2::integer[], $3::text[], $4::smallint[],
             $5::integer[], $6::text[], $7::numeric[], $8::numeric[], $9::numeric[])`,
          [
            batch.map((r) => r.year),
            batch.map((r) => r.grantPeriod),
            batch.map((r) => r.budgetMinistry),
            batch.map((r) => r.chapter),
            batch.map((r) => r.post),
            batch.map((r) => r.decision),
            batch.map((r) => numeric(r.milli)),
            batch.map((r) => numeric(r.carryOutMilli)),
            batch.map((r) => numeric(r.carryInMilli)),
          ],
        );
      }
      await client.query(
        `insert into state_appropriations_read (id, read_at, hash, rows) values (true, $1, $2, $3)
         on conflict (id) do update set read_at = excluded.read_at, hash = excluded.hash,
           rows = excluded.rows`,
        [read.readAt, read.hash, rows.length],
      );
    });
  }

  async markAppropriationsRead(readAt: string): Promise<void> {
    await this.pool.query('update state_appropriations_read set read_at = $1', [readAt]);
  }

  async appropriations(query: {
    year: number;
    chapter?: readonly number[];
    post?: readonly number[];
    budgetMinistry?: readonly string[];
  }): Promise<AppropriationRow[]> {
    const { rows } = await this.pool.query<{
      year: number;
      grant_period: number;
      budget_ministry: string;
      chapter: number;
      post: number;
      decision: string;
      amount: string;
      carry_out: string;
      carry_in: string;
    }>(
      `select year, grant_period, budget_ministry, chapter, post, decision,
              amount::text, carry_out::text, carry_in::text
         from state_appropriations
        where year = $1
          and ($2::smallint[] is null or chapter = any($2::smallint[]))
          and ($3::integer[] is null or post = any($3::integer[]))
          and ($4::text[] is null or budget_ministry = any($4::text[]))
        order by post, grant_period, decision`,
      [query.year, query.chapter ?? null, query.post ?? null, query.budgetMinistry ?? null],
    );
    return rows.map((r) => ({
      year: r.year,
      grantPeriod: r.grant_period,
      budgetMinistry: r.budget_ministry,
      chapter: r.chapter,
      post: r.post,
      decision: r.decision,
      milli: milli(r.amount),
      carryOutMilli: milli(r.carry_out),
      carryInMilli: milli(r.carry_in),
    }));
  }
}
