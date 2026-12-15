import {
  accountsMonthUrl,
  brregUnitsUrl,
  InMemoryConfigEntryStore,
  latestAccounts,
  latestRegister,
  syncRegister,
  type GuardedRequest,
  type KudosActorPages,
} from '@genai/composition';
import {
  accountsMonthFixture,
  registerFixture,
} from '@genai/composition/state-register.test-utils';
import { describe, expect, it } from 'vitest';
import {
  accountsYearUrl,
  appropriationsUrl,
  latestAccountsSync,
  MemoryStateAccounts,
  syncAccounts,
} from '@genai/composition';
import { dfoFiles, dfoGuard } from '@genai/composition/state-accounts.test-utils';
import { afterRegisterSync, syncRegisterAtStart } from './state-register-job.js';

const now = () => new Date('2026-11-17T01:40:00Z');

/** Answers from the fixtures, minus any URL left out; records what was asked. */
const guardFor = (leaveOut: string[] = []) => {
  const asked: string[] = [];
  const guard: GuardedRequest = {
    request: async (_allow, url) => {
      asked.push(url);
      if (leaveOut.includes(url)) return { status: 503, body: '' };
      const answer = registerFixture[url] ?? accountsMonthFixture[url];
      if (answer === undefined) return { status: 404, body: '' };
      return typeof answer === 'string'
        ? { status: 200, body: answer }
        : { status: 200, body: '', bytes: answer };
    },
  };
  return { guard, asked };
};

const kudosFor = () => {
  const pages: number[] = [];
  const kudos: KudosActorPages = {
    actors: async (n) => {
      pages.push(n);
      return { data: [], meta: { current_page: 1, last_page: 1 } };
    },
  };
  return { kudos, pages };
};

const lease = (held: boolean) => ({ tryAcquire: async () => held });
const log = () => undefined;

