import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresStores, LocalKeyWrapper } from './index.js';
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

const store = () => stores.stortinget;

const dfd = { id: 'DFD', title: 'digitaliserings- og forvaltningsministeren' };

const question = (id: number, number: number, title: string, answer: string | null = null) => ({
  id,
  number,
  session: '2024-2025',
  title,
  question: title,
  reasons: null,
  answer,
  askedBy: { id: 'TOBLUN', name: 'Tobias Drevland Lund', party: 'R' },
  to: dfd,
  answeredBy: answer ? dfd : null,
  onBehalfOf: null,
  dated: '2025-03-28T11:13:20.000Z',
  answered: answer ? `2025-04-${String(10 + (id % 10)).padStart(2, '0')}T13:39:25.000Z` : null,
});

const kase = (id: number, session: string, title: string, updated: string) => ({
  id,
  session,
  title,
  shortTitle: title,
  reference: 'Dokument 3:14 (2024-2025), Innst. 81 S (2025-2026)',
  committee: { id: 'KONTROLL', name: 'Kontroll- og konstitusjonskomiteen' },
  done: true,
  updated,
  innstilling: null,
  decisionSummary: 'Komiteen viser til digitaliseringsstrategien.',
  decisionText: null,
  publications: [{ title: 'Innst. 81 S (2025-2026)', url: 'https://www.stortinget.no/x' }],
  steps: [{ step: 'Komitebehandling', event: 'AVGITT', date: '2026-01-13' }],
  votes: [
    { topic: 'Innstillingens tilråding', adopted: true, result: 'Enstemmig vedtatt', at: null },
  ],
  topics: ['Statsforvaltning'],
});

const record = (session: string, cases: number, questions: number) => ({
  session,
  readAt: '2026-12-05T02:10:00.000Z',
  cases,
  questions,
});

