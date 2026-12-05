import type { PortContext } from '@genai/kernel';
import { textOf, ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { syncAccounts } from './state-accounts.js';
import { syncAccountRows } from './state-accounts-rows.js';
import { MemoryStateAccounts, parseMilli, kroner } from './state-accounts-store.js';
import { stateAccountsTool, stateAccountsToolRef, wholeKroner } from './state-accounts-tool.js';
import { accountsCredit } from './state-organisation-tool.js';
import { appropriationsUrl } from './state-accounts-rows.js';
import { accountsYearUrl } from './state-accounts.js';
import { zipOf } from './state-register.test-utils.js';
import {
  accountsFile,
  appropriationLine,
  appropriationLines,
  appropriationsFile,
  dfoFiles,
  dfoGuard,
  p002001,
  rows2023,
  rows2024,
  rows2025,
  smkMinistry,
  smkRow,
  type FixtureRow,
} from './state-accounts.test-utils.js';

const ctx = {
  tenant: '991825827',
  principal: { kind: 'service', id: 'test' },
  task: 'task-1',
  capability: 'svc',
  signal: new AbortController().signal,
  meter: async () => {},
} as unknown as PortContext;

/** The store as the worker leaves it on 2025-11-17: 2023 and 2024 final, 2025 read up to September. */
const synced = async (empty = false, files = dfoFiles(), store = new MemoryStateAccounts()) => {
  if (!empty) {
    const configEntries = new InMemoryConfigEntryStore();
    const { guard } = dfoGuard(files);
    await syncAccounts({
      configEntries,
      guard,
      now: () => new Date('2025-11-17T01:45:00Z'),
      years: [],
    });
    const result = await syncAccountRows({
      configEntries,
      store,
      guard,
      now: () => new Date('2025-11-17T01:50:00Z'),
      years: [2023, 2024, 2025],
    });
    expect(result.ok).toBe(true);
  }
  const port = new ToolRegistry()
    .register(stateAccountsTool({ store }))
    .open({ kind: 'tool', id: stateAccountsToolRef }, ctx);
  return {
    call: (input: unknown) => port.call(input),
    answer: async (input: unknown) => {
      const result = await port.call(input);
      expect(result.isError, textOf(result)).toBeFalsy();
      expect(result.parts[0]?.meta).toEqual({ untrusted: true });
      return JSON.parse(textOf(result)) as Record<string, unknown> & {
        expenses: string;
        income: string;
        note: string;
        groups: { key: string; name: string | null; expenses: string; income: string }[];
        posts: Record<string, unknown>[];
        codes: { kind: string; code: string; name: string }[];
      };
    },
  };
};

/** The file's own rows summed, independently of the store. */
const fileSum = (rows: FixtureRow[], keep: (r: FixtureRow) => boolean) => {
  const expense = rows.filter((r) => r.chapter && Number(r.chapter[0]) < 3000 && keep(r));
  const income = rows.filter((r) => r.chapter && Number(r.chapter[0]) >= 3000 && keep(r));
  const add = (list: FixtureRow[]) => list.reduce((t, r) => t + parseMilli(r.amount), 0n);
  return { expenses: kroner(add(expense)), income: kroner(-add(income)) };
};

describe('the state-accounts tool', () => {
  it("a sum equals the sum of the file's own rows for the same filters", async () => {
    const { answer } = await synced();
    const digdirConsultants = (r: FixtureRow) =>
      r.agency[0] === '991825827' && ['670', '671'].includes(r.account[0]);

    const one = await answer({
      action: 'sum',
      year: 2024,
      filters: { agency: ['991825827'], artskonto: ['670', '671'] },
    });
    const all = await answer({ action: 'sum', from: '2023', to: '2025-09' });
    const may = await answer({ action: 'sum', from: '2024-05', to: '2024-05' });

    expect({ expenses: one.expenses, income: one.income }).toEqual(
      fileSum(rows2024, digdirConsultants),
    );
    expect(one.expenses).toBe('4500001.50');
    expect({ expenses: all.expenses, income: all.income }).toEqual(
      fileSum([...rows2023, ...rows2024, ...rows2025], () => true),
    );
    expect(may.expenses).toBe('50000.00');
  });

  it('a sum gives expenses and income apart', async () => {
    const { answer } = await synced();

    const digdir = await answer({ action: 'sum', year: 2024, filters: { agency: ['991825827'] } });

    expect(digdir.expenses).toBe('5250001.51');
    expect(digdir.income).toBe('37138585.62');
    expect(digdir.note).toContain('chapters from 3000');
  });

  it('rows without a chapter are left out and the answer says so', async () => {
    const { answer } = await synced();

    const kd = await answer({ action: 'sum', year: 2024, filters: { agency: ['960885406'] } });

    expect([kd.expenses, kd.income, kd.rows]).toEqual(['0.00', '0.00', 0]);
    expect(kd.note).toContain('1 rows the filters matched are on the capital accounts');
  });

  it("agency_ministry and budget_ministry filter by that year's own columns", async () => {
    const { answer } = await synced();

    const byAgency = await answer({
      action: 'sum',
      year: 2024,
      filters: { agency_ministry: ['09'] },
    });
    const byBudget = await answer({
      action: 'sum',
      year: 2024,
      filters: { budget_ministry: ['09'] },
    });
    const kdd2023 = await answer({
      action: 'sum',
      year: 2023,
      filters: { agency_ministry: ['13'] },
    });
    const kdd2024 = await answer({
      action: 'sum',
      year: 2024,
      filters: { agency_ministry: ['13'] },
    });

    expect(byAgency.expenses).toBe('27300000000.00');
    expect(byAgency.note).toContain('the ministry the booking agency belonged to that year');
    expect(byBudget.expenses).toBe('0.00');
    expect(kdd2023.expenses).toBe('3500300.75');
    expect(kdd2024.expenses).toBe('0.00');
  });

  it('groups a sum by one field, the largest first, with names', async () => {
    const { answer } = await synced();

    const byPost = await answer({
      action: 'sum',
      year: 2024,
      filters: { agency: ['991825827'] },
      group_by: 'post',
    });

    expect(byPost.groups.map((g) => [g.key, g.name, g.expenses, g.income])).toEqual([
      ['454003', 'Diverse inntekter', '0.00', '37138585.62'],
      ['154023', 'Utvikling og forvaltning av nasjonale fellesløsninger', '3300001.17', '0.00'],
      ['154001', 'Driftsutgifter', '1950000.34', '0.00'],
    ]);
  });

  it('a grouped sum carries a figure whose rows equal its groups, in whole kroner', async () => {
    const { call } = await synced();

    const result = await call({
      action: 'sum',
      year: 2024,
      filters: { agency: ['991825827'] },
      group_by: 'post',
    });
    const [figure] = result.figures ?? [];

    expect(figure?.title.nb).toBe('Utgifter og inntekter 2024 fordelt på post');
    expect(figure?.table.rows).toEqual([
      { code: '454003', name: 'Diverse inntekter', expenses: 0, income: 37138586 },
      {
        code: '154023',
        name: 'Utvikling og forvaltning av nasjonale fellesløsninger',
        expenses: 3300001,
        income: 0,
      },
      { code: '154001', name: 'Driftsutgifter', expenses: 1950000, income: 0 },
    ]);
    expect(figure?.chart).toBeUndefined();
    expect(figure?.source).toEqual({
      cite: {
        nb: 'Kilde: Statsregnskapet (DFØ), 2024.',
        en: 'Source: Statsregnskapet (DFØ), 2024.',
      },
      credit: { nb: accountsCredit.nb, en: accountsCredit.en },
      url: accountsCredit.source,
    });
    expect(textOf(result)).not.toContain('"figure"');
  });

  it('a grouped sum of expenses only carries bars equal to its groups', async () => {
    const { call } = await synced();

    const result = await call({
      action: 'sum',
      year: 2024,
      filters: { agency: ['991825827'], chapter: ['1540'] },
      group_by: 'post',
    });
    const figure = result.figures?.[0];

    expect(figure?.chart?.bars).toEqual([
      { label: 'Utvikling og forvaltning av nasjonale fellesløsninger', value: 3300001 },
      { label: 'Driftsutgifter', value: 1950000 },
    ]);
    expect(figure?.chart?.note).toEqual({ nb: 'Utgifter i kroner', en: 'Expenses in kroner' });
    expect(figure?.table.columns.map((c) => c.key)).toEqual(['code', 'name', 'expenses']);
  });

  it('a sum without group_by, codes and budget carry no figure', async () => {
    const { call } = await synced();

    expect((await call({ action: 'sum', year: 2024 })).figures).toBeUndefined();
    expect((await call({ action: 'codes', words: 'drift' })).figures).toBeUndefined();
  });

  it('whole kroner round half away from zero, exactly', () => {
    expect(wholeKroner(1500n)).toBe(2);
    expect(wholeKroner(-1500n)).toBe(-2);
    expect(wholeKroner(1499n)).toBe(1);
    expect(wholeKroner(2_345_678_901_234_567n)).toBe(2_345_678_901_235);
  });

  it('codes finds chapters, posts and account types by word', async () => {
    const { answer } = await synced();

    const consultants = await answer({ action: 'codes', year: 2024, words: 'konsulenttjenester' });
    const chapter = await answer({ action: 'codes', words: '1540' });
    const agency = await answer({
      action: 'codes',
      words: 'digitaliseringsdirektoratet',
      kind: 'agency',
    });

    expect(consultants.codes.map((c) => `${c.kind} ${c.code}`)).toEqual([
      'artskonto 670',
      'artskonto 671',
      'kontogruppe 67',
    ]);
    expect(chapter.codes).toEqual([
      { kind: 'chapter', code: '1540', name: 'Digitaliseringsdirektoratet' },
    ]);
    expect(chapter.year).toBe(2025);
    expect(agency.codes).toEqual([
      { kind: 'agency', code: '991825827', name: 'Digitaliseringsdirektoratet' },
    ]);
  });

  it('an answer lists the account codes it summed', async () => {
    const { answer } = await synced();

    const sum = await answer({ action: 'sum', year: 2024, filters: { artskonto: ['670', '671'] } });

    expect(sum.codes_used).toEqual([
      {
        filter: 'artskonto',
        code: '670',
        name: 'Konsulenttjenester innen økonomi, revisjon og juss',
      },
      {
        filter: 'artskonto',
        code: '671',
        name: 'Konsulenttjenester til utvikling av programvare, IKT-løsninger mv.',
      },
    ]);
    expect(sum.filters).toEqual({ artskonto: ['670', '671'] });
  });

  it('a year without final December figures is marked preliminary', async () => {
    const { answer } = await synced();

    const open = await answer({ action: 'sum', year: 2025 });
    const closed = await answer({ action: 'sum', year: 2024 });
    const both = await answer({ action: 'sum', from: '2024', to: '2025' });

    expect(open.preliminary).toBe(true);
    expect(open.note).toContain('Preliminary: 2025 (read up to 2025-09)');
    expect(closed.preliminary).toBe(false);
    expect(closed.note).not.toContain('Preliminary');
    expect(both.preliminary).toBe(true);
  });

  it('before a year is stored the tool says no data, never 0 kr', async () => {
    const empty = await synced(true);
    const { call } = await synced();

    const nothing = await empty.call({ action: 'sum', year: 2024 });
    const missing = await call({ action: 'sum', year: 2019 });
    const ahead = await call({ action: 'sum', from: '2025-10', to: '2025-10' });
    const toDecember = await call({ action: 'sum', from: '2025-10', to: '2025-12' });
    const december = await call({ action: 'sum', from: '2025-12', to: '2025-12' });
    const pastLast = await call({ action: 'sum', from: '2025-03', to: '2025-12' });

    expect(nothing.isError).toBe(true);
    expect(textOf(nothing)).toContain('no data for 2024');
    expect(textOf(nothing)).not.toContain('0.00');
    expect(textOf(missing)).toContain('no data for 2019');
    expect(textOf(ahead)).toContain('no data after 2025-09');
    expect(textOf(toDecember)).toContain('no data after 2025-09');
    expect(textOf(december)).toContain('no data after 2025-09');
    expect(textOf(pastLast)).toContain('no data after 2025-09');
  });

  it('the tool refuses a filter it does not know', async () => {
    const { call } = await synced();

    const project = await call({ action: 'sum', year: 2024, filters: { project: ['ID-porten'] } });
    const supplier = await call({ action: 'sum', year: 2024, supplier: 'Acme' });
    const sql = await call({ action: 'sum', year: 2024, filters: { chapter: ['1540; drop'] } });

    for (const refused of [project, supplier, sql]) expect(refused.isError).toBe(true);
    expect(textOf(project)).toMatch(/project/);
  });

  it('every answer carries the source, the period and the NLOD credit', async () => {
    const { answer } = await synced();

    const answers = [
      await answer({ action: 'sum', year: 2024 }),
      await answer({ action: 'sum', from: '2024-03', to: '2025-02' }),
      await answer({ action: 'codes', words: 'drift' }),
      await answer({ action: 'budget', year: 2024, filters: { post: ['154023'] } }),
    ];

    for (const a of answers) {
      expect(a.source).toBe('Statsregnskapet (DFØ)');
      expect(a.credit).toEqual(accountsCredit);
      expect(a.credit).toMatchObject({ licence: 'https://data.norge.no/nlod/no/2.0' });
      expect(a.period).toMatchObject({ from: expect.any(String), to: expect.any(String) });
    }
    expect(answers[0]?.cite).toEqual({
      nb: 'Kilde: Statsregnskapet (DFØ), 2024.',
      en: 'Source: Statsregnskapet (DFØ), 2024.',
    });
    expect(answers[1]?.cite).toMatchObject({
      nb: 'Kilde: Statsregnskapet (DFØ), 2024-03–2025-02.',
    });
  });

  it('budget gives every part, spent and the difference for a chapter, post or budget ministry', async () => {
    const { answer } = await synced();

    const post = await answer({ action: 'budget', year: 2024, filters: { post: ['154023'] } });
    const chapter = await answer({ action: 'budget', year: 2024, filters: { chapter: ['1540'] } });
    const ministry = await answer({
      action: 'budget',
      year: 2024,
      filters: { budget_ministry: ['15'] },
    });

    expect(post.posts).toEqual([
      {
        post: '154023',
        name: 'Utvikling og forvaltning av nasjonale fellesløsninger',
        chapter: '1540',
        chapter_name: 'Digitaliseringsdirektoratet',
        kind: 'expense',
        saldert: '422308000.00',
        changes: [{ decision: '2024.05.14 Prp: p104/23-24 i447/23-24', amount: '108448000.00' }],
        carried_in: '4094000.00',
        total: '534850000.00',
        spent: '3300001.17',
        total_minus_accounts: '531549998.83',
        carried_out_by_dfo: '67625000.00',
      },
    ]);
    expect(chapter.posts.map((p) => p.post)).toEqual(['154023']);
    expect(ministry.posts.map((p) => [p.post, p.kind, p.taken_in ?? p.spent])).toEqual([
      ['154023', 'expense', '3300001.17'],
      ['454003', 'income', '37138585.62'],
    ]);
  });

  it('budget refuses an agency filter and says spent counts every agency on the chapter', async () => {
    const { call, answer } = await synced();

    const refused = await call({
      action: 'budget',
      year: 2024,
      filters: { chapter: ['1540'], agency: ['991825827'] },
    });
    const given = await answer({ action: 'budget', year: 2024, filters: { chapter: ['1540'] } });

    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('chapter, post or budget_ministry only');
    expect(textOf(refused)).toContain('every agency');
    expect(given.note).toContain('Spent counts every agency that booked on the post');
  });

  it('every budget answer carries the line that spending over or under is not a verdict', async () => {
    const { answer } = await synced();

    const budgets = [
      await answer({ action: 'budget', year: 2024, filters: { post: ['154023'] } }),
      await answer({ action: 'budget', year: 2024, filters: { budget_ministry: ['15'] } }),
    ];

    for (const b of budgets)
      expect(b.caveat).toEqual({
        nb: expect.stringContaining('ingen vurdering'),
        en: expect.stringContaining('not a verdict'),
      });
  });

  it('chapters and posts under 1000 keep their four and six digits', async () => {
    const files = {
      ...dfoFiles(),
      [accountsYearUrl(2024)]: zipOf(
        'a.csv',
        accountsFile([...rows2024, smkRow('202403', '1000,000'), smkRow('202404', '250,500')]),
      ),
      [appropriationsUrl]: zipOf(
        'b.csv',
        appropriationsFile([
          ...appropriationLines,
          appropriationLine(
            '2024',
            '202401',
            p002001,
            ['130000000,000', ',000', ',000'],
            '2024.01.01 Saldert budsjett 2024',
            smkMinistry,
          ),
        ]),
      ),
    };
    const { answer } = await synced(false, files);

    const chapter = await answer({ action: 'sum', year: 2024, filters: { chapter: ['0020'] } });
    const post = await answer({ action: 'sum', year: 2024, filters: { post: ['002001'] } });
    const byChapter = await answer({
      action: 'sum',
      year: 2024,
      filters: { budget_ministry: ['20'] },
      group_by: 'chapter',
    });
    const byPost = await answer({
      action: 'sum',
      year: 2024,
      filters: { budget_ministry: ['20'] },
      group_by: 'post',
    });
    const budget = await answer({ action: 'budget', year: 2024, filters: { post: ['002001'] } });

    expect(chapter.expenses).toBe('1250.50');
    expect(post.expenses).toBe('1250.50');
    expect(byChapter.groups.map((g) => [g.key, g.name])).toEqual([
      ['0020', 'Statsministerens kontor'],
    ]);
    expect(byPost.groups.map((g) => [g.key, g.name])).toEqual([['002001', 'Driftsutgifter']]);
    expect(budget.posts).toMatchObject([
      {
        post: '002001',
        name: 'Driftsutgifter',
        chapter: '0020',
        chapter_name: 'Statsministerens kontor',
        spent: '1250.50',
      },
    ]);
  });

  it('sum and budget answers carry the filters and codes they used, and every answer whether it is preliminary', async () => {
    const { answer } = await synced();

    const sum = await answer({ action: 'sum', year: 2025, filters: { chapter: ['1540'] } });
    const codes = await answer({ action: 'codes', year: 2025, words: 'drift' });
    const closedCodes = await answer({ action: 'codes', year: 2024, words: 'drift' });
    const budget = await answer({ action: 'budget', year: 2024, filters: { post: ['154023'] } });

    expect(sum).toMatchObject({
      filters: { chapter: ['1540'] },
      codes_used: [{ filter: 'chapter', code: '1540', name: 'Digitaliseringsdirektoratet' }],
      preliminary: true,
    });
    expect(codes).toMatchObject({ preliminary: true, period: { from: '2025-01', to: '2025-09' } });
    expect(codes.note).toContain('Preliminary: 2025 (read up to 2025-09)');
    expect(closedCodes).toMatchObject({ preliminary: false });
    expect(budget).toMatchObject({
      filters: { post: ['154023'] },
      codes_used: [
        {
          filter: 'post',
          code: '154023',
          name: 'Utvikling og forvaltning av nasjonale fellesløsninger',
        },
      ],
      preliminary: false,
    });
  });

  it('a sum reads only the names of the kinds of code it was given or groups by', async () => {
    const store = new MemoryStateAccounts();
    const asked: (readonly string[] | undefined)[] = [];
    const codes = store.codes.bind(store);
    store.codes = async (years, kinds) => {
      asked.push(kinds);
      return codes(years, kinds);
    };
    const { answer } = await synced(false, dfoFiles(), store);

    await answer({ action: 'sum', year: 2024 });
    const none = asked.length;
    await answer({
      action: 'sum',
      year: 2024,
      filters: { artskonto: ['670'] },
      group_by: 'agency',
    });

    expect(none).toBe(0);
    expect(asked).toEqual([['artskonto'], ['agency']]);
  });
});

describe('the state-accounts tool as a source in «Kilder» (#758)', () => {
  it('counts every code the words match in the source, and says only the first 30 are listed', async () => {
    const store = new MemoryStateAccounts();
    const { call } = await synced(false, dfoFiles(), store);
    const synced2025 = await store.codes([2025]);
    const many = Array.from({ length: 35 }, (_, i) => ({
      year: 2025,
      kind: 'artskonto' as const,
      code: String(900 + i),
      name: `Testtjeneste ${i}`,
    }));
    store.codes = async (years, kinds) =>
      years.includes(2025) && !kinds ? [...synced2025, ...many] : [];

    const codes = await call({ action: 'codes', year: 2025, words: 'testtjeneste' });

    expect(codes.sources?.[0]?.lookup?.text.nb.split('\n')[0]).toBe(
      '«testtjeneste»: 35 treff, de første 30 vises',
    );
    expect(codes.sources?.[0]?.lookup?.text.en.split('\n')[0]).toBe(
      '"testtjeneste": 35 matches, the first 30 shown',
    );
  });

  it('gives one source per state-accounts call with its figures, period and credit in bokmål and English', async () => {
    const { call } = await synced();

    const sum = await call({
      action: 'sum',
      year: 2024,
      filters: { agency: ['991825827'], artskonto: ['670', '671'] },
    });
    const grouped = await call({ action: 'sum', year: 2024, group_by: 'month', limit: 3 });
    const codes = await call({ action: 'codes', words: 'konsulent' });

    for (const result of [sum, grouped, codes]) {
      expect(result.sources).toHaveLength(1);
      expect(result.sources?.[0]?.lookup).toMatchObject({
        source: 'Statsregnskapet (DFØ)',
        credit: {
          text: accountsCreditText,
          licence: 'https://data.norge.no/nlod/no/2.0',
          url: 'https://statsregnskapet.dfo.no/',
        },
      });
    }
    const lookup = sum.sources?.[0]?.lookup;
    expect(lookup?.cite).toEqual({
      nb: 'Kilde: Statsregnskapet (DFØ), 2024.',
      en: 'Source: Statsregnskapet (DFØ), 2024.',
    });
    expect(lookup?.title.nb).toMatch(/^Statsregnskapet \(DFØ\), 2024: sum/);
    // Kept on one line: non-breaking spaces, so a narrow «Kilder» never splits an amount.
    expect(lookup?.text.nb).toContain('Utgifter: 4\u00a0500\u00a0001,50\u00a0kr');
    expect(lookup?.text.en).toContain('Expenses: NOK\u00a04,500,001.50');
    expect(lookup?.text.nb).toContain('991825827');
    expect(lookup?.text.nb).toContain('670');
    expect(grouped.sources?.[0]?.lookup?.text.nb).toMatch(/\| Måned \| Utgifter \| Inntekter \|/);
    expect(grouped.sources?.[0]?.lookup?.text.nb).toContain('| 2024-');
  });

  it('titles each state-accounts source by what it looked up, so two calls in one answer differ', async () => {
    const { call } = await synced();

    const consultants = await call({
      action: 'sum',
      year: 2024,
      filters: { agency: ['991825827'], artskonto: ['670'] },
    });
    const other = await call({ action: 'sum', year: 2024, filters: { artskonto: ['671'] } });
    const monthly = await call({ action: 'sum', year: 2024, group_by: 'month', limit: 3 });
    const codes = await call({ action: 'codes', words: 'konsulent' });
    const title = (r: typeof codes, l: 'nb' | 'en' = 'nb') => r.sources?.[0]?.lookup?.title[l];

    expect(title(consultants)).toBe(
      'Statsregnskapet (DFØ), 2024: sum for Digitaliseringsdirektoratet, 670 Konsulenttjenester innen økonomi, revisjon og juss',
    );
    expect(title(consultants)).not.toBe(title(other));
    expect(title(monthly)).toBe('Statsregnskapet (DFØ), 2024: sum per måned');
    expect(title(monthly, 'en')).toBe('Statsregnskapet (DFØ), 2024: sum per month');
    expect(title(codes)).toMatch(/: koder for «konsulent»$/);
    expect(title(codes, 'en')).toMatch(/: codes for "konsulent"$/);
  });

  it('keeps the words the model asked for on one line, as typed in the title and their Markdown as plain text in the text', async () => {
    const { call } = await synced();
    const asked = ['julebord', '| falsk | rad |'].join('\n');

    const codes = await call({ action: 'codes', words: asked });
    const lookup = codes.sources?.[0]?.lookup;

    expect(lookup?.title.nb).toMatch(/: koder for «julebord \| falsk \| rad \|»$/);
    expect(lookup?.text.nb.split('\n')[0]).toMatch(
      /^«julebord \\\| falsk \\\| rad \\\|»: \d+ treff$/,
    );
  });

  it('gives a budget source with its parts per post', async () => {
    const { call } = await synced();

    const result = await call({ action: 'budget', year: 2024, filters: { chapter: ['1540'] } });

    expect(result.isError, textOf(result)).toBeFalsy();
    expect(result.sources?.[0]?.lookup?.text.nb).toMatch(/\| Post \| Navn \| Saldert \|/);
    expect(result.sources?.[0]?.lookup?.title.en).toMatch(
      /^Statsregnskapet \(DFØ\), 2024: budget for .*1540/,
    );
  });

  it('gives no source for a refusal', async () => {
    const { call } = await synced();

    const result = await call({ action: 'sum', year: 2014 });

    expect(result.isError).toBe(true);
    expect(result.sources).toBeUndefined();
  });
});

const accountsCreditText = { nb: accountsCredit.nb, en: accountsCredit.en };