describe('the state register job in the worker', () => {
  it('reads the register at start only when none is stored and the lease is held', async () => {
    const fresh = new InMemoryConfigEntryStore();
    const withoutLease = new InMemoryConfigEntryStore();
    const known = new InMemoryConfigEntryStore();
    await syncRegister({ configEntries: known, guard: guardFor().guard, now });
    const runs = [
      { configEntries: fresh, held: true, ...guardFor() },
      { configEntries: withoutLease, held: false, ...guardFor() },
      { configEntries: known, held: true, ...guardFor() },
    ];

    for (const run of runs)
      await syncRegisterAtStart({
        configEntries: run.configEntries,
        guard: run.guard,
        kudos: kudosFor().kudos,
        lease: lease(run.held),
        now,
        log,
        years: [],
      });

    expect(runs.map((r) => r.asked.includes(brregUnitsUrl('STAT', 0)))).toEqual([
      true,
      false,
      false,
    ]);
    expect(await latestRegister(fresh)).toBeDefined();
    expect(await latestRegister(withoutLease)).toBeUndefined();
  });

  it('reads the state accounts and the KUDOS names only after a good register sync', async () => {
    const failed = { configEntries: new InMemoryConfigEntryStore(), ...guardFor(), ...kudosFor() };
    const good = { configEntries: new InMemoryConfigEntryStore(), ...guardFor(), ...kudosFor() };

    for (const [run, ok] of [
      [failed, false],
      [good, true],
    ] as const)
      await afterRegisterSync({
        configEntries: run.configEntries,
        guard: run.guard,
        kudos: run.kudos,
        now,
        log,
        years: [],
      })({ ok });

    expect(failed.asked).not.toContain(accountsMonthUrl);
    expect(failed.pages).toEqual([]);
    expect(good.asked).toContain(accountsMonthUrl);
    expect((await latestAccounts(good.configEntries, 'month'))?.period).toBe('202609');
  });

  it('at worker start one replica under the lease fills every year the table lacks', async () => {
    const registered = async () => {
      const configEntries = new InMemoryConfigEntryStore();
      await syncRegister({ configEntries, guard: guardFor().guard, now });
      await syncAccounts({ configEntries, guard: dfoGuard(dfoFiles()).guard, now, years: [] });
      return configEntries;
    };
    const holder = { configEntries: await registered(), store: new MemoryStateAccounts() };
    const other = { configEntries: await registered(), store: new MemoryStateAccounts() };
    const runs = [
      { ...holder, held: true, ...dfoGuard(dfoFiles()) },
      { ...other, held: false, ...dfoGuard(dfoFiles()) },
    ];

    for (const run of runs)
      await syncRegisterAtStart({
        configEntries: run.configEntries,
        stateAccounts: run.store,
        guard: run.guard,
        kudos: kudosFor().kudos,
        lease: lease(run.held),
        now,
        log,
        years: [2023, 2024, 2025],
      });
    const again = dfoGuard(dfoFiles());
    await syncRegisterAtStart({
      configEntries: holder.configEntries,
      stateAccounts: holder.store,
      guard: again.guard,
      kudos: kudosFor().kudos,
      lease: lease(true),
      now,
      log,
      years: [2023, 2024, 2025],
    });

    expect(runs[0]?.asked).toEqual([
      accountsYearUrl(2023),
      accountsYearUrl(2024),
      accountsYearUrl(2025),
      appropriationsUrl,
    ]);
    expect((await holder.store.years()).map((y) => y.year)).toEqual([2023, 2024, 2025]);
    expect(runs[1]?.asked).toEqual([]);
    expect(await other.store.years()).toEqual([]);
    expect(again.asked).toEqual([]);
  });

  it('after two failed nights the worker logs state accounts stale with lastGood and failedNights', async () => {
    const configEntries = new InMemoryConfigEntryStore();
    const stateAccounts = new MemoryStateAccounts();
    const lines: [string, Record<string, unknown> | undefined][] = [];
    const nightAt = async (iso: string, failing?: Set<string>) =>
      afterRegisterSync({
        configEntries,
        stateAccounts,
        guard: dfoGuard(dfoFiles(), failing).guard,
        kudos: kudosFor().kudos,
        now: () => new Date(iso),
        log: (msg, extra) => lines.push([msg, extra]),
        years: [2023, 2024, 2025],
      })({ ok: true });
    const failing = new Set([accountsYearUrl(2025)]);

    await nightAt('2025-11-17T01:40:00Z');
    await nightAt('2025-11-18T01:40:00Z', failing);
    await nightAt('2025-11-19T01:40:00Z', failing);

    expect(lines.filter(([msg]) => msg === 'state accounts stale')).toEqual([
      [
        'state accounts stale',
        {
          lastGood: '2025-11-17T01:40:00.000Z',
          failedNights: 2,
          error: expect.stringContaining('HTTP 503'),
        },
      ],
    ]);
  });

  it('a read at worker start does not count toward stale, on a new database too', async () => {
    const configEntries = new InMemoryConfigEntryStore();
    const stateAccounts = new MemoryStateAccounts();
    const { guard: register } = guardFor();
    const { guard: dfo } = dfoGuard(dfoFiles(), new Set([appropriationsUrl]));
    const guard: GuardedRequest = {
      request: async (hosts, url, init) =>
        url.includes('dfo.no') ? dfo.request(hosts, url, init) : register.request(hosts, url, init),
    };

    await syncRegisterAtStart({
      configEntries,
      stateAccounts,
      guard,
      kudos: kudosFor().kudos,
      lease: lease(true),
      now,
      log,
      years: [2023, 2024, 2025],
    });

    expect(await latestRegister(configEntries)).toBeDefined();
    expect((await stateAccounts.years()).map((y) => y.year)).toEqual([2023, 2024, 2025]);
    expect(await latestAccountsSync(configEntries)).toBeUndefined();
  });

  it('at worker start a replica waits for the lease while the replica it replaces still holds it', async () => {
    const configEntries = new InMemoryConfigEntryStore();
    await syncRegister({ configEntries, guard: guardFor().guard, now });
    await syncAccounts({ configEntries, guard: dfoGuard(dfoFiles()).guard, now, years: [] });
    const stateAccounts = new MemoryStateAccounts();
    const answers = [false, false, true];
    let waits = 0;

    await syncRegisterAtStart({
      configEntries,
      stateAccounts,
      guard: dfoGuard(dfoFiles()).guard,
      kudos: kudosFor().kudos,
      lease: { tryAcquire: async () => answers.shift() ?? false },
      leaseRetry: {
        times: 5,
        wait: async () => {
          waits += 1;
        },
      },
      now,
      log,
      years: [2023, 2024, 2025],
    });

    expect(waits).toBe(2);
    expect((await stateAccounts.years()).map((y) => y.year)).toEqual([2023, 2024, 2025]);
  });
});
