import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { MemoryStortinget } from './stortinget-store.js';
import {
  latestStortingetSync,
  plainText,
  syncStortinget,
  type StortingetSync,
} from './stortinget-sync.js';
import {
  c100032,
  c103874,
  fakeTime,
  q12,
  q1501,
  q1779,
  sessionOf,
  stortingetGuard,
  twoSessions,
  type FakeStortinget,
} from './stortinget.test-utils.js';

const setup = (
  data: FakeStortinget = twoSessions(),
  answer?: Parameters<typeof stortingetGuard>[1],
) => {
  const store = new MemoryStortinget();
  const configEntries = new InMemoryConfigEntryStore();
  const time = fakeTime();
  const fake = stortingetGuard(data, answer);
  const run = (
    extra: {
      missingOnly?: boolean;
      onStale?: (s: StortingetSync) => void;
      onSession?: (session: string, r: { ok: boolean; error?: string }) => void;
      held?: () => boolean;
    } = {},
  ) =>
    syncStortinget({
      configEntries,
      store,
      guard: fake.guard,
      now: time.now,
      sleep: time.sleep,
      ...extra,
    });
  return { store, configEntries, time, ...fake, run };
};

const sessionsOf = (store: MemoryStortinget) =>
  store.sessions().then((all) => all.map((s) => s.session));

