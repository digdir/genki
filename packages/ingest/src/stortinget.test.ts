import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  metadataHash,
  planRun,
  type ListedDocument,
  type OwnedRecord,
} from './document-records.js';
import { hostPacer } from './host-pacer.js';
import { ConversionPending } from './converter.js';
import { keptPageConverter } from './kept-page.test-utils.js';
import {
  stortingetListing,
  type StortingetAnsweredQuestion,
  type StortingetCopy,
} from './stortinget.js';
import { SourceRefused } from './source-refused.js';
import type { StortingetRequest } from './stortinget-client.js';
import { stortingetCredit, type QuestionText } from './stortinget-text.js';

const fixture = (name: string) =>
  readFileSync(join(import.meta.dirname, 'fixtures', 'stortinget', name), 'utf8');

const signal = new AbortController().signal;

const sessionsTo = (current: string) => {
  const out: string[] = [];
  for (let y = Number(current.slice(0, 4)); y >= 2010; y--) out.push(`${y}-${y + 1}`);
  return out;
};
const codeOf = (session: string) => `${session.slice(0, 4)}${session.slice(7, 9)}`;

interface ListItem {
  id: string;
  tittel: string;
  publikasjonformat_liste: string[];
  tilgjengelig_dato: string;
}

const item = (id: string, title: string, formats = ['HTML', 'XML'], at = 1759847944000) => ({
  id,
  tittel: title,
  publikasjonformat_liste: formats,
  tilgjengelig_dato: `/Date(${at}+0200)/`,
});

/** One innstilling in every session, Innst. 81 S in 2025-2026, as Stortinget lists them. */
const defaultLists = (current: string) => {
  const lists: Record<string, ListItem[]> = {};
  for (const session of sessionsTo(current).filter((s) => s >= '2011-2012')) {
    const year = Number(session.slice(0, 4));
    lists[session] = [
      item(
        `inns-${codeOf(session)}-001s`,
        `Innst. 1 S (${session})`,
        year >= 2016 ? ['HTML', 'XML'] : ['XML'],
      ),
    ];
  }
  lists['2025-2026']?.push(item('inns-202526-081s', 'Innst. 81 S (2025-2026)'));
  return lists;
};

const oldXml = `<?xml version="1.0" encoding="utf-8"?>
<innstilling><front><titgrp><innst>Innst. 1 S</innst><aar>(2015–2016)</aar>
<tit>Innstilling fra presidentskapet om fordeling til komiteene</tit></titgrp></front>
<til><kapittel><tit>Sammendrag</tit><a>Presidentskapet legger fram forslaget.</a></kapittel></til></innstilling>`;

interface Fake {
  current: string;
  lists: Record<string, ListItem[]>;
  /** An answer in place of the fake's own, such as a 500. */
  answer?: (url: string) => { status: number; body?: string } | undefined;
}

const fakeStortinget = (fake: Fake) => {
  const asked: string[] = [];
  const request: StortingetRequest = async (url) => {
    asked.push(url);
    const own = fake.answer?.(url);
    if (own) return { status: own.status, body: own.body ?? '' };
    const u = new URL(url);
    const path = u.pathname.replace('/eksport/', '');
    const q = u.searchParams;
    if (path === 'sesjoner')
      return {
        status: 200,
        body: JSON.stringify({
          innevaerende_sesjon: { id: fake.current },
          sesjoner_liste: sessionsTo(fake.current).map((id) => ({ id })),
        }),
      };
    if (path === 'publikasjoner') {
      const session = q.get('sesjonid') ?? '';
      return {
        status: 200,
        body: JSON.stringify({
          sesjon_id: session,
          publikasjoner_liste: fake.lists[session] ?? [],
        }),
      };
    }
    if (path === 'publikasjon') {
      const id = q.get('publikasjonid') ?? '';
      if (q.get('format') === 'xml') return { status: 200, body: oldXml };
      return {
        status: 200,
        body:
          id === 'inns-202526-081s'
            ? fixture('inns-202526-081s.html')
            : fixture('inns-202526-081s.html').replace(/Innst\. 81 S/g, 'Innst. 1 S'),
      };
    }
    return { status: 404, body: '' };
  };
  return { request, asked };
};

const q1779: QuestionText = {
  id: 104211,
  number: 1779,
  session: '2024-2025',
  title: 'Hvor stor andel av offentlige tjenester er digitale?',
  question: 'Hvor stor andel av statlige tjenester er heldigitale?',
  reasons: null,
  answer: 'Om lag 80 prosent av tjenestene er digitale.',
  askedBy: { name: 'Kari Nordmann', party: 'H' },
  to: { title: 'digitaliserings- og forvaltningsministeren' },
  answeredBy: { title: 'digitaliserings- og forvaltningsministeren' },
  onBehalfOf: null,
  dated: '2025-04-22T10:00:00.000Z',
  answered: '2025-04-30T10:00:00.000Z',
  url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=104211',
};

