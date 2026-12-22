import { describe, expect, it } from 'vitest';
import type { OwnedRecord } from '@genai/port-knowledge';
import {
  cellarDocumentId,
  cellarMaxTextBytes,
  cellarListing,
  cellarNarrowing,
  cellarReaderVersion,
  cellarSourceSpec,
  type CellarFetch,
  type CellarRecord,
  type CellarSourceSpec,
  withoutInlineImages,
} from './cellar.js';
import { hostPacer } from './host-pacer.js';
import { ConversionPending } from './converter.js';
import { keptPageConverter } from './kept-page.test-utils.js';
import { metadataHash, planRun, type ListedDocument } from './document-records.js';
import { knowledgeListingOf, pipelineSpec, sourceOf } from './pipeline-sources.js';
import {
  memoryListingProgress,
  type ListingCount,
  type ListingProgress,
} from './listing-progress.js';

const today = '2026-12-05';
const signal = new AbortController().signal;

/** One work as the fake CELLAR holds it. */
interface FakeWork {
  celex: string;
  slice: string;
  title: string;
  date: string;
  eli?: string;
  eif?: string[];
  subjects?: string[];
  directory?: string[];
  authors?: string[];
  consolidations?: { celex: string; english?: boolean }[];
  amendments?: { by: string; eif?: string[] }[];
}

const eurovoc = (id: string) => `http://eurovoc.europa.eu/${id}`;
const directoryCode = (id: string) =>
  `http://publications.europa.eu/resource/authority/dir-eu-legal-act/${id}`;
const body = (id: string) =>
  `http://publications.europa.eu/resource/authority/corporate-body/${id}`;

const concepts: Record<string, { label: string; broader?: string[] }> = {
  '3030': { label: 'artificial intelligence', broader: ['4486'] },
  '4486': { label: 'information processing' },
  '5181': { label: 'data protection', broader: ['5595'] },
  '5595': { label: 'personal data' },
  '1190': { label: 'beef' },
};
const directory: Record<string, { label: string; broader?: string[] }> = {
  '131030': { label: 'Research and technological development', broader: ['1310'] },
  '1310': { label: 'Industrial policy: general', broader: ['13'] },
  '13': { label: 'Industrial policy and internal market' },
};
const bodies: Record<string, string> = { EP: 'European Parliament', CONSIL: 'Council' };

const aiAct: FakeWork = {
  celex: '32024R1689',
  slice: 'REG',
  title: 'Regulation (EU) 2024/1689 laying down harmonised rules on artificial intelligence',
  date: '2024-06-13',
  eli: 'http://data.europa.eu/eli/reg/2024/1689/oj',
  eif: ['2024-08-01', '2025-02-02'],
  subjects: ['3030'],
  directory: ['131030'],
  authors: ['EP', 'CONSIL'],
};
const beefDecision: FakeWork = {
  celex: '32019D0001',
  slice: 'DEC',
  title: 'Decision on beef labelling',
  date: '2019-01-03',
  eif: ['2019-01-04'],
  subjects: ['1190'],
};

type Rows = Record<string, string>[];

/** What the fake answers each query of the listing with, by its `# cellar:` line. */
const answer = (works: FakeWork[], what: string, slice: string): Rows => {
  if (what === 'vocabulary') {
    const table = slice === 'eurovoc' ? concepts : slice === 'directory' ? directory : undefined;
    const uri = slice === 'eurovoc' ? eurovoc : directoryCode;
    if (!table) throw new Error(`the fake has no vocabulary ${slice}`);
    return Object.entries(table).flatMap(([id, c]) =>
      (c.broader ?? ['']).map((b) => ({ s: uri(id), l: c.label, ...(b ? { b: uri(b) } : {}) })),
    );
  }
  const own = works.filter((w) => w.slice === slice);
  switch (what) {
    case 'count':
      return [{ n: String(own.length) }];
    case 'works':
      return own.flatMap((w) =>
        (w.eif ?? ['']).map((eif) => ({
          celex: w.celex,
          title: w.title,
          date: w.date,
          ...(w.eli ? { eli: w.eli } : {}),
          ...(eif ? { eif } : {}),
          eov: '9999-12-31',
        })),
      );
    case 'subjects':
      return own.flatMap((w) => (w.subjects ?? []).map((s) => ({ celex: w.celex, s: eurovoc(s) })));
    case 'directory':
      return own.flatMap((w) =>
        (w.directory ?? []).map((d) => ({ celex: w.celex, d: directoryCode(d) })),
      );
    case 'authors':
      return own.flatMap((w) =>
        (w.authors ?? []).map((a) => ({ celex: w.celex, a: body(a), al: bodies[a] ?? '' })),
      );
    case 'consolidations':
      return own.flatMap((w) =>
        (w.consolidations ?? []).map((c) => ({
          celex: w.celex,
          cons: c.celex,
          engx: c.english === false ? '0' : '1',
        })),
      );
    case 'amendments':
      return own.flatMap((w) =>
        (w.amendments ?? []).flatMap((a) =>
          (a.eif ?? ['']).map((byeif) => ({
            celex: w.celex,
            by: a.by,
            ...(byeif ? { byeif } : {}),
          })),
        ),
      );
    default:
      throw new Error(`the fake has no answer for ${what}`);
  }
};

interface FakeCellar {
  works: FakeWork[];
  texts?: Record<string, { status?: number; body?: string; chunks?: string[]; location?: string }>;
  /** A status for a query, by its `what:slice` and offset, with CELLAR's text; the next attempt asks again. */
  fail?: (query: string, offset: number) => number | { status: number; text: string } | undefined;
  /** As Virtuoso: a query sorted in the same SELECT as its LIMIT may sort at most this many rows. */
  sortCap?: number;
  /** Rows a page starts early by, as a page whose order differs from the one before it. */
  shift?: (query: string, offset: number) => number;
  /** Rows a page leaves out, as a page that comes back short. */
  short?: (query: string, offset: number) => number;
  /** Added to a slice's COUNT answer. */
  countOff?: Record<string, number>;
  /** A count's answer by its name (`count:REG`, `works:REG:rows`) and how often it was asked before. */
  counts?: (name: string, asked: number) => number | undefined;
  /** An error a request throws instead of an answer, by its URL and how often it was sent before. */
  throws?: (url: string, sentBefore: number) => Error | undefined;
  /** The Retry-After a failed query answers with. */
  retryAfter?: string;
  /** A query's whole answer as SPARQL terms, by its `what:slice`, in place of the works' rows. */
  terms?: Record<string, Record<string, SparqlTerm>[]>;
}

interface SparqlTerm {
  type?: string;
  value: string;
  datatype?: string;
  'xml:lang'?: string;
}

/** Virtuoso's answer to a sorted query over its cap, as CELLAR gave it on 5 Dec 2026. */
const sr353 = (rows: number) =>
  `Virtuoso 22023 Error SR353: Sorted TOP clause specifies more then ${rows} rows to sort. Only 10000 are allowed. Either decrease the offset and/or row count or use a scrollable cursor\n\nSPARQL query:\n# cellar:subjects:REG ...`;

const fakeCellar = (fake: FakeCellar) => {
  const sent: { url: string; at: number; query?: string }[] = [];
  let clock = 0;
  const fetch: CellarFetch = async (url, init) => {
    const query = init.body ? (new URLSearchParams(init.body).get('query') ?? '') : undefined;
    const sentBefore = sent.filter((s) => s.url === url && s.query === query).length;
    sent.push({ url, at: clock, ...(query ? { query } : {}) });
    const thrown = fake.throws?.(url, sentBefore);
    if (thrown) throw thrown;
    const plain = (status: number, text: string) =>
      ({
        status,
        headers: {
          get: (name: string) =>
            status !== 200 && name === 'retry-after' ? (fake.retryAfter ?? null) : null,
        },
        text: async () => text,
        body: null,
      }) as const;
    const json = (status: number, value: unknown) => plain(status, JSON.stringify(value));
    if (query !== undefined) {
      const [, what = '', slice = '', rowCount] = /^# cellar:(\w+):(\w+)(:rows)?/.exec(query) ?? [];
      const name = `${what}:${slice}`;
      const limit = Number(/LIMIT (\d+)/.exec(query)?.[1] ?? Infinity);
      const offset = Number(/OFFSET (\d+)/.exec(query)?.[1] ?? 0);
      const failed = fake.fail?.(name, offset);
      if (typeof failed === 'number') return json(failed, {});
      if (failed) return plain(failed.status, failed.text);
      // Virtuoso sorts a query's top rows when its ORDER BY sits beside its LIMIT, and refuses a top over its cap.
      if (
        fake.sortCap !== undefined &&
        /ORDER BY[^{}]*LIMIT/.test(query) &&
        offset + limit > fake.sortCap
      )
        return plain(500, sr353(offset + limit));
      const asked = (sentBefore: number) => fake.counts?.(`${name}${rowCount ?? ''}`, sentBefore);
      let rows = answer(fake.works, what, slice);
      if (what === 'count')
        rows = [
          {
            n: String(asked(sentBefore) ?? Number(rows[0]?.n) + (fake.countOff?.[slice] ?? 0)),
          },
        ];
      const terms = fake.terms?.[name];
      const found: readonly object[] = terms ?? rows;
      // A query's row count, which no short page changes.
      if (rowCount)
        return json(200, {
          results: {
            bindings: [{ n: { value: String(asked(sentBefore) ?? found.length) } }],
          },
        });
      const from = Math.max(0, offset - (fake.shift?.(name, offset) ?? 0));
      const page = found.slice(from, from + limit);
      const sentRows = page.slice(0, page.length - (fake.short?.(name, offset) ?? 0));
      // Only the page's rows are wrapped: wrapping every row for each page took most of a large listing's test.
      const kept = terms
        ? sentRows
        : sentRows.map((r) =>
            Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { value: v as unknown }])),
          );
      return json(200, { results: { bindings: kept } });
    }
    // CELLAR answers 404 to a CELEX whose brackets or slashes are not percent-encoded.
    const segment = url.slice(url.lastIndexOf('/') + 1);
    const text = /[()]/.test(segment) ? undefined : fake.texts?.[decodeURIComponent(segment)];
    if (!text)
      return { status: 404, headers: { get: () => null }, text: async () => '', body: null };
    const chunks = (text.chunks ?? [text.body ?? '']).map((c) => new TextEncoder().encode(c));
    return {
      status: text.status ?? 200,
      headers: { get: (name: string) => (name === 'location' ? (text.location ?? null) : null) },
      text: async () => chunks.map((c) => new TextDecoder().decode(c)).join(''),
      body: (async function* () {
        yield* chunks;
      })(),
    };
  };
  const pacer = hostPacer({
    readRobots: async () => undefined,
    now: () => clock,
    sleep: async (ms) => {
      // A real sleep lets the request that took the last turn go out first.
      await new Promise((resolve) => setImmediate(resolve));
      clock += ms;
    },
  });
  const access = {
    fetch,
    pacer,
    sleep: async (ms: number) => {
      clock += ms;
    },
    today: () => today,
    pageSize: 2,
  };
  return { access, sent };
};