describe('the data.stortinget.no sync', () => {
  it("fetches a written question's answer by NSporsmalId, never by the old sporsmalid", async () => {
    const { run, asked, store } = setup();

    expect((await run({ missingOnly: true })).ok).toBe(true);

    const questionUrls = asked.filter((u) => u.includes('enkeltsporsmal'));
    expect(questionUrls).toContain(
      `https://data.stortinget.no/eksport/enkeltsporsmal?NSporsmalId=${q1779.id}&format=json`,
    );
    expect(questionUrls.some((u) => /[?&]sporsmalid=/.test(u))).toBe(false);
    const kept = await store.question({ session: '2024-2025', number: 1779 });
    expect(kept?.id).toBe(104211);
    expect(kept?.answer).toContain('80 prosent');
  });

  it('keeps a stored session when its read fails, is cut short or changes layout', async () => {
    let mode: 'good' | 'fail' | 'short' | 'layout' = 'good';
    const data = twoSessions();
    const { run, store } = setup(data, (url) => {
      if (mode === 'fail' && url.includes('sak?sakid=103874')) return { status: 503 };
      if (mode === 'layout' && url.includes('skriftligesporsmal?'))
        return { status: 200, body: JSON.stringify({ questions: [] }) };
      if (mode === 'short' && url.includes(`enkeltsporsmal?NSporsmalId=${q12.id}`))
        return { status: 200, body: '{"id": 104211' };
      return undefined;
    });
    await run({ missingOnly: true });
    const before = await store.question({ id: q12.id });
    const caseBefore = await store.caseById(c103874.id);
    const sessionsBefore = await store.sessions();
    // The previous session, which each night reads again.
    data.sessions['2025-2026'] = {
      questions: [{ ...q12, answered: '2026-11-01T10:00:00Z', answer: 'Et nytt svar.' }],
      cases: [{ ...c103874, updated: '2026-11-02T10:00:00Z', title: 'Ny tittel' }, c100032],
    };

    for (const failing of ['fail', 'short', 'layout'] as const) {
      mode = failing;
      const result = await run();
      expect(result.ok, failing).toBe(false);
    }

    expect(await store.question({ id: q12.id })).toEqual(before);
    expect(await store.caseById(c103874.id)).toEqual(caseBefore);
    expect((await store.sessions()).find((s) => s.session === '2025-2026')).toEqual(
      sessionsBefore.find((s) => s.session === '2025-2026'),
    );
  });

  it("refuses a session read with fewer than 90 % of the stored session's questions or cases", async () => {
    const data = twoSessions();
    const many = Array.from({ length: 20 }, (_, i) => ({
      ...q1501,
      id: 200000 + i,
      number: 2000 + i,
    }));
    sessionOf(data, '2025-2026').questions = many;
    const { run, store } = setup(data);
    await run({ missingOnly: true });
    expect((await store.stamps('2025-2026')).questions.size).toBe(20);

    sessionOf(data, '2025-2026').questions = many.slice(0, 17);
    const result = await run();

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/2025-2026.*17.*fewer than 18/);
    expect((await store.stamps('2025-2026')).questions.size).toBe(20);

    sessionOf(data, '2025-2026').questions = many.slice(0, 18);
    expect((await run()).ok).toBe(true);
    expect((await store.stamps('2025-2026')).questions.size).toBe(18);
  });

  it('fills sessions from 2011-2012 newest first at worker start, and goes on from the first session not stored', async () => {
    const data: FakeStortinget = {
      current: '2013-2014',
      sessions: {
        '2010-2011': { cases: [], questions: [{ ...q1501, id: 1 }] },
        '2011-2012': { cases: [], questions: [{ ...q1501, id: 2 }] },
        '2012-2013': { cases: [], questions: [{ ...q1501, id: 3 }] },
        '2013-2014': { cases: [], questions: [{ ...q1501, id: 4 }] },
        '2014-2015': { cases: [], questions: [] },
      },
    };
    let failOld = true;
    const { run, store, asked } = setup(data, (url) =>
      failOld && url.includes('sesjonid=2011-2012') ? { status: 503 } : undefined,
    );

    const first = await run({ missingOnly: true });

    const listed = asked
      .filter((u) => u.includes('saker?'))
      .map((u) => new URL(u).searchParams.get('sesjonid'));
    expect(listed).toEqual(['2013-2014', '2012-2013', '2011-2012']);
    expect(first.ok).toBe(false);
    expect(await sessionsOf(store)).toEqual(['2012-2013', '2013-2014']);

    failOld = false;
    asked.length = 0;
    expect((await run({ missingOnly: true })).ok).toBe(true);
    expect(
      asked.filter((u) => u.includes('saker?')).map((u) => new URL(u).searchParams.get('sesjonid')),
    ).toEqual(['2011-2012']);
    expect(await sessionsOf(store)).toEqual(['2011-2012', '2012-2013', '2013-2014']);
  });

  it('re-reads the current and previous session each night, fetching only questions new or newly answered and cases whose sist_oppdatert_dato moved', async () => {
    const data = twoSessions();
    const { run, asked, store } = setup(data);
    await run({ missingOnly: true });
    const newQuestion = { ...q12, id: 109002, number: 13, title: 'Om KI i barnehagen.' };
    const answeredNow = { ...q12, answered: '2025-10-21T12:00:00Z', answer: 'Et svar.' };
    data.sessions['2025-2026'] = {
      cases: [
        { ...c103874, updated: '2026-02-03T23:00:00Z' },
        { ...c100032, updated: '2026-11-30T22:00:00Z' },
      ],
      questions: [answeredNow, newQuestion],
    };
    asked.length = 0;

    expect((await run()).ok).toBe(true);

    const details = asked.filter((u) => /sakid=|NSporsmalId=/.test(u)).sort();
    expect(details).toEqual(
      [
        `https://data.stortinget.no/eksport/enkeltsporsmal?NSporsmalId=${newQuestion.id}&format=json`,
        `https://data.stortinget.no/eksport/enkeltsporsmal?NSporsmalId=${q12.id}&format=json`,
        `https://data.stortinget.no/eksport/sak?sakid=${c100032.id}&format=json`,
        `https://data.stortinget.no/eksport/voteringer?sakid=${c100032.id}&format=json`,
      ].sort(),
    );
    const lists = asked
      .filter((u) => /saker\?|skriftligesporsmal\?/.test(u))
      .map((u) => new URL(u).searchParams.get('sesjonid'));
    expect(new Set(lists)).toEqual(new Set(['2025-2026', '2026-2027']));
    expect((await store.question({ id: q12.id }))?.answer).toBe('Et svar.');
    expect((await store.question({ id: newQuestion.id }))?.number).toBe(13);
  });

  it('never re-reads a session older than the previous one', async () => {
    const data = twoSessions();
    const { run, asked } = setup(data);
    await run({ missingOnly: true });
    asked.length = 0;

    await run();
    await run();

    expect(asked.some((u) => u.includes('2024-2025'))).toBe(false);
  });

  it('removes a stored question the night Stortinget no longer lists it', async () => {
    const data = twoSessions();
    const many = Array.from({ length: 12 }, (_, i) => ({ ...q12, id: 300000 + i, number: i + 1 }));
    sessionOf(data, '2025-2026').questions = many;
    const { run, store } = setup(data);
    await run({ missingOnly: true });
    expect(await store.question({ id: 300003 })).toBeDefined();

    sessionOf(data, '2025-2026').questions = many.filter((q) => q.id !== 300003);
    expect((await run()).ok).toBe(true);

    expect(await store.question({ id: 300003 })).toBeUndefined();
    expect(await store.question({ id: 300004 })).toBeDefined();
  });

  it('waits and retries after a 429, and keeps under 100 calls a minute', async () => {
    let refused = 0;
    const calls: number[] = [];
    let clock: () => Date = () => new Date();
    const { run, time, store } = setup(twoSessions(), (url) => {
      calls.push(clock().getTime());
      if (url.includes(`NSporsmalId=${q1779.id}`) && refused < 2) {
        refused += 1;
        return { status: 429 };
      }
      return undefined;
    });
    clock = time.now;

    const result = await run({ missingOnly: true });

    expect(result.ok).toBe(true);
    expect(refused).toBe(2);
    expect(time.waits.filter((w) => w >= 60_000)).toHaveLength(2);
    expect((await store.question({ id: q1779.id }))?.answer).toContain('80 prosent');
    expect(calls.length).toBeGreaterThan(10);
    for (const at of calls)
      expect(calls.filter((c) => c >= at && c < at + 60_000).length).toBeLessThan(100);
  });

  it('reaches only data.stortinget.no and never reads hearing submissions', async () => {
    const { run, asked, hosts } = setup();

    await run({ missingOnly: true });
    await run();

    expect(new Set(hosts)).toEqual(new Set(['data.stortinget.no']));
    expect(asked.every((u) => new URL(u).hostname === 'data.stortinget.no')).toBe(true);
    expect(asked.some((u) => /horing/i.test(u))).toBe(false);
  });

  it('counts failed nights, and only nights: a start fill never counts toward stale', async () => {
    let failing = true;
    const { run, configEntries } = setup(twoSessions(), (url) =>
      failing && url.includes('sesjoner') ? { status: 503 } : undefined,
    );
    const stale: StortingetSync[] = [];

    await run({ missingOnly: true, onStale: (s) => stale.push(s) });
    expect(await latestStortingetSync(configEntries)).toBeUndefined();
    await run({ onStale: (s) => stale.push(s) });
    expect(stale).toHaveLength(0);
    await run({ onStale: (s) => stale.push(s) });
    expect(stale).toHaveLength(1);
    expect(stale[0]).toMatchObject({ failedNights: 2 });

    failing = false;
    expect((await run()).ok).toBe(true);
    expect(await latestStortingetSync(configEntries)).toMatchObject({ failedNights: 0 });
  });
  it('keeps at least 650 ms between calls over more than 100 calls', async () => {
    const data = twoSessions();
    sessionOf(data, '2025-2026').questions = Array.from({ length: 120 }, (_, i) => ({
      ...q12,
      id: 500000 + i,
      number: i + 1,
    }));
    const calls: number[] = [];
    let clock: () => Date = () => new Date();
    const { run, time } = setup(data, () => {
      calls.push(clock().getTime());
      return undefined;
    });
    clock = time.now;

    expect((await run({ missingOnly: true })).ok).toBe(true);

    expect(calls.length).toBeGreaterThan(100);
    const gaps = calls.slice(1).map((at, i) => at - (calls[i] as number));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(650);
  });

  it('gives up after five retries on 429', async () => {
    let refused = 0;
    const { run, time } = setup(twoSessions(), (url) => {
      if (url.includes(`NSporsmalId=${q1779.id}`)) {
        refused += 1;
        return { status: 429 };
      }
      return undefined;
    });

    const result = await run({ missingOnly: true });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/HTTP 429/);
    expect(refused).toBe(6);
    expect(time.waits.filter((w) => w >= 60_000)).toHaveLength(5);
  });

  it('counts failed nights only from the current and previous session, and logs an old session that fails on its own', async () => {
    const data = twoSessions();
    const { run, store, configEntries } = setup(data);
    await run({ missingOnly: true });
    // 2023-2024 is listed from now on, never stored, and every read of it fails.
    data.sessions['2023-2024'] = { cases: [], questions: [] };
    const failing = setup(data, (url) =>
      url.includes('sesjonid=2023-2024') ? { status: 503 } : undefined,
    );
    const stale: StortingetSync[] = [];
    const sessions: { session: string; ok: boolean }[] = [];
    const night = () =>
      syncStortinget({
        configEntries,
        store,
        guard: failing.guard,
        now: failing.time.now,
        sleep: failing.time.sleep,
        onStale: (s) => stale.push(s),
        onSession: (session, r) => sessions.push({ session, ok: r.ok }),
      });

    await night();
    await night();
    await night();

    expect(stale).toHaveLength(0);
    expect(sessions).toContainEqual({ session: '2023-2024', ok: false });
    expect(await latestStortingetSync(configEntries)).toMatchObject({ failedNights: 0 });
    expect((await latestStortingetSync(configEntries))?.lastGood).toBeDefined();
  });

  it('stops before the next call once the lease is lost', async () => {
    let held = true;
    let calls = 0;
    const { run, store } = setup(twoSessions(), () => {
      calls += 1;
      if (calls === 2) held = false;
      return undefined;
    });

    const result = await run({ missingOnly: true, held: () => held });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/lease/);
    expect(calls).toBe(2);
    expect(await store.sessions()).toEqual([]);
  });
  it('strips nested markup completely, keeping the text', () => {
    expect(plainText('<b<i>>Om KI</b> i skolen')).toBe('Om KI i skolen');
    expect(plainText('Svar:<br/>Ja &amp; nei')).toBe('Svar:\nJa & nei');
  });
  it('fails the night when the session list leaves out the current or the previous session', async () => {
    let listed: string[] | undefined;
    const { run, configEntries, asked } = setup(twoSessions(), (url) =>
      listed && url.includes('sesjoner?')
        ? {
            status: 200,
            body: JSON.stringify({
              innevaerende_sesjon: { id: '2026-2027' },
              sesjoner_liste: listed.map((id) => ({ id })),
            }),
          }
        : undefined,
    );
    await run({ missingOnly: true });

    for (const list of [[], ['2026-2027', '2024-2025']]) {
      listed = list;
      asked.length = 0;
      const result = await run();

      expect(result.ok, list.join()).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/session list/);
      expect(asked.some((u) => u.includes('saker?'))).toBe(false);
    }
    expect(await latestStortingetSync(configEntries)).toMatchObject({ failedNights: 2 });
  });

  it("keeps a stored question when its answer comes back without the question's or the answer's field", async () => {
    let broken = false;
    const data = twoSessions();
    const { run, store } = setup(data, (url) =>
      broken && url.includes(`NSporsmalId=${q12.id}`)
        ? { status: 200, body: JSON.stringify({ id: q12.id, sporsmal_nummer: q12.number }) }
        : undefined,
    );
    await run({ missingOnly: true });
    const before = await store.question({ id: q12.id });
    sessionOf(data, '2025-2026').questions = [
      { ...q12, answered: '2026-11-01T10:00:00Z', answer: 'Et nytt svar.' },
    ];
    broken = true;

    const result = await run();

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/layout changed/);
    expect(await store.question({ id: q12.id })).toEqual(before);
  });
});