const answeredOf = (q: QuestionText): StortingetAnsweredQuestion => ({
  id: q.id,
  number: q.number,
  session: q.session,
  title: q.title,
  minister: q.to?.title ?? null,
  dated: q.dated,
  answered: q.answered as string,
});

const fakeCopy = (
  options: { current?: string; questions?: QuestionText[]; missing?: string[] } = {},
): StortingetCopy => {
  const questions = options.questions ?? [q1779];
  return {
    sessions: async () =>
      sessionsTo(options.current ?? '2026-2027').filter(
        (s) => s >= '2011-2012' && !options.missing?.includes(s),
      ),
    caseLinks: async () => [
      {
        caseId: 103874,
        committee: 'Kontroll- og konstitusjonskomiteen',
        urls: [
          '//www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s/',
        ],
      },
      { caseId: 100032, committee: null, urls: ['//www.stortinget.no/no/Saker/100032'] },
    ],
    answeredQuestions: async () => questions.map(answeredOf),
    question: async (id) => questions.find((q) => q.id === id),
  };
};

/** A pacer on a fake clock that never reads robots.txt, with the times each call was let through. */
const fakePacer = () => {
  let at = 0;
  return hostPacer({
    now: () => at,
    sleep: async (ms) => {
      at += ms;
    },
    readRobots: async () => undefined,
  });
};