const spec = (source: Partial<CellarSourceSpec> = {}) =>
  cellarSourceSpec.parse({ kind: 'cellar', ...source });

const listAll = async (fake: FakeCellar, source: Partial<CellarSourceSpec> = {}) => {
  const { access, sent } = fakeCellar(fake);
  const listing = cellarListing(spec(source), { access, signal });
  const listed: ListedDocument[] = [];
  for await (const doc of listing.documents()) listed.push(doc);
  return { listed, complete: listing.complete(), listing, sent, access };
};

const listOrFail = async (fake: FakeCellar) => {
  const { access, sent } = fakeCellar(fake);
  const listing = cellarListing(spec(), { access, signal });
  const listed: ListedDocument[] = [];
  try {
    for await (const doc of listing.documents()) listed.push(doc);
  } catch (error) {
    return { listed, complete: listing.complete(), error: error as Error, sent };
  }
  return { listed, complete: listing.complete(), error: undefined, sent };
};

const owned = (doc: ListedDocument, missing = 0): OwnedRecord => ({
  number: doc.id,
  id: doc.id,
  metadataHash: metadataHash(doc.metadata),
  files: doc.files,
  state: 'stored',
  missing,
  change: 1,
  applied: 1,
});

const recordOf = (listed: ListedDocument[], celex: string, part = 'whole') => {
  const found = listed.find((d) => d.record.celex === celex && d.record.part === part);
  if (!found) throw new Error(`no ${part} of ${celex}`);
  return found;
};

const ojAct = (articles: Record<string, string>, recitals: string[] = ['The purpose.']) =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><body>
${recitals.map((r, i) => `<div id="rct_${i + 1}"><p class="oj-normal">(${i + 1})</p><p class="oj-normal">${r}</p></div>`).join('\n')}
${Object.entries(articles)
  .map(
    ([n, text]) =>
      `<div id="art_${n}"><p class="oj-ti-art">Article ${n}</p><p class="oj-normal">${text}</p></div>`,
  )
  .join('\n')}
