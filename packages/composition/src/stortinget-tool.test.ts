import type { PortContext } from '@genai/kernel';
import { textOf, ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { matchesWords, MemoryStortinget } from './stortinget-store.js';
import { syncStortinget } from './stortinget-sync.js';
import { stortingetCredit, stortingetTool, stortingetToolRef } from './stortinget-tool.js';
import {
  c100032,
  c103874,
  dfd,
  fakeTime,
  q12,
  q1501,
  q1779,
  q3234,
  sessionOf,
  stortingetGuard,
  twoSessions,
  type FakeQuestion,
  type FakeStortinget,
} from './stortinget.test-utils.js';

const ctx = {
  tenant: '991825827',
  principal: { kind: 'service', id: 'test' },
  task: 'task-1',
  capability: 'svc',
  signal: new AbortController().signal,
  meter: async () => {},
} as unknown as PortContext;

type Answer = Record<string, unknown> & {
  source: string;
  period: { from: string; to: string };
  cite: { nb: string; en: string };
  credit: typeof stortingetCredit;
  questions?: { total: number; hits: Record<string, unknown>[] };
  cases?: { total: number; hits: Record<string, unknown>[] };
  case?: Record<string, unknown> & { votes: Record<string, unknown>[] };
  question?: Record<string, unknown>;
  note?: string;
  not_stored?: string[];
};

/** The store as the worker leaves it: 2024-2025, 2025-2026 and the new 2026-2027 stored. */
const synced = async (data: FakeStortinget = twoSessions(), empty = false) => {
  const store = new MemoryStortinget();
  if (!empty) {
    const time = fakeTime();
    const result = await syncStortinget({
      configEntries: new InMemoryConfigEntryStore(),
      store,
      guard: stortingetGuard(data).guard,
      now: time.now,
      sleep: time.sleep,
      missingOnly: true,
    });
    expect(result.ok).toBe(true);
  }
  const port = new ToolRegistry()
    .register(stortingetTool({ store }))
    .open({ kind: 'tool', id: stortingetToolRef }, ctx);
  return {
    call: (args: unknown) => port.call(args),
    answer: async (args: unknown) => {
      const result = await port.call(args);
      expect(result.isError, textOf(result)).toBeFalsy();
      expect(result.parts[0]?.meta).toEqual({ untrusted: true });
      return JSON.parse(textOf(result)) as Answer;
    },
  };
};

/** A written question of our own, with an invented asker, for the lookup's text. */
const madeUp: FakeQuestion = {
  id: 990001,
  number: 4242,
  title: 'Hvordan følger departementet opp testdata i offentlig sektor?',
  question: 'Hva gjør statsråden med testdataene?',
  reasons: 'Testdata brukes i mange etater.',
  answer: 'Departementet følger opp testdataene.<br/>Det gjelder alle etater.',
  minister: dfd,
  asker: { id: 'KARTES', first: 'Kari', last: 'Testrepresentant', party: 'X' },
  dated: '2025-03-10T10:00:00Z',
  answered: '2025-04-30T10:00:00Z',
};

describe('the stortinget tool', () => {
  it('find filters by session, minister, asker and committee, and gives the total and at most 50 hits, newest first', async () => {
    const data = twoSessions();
    const many = Array.from({ length: 60 }, (_, i) => ({
      ...q1501,
      id: 400000 + i,
      number: 100 + i,
      answered: new Date(Date.UTC(2025, 0, 1 + i)).toISOString(),
    }));
    sessionOf(data, '2024-2025').questions.push(...many);
    const { answer } = await synced(data);

    const byMinister = await answer({
      action: 'find',
      minister: 'digitalisering',
      session: ['2024-2025'],
    });
    const byAsker = await answer({ action: 'find', asker: 'TOBLUN' });
    const byCommittee = await answer({ action: 'find', committee: 'kontroll' });
    const bySession = await answer({ action: 'find', kind: 'question', session: ['2025-2026'] });

    expect(byMinister.questions?.total).toBe(62);
    expect(byMinister.questions?.hits).toHaveLength(50);
    const answered = (byMinister.questions?.hits ?? []).map((h) => String(h.answered));
    expect(answered).toEqual([...answered].sort().reverse());
    expect(byMinister.questions?.hits.slice(0, 2).map((h) => h.number)).toEqual([1779, 159]);
    expect(byMinister.cases).toBeUndefined();
    expect(byMinister.note).toMatch(/62.*50/);
    expect(byAsker.questions?.hits.map((h) => h.number).sort()).toEqual([12, 1779]);
    expect(byCommittee.cases?.hits.map((h) => h.id)).toEqual([c100032.id, c103874.id]);
    expect(byCommittee.questions).toBeUndefined();
    expect(bySession.questions?.hits.map((h) => h.number)).toEqual([12]);
  });

  it('case gives the committee, status, innstilling, publications with links and the votes, with counts only when Stortinget gives them', async () => {
    const { answer } = await synced();

    const recommendation = await answer({ action: 'case', id: c103874.id });
    const proposal = await answer({ action: 'case', id: c100032.id });

    expect(recommendation.case).toMatchObject({
      id: 103874,
      session: '2025-2026',
      committee: 'Kontroll- og konstitusjonskomiteen',
      done: true,
      reference: 'Dokument 3:14 (2024-2025), Innst. 81 S (2025-2026)',
      innstilling: expect.stringContaining('Innstilling fra kontroll- og konstitusjonskomiteen'),
      decision_summary: expect.stringContaining('digitaliseringsstrategien'),
      publications: [
        {
          title: 'Innst. 81 S (2025-2026)',
          url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s/',
        },
      ],
      url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Saker/Sak/?p=103874',
    });
    expect(recommendation.case?.votes).toEqual([
      {
        topic: 'Innstillingens tilråding',
        adopted: true,
        result: 'Enstemmig vedtatt',
        at: '2026-02-03',
      },
    ]);
    expect(proposal.case?.votes).toEqual([
      {
        topic: 'Grunnlovsforslaget',
        adopted: false,
        result: 'Ikke vedtatt',
        at: '2026-06-16',
        for: 12,
        against: 157,
        absent: 0,
      },
    ]);
  });

  it("question gives the question, its reasons and the minister's answer", async () => {
    const { answer } = await synced();

    const byNumber = await answer({
      action: 'question',
      question_session: '2024-2025',
      number: 1779,
    });
    const byId = await answer({ action: 'question', id: q3234.id });

    expect(byNumber.question).toMatchObject({
      number: 1779,
      session: '2024-2025',
      title: q1779.title,
      reasons: q1779.reasons,
      answer:
        'Regjeringen har satt et mål om at 80 prosent av offentlige virksomheter skal ta i bruk kunstig intelligens (KI).\nKunstig intelligens fritar ikke fra ansvar.',
      asked_by: 'Tobias Drevland Lund (R)',
      to: 'digitaliserings- og forvaltningsministeren',
      answered_by: 'digitaliserings- og forvaltningsministeren',
      dated: '2025-03-28',
      answered: '2025-04-22',
      url: 'https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=104211',
    });
    expect(JSON.stringify(byNumber)).not.toMatch(/foedselsdato|654904800000/);
    expect(byId.question).toMatchObject({ number: 3234, to: 'finansministeren' });
  });

  it('answers no data for a session not stored, never an empty list', async () => {
    const stored = await synced();
    const empty = await synced(twoSessions(), true);

    const older = await stored.call({ action: 'find', words: 'KI', session: ['2019-2020'] });
    const nothing = await empty.call({ action: 'find', words: 'KI' });
    const question = await stored.call({
      action: 'question',
      question_session: '2019-2020',
      number: 12,
    });

    for (const refused of [older, nothing, question]) {
      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toMatch(/no data/);
    }
    expect(textOf(older)).toMatch(/2019-2020/);
    expect(textOf(nothing)).toMatch(/not stored yet/);
  });

  it("every answer carries the source, the period, a cite line and Stortinget's NLOD 2.0 credit, marked untrusted", async () => {
    const { answer } = await synced();

    const answers = [
      await answer({ action: 'find', words: 'KI' }),
      await answer({ action: 'find', words: 'KI', session: ['2024-2025'] }),
      await answer({ action: 'case', id: c103874.id }),
      await answer({ action: 'question', id: q12.id }),
    ];

    expect(stortingetCredit).toEqual({
      nb: 'Inneholder data under norsk lisens for offentlige data (NLOD) tilgjengeliggjort av Stortinget.',
      en: 'Contains data under the Norwegian licence for Open Government data (NLOD) distributed by the Storting.',
      licence: 'https://data.norge.no/nlod/no/2.0',
      source: 'https://data.stortinget.no/',
    });
    for (const a of answers) {
      expect(a.source).toBe('Stortinget (data.stortinget.no)');
      expect(a.credit).toEqual(stortingetCredit);
      expect(a.cite.nb).toMatch(/^Kilde: Stortinget \(data\.stortinget\.no\), sesjon/);
      expect(a.cite.en).toMatch(/^Source: Stortinget \(data\.stortinget\.no\), session/);
    }
    expect(answers[0]?.period).toEqual({ from: '2024-2025', to: '2026-2027' });
    expect(answers[1]?.period).toEqual({ from: '2024-2025', to: '2024-2025' });
    expect(answers[2]?.period).toEqual({ from: '2025-2026', to: '2025-2026' });
    expect(answers[3]?.cite.nb).toBe('Kilde: Stortinget (data.stortinget.no), sesjon 2025-2026.');
  });

  it('refuses an unknown action, filter or field', async () => {
    const { call } = await synced();

    const action = await call({ action: 'votes', id: c103874.id });
    const filter = await call({ action: 'find', words: 'KI', party: 'R' });
    const field = await call({ action: 'case', id: c103874.id, fields: ['sql'] });
    const sessionText = await call({ action: 'find', session: ["2024-2025'; drop"] });

    for (const refused of [action, filter, field, sessionText]) expect(refused.isError).toBe(true);
    expect(textOf(filter)).toMatch(/party/);
    expect(textOf(field)).toMatch(/fields/);
  });

  it('find matches title, question and answer, with alternatives joined by OR', async () => {
    const { answer } = await synced();

    const either = await answer({
      action: 'find',
      kind: 'question',
      words: 'jobbskattefradraget OR fellesløsningene',
    });
    const inAnswer = await answer({ action: 'find', kind: 'question', words: 'digitaliseringen' });

    expect(either.questions?.hits.map((h) => h.number).sort()).toEqual([1501, 3234]);
    expect(inAnswer.questions?.hits.map((h) => h.number)).toEqual([1501]);
  });
  it('find without a session names a session missing inside the stored range as no data', async () => {
    const data = twoSessions();
    data.sessions['2023-2024'] = { cases: [], questions: [] };
    delete data.sessions['2024-2025'];
    const { answer, call } = await synced(data);

    const found = await answer({ action: 'find', words: 'KI' });
    const notFound = await call({ action: 'case', id: 999999 });

    expect(found.period).toEqual({ from: '2023-2024', to: '2026-2027' });
    expect(found.not_stored).toEqual(['2024-2025']);
    expect(found.note).toMatch(/no data for 2024-2025/);
    const lookup = (await call({ action: 'find', words: 'KI' })).sources?.[0]?.lookup;
    expect(lookup?.text.nb).toContain('Ingen data for 2024-2025.');
    expect(lookup?.text.en).toContain('No data for 2024-2025.');
    expect(textOf(notFound)).toMatch(/2024-2025 not stored/);
  });

  it('says per kind what find searches, and that only answered written questions are listed', () => {
    const { description } = stortingetTool({ store: new MemoryStortinget() });

    expect(description).toMatch(/case's title, short title, reference and decision in short/);
    expect(description).toMatch(/written question's title, question and answer/);
    expect(description).toMatch(/only answered written questions/i);
    expect(description).not.toMatch(/in the title, the question or the answer/);
  });

  it('tells the model to add nynorsk forms as OR alternatives, since Stortinget writes bokmål and nynorsk', () => {
    const { description } = stortingetTool({ store: new MemoryStortinget() });

    expect(description).toMatch(/bokmål and nynorsk/);
    expect(description).toMatch(/tjenester OR tenester/);
  });

  it('refuses words with nothing to search for, such as only stopwords, rather than saying nothing matches', async () => {
    const { call } = await synced();

    const refused = await call({ action: 'find', words: '?!' });

    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/no word to search for/);
  });

  it('find gives a lookup source with a table of the hits per kind and the totals, saying when only the newest are shown', async () => {
    const data = twoSessions();
    sessionOf(data, '2024-2025').questions.push(
      ...Array.from({ length: 60 }, (_, i) => ({ ...q1501, id: 400000 + i, number: 100 + i })),
      madeUp,
    );
    const { call } = await synced(data);

    const result = await call({
      action: 'find',
      minister: 'digitalisering',
      session: ['2024-2025'],
    });
    const cases = await call({ action: 'find', committee: 'kontroll' });

    const lookup = result.sources?.[0]?.lookup;
    expect(result.sources).toHaveLength(1);
    expect(lookup?.source).toBe('Stortinget (data.stortinget.no)');
    expect(lookup?.title.nb).toBe('Stortinget, sesjon 2024-2025: statsråd digitalisering');
    expect(lookup?.title.en).toBe('Stortinget, session 2024-2025: minister digitalisering');
    expect(lookup?.text.nb).toContain('**Skriftlige spørsmål:** 63 treff, de nyeste 50 vises');
    expect(lookup?.text.en).toContain('**Written questions:** 63 matches, the newest 50 shown');
    expect(lookup?.text.nb).toContain('| Sesjon | Nr. | Tittel | Spurt av | Til | Besvart |');
    expect(lookup?.text.nb).toContain(
      '| 2024-2025 | 4242 | Hvordan følger departementet opp testdata i offentlig sektor? | Kari Testrepresentant (X) | digitaliserings- og forvaltningsministeren | 2025-04-30 |',
    );
    expect(lookup?.text.nb.split('\n').filter((l) => l.startsWith('| 2024-2025'))).toHaveLength(50);
    expect(lookup?.cite).toEqual({
      nb: 'Kilde: Stortinget (data.stortinget.no), sesjon 2024-2025.',
      en: 'Source: Stortinget (data.stortinget.no), session 2024-2025.',
    });
    expect(lookup?.credit).toEqual({
      text: { nb: stortingetCredit.nb, en: stortingetCredit.en },
      licence: stortingetCredit.licence,
      url: stortingetCredit.source,
    });
    const text = cases.sources?.[0]?.lookup?.text.nb ?? '';
    expect(text).toMatch(/^\*\*Saker:\*\* 2 treff\n/);
    expect(text).toContain('| Sesjon | Sak | Tittel | Komité | Status | Oppdatert |');
    expect(text).not.toContain('vises');
  });

  it('case gives a lookup source with the case and its votes, linked to the case on stortinget.no', async () => {
    const { call } = await synced();

    const result = await call({ action: 'case', id: c100032.id });

    const source = result.sources?.[0];
    expect(source?.url).toBe(
      'https://www.stortinget.no/no/Saker-og-publikasjoner/Saker/Sak/?p=100032',
    );
    expect(source?.lookup?.title.nb).toBe(
      'Stortinget, sak 100032: Grunnlovsforslag om endring i §§ 25 og 26',
    );
    const text = source?.lookup?.text.nb ?? '';
    expect(text).toContain(
      '- **Sesjon:** 2025-2026\n- **Referanse:** Dokument 12:33 (2023-2024), Innst. 468 S (2025-2026)\n- **Komité:** Kontroll- og konstitusjonskomiteen',
    );
    expect(text).toContain('- **Vedtak i kort form:** Forslaget ble ikke vedtatt.');
    expect(text).toContain('**Voteringer**\n\n| Tema |');
    expect(text).toContain('| Grunnlovsforslaget | Ikke vedtatt | 2026-06-16 | 12 | 157 | 0 |');
    expect(source?.lookup?.text.en).toContain('| Topic | Result | Date | For | Against | Absent |');
    expect(source?.lookup?.cite.nb).toBe(
      'Kilde: Stortinget (data.stortinget.no), sesjon 2025-2026.',
    );
  });

  it("question gives a lookup source with the question and the minister's answer, linked to the question on stortinget.no", async () => {
    const data = twoSessions();
    sessionOf(data, '2024-2025').questions.push(madeUp);
    const { call } = await synced(data);

    const result = await call({ action: 'question', question_session: '2024-2025', number: 4242 });

    const source = result.sources?.[0];
    expect(source?.url).toBe(
      'https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=990001',
    );
    expect(source?.lookup?.title.nb).toMatch(
      /^Stortinget, skriftlig spørsmål nr\. 4242 \(2024-2025\): Hvordan følger departementet/,
    );
    expect(source?.lookup?.title.en).toMatch(
      /^Stortinget, written question no\. 4242 \(2024-2025\)/,
    );
    const text = source?.lookup?.text.nb ?? '';
    expect(text).toContain(
      [
        '- **Spurt av:** Kari Testrepresentant (X)',
        '- **Til:** digitaliserings- og forvaltningsministeren',
        '- **Sesjon og nummer:** 2024-2025, nr. 4242',
        '- **Datert:** 2025-03-10',
        '- **Besvart:** 2025-04-30',
        '- **Besvart av:** digitaliserings- og forvaltningsministeren',
      ].join('\n'),
    );
    expect(text).toContain('**Spørsmål**\n\nHva gjør statsråden med testdataene?');
    expect(text).toContain('**Begrunnelse**\n\nTestdata brukes i mange etater.');
    expect(text).toContain(
      '**Svar**\n\nDepartementet følger opp testdataene.\n\nDet gjelder alle etater.',
    );
  });

  it('a find links to data.stortinget.no, unless it finds one case or question, which it links to', async () => {
    const { call } = await synced();

    const many = await call({ action: 'find', words: 'KI' });
    const one = await call({ action: 'find', kind: 'question', session: ['2025-2026'] });

    expect(many.sources?.[0]?.url).toBe('https://data.stortinget.no/');
    expect(one.sources?.[0]?.lookup?.title.nb).toBe(
      'Stortinget, sesjon 2025-2026: alle skriftlige spørsmål',
    );
    expect(one.sources?.[0]?.url).toBe(
      'https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=109001',
    );
  });

  it('text from Stortinget is plain text in the lookup, so a title cannot draw a table row or a heading', async () => {
    const data = twoSessions();
    sessionOf(data, '2025-2026').questions.push({
      ...madeUp,
      id: 777001,
      number: 777,
      title: '# Overskrift | falsk | rad',
    });
    const { call } = await synced(data);

    const result = await call({ action: 'question', id: 777001 });

    expect(result.sources?.[0]?.lookup?.text.nb).toContain('**\\# Overskrift \\| falsk \\| rad**');
  });
  it('reads OR alternatives in linear time, even from a long run of whitespace', () => {
    const blanks = '\t'.repeat(150_000);
    const started = performance.now();

    expect(matchesWords(`KI${blanks}x`, 'Om KI')).toBe(false);
    expect(matchesWords('skolen OR KI', 'Om KI')).toBe(true);
    expect(matchesWords('skolen or ki', 'Om KI')).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