const listAll = async (
  fake: Partial<Fake> = {},
  copy: StortingetCopy = fakeCopy(),
): Promise<{
  listed: ListedDocument[];
  complete: boolean;
  error?: Error;
  asked: string[];
  listing: ReturnType<typeof stortingetListing>;
}> => {
  const current = fake.current ?? '2026-2027';
  const { request, asked } = fakeStortinget({
    current,
    lists: fake.lists ?? defaultLists(current),
    ...(fake.answer ? { answer: fake.answer } : {}),
  });
  const listing = stortingetListing(
    { kind: 'stortinget' },
    { access: { request, pacer: fakePacer(), copy }, signal },
  );
  const listed: ListedDocument[] = [];
  try {
    for await (const doc of listing.documents()) listed.push(doc);
  } catch (error) {
    return { listed, complete: listing.complete(), error: error as Error, asked, listing };
  }
  return { listed, complete: listing.complete(), asked, listing };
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

const byId = (listed: ListedDocument[], id: string | number) => {
  const found = listed.find((d) => d.record.id === id);
  if (!found) throw new Error(`${id} is not listed`);
  return found;
};

describe('the stortinget source', () => {
  it('a page that waits on its parts is fetched once', async () => {
    const { listed } = await listAll();
    const record = byId(listed, 'inns-202526-081s').record;
    const current = '2026-2027';
    const { request, asked } = fakeStortinget({ current, lists: defaultLists(current) });
    const { converter, derive } = keptPageConverter();
    const listing = stortingetListing(
      { kind: 'stortinget' },
      { access: { request, pacer: fakePacer(), copy: fakeCopy() }, converter, signal },
    );
    const before = asked.length;

    await expect(listing.load(record)).rejects.toThrow(ConversionPending);
    expect(asked.length - before).toBe(1);
    derive();

    const doc = await listing.load(record);
    expect(asked.length - before).toBe(1);
    expect(doc.skip).toBeUndefined();
    expect(doc.texts[0]).toContain('Innst. 81 S');
  });

  it('sessions from 2016-2017 are read as HTML and earlier sessions as XML', async () => {
    const lists = defaultLists('2026-2027');
    // An innstilling from 2016 on that Stortinget lists only as XML is read as XML.
    lists['2019-2020']?.push(item('inns-201920-200s', 'Innst. 200 S (2019-2020)', ['XML']));
    const { listed, listing, asked, error } = await listAll({ lists });
    expect(error).toBeUndefined();

    expect(byId(listed, 'inns-201617-001s').record.format).toBe('html');
    expect(byId(listed, 'inns-201516-001s').record.format).toBe('xml');
    expect(byId(listed, 'inns-201112-001s').record.format).toBe('xml');
    expect(byId(listed, 'inns-201920-200s').record.format).toBe('xml');

    const html = await listing.load(byId(listed, 'inns-202526-081s').record);
    const xml = await listing.load(byId(listed, 'inns-201516-001s').record);

    expect(asked).toContain(
      'https://data.stortinget.no/eksport/publikasjon?publikasjonid=inns-202526-081s&format=html',
    );
    expect(asked).toContain(
      'https://data.stortinget.no/eksport/publikasjon?publikasjonid=inns-201516-001s&format=xml',
    );
    expect(html.skip).toBeUndefined();
    expect(html.texts[0]).toContain('Komiteens merknader');
    expect(xml.skip).toBeUndefined();
    expect(xml.texts[0]).toContain('Presidentskapet legger fram forslaget.');
  });

  it('a session list that fails or comes back short changes and deletes nothing', async () => {
    const first = await listAll();
    const before = first.listed.map((d) => owned(d));
    const lists = defaultLists('2026-2027');
    const cases: [string, Partial<Fake>, RegExp][] = [
      [
        'fails',
        { answer: (u) => (u.includes('sesjonid=2020-2021') ? { status: 500 } : undefined) },
        /HTTP 500/,
      ],
      [
        // Innst. 81 S, which a case links, is missing from its session's list.
        'leaves out a linked innstilling',
        { lists: { ...lists, '2025-2026': [item('inns-202526-001s', 'Innst. 1 S (2025-2026)')] } },
        /2025-2026 lists 0 of the 1 innstillinger the cases link/,
      ],
      [
        'is empty for a closed session',
        { lists: { ...lists, '2013-2014': [] } },
        /2013-2014 lists no innstillinger/,
      ],
      [
        'changed its layout',
        {
          answer: (u) =>
            u.includes('sesjonid=2018-2019') ? { status: 200, body: '{"liste":[]}' } : undefined,
        },
        /layout/,
      ],
    ];
    for (const [what, fake, message] of cases) {
      const run = await listAll(fake);
      expect(run.error?.message, what).toMatch(message);
      expect(run.complete, what).toBe(false);
      const plan = planRun(run.listed, before, { complete: run.complete, deletes: 'listed' });
      expect(plan.counts.deleted, what).toBe(0);
      expect(
        plan.writes.filter((w) => w.kind === 'missing'),
        what,
      ).toEqual([]);
    }

    // A session the tool's copy does not hold yet lists what it can, and deletes nothing.
    const early = await listAll({}, fakeCopy({ missing: ['2024-2025'] }));
    expect(early.error).toBeUndefined();
    expect(early.complete).toBe(false);
    expect(early.listed.length).toBeGreaterThan(0);
  });

  it('refuses a listing Stortinget answers with a 4xx, and leaves a 429 or 5xx a plain failure', async () => {
    const answering = (status: number) =>
      listAll({ answer: (u) => (u.includes('publikasjoner') ? { status } : undefined) });
    const { error } = await answering(403);
    expect(error).toBeInstanceOf(SourceRefused);
    expect(error?.message).toBe('data.stortinget.no answered HTTP 403 for publikasjoner');
    for (const status of [408, 429, 503])
      expect((await answering(status)).error, String(status)).not.toBeInstanceOf(SourceRefused);
  });

  it('lists every session with one call each, and reads again only an innstilling or question that changed', async () => {
    const first = await listAll();
    const sessions = sessionsTo('2026-2027').filter((s) => s >= '2011-2012');
    expect(first.asked.filter((u) => u.includes('/publikasjoner?'))).toHaveLength(sessions.length);
    expect(first.asked.filter((u) => u.includes('/publikasjon?'))).toEqual([]);
    const records = first.listed.map((d) => owned(d));

    const again = await listAll();
    expect(
      planRun(again.listed, records, { complete: again.complete, deletes: 'listed' }).process,
    ).toEqual([]);

    const lists = defaultLists('2026-2027');
    lists['2013-2014'] = [
      item('inns-201314-001s', 'Innst. 1 S (2013-2014)', ['XML'], 1800000000000),
    ];
    const moved = await listAll(
      { lists },
      fakeCopy({ questions: [{ ...q1779, answered: '2025-05-02T10:00:00.000Z' }] }),
    );
    const plan = planRun(moved.listed, records, { complete: moved.complete, deletes: 'listed' });
    expect(plan.process.sort()).toEqual(
      [byId(moved.listed, 'inns-201314-001s').id, byId(moved.listed, q1779.id).id].sort(),
    );
  });

  it('an innstilling or question that leaves the listing is deleted after two complete runs', async () => {
    const first = await listAll();
    const inns = byId(first.listed, 'inns-202526-081s');
    const question = byId(first.listed, q1779.id);
    let records = first.listed.map((d) => owned(d));
    const lists = defaultLists('2026-2027');
    lists['2025-2026'] = (lists['2025-2026'] ?? []).filter((i) => i.id !== 'inns-202526-081s');
    const copy = { ...fakeCopy({ questions: [] }), caseLinks: async () => [] };

    const second = await listAll({ lists }, copy);
    expect(second.complete).toBe(true);
    const once = planRun(second.listed, records, { complete: second.complete, deletes: 'listed' });
    expect(once.writes).toContainEqual({ kind: 'missing', id: inns.id });
    expect(once.writes).toContainEqual({ kind: 'missing', id: question.id });
    expect(once.counts.deleted).toBe(0);
    records = records.map((r) =>
      r.id === inns.id || r.id === question.id ? { ...r, missing: 1 } : r,
    );

    const third = await listAll({ lists }, copy);
    const twice = planRun(third.listed, records, { complete: third.complete, deletes: 'listed' });
    expect(twice.writes).toContainEqual(expect.objectContaining({ kind: 'delete', id: inns.id }));
    expect(twice.writes).toContainEqual(
      expect.objectContaining({ kind: 'delete', id: question.id }),
    );
  });

  it('every document carries type, session, committee, case_id, publication, minister and date as fields', async () => {
    const { listed, listing } = await listAll();

    expect(byId(listed, 'inns-202526-081s').record.fields).toEqual({
      type: 'innstilling',
      session: '2025-2026',
      committee: 'Kontroll- og konstitusjonskomiteen',
      case_id: '103874',
      publication: 'inns-202526-081s',
      date: '2025-10-07',
      title: 'Innst. 81 S (2025-2026)',
      source: 'Stortinget',
      licence: 'NLOD 2.0',
    });
    expect(byId(listed, q1779.id).record.fields).toEqual({
      type: 'question',
      session: '2024-2025',
      minister: 'digitaliserings- og forvaltningsministeren',
      date: '2025-04-30',
      title:
        'Skriftlig spørsmål nr. 1779 (2024-2025): Hvor stor andel av offentlige tjenester er digitale?',
      source: 'Stortinget',
      licence: 'NLOD 2.0',
    });

    const loaded = await listing.load(byId(listed, 'inns-202526-081s').record);
    const stored = loaded.stored?.([]) as Record<string, unknown>;
    expect(stored).toMatchObject({
      type: 'innstilling',
      committee: 'Kontroll- og konstitusjonskomiteen',
      case_id: '103874',
      source: 'Stortinget',
      licence: 'NLOD 2.0',
    });
    expect(String(stored.title)).toMatch(/^Innst\. 81 S \(2025–2026\): Innstilling fra kontroll/);
    expect(loaded.texts[0]).toContain(stortingetCredit);
    const question = await listing.load(byId(listed, q1779.id).record);
    expect(question.texts[0]).toContain(stortingetCredit);
    expect(question.texts[0]).toContain('Om lag 80 prosent av tjenestene er digitale.');
  });

  it('an innstilling the listing keeps is one its index job can read, whatever its id', async () => {
    const lists = defaultLists('2026-2027');
    lists['2025-2026'] = [
      ...(lists['2025-2026'] ?? []),
      item('inns-202526-081s-a', 'Innst. 81 S (2025-2026) tillegg'),
      item('inns-202526-x/../y', 'Not an innstilling id'),
    ];
    const copy = fakeCopy();
    const links = await copy.caseLinks();
    const { listed, listing, error } = await listAll(
      { lists },
      {
        ...copy,
        caseLinks: async () => [
          ...links,
          {
            caseId: 109999,
            committee: 'Finanskomiteen',
            urls: [
              'https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s-a/',
            ],
          },
        ],
      },
    );

    expect(error).toBeUndefined();
    expect(byId(listed, 'inns-202526-081s-a').record).toMatchObject({
      fields: { case_id: '109999', committee: 'Finanskomiteen' },
    });
    for (const doc of listed.filter((d) => d.record.kind === 'innstilling'))
      await expect(listing.load(doc.record), String(doc.record.id)).resolves.toBeDefined();
    expect(listed.map((d) => d.record.id)).toContain('inns-202526-081s-a');
    expect(listed.map((d) => d.record.id)).not.toContain('inns-202526-x/../y');
  });

  it('listing a session keeps its capital-I innstillinger, with their ids in lowercase', async () => {
    // Real ids Stortinget listed with a capital I on 9 Dec 2026, one from each session that has them.
    const lists = defaultLists('2026-2027');
    const capital = ['Inns-201213-002', 'Inns-201314-002', 'Inns-201415-002', 'Inns-201516-002'];
    for (const id of capital) {
      const session = `${id.slice(5, 9)}-20${id.slice(9, 11)}`;
      lists[session]?.push(item(id, `Innst. 2 S (${session})`, ['XML']));
    }
    const { listed, error, complete } = await listAll({ lists });

    expect(error).toBeUndefined();
    expect(complete).toBe(true);
    const ids = listed.map((d) => d.record.id);
    for (const id of capital) {
      expect(ids).toContain(id.toLowerCase());
      expect(ids).not.toContain(id);
      expect(byId(listed, id.toLowerCase()).record.fields).toMatchObject({
        publication: id.toLowerCase(),
      });
    }
  });

  it('a capital-I id is fetched and linked by its lowercase spelling', async () => {
    const lists = defaultLists('2026-2027');
    lists['2015-2016']?.push(item('Inns-201516-002', 'Innst. 2 S (2015-2016)', ['XML']));
    const copy = fakeCopy();
    const links = await copy.caseLinks();
    const { listed, listing, asked, error } = await listAll(
      { lists },
      {
        ...copy,
        caseLinks: async () => [
          ...links,
          {
            caseId: 64312,
            committee: 'Finanskomiteen',
            urls: [
              '//www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2015-2016/Inns-201516-002/',
            ],
          },
        ],
      },
    );
    expect(error).toBeUndefined();

    const inns = byId(listed, 'inns-201516-002');
    expect(inns.record.fields).toMatchObject({ case_id: '64312', committee: 'Finanskomiteen' });
    expect(inns.record.url).toBe(
      'https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2015-2016/inns-201516-002/',
    );
    const loaded = await listing.load(inns.record);
    expect(loaded.skip).toBeUndefined();
    expect(asked).toContain(
      'https://data.stortinget.no/eksport/publikasjon?publikasjonid=inns-201516-002&format=xml',
    );
  });

  it('a listed id that starts Inns- but is no innstilling id is left out', async () => {
    const lists = defaultLists('2026-2027');
    lists['2025-2026']?.push(item('Inns-202526-X/../Y', 'Not an innstilling id'));
    const { listed, error } = await listAll({ lists });

    expect(error).toBeUndefined();
    const ids = listed.map((d) => String(d.record.id).toLowerCase());
    expect(ids).not.toContain('inns-202526-x/../y');
  });

  it('an id outside the innstilling id pattern, inns-201617-098l (2), is left out and the listing still completes', async () => {
    const lists = defaultLists('2026-2027');
    lists['2016-2017']?.push(
      item('inns-201617-098l', 'Innst. 98 L (2016-2017)'),
      item('inns-201617-098l (2)', 'Innst. 98 L (2016-2017)'),
    );
    const { listed, error, complete } = await listAll({ lists });

    expect(error).toBeUndefined();
    expect(complete).toBe(true);
    const ids = listed.map((d) => d.record.id);
    expect(ids).toContain('inns-201617-098l');
    expect(ids).not.toContain('inns-201617-098l (2)');
  });

  it('an innstilling links to its stortinget.no page and a question to its qnid page', async () => {
    const { listed, listing } = await listAll();
    const inns = byId(listed, 'inns-202526-081s');
    const question = byId(listed, q1779.id);

    expect(inns.record.url).toBe(
      'https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s/',
    );
    expect(question.record.url).toBe(
      'https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=104211',
    );
    expect(String(question.record.url)).not.toMatch(/[?&]qid=/);
    const loaded = await listing.load(question.record);
    expect(loaded.url).toBe(question.record.url);
    expect(loaded.location).toEqual({ key: 'url', value: question.record.url });
  });

  it('skips an innstilling Stortinget answers with its error document, and a question the copy no longer holds', async () => {
    const feil =
      '<?xml version="1.0"?><feil xmlns="http://data.stortinget.no"><feilkode>0</feilkode></feil>';
    for (const status of [404, 200]) {
      // Stortinget answers an unknown publication with HTTP 404 and its <feil> document.
      const { listed, listing } = await listAll({
        answer: (u) =>
          u.includes('publikasjonid=inns-202526-081s') ? { status, body: feil } : undefined,
      });
      expect(
        (await listing.load(byId(listed, 'inns-202526-081s').record)).skip,
        `HTTP ${status}`,
      ).toBe('unreachable');
    }
    const { listed } = await listAll();

    const gone = stortingetListing(
      { kind: 'stortinget' },
      { access: { copy: fakeCopy({ questions: [] }), pacer: fakePacer() }, signal },
    );
    expect((await gone.load(byId(listed, q1779.id).record)).skip).toBe('unreachable');
  });
});
