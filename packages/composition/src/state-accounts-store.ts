/** The stored copy of DFØ's state accounts and appropriations, row by row (ADR 0082). */

/** One row of a year's accounts file, as the platform keeps it. Amounts in thousandths of a krone. */
export interface AccountsRow {
  /** YYYYMM. */
  period: number;
  /** The org number of the agency that booked the row (Virksomhet_id). */
  agency: string;
  /** The ministry the agency belongs to that year (Fagdepartement_Virksomhet_id), such as 15. */
  agencyMinistry: string;
  /** The ministry whose chapter pays (Fagdepartement_id); empty on rows without a chapter. */
  budgetMinistry: string;
  /** Kapittel_id, such as 1540; undefined on the capital accounts' rows, which have none. */
  chapter?: number;
  /** Post_id, the chapter and post as six digits, such as 154023. */
  post?: number;
  /** Artskonto_id, three digits. */
  account: string;
  /** Kontogruppe_id, two digits. */
  group: string;
  /** Kontoklasse_id, one digit. */
  accountClass: string;
  milli: bigint;
}

/** One row of the appropriations file: one decision, a carry-in or a carry-out on a post. */
export interface AppropriationRow {
  year: number;
  /** YYYYMM the decision was put to Stortinget (Tildelings_periode). */
  grantPeriod: number;
  budgetMinistry: string;
  chapter: number;
  post: number;
  /** DFØ's own text: "2024.01.01 Saldert budsjett 2024", a Prop., "Overført fra 2023", "Overføres til 2025". */
  decision: string;
  /** Bevilgning_beløp. */
  milli: bigint;
  /** Bevilgning_overføres_beløp: what may be carried to the next year. */
  carryOutMilli: bigint;
  /** Bevilgning_overført_beløp: what was carried in from the year before. */
  carryInMilli: bigint;
}

export type CodeKind =
  | 'agency'
  | 'agency_ministry'
  | 'budget_ministry'
  | 'chapter'
  | 'post'
  | 'artskonto'
  | 'kontogruppe'
  | 'kontoklasse';

export const codeKinds: readonly CodeKind[] = [
  'agency',
  'agency_ministry',
  'budget_ministry',
  'chapter',
  'post',
  'artskonto',
  'kontogruppe',
  'kontoklasse',
];

export interface AccountsCode {
  year: number;
  kind: CodeKind;
  code: string;
  name: string;
}

export interface StoredYear {
  year: number;
  /** The last period in the file, YYYYMM. */
  period: number;
  /** When the stored read was made. */
  readAt: string;
  /** sha256 of the zip the rows came from. */
  hash: string;
  rows: number;
  /** Read after 30 April the year after, with December in the file: DFØ has confirmed it (ADR 0082). */
  final: boolean;
}

export interface StoredAppropriations {
  readAt: string;
  hash: string;
  rows: number;
}

/** The fields a sum filters and groups by. */
export const accountsFilters = [
  'agency',
  'agency_ministry',
  'budget_ministry',
  'chapter',
  'post',
  'artskonto',
  'kontogruppe',
] as const;
export type AccountsFilter = (typeof accountsFilters)[number];
export type GroupBy = AccountsFilter | 'year' | 'month';

export interface SumQuery {
  /** Periods, YYYYMM, both included. */
  from: number;
  to: number;
  filters: Partial<Record<AccountsFilter, readonly string[]>>;
  groupBy?: GroupBy;
  /** The most groups to give, the largest first. */
  limit: number;
}

export interface SumTotals {
  /** Rows on chapters below 3000. */
  expensesMilli: bigint;
  /** Rows on chapters from 3000, as the file books them: income is negative there. */
  incomeMilli: bigint;
  rows: number;
}

export interface SumResult extends SumTotals {
  /** Rows the filters matched that have no chapter: the capital accounts, left out of the sums. */
  noChapterRows: number;
  groups?: (SumTotals & { key: string })[];
  groupCount?: number;
}