describe('Stortinget in Postgres', () => {
  it("replaces a session's rows in one transaction", async () => {
    const first = [question(1, 1, 'Om KI', 'Et svar.'), question(2, 2, 'Om skolen', 'Et svar.')];
    await store().applySession({
      record: record('2024-2025', 1, 2),
      caseIds: [10],
      questionIds: [1, 2],
      cases: [kase(10, '2024-2025', 'Saken', '2026-01-12T23:00:00.000Z')],
      questions: first,
    });
    const before = {
      sessions: await store().sessions(),
      one: await store().question({ id: 1 }),
      two: await store().question({ id: 2 }),
    };

    // Question 2 is no longer listed, and question 3 is broken: nothing of the read may land.
    await expect(
      store().applySession({
        record: record('2024-2025', 1, 2),
        caseIds: [10],
        questionIds: [1, 3],
        cases: [],
        questions: [
          { ...question(1, 1, 'Om KI', 'Et nytt svar.') },
          { ...question(3, Number.NaN, 'Ødelagt') },
        ],
      }),
    ).rejects.toThrow();

    expect(await store().sessions()).toEqual(before.sessions);
    expect(await store().question({ id: 1 })).toEqual(before.one);
    expect(await store().question({ id: 2 })).toEqual(before.two);
    expect(await store().question({ id: 3 })).toBeUndefined();
  });

  it('find matches a word in the title, the question or the answer, with Norwegian stemming', async () => {
    await store().applySession({
      record: record('2024-2025', 2, 3),
      caseIds: [20, 21],
      questionIds: [11, 12, 13],
      cases: [
        kase(
          20,
          '2024-2025',
          'Riksrevisjonens undersøkelse av digitale tjenester',
          '2026-01-12T23:00:00.000Z',
        ),
        kase(21, '2024-2025', 'Statsbudsjettet for kultur', '2024-12-10T10:00:00.000Z'),
      ],
      questions: [
        question(
          11,
          1501,
          'Hva gjør ministeren med fellesløsningene?',
          'Digitaliseringen av offentlig sektor går fram.',
        ),
        question(12, 1779, 'Om kunstig intelligens i kommunene', 'Kommunene må lære av feilen.'),
        question(13, 3234, 'Om jobbskattefradraget', null),
      ],
    });

    const inAnswer = await store().find({
      words: 'digitalisering',
      kinds: ['question'],
      limit: 50,
    });
    const inTitle = await store().find({ words: 'kommune', kinds: ['question'], limit: 50 });
    const either = await store().find({
      words: 'jobbskattefradraget OR fellesløsning',
      kinds: ['question'],
      limit: 50,
    });
    const cases = await store().find({
      words: 'digital',
      kinds: ['case'],
      limit: 50,
      committee: 'kontroll',
    });
    const wildcard = await store().find({ kinds: ['question'], limit: 50, minister: '%' });

    expect(inAnswer.questions?.hits.map((h) => h.number)).toEqual([1501]);
    expect(inTitle.questions?.hits.map((h) => h.number)).toEqual([1779]);
    expect(either.questions?.hits.map((h) => h.number).sort()).toEqual([1501, 3234]);
    expect(either.questions?.total).toBe(2);
    expect(cases.cases?.hits.map((h) => h.id)).toEqual([20]);
    expect(wildcard.questions?.total).toBe(0);
  });

  it('a case listed in two sessions is found once, as the newest session has it', async () => {
    const title = 'Stortingets kontroll med samordnede fellestjenester';
    for (const [session, updated] of [
      ['2021-2022', '2022-03-01T10:00:00.000Z'],
      ['2022-2023', '2022-11-01T10:00:00.000Z'],
    ] as const)
      await store().applySession({
        record: record(session, 1, 0),
        caseIds: [40],
        questionIds: [],
        cases: [kase(40, session, title, updated)],
        questions: [],
      });

    const found = await store().find({ words: 'fellestjenester', kinds: ['case'], limit: 50 });

    expect(found.cases?.total).toBe(1);
    expect(found.cases?.hits[0]).toMatchObject({ id: 40, session: '2022-2023' });
    expect((await store().caseById(40))?.session).toBe('2022-2023');
    expect((await store().caseById(40))?.votes[0]).toEqual({
      topic: 'Innstillingens tilråding',
      adopted: true,
      result: 'Enstemmig vedtatt',
      at: null,
    });
  });
  it('finds a nynorsk title only when its nynorsk forms are sent as OR alternatives', async () => {
    await store().applySession({
      record: record('2023-2024', 1, 0),
      caseIds: [30],
      questionIds: [],
      cases: [
        kase(
          30,
          '2023-2024',
          'Riksrevisjonens undersøking av arbeidet til styresmaktene med samanhengande digitale tenester',
          '2024-02-01T10:00:00.000Z',
        ),
      ],
      questions: [],
    });
    const find = (words: string) =>
      store().find({ words, sessions: ['2023-2024'], kinds: ['case'], limit: 50 });

    expect((await find('sammenhengende digitale tjenester')).cases?.total).toBe(0);
    expect((await find('digitale tjenester OR digitale tenester')).cases?.total).toBe(1);
  });

  it('says the words hold nothing to search for when they are only stopwords', async () => {
    const found = await store().find({ words: 'og det', kinds: ['case', 'question'], limit: 50 });

    expect(found).toEqual({ noWords: true });
  });
  it("lists each case's committee and publication links, and the answered questions without their texts", async () => {
    await store().applySession({
      record: record('2013-2014', 1, 2),
      caseIds: [70],
      questionIds: [701, 702],
      cases: [kase(70, '2013-2014', 'Saken fra 2013', '2014-01-12T23:00:00.000Z')],
      questions: [
        { ...question(701, 1, 'Besvart', 'Et svar.'), session: '2013-2014' },
        { ...question(702, 2, 'Ubesvart'), session: '2013-2014' },
      ],
    });

    expect((await store().caseLinks()).filter((c) => c.session === '2013-2014')).toEqual([
      {
        id: 70,
        session: '2013-2014',
        committee: { id: 'KONTROLL', name: 'Kontroll- og konstitusjonskomiteen' },
        publications: [{ title: 'Innst. 81 S (2025-2026)', url: 'https://www.stortinget.no/x' }],
      },
    ]);
    const answered = (await store().answeredQuestions()).filter((q) => q.session === '2013-2014');
    expect(answered).toEqual([
      {
        id: 701,
        number: 1,
        session: '2013-2014',
        title: 'Besvart',
        to: dfd,
        dated: '2025-03-28T11:13:20.000Z',
        answered: expect.stringMatching(/^2025-04-\d\dT13:39:25\.000Z$/),
      },
    ]);
  });
});
