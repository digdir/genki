import type { Figure, FigureColumn, FigureText } from '@genai/contracts';
import { errorResult, type BuiltinTool, type Source, type ToolResult } from '@genai/port-tools';
import { z } from 'zod';
import { amount, both, lookupId, plainMarkdown, quoted, table } from './lookup-text.js';
import { accountsSource } from './state-accounts.js';
import {
  accountsFilters,
  codeKinds,
  kroner,
  type AccountsCode,
  type AccountsFilter,
  type AppropriationRow,
  type CodeKind,
  type GroupBy,
  type StateAccountsStore,
  type StoredYear,
} from './state-accounts-store.js';
import { accountsCredit, foldName, nameWords } from './state-organisation-tool.js';

/** The platform's numbers tool over DFØ's state accounts and appropriations (ADR 0082). */

export const stateAccountsToolRef = 'state-accounts@1';

export interface StateAccountsDeps {
  store: StateAccountsStore;
}

const maxGroups = 50;
const defaultGroups = 20;
const maxCodes = 30;

const list = (pattern: RegExp, what: string) =>
  z.array(z.string().regex(pattern, what)).min(1).max(50).optional();

const filters = z.strictObject({
  agency: list(/^\d{9}$/, 'an org number is nine digits').describe(
    "Agencies' org numbers; find them with state-organisation's find",
  ),
  agency_ministry: list(/^\d{2}$/, 'a ministry code is two digits').describe(
    'The ministry the booking agency belonged to that year, by its two-digit code in the accounts',
  ),
  budget_ministry: list(/^\d{2}$/, 'a ministry code is two digits').describe(
    'The ministry whose chapter paid, by its two-digit code in the accounts',
  ),
  chapter: list(/^\d{4}$/, 'a chapter is four digits').describe('Chapters, such as 1540'),
  post: list(/^\d{6}$/, 'a post is six digits: its chapter and its post').describe(
    'Posts as chapter and post, six digits, such as 154023',
  ),
  artskonto: list(/^\d{3}$/, 'an artskonto is three digits').describe(
    'Account types, three digits, such as 670',
  ),
  kontogruppe: list(/^\d{2}$/, 'a kontogruppe is two digits').describe(
    'Account groups, two digits, such as 67',
  ),
});

const period = z
  .string()
  .regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/, 'a period is YYYY or YYYY-MM')
  .optional();