</body></html>`;

describe('the cellar listing', () => {
  it("a listing that ends early or whose count differs from CELLAR's count changes and deletes nothing", async () => {
    // Two regulations with one row each fill a page of two: a page two short is a gap over the cap.
    const gdpr: FakeWork = { celex: '32016R0679', slice: 'REG', title: 'GDPR', date: '2016-04-27' };
    const works = [{ ...aiAct, eif: ['2024-08-01'] }, gdpr, beefDecision];
    const complete = await listAll({ works });
    expect(complete.complete).toBe(true);
    const before = complete.listed.map((d) => owned(d));

    const short = await listOrFail({ works, short: (q) => (q === 'works:REG' ? 2 : 0) });
    const counted = await listOrFail({ works, countOff: { DEC: 2 } });

    for (const run of [short, counted]) {
      expect(run.error?.name).toBe('CellarListingIncomplete');
      expect(run.complete).toBe(false);
      expect(run.listed).toEqual([]);
      // Nothing listed and not complete: the run's plan writes nothing and deletes nothing.
      const plan = planRun(run.listed, before, { complete: run.complete, deletes: 'listed' });
      expect(plan.writes.filter((w) => w.kind !== 'seen')).toEqual([]);
      expect(plan.counts).toMatchObject({ new: 0, changed: 0, deleted: 0 });
    }
  });

  it('a SPARQL 502 or timeout is retried with backoff, and a listing still short after the retries is incomplete', async () => {
    let failures = 2;
    const retried = await listAll({
      works: [aiAct],
      fail: (q) => (q === 'works:REG' && failures-- > 0 ? 502 : undefined),
    });
    const tries = retried.sent.filter(
      (s) => s.query?.startsWith('# cellar:works:REG\n') && !s.query.includes('OFFSET 2'),
    );
    expect(retried.complete).toBe(true);
    expect(tries).toHaveLength(3);
    // 5 s, then 10 s, on top of one second between requests.
    expect((tries[1]?.at ?? 0) - (tries[0]?.at ?? 0)).toBeGreaterThanOrEqual(5000);
    expect((tries[2]?.at ?? 0) - (tries[1]?.at ?? 0)).toBeGreaterThanOrEqual(10000);

    // A query that times out is asked again, as a 502 is.
    const timedOut = await listAll({
      works: [aiAct],
      throws: (_, before) =>
        before === 0 ? new DOMException('The operation timed out.', 'TimeoutError') : undefined,
    });
    expect(timedOut.complete).toBe(true);
    expect(timedOut.listed.map((d) => d.record.celex)).toEqual([aiAct.celex]);

    const down = await listOrFail({
      works: [aiAct],
      fail: (q) => (q === 'subjects:REG' ? 502 : undefined),
    });
    expect(down.error?.name).toBe('CellarUnavailable');
    expect(down.complete).toBe(false);
    expect(down.listed).toEqual([]);
  });

  it('a short amendments or subjects page makes the listing incomplete', async () => {
    // Two rows of each, so a page two short is a gap over the cap (issue 1630).
    const amended: FakeWork = {
      ...aiAct,
      subjects: ['3030', '5181'],
      consolidations: [{ celex: '02024R1689-20250802' }, { celex: '02024R1689-20250901' }],
      amendments: [
        { by: '32025R0001', eif: ['2025-08-02'] },
        { by: '32025R0002', eif: ['2025-09-01'] },
      ],
    };
    for (const query of [
      'amendments:REG',
      'subjects:REG',
      'consolidations:REG',
      'vocabulary:eurovoc',
    ]) {
      const run = await listOrFail({ works: [amended], short: (q) => (q === query ? 2 : 0) });
      expect(run.error?.name, query).toBe('CellarListingIncomplete');
      expect(run.complete, query).toBe(false);
      expect(run.listed, query).toEqual([]);
    }
  });

  it('pages a listing query past 10,000 rows against a CELLAR that refuses a sorted window over 10,000 with SR353', async () => {
    const subjects = Array.from({ length: 12_001 }, (_, i) => String(i + 1));
    const { access, sent } = fakeCellar({ works: [{ ...aiAct, subjects }], sortCap: 10_000 });
    const listing = cellarListing(spec(), { access: { ...access, pageSize: 5000 }, signal });
    const listed: ListedDocument[] = [];
    for await (const doc of listing.documents()) listed.push(doc);
    expect(listing.complete()).toBe(true);
    expect(
      sent.some(
        (s) => s.query?.startsWith('# cellar:subjects:REG\n') && s.query.includes('OFFSET 10000'),
      ),
    ).toBe(true);
    expect(recordOf(listed, aiAct.celex).record.fields).toMatchObject({
      eurovoc: expect.arrayContaining(['1', '12001']),
    });
  });

  it('sorts each page inside a subquery and takes LIMIT and OFFSET outside it', async () => {
    const { sent } = await listAll({ works: [aiAct] });
    const pages = sent.filter((s) => s.query?.startsWith('# cellar:subjects:REG\n'));
    expect(pages.length).toBeGreaterThan(0);
    for (const page of pages)
      expect(page.query).toMatch(
        /SELECT \?celex \?s WHERE \{\s*\{\s*SELECT DISTINCT \?celex \?s WHERE \{[\s\S]*\}\s*ORDER BY \?celex \?s\s*\}\s*\}\s*LIMIT 2 OFFSET \d+$/,
      );
  });

  it('fails the listing as incomplete when a page repeats a row', async () => {
    // Page two starts a row early: one row comes twice, one never, and the count still matches.
    const run = await listOrFail({
      works: [{ ...aiAct, subjects: ['3030', '4486', '5181', '5595'] }],
      shift: (q, offset) => (q === 'subjects:REG' && offset === 2 ? 1 : 0),
    });
    expect(run.error?.name).toBe('CellarListingIncomplete');
    expect(run.error?.message).toContain('cellar:subjects:REG');
    expect(run.complete).toBe(false);
    expect(run.listed).toEqual([]);
  });

  it("keeps two rows that differ only in a value's type, datatype or language as two rows, as CELLAR's DISTINCT does", async () => {
    const xsd = 'http://www.w3.org/2001/XMLSchema#';
    const pairs: [SparqlTerm, SparqlTerm][] = [
      [
        { type: 'literal', value: 'T', 'xml:lang': 'en' },
        { type: 'literal', value: 'T', 'xml:lang': 'fr' },
      ],
      [
        { type: 'literal', value: '1', datatype: `${xsd}integer` },
        { type: 'literal', value: '1', datatype: `${xsd}string` },
      ],
      [
        { type: 'uri', value: 'http://example.org/t' },
        { type: 'literal', value: 'http://example.org/t' },
      ],
    ];
    for (const pair of pairs) {
      const run = await listOrFail({
        works: [aiAct],
        terms: {
          'works:REG': pair.map((title) => ({
            celex: { type: 'literal', value: aiAct.celex },
            title,
          })),
        },
      });
      expect(run.error, JSON.stringify(pair)).toBeUndefined();
      expect(run.complete).toBe(true);
    }
  });

  it("fails an SR353 answer at once without retrying, naming the query part and quoting CELLAR's message", async () => {
    const run = await listOrFail({
      works: [aiAct],
      fail: (q, offset) =>
        q === 'subjects:REG' && offset === 0 ? { status: 500, text: sr353(15000) } : undefined,
    });
    expect(run.error?.name).toBe('CellarQueryRefused');
    expect(run.error?.message).toContain('cellar:subjects:REG');
    expect(run.error?.message).toContain('offset 0');
    expect(run.error?.message).toContain('Virtuoso 22023 Error SR353: Sorted TOP clause');
    // CELLAR's echo of the query is left out of the message.
    expect(run.error?.message).not.toContain('SPARQL query');
    expect(run.sent.filter((s) => s.query?.startsWith('# cellar:subjects:REG\n'))).toHaveLength(1);
    expect(run.complete).toBe(false);
    expect(run.listed).toEqual([]);
  });

  it('ends a refusal at its HTTP status when CELLAR gives no message', async () => {
    const run = await listOrFail({
      works: [aiAct],
      fail: (q) => (q === 'works:REG' ? { status: 400, text: '' } : undefined),
    });
    expect(run.error?.message).toMatch(/ at offset 0, HTTP 400$/);
  });

  it("fails a 400 answer at once with CELLAR's message", async () => {
    const run = await listOrFail({
      works: [aiAct],
      fail: (q) =>
        q === 'works:REG'
          ? {
              status: 400,
              text: 'Virtuoso 37000 Error SP030: SPARQL compiler, line 4: syntax error',
            }
          : undefined,
    });
    expect(run.error?.name).toBe('CellarQueryRefused');
    expect(run.error?.message).toContain('cellar:works:REG');
    expect(run.error?.message).toContain('SP030: SPARQL compiler');
    expect(run.sent.filter((s) => s.query?.startsWith('# cellar:works:REG\n'))).toHaveLength(1);
  });

  it('still retries a 500 without a query error class, a 502, 503 and 504, a 429, a 408, a timeout and a lost connection', async () => {
    const outages: (number | { status: number; text: string })[] = [
      { status: 500, text: 'Virtuoso S1T00 Error SR171: Transaction timed out' },
      { status: 500, text: 'Internal Server Error' },
      502,
      503,
      504,
      429,
      408,
    ];
    for (const outage of outages) {
      let failures = 1;
      const run = await listAll({
        works: [aiAct],
        fail: (q) => (q === 'subjects:REG' && failures-- > 0 ? outage : undefined),
      });
      expect(run.complete, JSON.stringify(outage)).toBe(true);
      expect(
        run.sent.filter((s) => s.query?.startsWith('# cellar:subjects:REG\n')).length,
      ).toBeGreaterThan(1);
    }
    for (const thrown of [
      new DOMException('The operation timed out.', 'TimeoutError'),
      new TypeError('fetch failed'),
    ]) {
      const run = await listAll({
        works: [aiAct],
        throws: (_, before) => (before === 0 ? thrown : undefined),
      });
      expect(run.complete, thrown.message).toBe(true);
    }
  });

  it('an amending act is in force whatever order CELLAR gives its dates in', async () => {
    const withDates = (eif: string[]): FakeWork => ({
      ...aiAct,
      consolidations: [{ celex: '02024R1689-20250802' }],
      amendments: [{ by: '32025R0001', eif }],
    });
    for (const dates of [
      ['', '2099-01-01'],
      ['2025-08-02', '2099-01-01'],
    ]) {
      const forward = await listAll({ works: [withDates(dates)] });
      const backward = await listAll({ works: [withDates([...dates].reverse())] });
      // Amended either way: the articles come from the consolidated version, never the act as adopted.
      expect(
        forward.listed.map((d) => d.record.part),
        dates.join(),
      ).toEqual(['articles', 'recitals']);
      expect(backward.listed.map((d) => d.metadata)).toEqual(forward.listed.map((d) => d.metadata));
    }
  });

  it('an act that leaves the listing is deleted after two complete runs', async () => {
    const first = await listAll({ works: [aiAct, beefDecision] });
    const beef = recordOf(first.listed, beefDecision.celex);
    let records = first.listed.map((d) => owned(d));

    const second = await listAll({ works: [aiAct] });
    const once = planRun(second.listed, records, { complete: second.complete, deletes: 'listed' });
    expect(once.writes).toContainEqual({ kind: 'missing', id: beef.id });
    expect(once.counts.deleted).toBe(0);
    records = records.map((r) => (r.id === beef.id ? { ...r, missing: 1 } : r));

    const third = await listAll({ works: [aiAct] });
    const twice = planRun(third.listed, records, { complete: third.complete, deletes: 'listed' });
    expect(twice.writes).toContainEqual(expect.objectContaining({ kind: 'delete', id: beef.id }));
  });

  it('a new consolidated version replaces its act in place and an unchanged act keeps its vectors', async () => {
    const amended: FakeWork = {
      ...aiAct,
      consolidations: [{ celex: '02024R1689-20250802' }],
      amendments: [{ by: '32025R0001', eif: ['2025-08-02'] }],
    };
    const first = await listAll({ works: [amended, beefDecision] });
    const records = first.listed.map((d) => owned(d));

    const newer = {
      ...amended,
      consolidations: [...(amended.consolidations ?? []), { celex: '02024R1689-20261101' }],
    };
    const second = await listAll({ works: [newer, beefDecision] });
    const plan = planRun(second.listed, records, { complete: second.complete, deletes: 'listed' });

    const articles = recordOf(second.listed, aiAct.celex, 'articles');
    // The same id as before: the act is replaced in place, not added beside its old version.
    expect(articles.id).toBe(recordOf(first.listed, aiAct.celex, 'articles').id);
    expect(plan.writes).toContainEqual(
      expect.objectContaining({ kind: 'changed', listed: articles }),
    );
    expect(plan.counts).toEqual({ new: 0, changed: 1, deleted: 0, unchanged: 2 });
    // The decision and the recitals are only seen: their index jobs are not sent, so they keep their vectors.
    expect(plan.process).toEqual([articles.id]);
    expect((articles.record as unknown as CellarRecord).fields.consolidated_to).toBe('2026-11-01');
  });

  it("an act whose new consolidation is late keeps its last version, dated in every chunk's context line", async () => {
    const late: FakeWork = {
      ...aiAct,
      consolidations: [{ celex: '02024R1689-20250802' }],
      amendments: [
        { by: '32025R0001', eif: ['2025-08-02'] },
        { by: '32026R0999', eif: ['2026-11-20'] },
      ],
    };
    const { listed, access } = await listAll({
      works: [late],
      texts: { '02024R1689-20250802': { body: ojAct({ '26': 'Deployers shall act.' }) } },
    });
    const articles = recordOf(listed, aiAct.celex, 'articles');
    const record = articles.record as unknown as CellarRecord;

    expect(record.consolidated).toEqual({ celex: '02024R1689-20250802', date: '2025-08-02' });
    expect(record.lateBy).toEqual(['32026R0999']);
    // The title is the first step of every chunk's context line (chunk-places): each chunk says its date.
    expect(record.title).toMatch(/^32024R1689 .*, consolidated to 2025-08-02$/);
    expect(record.refused).toBeUndefined();

    const doc = await cellarListing(spec(), { access, signal }).load(articles.record);
    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('Deployers shall act.');
    expect(doc.texts[0]).toContain('32026R0999, which CELLAR has not consolidated yet');
    expect(doc.stored([]).title).toBe(record.title);
  });

  it('an amended act whose consolidated text is missing is skipped with its reason and the run goes on', async () => {
    const unconsolidated: FakeWork = {
      ...aiAct,
      consolidations: [{ celex: '02024R1689-20250802', english: false }],
      amendments: [{ by: '32025R0001', eif: ['2025-08-02'] }],
    };
    const { listed, complete, access } = await listAll({
      works: [unconsolidated, beefDecision],
      texts: {
        [aiAct.celex]: { body: ojAct({ '1': 'Adopted.' }) },
        [beefDecision.celex]: { body: ojAct({ '1': 'Beef shall be labelled.' }) },
      },
    });
    expect(complete).toBe(true);
    const listing = cellarListing(spec(), { access, signal });

    const articles = await listing.load(recordOf(listed, aiAct.celex, 'articles').record);
    expect(articles.skip).toBe('not_consolidated');
    // Never the act as adopted: its replaced articles would read as current.
    expect(articles.texts.join('')).not.toContain('Adopted.');
    // The run goes on: the other documents load as ever.
    const beef = await listing.load(recordOf(listed, beefDecision.celex).record);
    expect(beef.skip).toBeUndefined();
    expect(beef.texts[0]).toContain('Beef shall be labelled.');
    const recitals = await listing.load(recordOf(listed, aiAct.celex, 'recitals').record);
    expect(recitals.texts[0]).toContain('The purpose.');
  });

  it('a document of the EFTA sector E is read like any act', async () => {
    // The EFTA Surveillance Authority's and the EFTA Court's documents have CELEX numbers starting with E.
    const efta: FakeWork = { ...beefDecision, celex: 'E2004G0001', title: 'EFTA decision' };
    const { listed, access } = await listAll({
      works: [efta],
      texts: { [efta.celex]: { body: ojAct({ '1': 'EFTA States shall act.' }) } },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, efta.celex).record,
    );
    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('EFTA States shall act.');
  });

  it('a CELEX with a bracketed suffix is fetched from CELLAR with its brackets percent-encoded', async () => {
    const corrigendum: FakeWork = { ...beefDecision, celex: '32012D0281(01)', title: 'Decision' };
    const { listed, access, sent } = await listAll({
      works: [corrigendum],
      texts: { [corrigendum.celex]: { body: ojAct({ '1': 'The bracketed act applies.' }) } },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, corrigendum.celex).record,
    );
    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('The bracketed act applies.');
    expect(sent.map((s) => s.url)).toContain(
      'https://publications.europa.eu/resource/celex/32012D0281%2801%29',
    );
  });

  it('a CELEX with slashes is accepted and fetched with its slashes percent-encoded', async () => {
    const ksg: FakeWork = { ...beefDecision, celex: '11979H/DEC/KSG', title: 'ECSC decision' };
    const { listed, access, sent } = await listAll({
      works: [ksg],
      texts: { [ksg.celex]: { body: ojAct({ '1': 'Coal and steel shall be traded.' }) } },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, ksg.celex).record,
    );
    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('Coal and steel shall be traded.');
    expect(sent.map((s) => s.url)).toContain(
      'https://publications.europa.eu/resource/celex/11979H%2FDEC%2FKSG',
    );
  });

  it('a document whose CELEX has a slash gets a file name with no slash', async () => {
    const ksg: FakeWork = { ...beefDecision, celex: '11985I/DEC/CEE/EUR', title: 'Decision' };
    const { listed, access } = await listAll({
      works: [ksg],
      texts: { [ksg.celex]: { body: ojAct({ '1': 'It applies.' }) } },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, ksg.celex).record,
    );
    expect(doc.name).toBe('11985I_DEC_CEE_EUR.xhtml');
  });

  it('every cellar record carries the reader version in its listing, never in its fields', async () => {
    const amended: FakeWork = {
      ...aiAct,
      consolidations: [{ celex: '02024R1689-20250802' }],
      amendments: [{ by: '32025R0001', eif: ['2025-08-02'] }],
    };
    const { listed, complete } = await listAll({ works: [amended, beefDecision] });
    expect(listed.length).toBe(3);
    for (const doc of listed) {
      expect(doc.metadata.reader).toBe(cellarReaderVersion);
      expect(doc.record).not.toHaveProperty('reader');
      expect((doc.record as unknown as CellarRecord).fields).not.toHaveProperty('reader');
    }
    // A record a reader before this one stored or skipped is read once more.
    const earlier = listed.map((d) => {
      const metadata = { ...d.metadata };
      delete metadata.reader;
      return { ...owned(d), metadataHash: metadataHash(metadata), state: 'skipped' as const };
    });
    const plan = planRun(listed, earlier, { complete, deletes: 'listed' });
    expect(plan.counts).toEqual({ new: 0, changed: 3, deleted: 0, unchanged: 0 });
  });

  it('a record that is not a cellar document is refused naming the field that is wrong, never its value', async () => {
    const { listed, access } = await listAll({ works: [beefDecision] });
    const record = recordOf(listed, beefDecision.celex).record;
    const load = (changed: Record<string, unknown>) =>
      cellarListing(spec(), { access, signal }).load({ ...record, ...changed });
    await expect(load({ celex: '../32019D0001' })).rejects.toMatchObject({
      name: 'CellarRecordRefused',
      detail: 'its celex is not a CELEX number',
    });
    await expect(load({ part: 'annexes' })).rejects.toMatchObject({
      detail: 'its part is not whole, articles or recitals',
    });
    await expect(load({ title: undefined })).rejects.toMatchObject({ detail: 'it has no title' });
    await expect(load({ url: undefined })).rejects.toMatchObject({ detail: 'it has no url' });
    await expect(load({ fields: undefined })).rejects.toMatchObject({ detail: 'it has no fields' });
    const refused = await load({ celex: '../32019D0001' }).catch((error: unknown) => error);
    expect(JSON.stringify(refused) + String(refused)).not.toContain('../');
  });

  it('an act is filtered by its type and by a broader EuroVoc subject of its tags', async () => {
    const { listed } = await listAll({ works: [aiAct, beefDecision] });
    const filter = (doc: ListedDocument, type: string, subject: string) => {
      const fields = (doc.record as unknown as CellarRecord).fields;
      return fields.document_type === type && [fields.eurovoc ?? []].flat().includes(subject);
    };

    // 4486 "information processing" is above the AI Act's own tag 3030, "artificial intelligence".
    expect(
      listed.filter((d) => filter(d, 'regulation', '4486')).map((d) => d.record.celex),
    ).toEqual([aiAct.celex]);
    expect(listed.filter((d) => filter(d, 'decision', '4486'))).toEqual([]);

    // A pipeline narrowed to a subject lists only the works under it, by a tag or a broader concept.
    const narrowed = await listAll({ works: [aiAct, beefDecision] }, { subjects: ['4486'] });
    expect(narrowed.listed.map((d) => d.record.celex)).toEqual([aiAct.celex]);
    expect(narrowed.complete).toBe(true);
  });

  it('an act carries its identity, dates, subjects, directory codes and author as fields', async () => {
    const { listed, access } = await listAll({
      works: [aiAct],
      texts: { [aiAct.celex]: { body: ojAct({ '26': 'Deployers shall act.' }) } },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, aiAct.celex).record,
    );
    const stored = doc.stored([]);

    expect(stored).toMatchObject({
      celex: '32024R1689',
      eli: 'http://data.europa.eu/eli/reg/2024/1689/oj',
      document_type: 'regulation',
      resource_type: 'REG',
      title: `32024R1689 ${aiAct.title}`,
      date: '2024-06-13',
      in_force_from: '2024-08-01',
      end_of_validity: '9999-12-31',
      eurovoc: ['3030', '4486'],
      eurovoc_labels: ['artificial intelligence', 'information processing'],
      directory_codes: ['131030', '1310', '13'],
      directory_labels: [
        'Research and technological development',
        'Industrial policy: general',
        'Industrial policy and internal market',
      ],
      author: ['Council', 'European Parliament'],
      url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
      type: 'cellar',
    });
    expect(stored.id).toBe(cellarDocumentId(aiAct.celex, 'whole'));
  });

  it('inline images are left out of the stored file, each as a placeholder with its alt text', async () => {
    const image = `data:image/png;base64,${'iVBORw0KGgo'.repeat(2000)}`;
    const act = ojAct({
      '1': `A model certificate <img src="${image}" alt="Model health certificate for bovine animals"/> and <img src="${image}"/>.`,
    });
    const { listed, access } = await listAll({
      works: [beefDecision],
      // Split inside the image data and inside the marker, as a stream may be.
      texts: {
        [beefDecision.celex]: {
          chunks: [act.slice(0, 200), act.slice(200, 211), act.slice(211, 9000), act.slice(9000)],
        },
      },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, beefDecision.celex).record,
    );

    expect(doc.texts[0]).toContain('[Image: Model health certificate for bovine animals]');
    expect(doc.texts[0]).toContain('[Image]');
    expect(doc.texts[0]).not.toContain('iVBORw0KGgo');
  });

  it('an act over 50 MB only because of its images is read', async () => {
    const megabyte = 'A'.repeat(1024 * 1024);
    const act = ojAct({
      '1': 'Annex: model certificate <img alt="Certificate" src="data:image/png;base64,XXXX"/>',
    });
    const at = act.indexOf('XXXX');
    // 60 MB of image data, as 32024R0351's certificates are 226 MB of images around 114,000 characters.
    const chunks = [
      act.slice(0, at),
      ...Array.from({ length: 60 }, () => megabyte),
      act.slice(at + 4),
    ];
    const { listed, access } = await listAll({
      works: [beefDecision],
      texts: { [beefDecision.celex]: { chunks } },
    });
    const listing = cellarListing(spec(), { access, signal });
    const doc = await listing.load(recordOf(listed, beefDecision.celex).record);

    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('Annex: model certificate [Image: Certificate]');

    // Text over the cap is still too large.
    const text = ojAct({ '1': 'B'.repeat(51 * 1024 * 1024) });
    const big = await listAll({
      works: [beefDecision],
      texts: { [beefDecision.celex]: { body: text } },
    });
    const tooLarge = await cellarListing(spec(), { access: big.access, signal }).load(
      recordOf(big.listed, beefDecision.celex).record,
    );
    expect(tooLarge.skip).toBe('too_large');
  });

  it('a text is read over https, even where CELLAR redirects it to http', async () => {
    const at = 'http://publications.europa.eu/resource/cellar/0a1b.0001.03/DOC_1';
    const { listed, access, sent } = await listAll({
      works: [beefDecision],
      texts: {
        [beefDecision.celex]: { status: 303, location: at },
        DOC_1: { body: ojAct({ '1': 'Beef shall be labelled.' }) },
      },
    });
    const doc = await cellarListing(spec(), { access, signal }).load(
      recordOf(listed, beefDecision.celex).record,
    );
    expect(doc.texts[0]).toContain('Beef shall be labelled.');
    expect(sent.map((s) => s.url)).toContain(at.replace('http:', 'https:'));
    expect(sent.map((s) => s.url)).not.toContain(at);
  });

  it('a text CELLAR refuses carries its status code and host, so it is not stored as just Error', async () => {
    const { listed, access } = await listAll({
      works: [beefDecision],
      texts: { [beefDecision.celex]: { status: 403 } },
    });
    await expect(
      cellarListing(spec(), { access, signal }).load(recordOf(listed, beefDecision.celex).record),
    ).rejects.toMatchObject({
      name: 'CellarHttpError',
      code: 'http_403',
      status: 403,
      host: 'publications.europa.eu',
    });
  });

  it('a text CELLAR redirects off its own host fails with a code', async () => {
    const { listed, access } = await listAll({
      works: [beefDecision],
      texts: { [beefDecision.celex]: { status: 303, location: 'https://elsewhere.example/doc' } },
    });
    await expect(
      cellarListing(spec(), { access, signal }).load(recordOf(listed, beefDecision.celex).record),
    ).rejects.toMatchObject({ code: 'redirect_not_read' });
  });

  it('a page that waits on its parts is fetched once', async () => {
    const at = 'https://publications.europa.eu/resource/cellar/0a1b.0001.03/DOC_1';
    const { listed, access, sent } = await listAll({
      works: [beefDecision],
      texts: {
        [beefDecision.celex]: { status: 303, location: at },
        DOC_1: { body: ojAct({ '1': 'Beef shall be labelled.' }) },
      },
    });
    const record = recordOf(listed, beefDecision.celex).record;
    const { converter, derive } = keptPageConverter();
    const listing = cellarListing(spec(), { access, signal, converter });
    const listedRequests = sent.length;

    // The first index job fetches the act (the 303 and the XHTML) and waits on its parts.
    await expect(listing.load(record)).rejects.toThrow(ConversionPending);
    expect(sent.length - listedRequests).toBe(2);
    derive();

    // The second reads the bytes the first kept: no paced request to CELLAR.
    const doc = await listing.load(record);
    expect(sent.length - listedRequests).toBe(2);
    expect(doc.texts[0]).toContain('Beef shall be labelled.');
  });

  it('a redirect to another host is refused', async () => {
    const { listed, access, sent } = await listAll({
      works: [beefDecision],
      texts: {
        [beefDecision.celex]: { status: 302, location: 'https://example.org/DOC_1' },
        DOC_1: { body: ojAct({ '1': 'Elsewhere.' }) },
      },
    });
    await expect(
      cellarListing(spec(), { access, signal }).load(recordOf(listed, beefDecision.celex).record),
    ).rejects.toThrow(/which is not read/);
    expect(sent.some((s) => new URL(s.url).hostname === 'example.org')).toBe(false);
  });

  it('a text CELLAR answers with 300 is read from each of its files in stream order', async () => {
    const com: FakeWork = {
      celex: '52025DC0290',
      slice: 'COM',
      title: 'Digital Decade',
      date: '2025-06-16',
    };
    const item = (doc: string, order: number) =>
      `<li title="item"><a href="http://publications.europa.eu/resource/cellar/0a1b.0001.02/${doc}">${doc}</a><ul><li title="stream_order">${order}</li></ul></li>`;
    const file = (text: string) =>
      `<html xmlns="http://www.w3.org/1999/xhtml"><body><p class="Normal">${text}</p></body></html>`;
    const { listed, access } = await listAll(
      {
        works: [com],
        texts: {
          [com.celex]: { status: 300, body: `<ul>${item('DOC_2', 2)}${item('DOC_1', 1)}</ul>` },
          DOC_1: { body: file('The first file.') },
          DOC_2: { body: file('The annex file.') },
        },
      },
      { commissionSince: '2020-12-01' },
    );
    const doc = await cellarListing(spec({ commissionSince: '2020-12-01' }), {
      access,
      signal,
    }).load(recordOf(listed, com.celex).record);
    const text = doc.texts[0] ?? '';
    expect(text.indexOf('The first file.')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('The annex file.')).toBeGreaterThan(text.indexOf('The first file.'));
  });

  it('a text fetch that times out or loses its connection is retried', async () => {
    for (const error of [
      new DOMException('The operation timed out.', 'TimeoutError'),
      new TypeError('fetch failed'),
    ]) {
      const { listed, access, sent } = await listAll({
        works: [beefDecision],
        texts: { [beefDecision.celex]: { body: ojAct({ '1': 'Beef shall be labelled.' }) } },
        throws: (url, before) =>
          url.endsWith(beefDecision.celex) && before < 2 ? error : undefined,
      });
      const doc = await cellarListing(spec(), { access, signal }).load(
        recordOf(listed, beefDecision.celex).record,
      );
      expect(doc.texts[0], error.name).toContain('Beef shall be labelled.');
      expect(sent.filter((s) => s.url.endsWith(beefDecision.celex))).toHaveLength(3);
    }
  });

  it('the size cap counts a text in one pass, so a text near the cap loads in bounded time', async () => {
    const kilobyte = new TextEncoder().encode('C'.repeat(1024));
    const chunks = Array.from({ length: 12 * 1024 }, () => kilobyte);
    const started = performance.now();
    const text = await withoutInlineImages(chunks, cellarMaxTextBytes);
    expect(text.length).toBe(12 * 1024 * 1024);
    // Measured against the whole kept text on each emit, 12 MB in 1 KB pieces took 17 s.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('CELLAR takes its turn from the shared host pacer, and its retries wait out a hold', async () => {
    let refused = false;
    const { access, sent } = fakeCellar({
      works: [aiAct],
      retryAfter: '120',
      fail: () => {
        if (refused) return undefined;
        refused = true;
        return 429;
      },
    });
    const listing = cellarListing(spec(), { access, signal });
    const listed: ListedDocument[] = [];
    for await (const doc of listing.documents()) listed.push(doc);
    expect(listed.map((d) => d.record.celex)).toContain(aiAct.celex);

    const [first, again] = sent.filter((s) => s.query !== undefined);
    expect(again?.query).toBe(first?.query);
    expect((again?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(120_000);
    // The hold is the host's: a website request to another host is not held by it.
    const website = performance.now();
    await access.pacer.take('https://www.regjeringen.no/x');
    expect(performance.now() - website).toBeLessThan(1000);
  });

  it('the fill sends at most one request a second to CELLAR across the listing and every fetch', async () => {
    const texts = {
      [aiAct.celex]: { body: ojAct({ '1': 'One.' }) },
      [beefDecision.celex]: { body: ojAct({ '1': 'Two.' }) },
    };
    const { access, sent } = fakeCellar({ works: [aiAct, beefDecision], texts });
    // A listing and two index jobs at once, as one worker runs them, share the one pacer.
    const listing = cellarListing(spec(), { access, signal });
    const listed: ListedDocument[] = [];
    const listingRun = (async () => {
      for await (const doc of listing.documents()) listed.push(doc);
    })();
    const known = [aiAct, beefDecision].map((w) => ({
      celex: w.celex,
      part: 'whole',
      act: true,
      title: w.title,
      url: 'https://eur-lex.europa.eu/',
      fields: {},
    }));
    await Promise.all([listingRun, ...known.map((r) => listing.load(r))]);

    expect(sent.length).toBeGreaterThan(10);
    const times = sent.map((s) => s.at).sort((a, b) => a - b);
    for (let i = 1; i < times.length; i++)
      expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(1000);
  });

  it("COM and SWD documents are listed from the pipeline's start date", async () => {
    const com: FakeWork = {
      celex: '52025DC0290',
      slice: 'COM',
      title: 'State of the Digital Decade 2025',
      date: '2025-06-16',
    };
    const swd: FakeWork = {
      celex: '52025SC0290',
      slice: 'SWD',
      title: 'Staff working document',
      date: '2025-06-16',
    };
    const without = await listAll({ works: [aiAct, com, swd] });
    expect(without.listed.map((d) => d.record.celex)).toEqual([aiAct.celex]);
    expect(without.sent.some((s) => s.query?.includes(':COM'))).toBe(false);

    const withCommission = await listAll(
      { works: [aiAct, com, swd] },
      { commissionSince: '2020-12-01' },
    );
    expect(withCommission.listed.map((d) => d.record.celex).sort()).toEqual(
      [aiAct.celex, com.celex, swd.celex].sort(),
    );
    const comQuery =
      withCommission.sent.find((s) => s.query?.startsWith('# cellar:works:COM'))?.query ?? '';
    expect(comQuery).toContain('"2020-12-01"^^xsd:date');
    expect(comQuery).toContain('5[0-9]{4}DC');
    expect(
      (recordOf(withCommission.listed, com.celex).record as unknown as CellarRecord).fields
        .document_type,
    ).toBe('communication');
  });
});

describe('a cellar listing whose counts move (issue 1630)', () => {
  /** A run with its count checks and the waits between asks recorded. */
  const counting = async (fake: FakeCellar, pageSize?: number) => {
    const { access, sent } = fakeCellar(fake);
    const sleeps: number[] = [];
    const progress = memoryListingProgress();
    const listing = cellarListing(spec(), {
      access: {
        ...access,
        ...(pageSize ? { pageSize } : {}),
        sleep: async (ms: number) => {
          sleeps.push(ms);
          await access.sleep(ms);
        },
      },
      signal,
      progress,
    });
    const listed: ListedDocument[] = [];
    let error: Error | undefined;
    try {
      for await (const doc of listing.documents()) listed.push(doc);
    } catch (thrown) {
      error = thrown as Error;
    }
    return {
      listed,
      complete: listing.complete(),
      newOnly: listing.newOnly?.() ?? false,
      error,
      sent,
      sleeps,
      checks: progress.counts,
    };
  };
  const checkOf = (run: { checks: ListingCount[] }, query: string) =>
    run.checks.find((c) => c.query === query);

  it("accepts a listing when one of CELLAR's repeated counts matches its pages", async () => {
    // As on 12 to 14 Dec 2026: the pages give 7,727 rows while CELLAR counts 7,719 and 7,727 in turn.
    const works: FakeWork[] = Array.from({ length: 7727 }, (_, i) => ({
      celex: `32020R${String(i).padStart(4, '0')}`,
      slice: 'REG',
      title: `Regulation ${i}`,
      date: '2020-01-01',
    }));
    const flipping = (asked: number) => (asked % 2 === 0 ? 7719 : 7727);
    const run = await counting(
      {
        works,
        counts: (name, asked) =>
          name === 'works:REG:rows' || name === 'count:REG' ? flipping(asked) : undefined,
      },
      5000,
    );
    expect(run.error).toBeUndefined();
    expect(run.complete).toBe(true);
    expect(new Set(run.listed.map((d) => d.record.celex)).size).toBe(7727);
    expect(checkOf(run, 'cellar:works:REG')).toEqual({
      query: 'cellar:works:REG',
      rows: 7727,
      counts: [7719, 7727],
      outcome: 'matched',
    });
    expect(checkOf(run, 'cellar:count:REG')).toMatchObject({
      counts: [7719, 7727],
      outcome: 'matched',
    });
  });

  it('asks a count again at most three times, waiting 5, 10 and 20 seconds', async () => {
    // aiAct gives two rows; a count of 7 is off by 5, over the cap at every ask.
    const run = await counting({
      works: [aiAct],
      counts: (name) => (name === 'works:REG:rows' ? 7 : undefined),
    });
    expect(run.error?.name).toBe('CellarListingIncomplete');
    expect(run.sleeps).toEqual([5000, 10000, 20000]);
    expect(run.sent.filter((s) => s.query?.startsWith('# cellar:works:REG:rows\n'))).toHaveLength(
      4,
    );
    expect(checkOf(run, 'cellar:works:REG')?.counts).toEqual([7, 7, 7, 7]);
  });

  it('accepts a gap within 5% of the nearest count, rounded up, as written but not complete', async () => {
    // Two rows and a count of 3: a gap of 1, and 5% of 3 rounded up is 1.
    const run = await counting({
      works: [aiAct],
      counts: (name) => (name === 'works:REG:rows' ? 3 : undefined),
    });
    expect(run.error).toBeUndefined();
    expect(run.listed.map((d) => d.record.celex)).toContain(aiAct.celex);
    expect(run.complete).toBe(false);
    expect(checkOf(run, 'cellar:works:REG')).toEqual({
      query: 'cellar:works:REG',
      rows: 2,
      counts: [3, 3, 3, 3],
      outcome: 'in_cap',
    });
    // Measured to the nearest count: 3 is within 1 of the rows, so the far answer of 9 does not fail it.
    const nearest = await counting({
      works: [aiAct],
      counts: (name, asked) => (name === 'works:REG:rows' ? (asked === 0 ? 9 : 3) : undefined),
    });
    expect(nearest.error).toBeUndefined();
    expect(checkOf(nearest, 'cellar:works:REG')?.outcome).toBe('in_cap');
  });

  it('a listing accepted on the gap rule deletes nothing and counts no misses', async () => {
    const first = await listAll({ works: [aiAct, beefDecision] });
    const beef = recordOf(first.listed, beefDecision.celex);
    const records = first.listed.map((d) => owned(d));
    // The decision left CELLAR's listing, but CELLAR still counts one decision: a gap of 1, within the cap.
    for (let night = 0; night < 2; night++) {
      const run = await counting({
        works: [aiAct],
        counts: (name) => (name === 'count:DEC' ? 1 : undefined),
      });
      expect(run.error).toBeUndefined();
      expect(checkOf(run, 'cellar:count:DEC')?.outcome).toBe('in_cap');
      expect(run.complete).toBe(false);
      const plan = planRun(run.listed, records, {
        complete: run.complete,
        deletes: 'listed',
        newOnly: run.newOnly,
      });
      // No miss is counted towards a delete, so the next night starts where this one did.
      expect(plan.writes.filter((w) => 'id' in w && w.id === beef.id)).toEqual([]);
      expect(plan.writes.filter((w) => w.kind === 'missing' || w.kind === 'delete')).toEqual([]);
      expect(plan.counts.deleted).toBe(0);
    }
  });

  it("writes a listing within 5% of CELLAR's count and deletes nothing", async () => {
    // Run 3eb4345c's gap of 7 (3,377 read, 3,384 counted), against a count of 200: within its cap of 10.
    const decision = (i: number): FakeWork => ({
      celex: `32026D${String(i).padStart(4, '0')}`,
      slice: 'DEC_IMPL',
      title: `Implementing decision ${i}`,
      date: '2026-01-01',
    });
    const all = Array.from({ length: 200 }, (_, i) => decision(i));
    const lagging = all.slice(0, 193);
    // Yesterday's acts, and one CELLAR dropped and missed once, which a complete listing would delete.
    const yesterday = (await listAll({ works: [...lagging.slice(0, 192), decision(9999)] })).listed;
    const records = yesterday.map((d) => owned(d, d.record.celex === '32026D9999' ? 1 : 0));
    const run = await counting({
      works: lagging,
      counts: (name) => (name === 'count:DEC_IMPL' ? 200 : undefined),
    });
    expect(run.error).toBeUndefined();
    expect(checkOf(run, 'cellar:count:DEC_IMPL')).toEqual({
      query: 'cellar:count:DEC_IMPL',
      rows: 193,
      counts: [200, 200, 200, 200],
      outcome: 'in_cap',
    });
    expect(run.complete).toBe(false);
    expect(new Set(run.listed.map((d) => d.record.celex)).size).toBe(193);
    const plan = planRun(run.listed, records, {
      complete: run.complete,
      deletes: 'listed',
      newOnly: run.newOnly,
    });
    // The act new since yesterday is stored; the dropped one is neither deleted nor missed.
    expect(plan.counts).toMatchObject({ new: 1, deleted: 0 });
    expect(
      plan.writes
        .filter((w) => w.kind === 'new')
        .map((w) => 'listed' in w && w.listed.record.celex),
    ).toEqual(['32026D0192']);
    expect(plan.writes.filter((w) => w.kind === 'missing' || w.kind === 'delete')).toEqual([]);
  });

  it("accepts a side query's rows within 5% of its count, and the listing is inexact", async () => {
    // aiAct has one subject row; CELLAR counts 2 subject rows: a gap of 1, within 5% of 2 rounded up.
    const run = await counting({
      works: [aiAct],
      counts: (name) => (name === 'subjects:REG:rows' ? 2 : undefined),
    });
    expect(run.error).toBeUndefined();
    expect(checkOf(run, 'cellar:subjects:REG')).toMatchObject({ rows: 1, outcome: 'in_cap' });
    expect(run.complete).toBe(false);
    expect(run.newOnly).toBe(true);
    expect(run.listed.map((d) => d.record.celex)).toContain(aiAct.celex);
  });

  it('an inexact CELLAR listing writes new records only and keeps changed ones as seen', async () => {
    const before = (await listAll({ works: [aiAct] })).listed.map((d) => owned(d));
    // A lagging side list misses the act's subject; a new decision is listed against a count of 2.
    const run = await counting({
      works: [{ ...aiAct, subjects: [] }, beefDecision],
      counts: (name) => (name === 'count:DEC' ? 2 : undefined),
    });
    expect(run.error).toBeUndefined();
    expect(run.newOnly).toBe(true);
    const plan = planRun(run.listed, before, {
      complete: run.complete,
      deletes: 'listed',
      newOnly: run.newOnly,
    });
    const ai = run.listed.filter((d) => d.record.celex === aiAct.celex).map((d) => d.id);
    expect(ai.length).toBeGreaterThan(0);
    // The act with its subject dropped stays as stored, counted as held; the decision is written.
    expect(plan.counts.changed).toBe(0);
    expect(plan.counts.held).toBeGreaterThan(0);
    for (const id of ai) expect(plan.writes).toContainEqual({ kind: 'seen', id });
    expect(
      plan.writes
        .filter((w) => w.kind === 'new')
        .map((w) => 'listed' in w && w.listed.record.celex),
    ).toEqual(expect.arrayContaining([beefDecision.celex]));
    expect(plan.process.some((id) => ai.includes(id))).toBe(false);
  });

  it('a rebuild fill within 5% writes every listed act into its new generation, a held one as stored', async () => {
    // The records are shared across generations: the new one has applied none of them yet.
    const records = (await listAll({ works: [aiAct, beefDecision] })).listed.map((d) => {
      const record = owned(d);
      delete record.applied;
      return record;
    });
    // The act's subject list lags, and the decision is gone against a count of 1: within the cap.
    const run = await counting({
      works: [{ ...aiAct, subjects: [] }],
      counts: (name) => (name === 'count:DEC' ? 1 : undefined),
    });
    expect(run.newOnly).toBe(true);
    const plan = planRun(run.listed, records, {
      complete: run.complete,
      deletes: 'listed',
      newOnly: run.newOnly,
    });
    const ai = run.listed.map((d) => d.id);
    expect(ai.length).toBeGreaterThan(0);
    expect(plan.counts).toMatchObject({ new: 0, changed: 0, deleted: 0, held: ai.length });
    // Each listed act is written into the generation from its stored record, not the lagging listing.
    expect(plan.process).toEqual(ai);
    for (const id of ai) expect(plan.writes).toContainEqual({ kind: 'seen', id });
    // The decision this listing missed is neither written nor missed: a later run that lists it writes it.
    expect(plan.writes.filter((w) => w.kind === 'missing' || w.kind === 'delete')).toEqual([]);
  });

  it('fails a listing whose gap to every count is over 5%', async () => {
    // 94 rows against counts of 100: a gap of 6, over the cap of 5 (5% of 100).
    const works: FakeWork[] = Array.from({ length: 94 }, (_, i) => ({
      celex: `32020R${String(i).padStart(4, '0')}`,
      slice: 'REG',
      title: `Regulation ${i}`,
      date: '2020-01-01',
    }));
    const before = (await listAll({ works })).listed.map((d) => owned(d));
    const run = await counting({
      works,
      counts: (name) => (name === 'works:REG:rows' ? 100 : undefined),
    });
    expect(run.error?.name).toBe('CellarListingIncomplete');
    expect(run.complete).toBe(false);
    expect(run.listed).toEqual([]);
    expect(checkOf(run, 'cellar:works:REG')).toMatchObject({ rows: 94, outcome: 'failed' });
    const plan = planRun(run.listed, before, { complete: run.complete, deletes: 'listed' });
    expect(plan.writes.filter((w) => w.kind !== 'seen')).toEqual([]);
    expect(plan.counts).toMatchObject({ new: 0, changed: 0, deleted: 0 });
  });

  it('passes a gap within the cap of either count tied for nearest', async () => {
    // 106 rows, counts of 100 and 112 in turn: both 6 off, over 100's cap of 5, within 112's of 6.
    const works: FakeWork[] = Array.from({ length: 106 }, (_, i) => ({
      celex: `32020R${String(i).padStart(4, '0')}`,
      slice: 'REG',
      title: `Regulation ${i}`,
      date: '2020-01-01',
    }));
    const run = await counting({
      works,
      counts: (name, asked) =>
        name === 'works:REG:rows' ? (asked % 2 === 0 ? 100 : 112) : undefined,
    });
    expect(run.error).toBeUndefined();
    expect(checkOf(run, 'cellar:works:REG')).toEqual({
      query: 'cellar:works:REG',
      rows: 106,
      counts: [100, 112, 100, 112],
      outcome: 'in_cap',
    });
  });

  it('a gap counts in either direction', async () => {
    // Two rows and a count of 1: more rows than counted, within the cap of 1.
    const more = await counting({
      works: [aiAct],
      counts: (name) => (name === 'works:REG:rows' ? 1 : undefined),
    });
    expect(more.error).toBeUndefined();
    expect(checkOf(more, 'cellar:works:REG')?.outcome).toBe('in_cap');
    // Two rows and a count of 0: the cap of 5% of 0 is 0, so the gap of 2 fails.
    const over = await counting({
      works: [aiAct],
      counts: (name) => (name === 'works:REG:rows' ? 0 : undefined),
    });
    expect(over.error?.name).toBe('CellarListingIncomplete');
    expect(checkOf(over, 'cellar:works:REG')?.outcome).toBe('failed');
  });

  it("the works count of a slice gets the same re-ask and cap as a query's rows", async () => {
    // One regulation: CELLAR counts 3, then 1.
    const matched = await counting({
      works: [aiAct],
      counts: (name, asked) => (name === 'count:REG' ? (asked === 0 ? 3 : 1) : undefined),
    });
    expect(matched.error).toBeUndefined();
    expect(matched.complete).toBe(true);
    expect(checkOf(matched, 'cellar:count:REG')).toEqual({
      query: 'cellar:count:REG',
      rows: 1,
      counts: [3, 1],
      outcome: 'matched',
    });
    const inCap = await counting({
      works: [aiAct],
      counts: (name) => (name === 'count:REG' ? 2 : undefined),
    });
    expect(inCap.error).toBeUndefined();
    expect(inCap.complete).toBe(false);
    expect(checkOf(inCap, 'cellar:count:REG')?.counts).toEqual([2, 2, 2, 2]);
    const failed = await counting({
      works: [aiAct],
      counts: (name) => (name === 'count:REG' ? 3 : undefined),
    });
    expect(failed.error?.name).toBe('CellarListingIncomplete');
    expect(checkOf(failed, 'cellar:count:REG')?.outcome).toBe('failed');
  });

  it('logs each count CELLAR gave next to the rows read, for every checked query', async () => {
    const run = await counting({ works: [aiAct, beefDecision] });
    expect(run.complete).toBe(true);
    const queries = run.checks.map((c) => c.query);
    for (const query of [
      'cellar:vocabulary:eurovoc',
      'cellar:vocabulary:directory',
      'cellar:count:REG',
      'cellar:works:REG',
      'cellar:subjects:REG',
      'cellar:amendments:REG',
      'cellar:count:DEC',
      'cellar:works:DEC',
    ])
      expect(queries).toContain(query);
    for (const check of run.checks) {
      expect(Object.keys(check).sort()).toEqual(['counts', 'outcome', 'query', 'rows']);
      expect(check.query).toMatch(/^cellar:\w+:\w+$/);
      expect(check.outcome).toBe('matched');
      expect(check.counts).toEqual([check.rows]);
    }
  });
});

describe('a resumed cellar listing (issue 1416)', () => {
  // Five subjects at two rows a page: the subjects query of REG is three pages.
  const works = [{ ...aiAct, subjects: ['3030', '4486', '5181', '5595', '1190'] }, beefDecision];
  const subjectsPage = (query: string | undefined, offset: number) =>
    query?.startsWith('# cellar:subjects:REG\n') === true && query.endsWith(` OFFSET ${offset}`);

  /** One attempt of the run, stopped as a deploy stops it once `stopAfter` holds for a query sent. */
  const attempt = async (
    progress: ListingProgress,
    fake: Partial<FakeCellar> = {},
    stopAfter?: (query: string | undefined) => boolean,
  ) => {
    const { access, sent } = fakeCellar({ works, ...fake });
    const controller = new AbortController();
    const fetch: CellarFetch = async (url, init) => {
      const answered = await access.fetch(url, init);
      const query = init.body ? (new URLSearchParams(init.body).get('query') ?? '') : undefined;
      if (stopAfter?.(query)) controller.abort();
      return answered;
    };
    const listing = cellarListing(spec(), {
      access: { ...access, fetch },
      signal: controller.signal,
      progress,
    });
    const listed: ListedDocument[] = [];
    try {
      for await (const doc of listing.documents()) listed.push(doc);
    } catch (error) {
      return { listed, sent, complete: listing.complete(), error: error as Error };
    }
    return { listed, sent, complete: listing.complete(), error: undefined };
  };
  const stoppedMidSubjects = (query: string | undefined) => subjectsPage(query, 2);
  const keptPart = (progress: ReturnType<typeof memoryListingProgress>, name: string) =>
    [...progress.kept.keys()].find((part) => part.startsWith(`${name}:`));

  it('a resumed listing reads again only the last page it kept, to check it', async () => {
    const progress = memoryListingProgress();
    const first = await attempt(progress, {}, stoppedMidSubjects);
    expect(first.error?.name).toBe('AbortError');
    expect(keptPart(progress, 'cellar:subjects:REG')).toBeDefined();
    const kept = [...progress.kept].map(([part, pages]) => ({
      name: part.slice(0, part.lastIndexOf(':')),
      pages: [...pages.keys()],
    }));

    const second = await attempt(progress);
    expect(second.error).toBeUndefined();
    expect(second.complete).toBe(true);
    for (const { name, pages } of kept)
      for (const page of pages.slice(0, -1))
        expect(
          second.sent.some(
            (s) => s.query?.startsWith(`# ${name}\n`) && s.query.endsWith(` OFFSET ${page * 2}`),
          ),
          `${name} page ${page} was read again`,
        ).toBe(false);
    expect(second.sent.some((s) => subjectsPage(s.query, 2))).toBe(true);
    expect(second.sent.some((s) => subjectsPage(s.query, 4))).toBe(true);
    expect(progress.resumes).toContainEqual({
      part: keptPart(progress, 'cellar:subjects:REG'),
      pages: 2,
      offset: 4,
    });
  });

  it('a resumed listing gives the same documents as an uninterrupted one', async () => {
    const uninterrupted = await listAll({ works });
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    const resumed = await attempt(progress);
    expect(resumed.sent.some((s) => subjectsPage(s.query, 0))).toBe(false);
    expect(resumed.complete).toBe(true);
    expect(resumed.listed).toEqual(uninterrupted.listed);
  });

  it('rebuilds the repeated-row check from kept pages, so a page repeated after resuming still fails the listing', async () => {
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    // The page read after resuming starts a row early: it repeats the last row of a kept page.
    const second = await attempt(progress, {
      shift: (q, offset) => (q === 'subjects:REG' && offset === 4 ? 1 : 0),
    });
    expect(second.sent.some((s) => subjectsPage(s.query, 0))).toBe(false);
    expect(second.error?.name).toBe('CellarListingIncomplete');
    expect(second.error?.message).toContain('cellar:subjects:REG');
    expect(second.complete).toBe(false);
    expect(keptPart(progress, 'cellar:subjects:REG')).toBeUndefined();
  });

  it("drops a part's kept pages when the part fails its count check", async () => {
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    const second = await attempt(progress, {
      counts: (name) => (name === 'subjects:REG:rows' ? 7 : undefined),
    });
    expect(second.sent.some((s) => subjectsPage(s.query, 0))).toBe(false);
    expect(second.error?.name).toBe('CellarListingIncomplete');
    expect(keptPart(progress, 'cellar:subjects:REG')).toBeUndefined();
    // Parts that passed their checks keep their pages for the next attempt.
    expect(keptPart(progress, 'cellar:works:REG')).toBeDefined();

    // The works CELLAR counts for the slice differ from those its kept pages list.
    const third = await attempt(progress, { countOff: { REG: 2 } });
    expect(third.error?.name).toBe('CellarListingIncomplete');
    expect(keptPart(progress, 'cellar:works:REG')).toBeUndefined();
  });

  it('starts a part over when its last kept page reads differently now, so a row CELLAR dropped from a kept page loses no other row', async () => {
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    // CELLAR no longer lists subject 5595, which sits on a kept page: every later row moves up one.
    const changed = [{ ...aiAct, subjects: ['3030', '4486', '5181', '1190'] }, beefDecision];
    const uninterrupted = await listAll({ works: changed });
    const second = await attempt(progress, { works: changed });
    expect(second.error).toBeUndefined();
    expect(second.complete).toBe(true);
    expect(second.sent.some((s) => subjectsPage(s.query, 0))).toBe(true);
    expect(second.listed).toEqual(uninterrupted.listed);
  });

  it('starts a part over when the store holds a page in another shape, and replaces every page it kept', async () => {
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    const part = keptPart(progress, 'cellar:subjects:REG') ?? '';
    const fresh = progress.kept.get(part)?.get(1);
    progress.kept.get(part)?.set(1, [{ celex: 'not a term' }]);
    const second = await attempt(progress);
    expect(second.complete).toBe(true);
    expect(second.sent.some((s) => subjectsPage(s.query, 0))).toBe(true);
    expect(progress.kept.get(part)?.get(1)).toEqual(fresh);
  });

  it('starts a part over when its kept pages have a gap, so pages of two attempts are never read together', async () => {
    const progress = memoryListingProgress();
    await attempt(progress);
    const part = keptPart(progress, 'cellar:subjects:REG') ?? '';
    // A page whose keep failed: the pages after it are from an earlier attempt.
    progress.kept.get(part)?.delete(1);
    progress.kept
      .get(part)
      ?.set(2, [{ s: { type: 'uri', value: 'http://eurovoc.europa.eu/stale' } }]);
    const second = await attempt(progress);
    expect(second.complete).toBe(true);
    expect(second.sent.some((s) => subjectsPage(s.query, 0))).toBe(true);
    expect(JSON.stringify(progress.kept.get(part)?.get(2))).not.toContain('stale');
  });

  it('takes a kept page whose terms come back with their keys in another order as unchanged', async () => {
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    // Postgres jsonb gives an object's keys in its own order.
    for (const pages of progress.kept.values())
      for (const [page, rows] of pages)
        pages.set(
          page,
          rows.map((row) =>
            Object.fromEntries(
              Object.entries(row as Record<string, Record<string, string>>)
                .reverse()
                .map(([k, term]) => [k, Object.fromEntries(Object.entries(term).reverse())]),
            ),
          ),
        );
    const second = await attempt(progress);
    expect(second.complete).toBe(true);
    expect(second.sent.some((s) => subjectsPage(s.query, 0))).toBe(false);
  });

  it('says a part was resumed when every one of its pages was kept', async () => {
    const progress = memoryListingProgress();
    await attempt(progress);
    const second = await attempt(progress);
    expect(second.complete).toBe(true);
    expect(progress.resumes).toContainEqual({
      part: keptPart(progress, 'cellar:subjects:REG'),
      pages: 3,
      offset: 6,
    });
  });

  it('a listing whose page store fails goes on without keeping, and says so', async () => {
    const failing = new Error('the platform database is gone');
    const failed: string[] = [];
    const progress: ListingProgress = {
      pages: () => Promise.reject(failing),
      keep: () => Promise.reject(failing),
      drop: () => Promise.reject(failing),
      failed: (part, error) =>
        void failed.push(`${part.slice(0, part.lastIndexOf(':'))}: ${String(error)}`),
    };
    const uninterrupted = await listAll({ works });
    const run = await attempt(progress);
    expect(run.error).toBeUndefined();
    expect(run.complete).toBe(true);
    expect(run.listed).toEqual(uninterrupted.listed);
    expect(failed).toContain('cellar:subjects:REG: Error: the platform database is gone');
  });

  it("a listing that fails its count while its page store fails gives the count's error, not the store's", async () => {
    const failed: string[] = [];
    const progress: ListingProgress = {
      ...memoryListingProgress(),
      drop: () => Promise.reject(new Error('the platform database is gone')),
      failed: (part) => void failed.push(part.slice(0, part.lastIndexOf(':'))),
    };
    const run = await attempt(progress, { countOff: { REG: 2 } });
    expect(run.error?.name).toBe('CellarListingIncomplete');
    expect(failed).toContain('cellar:works:REG');
  });

  it("a listing that gives a row twice while its page store fails gives the row's error, not the store's", async () => {
    const progress: ListingProgress = {
      ...memoryListingProgress(),
      drop: () => Promise.reject(new Error('the platform database is gone')),
    };
    const run = await attempt(progress, {
      shift: (q, offset) => (q === 'subjects:REG' && offset === 2 ? 1 : 0),
    });
    expect(run.error?.name).toBe('CellarListingIncomplete');
    expect(run.error?.message).toContain('gave a row twice');
  });

  it('a changed page size starts a part over rather than read on from pages of another size', async () => {
    const progress = memoryListingProgress();
    await attempt(progress, {}, stoppedMidSubjects);
    const { access, sent } = fakeCellar({ works });
    const listing = cellarListing(spec(), { access: { ...access, pageSize: 3 }, signal, progress });
    for await (const doc of listing.documents()) void doc;
    expect(listing.complete()).toBe(true);
    expect(
      sent.some(
        (s) => s.query?.startsWith('# cellar:subjects:REG\n') && s.query.endsWith('OFFSET 0'),
      ),
    ).toBe(true);
  });
});

