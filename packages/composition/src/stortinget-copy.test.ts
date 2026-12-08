import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostPacer, stortingetListing, type ListedDocument } from '@genai/ingest';
import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { stortingetCopy } from './stortinget-copy.js';
import { MemoryStortinget } from './stortinget-store.js';
import { syncStortinget } from './stortinget-sync.js';
import {
  c103874,
  fakeTime,
  q12,
  q1779,
  stortingetGuard,
  twoSessions,
} from './stortinget.test-utils.js';

const sessions = Array.from({ length: 16 }, (_, i) => `${2026 - i}-${2027 - i}`);
const code = (session: string) => `${session.slice(0, 4)}${session.slice(7, 9)}`;

/** Stortinget with every session from 2011-2012 and one innstilling in each, Innst. 81 S too. */
const everySession = (url: string) => {
  const u = new URL(url);
  const json = (value: unknown) => ({ status: 200, body: JSON.stringify(value) });
  if (u.pathname.endsWith('/sesjoner'))
    return json({
      innevaerende_sesjon: { id: '2026-2027' },
      sesjoner_liste: sessions.map((id) => ({ id })),
    });
  if (u.pathname.endsWith('/publikasjoner')) {
    const session = u.searchParams.get('sesjonid') ?? '';
    const ids = [
      `inns-${code(session)}-001s`,
      ...(session === '2025-2026' ? ['inns-202526-081s'] : []),
    ];
    return json({
      sesjon_id: session,
      publikasjoner_liste: ids.map((id) => ({
        id,
        tittel: id,
        publikasjonformat_liste: ['HTML', 'XML'],
        tilgjengelig_dato: '/Date(1759847944000+0200)/',
      })),
    });
  }
  return undefined;
};

/**
 * A clock whose sleeps end in the order they are due, so two callers that wait at once are timed as
 * they would be: each wakes when the clock reaches its time, not when the other's sleep moves it.
 */
const virtualClock = () => {
  let at = Date.parse('2026-12-05T02:10:00Z');
  const timers: { due: number; done: () => void }[] = [];
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    now: () => new Date(at),
    sleep: (ms: number) =>
      new Promise<void>((done) => {
        timers.push({ due: at + ms, done });
      }),
    run: async <T>(work: Promise<T>): Promise<T> => {
      let finished = false;
      const result = work.finally(() => {
        finished = true;
      });
      for (let idle = 0; !finished && idle < 100;) {
        await settle();
        if (finished) break;
        timers.sort((a, b) => a.due - b.due);
        const next = timers.shift();
        if (!next) {
          idle += 1;
          continue;
        }
        at = Math.max(at, next.due);
        next.done();
      }
      return result;
    },
  };
};

describe("the stortinget source on stortinget@1's copy", () => {
  it("the tool's sync and the stortinget source share one pacer, one call per 650 ms", async () => {
    const store = new MemoryStortinget();
    const time = virtualClock();
    const calls: { at: number; by: string }[] = [];
    const { guard } = stortingetGuard(twoSessions(), everySession);
    const pacer = hostPacer({
      now: () => time.now().getTime(),
      sleep: time.sleep,
      readRobots: async () => undefined,
    });
    const through = (by: string): typeof guard => ({
      request: async (allow, url, init) => {
        calls.push({ at: time.now().getTime(), by });
        return guard.request(allow, url, init);
      },
    });
    // The copy holds every session first, so the source's listing is complete.
    await time.run(
      syncStortinget({
        configEntries: new InMemoryConfigEntryStore(),
        store,
        guard,
        now: time.now,
        sleep: time.sleep,
        missingOnly: true,
      }),
    );
    const sourceGuard = through('source');
    const listing = stortingetListing(
      { kind: 'stortinget' },
      {
        access: {
          copy: stortingetCopy(store),
          pacer,
          request: (url) =>
            sourceGuard.request([{ host: 'data.stortinget.no', port: 443 }], url, {
              method: 'GET',
            }),
        },
        signal: new AbortController().signal,
      },
    );
    const listed: ListedDocument[] = [];

    const [sync] = await time.run(
      Promise.all([
        syncStortinget({
          configEntries: new InMemoryConfigEntryStore(),
          store,
          guard: through('sync'),
          now: time.now,
          sleep: time.sleep,
          pacer,
        }),
        (async () => {
          for await (const doc of listing.documents()) listed.push(doc);
        })(),
      ]),
    );

    expect(sync.ok).toBe(true);
    expect(listing.complete()).toBe(true);
    expect(listed.length).toBeGreaterThan(16);
    expect(new Set(calls.map((c) => c.by))).toEqual(new Set(['sync', 'source']));
    const times = calls.map((c) => c.at).sort((a, b) => a - b);
    const gaps = times.slice(1).map((at, i) => at - (times[i] as number));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(650);
  });

  it("links an innstilling to its case and committee from Stortinget's real answer for case 103874", async () => {
    // data.stortinget.no/eksport/sak?sakid=103874&format=json as served on 8 December 2026.
    const real = readFileSync(
      join(import.meta.dirname, 'fixtures', 'stortinget', 'sak-103874.json'),
      'utf8',
    );
    const store = new MemoryStortinget();
    const time = fakeTime();
    const { guard } = stortingetGuard(twoSessions(), (url) =>
      url.includes('/eksport/sak?') && url.includes('sakid=103874')
        ? { status: 200, body: real }
        : undefined,
    );
    await syncStortinget({
      configEntries: new InMemoryConfigEntryStore(),
      store,
      guard,
      now: time.now,
      sleep: time.sleep,
      missingOnly: true,
    });
    const listing = stortingetListing(
      { kind: 'stortinget' },
      {
        access: {
          copy: stortingetCopy(store),
          pacer: hostPacer({
            now: () => time.now().getTime(),
            sleep: time.sleep,
            readRobots: async () => undefined,
          }),
          request: async (url) => everySession(url) ?? { status: 404, body: '' },
        },
        signal: new AbortController().signal,
      },
    );
    const listed: ListedDocument[] = [];
    for await (const doc of listing.documents()) listed.push(doc);

    const inns81 = listed.find((d) => (d.record as { id?: string }).id === 'inns-202526-081s');
    expect(inns81?.record).toMatchObject({
      fields: { case_id: '103874', committee: 'Kontroll- og konstitusjonskomiteen' },
    });
  });

  it("reads the copy's case links, its answered questions and a question's text", async () => {
    const store = new MemoryStortinget();
    const time = fakeTime();
    await syncStortinget({
      configEntries: new InMemoryConfigEntryStore(),
      store,
      guard: stortingetGuard(twoSessions()).guard,
      now: time.now,
      sleep: time.sleep,
      missingOnly: true,
    });
    const copy = stortingetCopy(store);

    expect(await copy.caseLinks()).toContainEqual({
      caseId: c103874.id,
      committee: 'Kontroll- og konstitusjonskomiteen',
      urls: [
        'https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/2025-2026/inns-202526-081s/',
      ],
    });
    const answered = await copy.answeredQuestions();
    expect(answered.map((q) => q.id)).toContain(q1779.id);
    expect(answered.every((q) => q.answered)).toBe(true);
    expect(answered).not.toContainEqual(expect.objectContaining({ answer: expect.anything() }));
    const text = await copy.question(q12.id);
    expect(text?.url).toBe(
      `https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=${q12.id}`,
    );
    expect(text?.askedBy).not.toHaveProperty('id');
  });
});