/** Where the platform keeps the rows. A replace is one transaction: a failed iterable changes nothing. */
export interface StateAccountsStore {
  years(): Promise<StoredYear[]>;
  /**
   * Replaces a year's rows and codes at once. `finish` is called once every row is read, for the
   * year's record and codes; if `rows` throws, the year stays as it was.
   */
  replaceYear(
    year: number,
    rows: AsyncIterable<AccountsRow[]>,
    finish: () => { year: StoredYear; codes: AccountsCode[] },
  ): Promise<void>;
  /** Records a read that found the same file, and whether the year is now final. */
  markRead(year: number, readAt: string, final: boolean): Promise<void>;
  sum(query: SumQuery): Promise<SumResult>;
  codes(years: readonly number[], kinds?: readonly CodeKind[]): Promise<AccountsCode[]>;
  appropriationsRead(): Promise<StoredAppropriations | undefined>;
  replaceAppropriations(read: StoredAppropriations, rows: AppropriationRow[]): Promise<void>;
  markAppropriationsRead(readAt: string): Promise<void>;
  appropriations(query: {
    year: number;
    chapter?: readonly number[];
    post?: readonly number[];
    budgetMinistry?: readonly string[];
  }): Promise<AppropriationRow[]>;
}

/** "167449511,930" or "-4459227088,440" or ",000" to thousandths of a krone, exactly. */
export const parseMilli = (text: string): bigint => {
  const t = text.trim().replace(',', '.');
  const match = /^(-?)(\d*)(?:\.(\d{0,3}))?$/.exec(t);
  if (!match || (match[2] === '' && (match[3] ?? '') === ''))
    throw new Error(`not an amount: ${JSON.stringify(text)}`);
  const whole = BigInt(match[2] || '0');
  const part = BigInt((match[3] ?? '').padEnd(3, '0'));
  const value = whole * 1000n + part;
  return match[1] === '-' ? -value : value;
};

/** Thousandths of a krone to a decimal string in kroner with øre, such as "486197726.49". */
export const kroner = (milli: bigint): string => {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  const ore = (abs + 5n) / 10n;
  const text = `${ore / 100n}.${(ore % 100n).toString().padStart(2, '0')}`;
  return negative && ore !== 0n ? `-${text}` : text;
};

/** Thousandths as a decimal string with three places, as Postgres numeric takes it. */
export const milliText = (milli: bigint): string => {
  const negative = milli < 0n;
  const abs = negative ? -milli : milli;
  return `${negative ? '-' : ''}${abs / 1000n}.${(abs % 1000n).toString().padStart(3, '0')}`;
};

/** A Postgres numeric as text, such as "-37138585.620", to thousandths. */
export const milliOf = (numeric: string | null | undefined): bigint =>
  numeric ? parseMilli(numeric.replace('.', ',')) : 0n;

const keyOf = (row: AccountsRow, by: GroupBy): string => {
  switch (by) {
    case 'year':
      return String(Math.floor(row.period / 100));
    case 'month':
      return String(row.period);
    case 'agency':
      return row.agency;
    case 'agency_ministry':
      return row.agencyMinistry;
    case 'budget_ministry':
      return row.budgetMinistry;
    // Four and six digits, as in DFØ's files: chapter 20 is "0020", its post 1 "002001".
    case 'chapter':
      return row.chapter === undefined ? '' : String(row.chapter).padStart(4, '0');
    case 'post':
      return row.post === undefined ? '' : String(row.post).padStart(6, '0');
    case 'artskonto':
      return row.account;
    case 'kontogruppe':
      return row.group;
  }
};

const valueOf = (row: AccountsRow, filter: AccountsFilter): string => keyOf(row, filter);

const add = (totals: SumTotals, row: AccountsRow) => {
  if ((row.chapter ?? 0) < 3000) totals.expensesMilli += row.milli;
  else totals.incomeMilli += row.milli;
  totals.rows += 1;
};