const input = z.strictObject({
  action: z
    .enum(['sum', 'codes', 'budget'])
    .describe(
      'sum: the amount for fixed filters; codes: find chapters, posts, account types, agencies and ministries by word; budget: what Stortinget appropriated on a chapter or post against what was spent',
    ),
  year: z.number().int().min(2014).max(2100).optional().describe('One accounting year'),
  from: period.describe('For sum: the first year or month, YYYY or YYYY-MM'),
  to: period.describe('For sum: the last year or month, YYYY or YYYY-MM'),
  filters: filters.optional(),
  group_by: z
    .enum([...accountsFilters, 'year', 'month'])
    .optional()
    .describe('For sum: split the amount by one field, the largest first'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(maxGroups)
    .optional()
    .describe(`For sum with group_by: how many groups to list, ${defaultGroups} by default`),
  words: z.string().min(1).max(200).optional().describe('For codes: words or a code to look up'),
  kind: z.enum(codeKinds).optional().describe('For codes: one kind of code only'),
});

type Input = z.infer<typeof input>;

class Refusal extends Error {}

const filterKind: Record<AccountsFilter, CodeKind> = {
  agency: 'agency',
  agency_ministry: 'agency_ministry',
  budget_ministry: 'budget_ministry',
  chapter: 'chapter',
  post: 'post',
  artskonto: 'artskonto',
  kontogruppe: 'kontogruppe',
};

const monthText = (p: number) => `${Math.floor(p / 100)}-${String(p % 100).padStart(2, '0')}`;
const periodOf = (text: string, end: boolean) =>
  text.length === 4 ? Number(text) * 100 + (end ? 12 : 1) : Number(text.replace('-', ''));

const spanOf = (from: number, to: number) =>
  from === to
    ? monthText(from)
    : Math.floor(from / 100) === Math.floor(to / 100) && from % 100 === 1 && to % 100 === 12
      ? String(Math.floor(from / 100))
      : `${monthText(from)}–${monthText(to)}`;

const cite = (from: number, to: number) => {
  const span = spanOf(from, to);
  return {
    nb: `Kilde: ${accountsSource} (DFØ), ${span}.`,
    en: `Source: ${accountsSource} (DFØ), ${span}.`,
  };
};

const preliminaryNote = (years: StoredYear[]) => {
  const open = years.filter((y) => !y.final);
  if (open.length === 0) return undefined;
  return `Preliminary: ${open
    .map((y) => `${y.year} (read up to ${monthText(y.period)})`)
    .join(
      ', ',
    )}. DFØ confirms December at the end of April the year after; until then the figures can change.`;
};

const budgetCaveat = {
  nb: 'Brukt over eller under bevilgningen er ingen vurdering i seg selv: merinntekter, overføringer og fullmakter kan gi rom for mer, og «overføres» er det DFØ oppgir kan overføres, ikke bevilgning minus brukt.',
  en: 'Spending above or below the appropriation is not a verdict in itself: extra income, carry-overs and authorisations can allow more, and "carried out" is what DFØ gives as may be carried to the next year, not the appropriation minus what was spent.',
};

const nameOf = (codes: AccountsCode[]) => {
  // The latest year's name wins.
  const names = new Map<string, string>();
  for (const c of [...codes].sort((a, b) => a.year - b.year))
    names.set(`${c.kind}:${c.code}`, c.name);
  return (kind: CodeKind, code: string) => names.get(`${kind}:${code}`);
};

/** Thousandths as whole kroner, half away from zero, without going through floating point. */
export const wholeKroner = (milli: bigint): number => {
  const abs = milli < 0n ? -milli : milli;
  const whole = (abs + 500n) / 1000n;
  return Number(milli < 0n ? -whole : whole);
};

const groupWords: Record<GroupBy, FigureText> = {
  agency: { nb: 'virksomhet', en: 'agency' },
  agency_ministry: { nb: 'departement', en: 'ministry' },
  budget_ministry: { nb: 'departement som betalte', en: 'paying ministry' },
  chapter: { nb: 'kapittel', en: 'chapter' },
  post: { nb: 'post', en: 'post' },
  artskonto: { nb: 'artskonto', en: 'account type' },
  kontogruppe: { nb: 'kontogruppe', en: 'account group' },
  year: { nb: 'år', en: 'year' },
  month: { nb: 'måned', en: 'month' },
};

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

interface FigureGroup {
  key: string;
  name?: string | null;
  expensesMilli: bigint;
  incomeMilli: bigint;
}

/** A grouped sum as a figure: a table, and bars when the groups are all expenses or all income. */
export const sumFigure = (
  groupBy: GroupBy,
  groups: FigureGroup[],
  span: string,
  source: { cite: FigureText },
): Figure => {
  const word = groupWords[groupBy];
  const named = groups.some((g) => g.name);
  const anyExpenses = groups.some((g) => g.expensesMilli !== 0n);
  const anyIncome = groups.some((g) => g.incomeMilli !== 0n);
  const columns: FigureColumn[] = [
    ...(named ? [{ key: 'code', label: { nb: 'Kode', en: 'Code' } }] : []),
    { key: 'name', label: { nb: capital(word.nb), en: capital(word.en) } },
    ...(anyExpenses || !anyIncome
      ? [{ key: 'expenses', label: { nb: 'Utgifter (kr)', en: 'Expenses (NOK)' }, numeric: true }]
      : []),
    ...(anyIncome
      ? [{ key: 'income', label: { nb: 'Inntekter (kr)', en: 'Income (NOK)' }, numeric: true }]
      : []),
  ];
  const label = (g: FigureGroup) => g.name ?? g.key;
  const what =
    anyExpenses && anyIncome
      ? { nb: 'Utgifter og inntekter', en: 'Expenses and income' }
      : anyIncome
        ? { nb: 'Inntekter', en: 'Income' }
        : { nb: 'Utgifter', en: 'Expenses' };
  const bars =
    anyExpenses && anyIncome
      ? undefined
      : groups.map((g) => ({
          label: label(g),
          value: wholeKroner(anyIncome ? -g.incomeMilli : g.expensesMilli),
        }));
  return {
    title: {
      nb: `${what.nb} ${span} fordelt på ${word.nb}`,
      en: `${what.en} ${span} by ${word.en}`,
    },
    table: {
      columns,
      rows: groups.map((g) => ({
        ...(named ? { code: g.key } : {}),
        name: label(g),
        expenses: wholeKroner(g.expensesMilli),
        income: wholeKroner(-g.incomeMilli),
      })),
    },
    ...(bars
      ? {
          chart: {
            bars,
            note: anyIncome
              ? { nb: 'Inntekter i kroner', en: 'Income in kroner' }
              : { nb: 'Utgifter i kroner', en: 'Expenses in kroner' },
          },
        }
      : {}),
    source: {
      cite: source.cite,
      credit: { nb: accountsCredit.nb, en: accountsCredit.en },
      url: accountsCredit.source,
    },
  };
};

export const stateAccountsTool = (deps: StateAccountsDeps): BuiltinTool<Input> => {
  /**
   * Every year of the span, stored; one that is not refuses: no data is never 0 kr. A span that
   * starts after the last stored month, or names a month after it, refuses too; a whole year
   * (`toIsYear`) gives what is stored so far, marked preliminary.
   */
  const storedYears = async (from: number, to: number, toIsYear: boolean) => {
    const stored = new Map((await deps.store.years()).map((y) => [y.year, y]));
    const years: StoredYear[] = [];
    for (let y = Math.floor(from / 100); y <= Math.floor(to / 100); y += 1) {
      const kept = stored.get(y);
      if (!kept)
        throw new Refusal(
          `no data for ${y}: the state accounts for ${y} are not stored${stored.size === 0 ? ' yet' : ''}. Say that the figures are not available; never give 0 kr.`,
        );
      years.push(kept);
    }
    const last = years.at(-1);
    if (last && (from > last.period || (to > last.period && !toIsYear)))
      throw new Refusal(`no data after ${monthText(last.period)}: that is the latest month stored`);
    return years;
  };

  const usedCodes = async (years: number[], given: Partial<Record<AccountsFilter, string[]>>) => {
    const entries = Object.entries(given) as [AccountsFilter, string[]][];
    if (entries.length === 0) return [];
    const name = nameOf(
      await deps.store.codes(
        years,
        entries.map(([filter]) => filterKind[filter]),
      ),
    );
    return entries.flatMap(([filter, codes]) =>
      codes.map((code) => ({
        filter,
        code,
        name: name(filterKind[filter], code) ?? null,
      })),
    );
  };

  const sum = async (args: Input) => {
    const fromText = args.from ?? (args.year ? String(args.year) : undefined);
    const toText = args.to ?? (args.year ? String(args.year) : fromText);
    if (!fromText || !toText) throw new Refusal('sum needs a year, or from and to');
    const from = periodOf(fromText, false);
    const to = periodOf(toText, true);
    if (from > to) throw new Refusal('from comes after to');
    const years = await storedYears(from, to, toText.length === 4);
    const given = (args.filters ?? {}) as Partial<Record<AccountsFilter, string[]>>;
    const groupBy = args.group_by as GroupBy | undefined;
    const result = await deps.store.sum({
      from,
      to,
      filters: given,
      ...(groupBy ? { groupBy } : {}),
      limit: args.limit ?? defaultGroups,
    });
    const yearNumbers = years.map((y) => y.year);
    const codes = await usedCodes(yearNumbers, given);
    const groupKind =
      groupBy && groupBy !== 'year' && groupBy !== 'month' ? filterKind[groupBy] : undefined;
    const name = groupKind ? nameOf(await deps.store.codes(yearNumbers, [groupKind])) : undefined;
    const notes = [
      'Expenses are the rows on chapters below 3000, income the rows on chapters from 3000, shown as a positive amount (the accounts book income as negative).',
      result.noChapterRows > 0
        ? `${result.noChapterRows} rows the filters matched are on the capital accounts, which have no chapter: they are left out of both sums.`
        : undefined,
      given.agency_ministry
        ? 'agency_ministry is the ministry the booking agency belonged to that year, by the accounts.'
        : undefined,
      given.budget_ministry
        ? 'budget_ministry is the ministry whose chapters paid, whichever agency booked the rows.'
        : undefined,
      result.rows === 0 ? 'No rows match these filters in this period.' : undefined,
      preliminaryNote(years),
    ].filter(Boolean);
    const figure =
      groupBy && result.groups?.length
        ? sumFigure(
            groupBy,
            result.groups.map((g) => ({
              ...g,
              ...(name ? { name: name(groupKind as CodeKind, g.key) ?? null } : {}),
            })),
            spanOf(from, to),
            { cite: cite(from, to) },
          )
        : undefined;
    return {
      figure,
      period: { from: monthText(from), to: monthText(to) },
      cite: cite(from, to),
      filters: given,
      codes_used: codes,
      preliminary: years.some((y) => !y.final),
      expenses: kroner(result.expensesMilli),
      income: kroner(-result.incomeMilli),
      rows: result.rows,
      ...(result.groups
        ? {
            group_by: groupBy,
            groups: result.groups.map((g) => ({
              key: g.key,
              ...(name ? { name: name(groupKind as CodeKind, g.key) ?? null } : {}),
              expenses: kroner(g.expensesMilli),
              income: kroner(-g.incomeMilli),
              rows: g.rows,
            })),
            group_count: result.groupCount,
          }
        : {}),
      note: notes.join(' '),
    };
  };

  const codes = async (args: Input) => {
    if (!args.words) throw new Refusal('codes needs words');
    const stored = await deps.store.years();
    const year = args.year ?? stored.at(-1)?.year;
    const kept = stored.find((y) => y.year === year);
    if (year === undefined || !kept)
      throw new Refusal(`no data for ${year ?? 'any year'}: the state accounts are not stored`);
    const all = await deps.store.codes([year], args.kind ? [args.kind] : undefined);
    const query = foldName(args.words);
    const asked = [...new Set(nameWords(args.words))];
    const code = args.words.trim();
    const found = all.filter((c) => {
      if (c.code === code || foldName(c.name) === query) return true;
      const own = nameWords(c.name);
      return asked.length > 0 && asked.every((w) => own.some((n) => n.startsWith(w)));
    });
    const sorted = found.sort(
      (a, b) =>
        codeKinds.indexOf(a.kind) - codeKinds.indexOf(b.kind) || a.code.localeCompare(b.code),
    );
    const to = kept.final ? year * 100 + 12 : kept.period;
    return {
      period: { from: `${year}-01`, to: monthText(to) },
      cite: cite(year * 100 + 1, to),
      year,
      preliminary: !kept.final,
      codes: sorted.slice(0, maxCodes).map((c) => ({ kind: c.kind, code: c.code, name: c.name })),
      matches: found.length,
      note: [
        found.length === 0
          ? 'No code has these words. Try a shorter word or another kind.'
          : found.length > maxCodes
            ? `${found.length} codes match; the first ${maxCodes} are listed. Use more words or a kind.`
            : 'Name the codes you use in the answer.',
        preliminaryNote([kept]),
      ]
        .filter(Boolean)
        .join(' '),
    };
  };

  const budget = async (args: Input) => {
    if (!args.year) throw new Refusal('budget needs a year');
    const given = (args.filters ?? {}) as Partial<Record<AccountsFilter, string[]>>;
    if (given.agency || given.agency_ministry)
      throw new Refusal(
        'budget compares by chapter, post or budget_ministry only: the appropriations have no agency. Spent counts every agency that booked on the chapter or post.',
      );
    const other = (['artskonto', 'kontogruppe'] as const).find((f) => given[f]);
    if (other) throw new Refusal(`budget takes no ${other} filter: appropriations are per post`);
    if (!given.chapter && !given.post && !given.budget_ministry)
      throw new Refusal('budget needs a chapter, a post or a budget_ministry');
    const year = args.year;
    const [stored] = await storedYears(year * 100 + 1, year * 100 + 12, true);
    if (!(await deps.store.appropriationsRead()))
      throw new Refusal('no data: the appropriations are not stored yet');
    const rows = await deps.store.appropriations({
      year,
      ...(given.chapter ? { chapter: given.chapter.map(Number) } : {}),
      ...(given.post ? { post: given.post.map(Number) } : {}),
      ...(given.budget_ministry ? { budgetMinistry: given.budget_ministry } : {}),
    });
    if (rows.length === 0)
      throw new Refusal(
        `no appropriation in ${year} for these filters: check the codes with codes`,
      );
    const posts = new Map<number, AppropriationRow[]>();
    for (const r of rows) posts.set(r.post, [...(posts.get(r.post) ?? []), r]);
    const spent = await deps.store.sum({
      from: year * 100 + 1,
      to: year * 100 + 12,
      filters: { post: [...posts.keys()].map((p) => String(p).padStart(6, '0')) },
      groupBy: 'post',
      limit: posts.size,
    });
    const spentBy = new Map((spent.groups ?? []).map((g) => [Number(g.key), g]));
    const name = nameOf(await deps.store.codes([year], ['chapter', 'post']));
    const codesUsed = await usedCodes([year], given);
    const parts = [...posts].map(([post, decisions]) => {
      const postCode = String(post).padStart(6, '0');
      const chapterCode = postCode.slice(0, 4);
      const sumOf = (pick: (r: AppropriationRow) => bigint, keep = (_: AppropriationRow) => true) =>
        decisions.filter(keep).reduce((t, r) => t + pick(r), 0n);
      const isSaldert = (r: AppropriationRow) => /saldert budsjett/i.test(r.decision);
      const isCarry = (r: AppropriationRow) => /^overf/i.test(r.decision);
      const total = sumOf((r) => r.milli);
      const income = Math.floor(post / 100) >= 3000;
      const booked = spentBy.get(post);
      const accounts = booked ? (income ? -booked.incomeMilli : booked.expensesMilli) : 0n;
      return {
        weight: total < 0n ? -total : total,
        post: {
          post: postCode,
          name: name('post', postCode) ?? null,
          chapter: chapterCode,
          chapter_name: name('chapter', chapterCode) ?? null,
          kind: income ? 'income' : 'expense',
          saldert: kroner(sumOf((r) => r.milli, isSaldert)),
          changes: decisions
            .filter((r) => !isSaldert(r) && !isCarry(r) && r.milli !== 0n)
            .map((r) => ({ decision: r.decision, amount: kroner(r.milli) })),
          carried_in: kroner(sumOf((r) => r.carryInMilli)),
          total: kroner(total),
          [income ? 'taken_in' : 'spent']: kroner(accounts),
          total_minus_accounts: kroner(total - accounts),
          carried_out_by_dfo: kroner(sumOf((r) => r.carryOutMilli)),
        },
      };
    });
    parts.sort((a, b) => (b.weight > a.weight ? 1 : b.weight < a.weight ? -1 : 0));
    const notes = [
      'Spent counts every agency that booked on the post, not one agency.',
      'Income posts (chapters from 3000) give taken_in, shown as a positive amount.',
      parts.length > maxGroups
        ? `${parts.length} posts match; the ${maxGroups} largest are listed.`
        : undefined,
      preliminaryNote(stored ? [stored] : []),
    ].filter(Boolean);
    return {
      period: { from: `${year}-01`, to: `${year}-12` },
      cite: cite(year * 100 + 1, year * 100 + 12),
      filters: given,
      codes_used: codesUsed,
      preliminary: !stored?.final,
      posts: parts.slice(0, maxGroups).map((p) => p.post),
      caveat: budgetCaveat,
      note: notes.join(' '),
    };
  };

  return {
    name: 'state-accounts',
    version: '1',
    description:
      "The Norwegian state's accounts from DFØ's Statsregnskapet, every month since 2014, and Stortinget's appropriations. A row is one month, one agency, one chapter and post, one account type (artskonto, in a kontogruppe) and an amount: there are no projects, contracts or suppliers, so a question about one system or project can be answered only when a chapter or post is named for it; otherwise say the accounts are not broken down that way. First turn words into codes with codes (such as consultants into artskonto codes), and agency names into org numbers with state-organisation's find. Then sum adds the amounts for fixed filters, split by one field with group_by; budget gives a year's appropriation on a chapter or post, every part of it, against what was spent. Never add up numbers yourself: ask the tool. Name the codes you used. Say when a year is preliminary. An answer that uses this tool ends with its cite line and its credit line, in the answer's language.",
    input,
    run: async (args): Promise<ToolResult> => {
      try {
        const result =
          args.action === 'sum'
            ? await sum(args)
            : args.action === 'codes'
              ? await codes(args)
              : await budget(args);
        const { figure, ...rest } = 'figure' in result ? result : { ...result, figure: undefined };
        const answer = { source: `${accountsSource} (DFØ)`, ...rest, credit: accountsCredit };
        return {
          ...(figure ? { figures: [figure] } : {}),
          parts: [
            {
              mime: 'application/json',
              body: { kind: 'json', json: answer },
              meta: { untrusted: true },
            },
          ],
          sources: [accountsLookup(args, result)],
        };
      } catch (error) {
        if (error instanceof Refusal) return errorResult(`state-accounts: ${error.message}`);
        throw error;
      }
    },
  };
};

type Language = 'nb' | 'en';

const fieldNames: Record<string, { nb: string; en: string }> = {
  agency: { nb: 'Virksomhet', en: 'Agency' },
  agency_ministry: { nb: 'Departement (virksomhetens)', en: "Ministry (the agency's)" },
  budget_ministry: { nb: 'Departement (budsjettets)', en: "Ministry (the budget's)" },
  chapter: { nb: 'Kapittel', en: 'Chapter' },
  post: { nb: 'Post', en: 'Post' },
  artskonto: { nb: 'Artskonto', en: 'Account type' },
  kontogruppe: { nb: 'Kontogruppe', en: 'Account group' },
  year: { nb: 'År', en: 'Year' },
  month: { nb: 'Måned', en: 'Month' },
};

const fieldName = (field: string, l: Language) => fieldNames[field]?.[l] ?? field;

const words = {
  expenses: { nb: 'Utgifter', en: 'Expenses' },
  income: { nb: 'Inntekter', en: 'Income' },
  name: { nb: 'Navn', en: 'Name' },
  code: { nb: 'Kode', en: 'Code' },
  kind: { nb: 'Type', en: 'Kind' },
  preliminary: { nb: 'Foreløpige tall.', en: 'Preliminary figures.' },
  sum: { nb: 'sum', en: 'sum' },
  codes: { nb: 'koder', en: 'codes' },
  budget: { nb: 'budsjett', en: 'budget' },
  noGroups: { nb: 'Ingen rader.', en: 'No rows.' },
  saldert: { nb: 'Saldert', en: 'Final budget' },
  changes: { nb: 'Endringer', en: 'Changes' },
  carriedIn: { nb: 'Overført inn', en: 'Carried in' },
  total: { nb: 'Bevilgning i alt', en: 'Appropriation in total' },
  accounts: { nb: 'Regnskap', en: 'Accounts' },
  left: { nb: 'Bevilgning minus regnskap', en: 'Appropriation minus accounts' },
} as const;

interface CodeUsed {
  filter: string;
  code: string;
  name: string | null;
}

const codeLines = (codes: CodeUsed[], l: Language) => {
  const byFilter = new Map<string, string[]>();
  for (const c of codes)
    byFilter.set(c.filter, [
      ...(byFilter.get(c.filter) ?? []),
      c.name ? `${c.code} ${c.name}` : c.code,
    ]);
  return [...byFilter].map(
    ([filter, list]) => `- ${fieldName(filter, l)}: ${plainMarkdown(list.join(', '))}`,
  );
};

const kr = (value: unknown, l: Language) => (typeof value === 'string' ? amount(value)[l] : '');

/** What a call looked up, «sum for 596 Velferdstiltak per måned», so two sources in one answer differ. */
const lookedUp = (args: Input, result: Record<string, unknown>, l: Language) => {
  if (args.action === 'codes') return `${words.codes[l]} for ${quoted(args.words ?? '')[l]}`;
  const used = [
    ...new Set(
      ((result.codes_used ?? []) as CodeUsed[]).map((c) =>
        !c.name
          ? c.code
          : c.filter.startsWith('agency') || c.filter.endsWith('ministry')
            ? c.name
            : `${c.code} ${c.name}`,
      ),
    ),
  ];
  const by = args.action === 'sum' && args.group_by;
  return [
    words[args.action][l],
    ...(used.length ? [`for ${used.join(', ')}`] : []),
    ...(by ? [`per ${fieldName(by, l).toLowerCase()}`] : []),
  ].join(' ');
};

/** The call's source in «Kilder»: what was summed or looked up, the figures, cite and credit. */
const accountsLookup = (args: Input, raw: object): Source => {
  const result = raw as Record<string, unknown> & { cite: { nb: string; en: string } };
  const action = args.action;
  const dated = (cite: string) => cite.replace(/^(Kilde|Source): /, '').replace(/\.$/, '');
  const preliminary = result.preliminary === true;
  const text = both((l) => {
    const lines: string[] = [];
    if (action === 'sum') {
      lines.push(`${words.expenses[l]}: ${kr(result.expenses, l)}`);
      lines.push(`${words.income[l]}: ${kr(result.income, l)}`);
      const codes = codeLines((result.codes_used ?? []) as CodeUsed[], l);
      if (codes.length) lines.push('', ...codes);
      const groups = result.groups as
        { key: string; name?: string | null; expenses: string; income: string }[] | undefined;
      if (groups) {
        const named = groups.some((g) => 'name' in g);
        lines.push(
          '',
          groups.length
            ? table(
                [
                  fieldName(String(result.group_by), l),
                  ...(named ? [words.name[l]] : []),
                  words.expenses[l],
                  words.income[l],
                ],
                groups.map((g) => [
                  result.group_by === 'month' && /^\d{6}$/.test(g.key)
                    ? monthText(Number(g.key))
                    : g.key,
                  ...(named ? [g.name ?? ''] : []),
                  kr(g.expenses, l),
                  kr(g.income, l),
                ]),
              )
            : words.noGroups[l],
        );
      }
    } else if (action === 'codes') {
      const codes = (result.codes ?? []) as { kind: string; code: string; name: string }[];
      const count = typeof result.matches === 'number' ? result.matches : codes.length;
      const found = l === 'nb' ? `${count} treff` : `${count} ${count === 1 ? 'match' : 'matches'}`;
      // The tool lists at most maxCodes codes: the line says so when more matched.
      const shown =
        count > codes.length
          ? l === 'nb'
            ? `, de første ${codes.length} vises`
            : `, the first ${codes.length} shown`
          : '';
      lines.push(`${quoted(args.words ?? '', true)[l]}: ${found}${shown}`);
      if (codes.length)
        lines.push(
          '',
          table(
            [words.kind[l], words.code[l], words.name[l]],
            codes.map((c) => [fieldName(c.kind, l), c.code, c.name]),
          ),
        );
    } else {
      const codes = codeLines((result.codes_used ?? []) as CodeUsed[], l);
      if (codes.length) lines.push(...codes, '');
      const posts = (result.posts ?? []) as Record<string, unknown>[];
      lines.push(
        table(
          [
            'Post',
            words.name[l],
            words.saldert[l],
            words.changes[l],
            words.carriedIn[l],
            words.total[l],
            words.accounts[l],
            words.left[l],
          ],
          posts.map((p) => {
            const changes = (p.changes ?? []) as { amount: string }[];
            const changed = changes.reduce((t, c) => t + Math.round(Number(c.amount) * 100), 0);
            return [
              String(p.post),
              String(p.name ?? ''),
              kr(p.saldert, l),
              kr((changed / 100).toFixed(2), l),
              kr(p.carried_in, l),
              kr(p.total, l),
              kr(p.spent ?? p.taken_in, l),
              kr(p.total_minus_accounts, l),
            ];
          }),
        ),
      );
      const caveat = result.caveat as { nb: string; en: string } | undefined;
      if (caveat) lines.push('', caveat[l]);
    }
    if (preliminary) lines.push('', words.preliminary[l]);
    return lines.join('\n');
  });
  return {
    id: lookupId('state-accounts', args),
    url: accountsCredit.source,
    lookup: {
      source: `${accountsSource} (DFØ)`,
      title: both((l) => `${dated(result.cite[l])}: ${lookedUp(args, result, l)}`),
      text,
      cite: result.cite,
      credit: {
        text: { nb: accountsCredit.nb, en: accountsCredit.en },
        licence: accountsCredit.licence,
        url: accountsCredit.source,
      },
    },
  };
};