describe('a cellar pipeline', () => {
  it('narrowing compares the types, the subjects and the COM and SWD start date', () => {
    const all = spec();
    expect(cellarNarrowing(all, spec({ types: ['REG', 'DIR'] }))?.path).toBe('spec.source.types');
    expect(cellarNarrowing(all, spec({ subjects: ['3030'] }))?.path).toBe('spec.source.subjects');
    expect(
      cellarNarrowing(spec({ subjects: ['3030', '5181'] }), spec({ subjects: ['3030'] }))?.path,
    ).toBe('spec.source.subjects');
    expect(
      cellarNarrowing(
        spec({ commissionSince: '2020-12-01' }),
        spec({ commissionSince: '2024-01-01' }),
      )?.path,
    ).toBe('spec.source.commissionSince');
    expect(cellarNarrowing(spec({ commissionSince: '2020-12-01' }), spec())?.path).toBe(
      'spec.source.commissionSince',
    );
    // Widening is a change like any other.
    expect(cellarNarrowing(spec({ types: ['REG'], subjects: ['3030'] }), all)).toBeUndefined();
    expect(
      cellarNarrowing(
        spec({ commissionSince: '2024-01-01' }),
        spec({ commissionSince: '2020-12-01' }),
      ),
    ).toBeUndefined();
  });

  it('only the knowledge listing reads a cellar source', async () => {
    const pipeline = pipelineSpec.parse({ name: 'EU', source: { kind: 'cellar' } });
    await expect(
      sourceOf(pipeline, {}, { tenant: 'platform', dataset: 'digdir/eu' }, signal),
    ).rejects.toThrow('a cellar source fills only a dataset on the knowledge database');
    const listing = await knowledgeListingOf(
      pipeline,
      {},
      { tenant: 'platform', dataset: 'digdir/eu', owner: 'platform' },
      signal,
    );
    expect(listing.deletes).toBe('listed');
  });
});