/** The largest first, by what was spent and taken in, then by key. */
export const byWeight = (a: SumTotals & { key: string }, b: SumTotals & { key: string }) => {
  const weight = (t: SumTotals) =>
    (t.expensesMilli < 0n ? -t.expensesMilli : t.expensesMilli) +
    (t.incomeMilli < 0n ? -t.incomeMilli : t.incomeMilli);
  const d = weight(b) - weight(a);
  return d > 0n ? 1 : d < 0n ? -1 : a.key.localeCompare(b.key);
};

/** The store in memory: for tests and for a platform without Postgres. */
export class MemoryStateAccounts implements StateAccountsStore {
  readonly rows = new Map<number, AccountsRow[]>();
  readonly stored = new Map<number, StoredYear>();
  readonly codeRows = new Map<number, AccountsCode[]>();
  appropriationRows: AppropriationRow[] = [];
  appropriationsMeta: StoredAppropriations | undefined;

  async years() {
    return [...this.stored.values()].sort((a, b) => a.year - b.year);
  }

  async replaceYear(
    year: number,
    rows: AsyncIterable<AccountsRow[]>,
    finish: () => { year: StoredYear; codes: AccountsCode[] },
  ) {
    const all: AccountsRow[] = [];
    for await (const batch of rows) all.push(...batch);
    const done = finish();
    this.rows.set(year, all);
    this.codeRows.set(year, done.codes);
    this.stored.set(year, { ...done.year, year });
  }

  async markRead(year: number, readAt: string, final: boolean) {
    const kept = this.stored.get(year);
    if (kept) this.stored.set(year, { ...kept, readAt, final: kept.final || final });
  }

  async sum(query: SumQuery): Promise<SumResult> {
    const totals: SumTotals = { expensesMilli: 0n, incomeMilli: 0n, rows: 0 };
    const groups = new Map<string, SumTotals & { key: string }>();
    let noChapterRows = 0;
    const filters = Object.entries(query.filters) as [AccountsFilter, readonly string[]][];
    for (let y = Math.floor(query.from / 100); y <= Math.floor(query.to / 100); y += 1)
      for (const row of this.rows.get(y) ?? []) {
        if (row.period < query.from || row.period > query.to) continue;
        if (!filters.every(([f, values]) => values.includes(valueOf(row, f)))) continue;
        if (row.chapter === undefined) {
          noChapterRows += 1;
          continue;
        }
        add(totals, row);
        if (query.groupBy) {
          const key = keyOf(row, query.groupBy);
          const group = groups.get(key) ?? { key, expensesMilli: 0n, incomeMilli: 0n, rows: 0 };
          add(group, row);
          groups.set(key, group);
        }
      }
    return {
      ...totals,
      noChapterRows,
      ...(query.groupBy
        ? {
            groups: [...groups.values()].sort(byWeight).slice(0, query.limit),
            groupCount: groups.size,
          }
        : {}),
    };
  }

  async codes(years: readonly number[], kinds?: readonly CodeKind[]) {
    return years.flatMap((y) =>
      (this.codeRows.get(y) ?? []).filter((c) => !kinds || kinds.includes(c.kind)),
    );
  }

  async appropriationsRead() {
    return this.appropriationsMeta;
  }

  async replaceAppropriations(read: StoredAppropriations, rows: AppropriationRow[]) {
    this.appropriationRows = [...rows];
    this.appropriationsMeta = { ...read, rows: rows.length };
  }

  async markAppropriationsRead(readAt: string) {
    if (this.appropriationsMeta) this.appropriationsMeta = { ...this.appropriationsMeta, readAt };
  }

  async appropriations(query: {
    year: number;
    chapter?: readonly number[];
    post?: readonly number[];
    budgetMinistry?: readonly string[];
  }) {
    return this.appropriationRows.filter(
      (r) =>
        r.year === query.year &&
        (!query.chapter || query.chapter.includes(r.chapter)) &&
        (!query.post || query.post.includes(r.post)) &&
        (!query.budgetMinistry || query.budgetMinistry.includes(r.budgetMinistry)),
    );
  }
}
