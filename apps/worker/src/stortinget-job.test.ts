import { InMemoryConfigEntryStore, MemoryStortinget } from '@genai/composition';
import { fakeTime, stortingetGuard, twoSessions } from '@genai/composition/stortinget.test-utils';
import { describe, expect, it } from 'vitest';
import { stortingetJob } from './stortinget-job.js';

const setup = (failing: () => boolean, held?: () => boolean) => {
  const lines: { msg: string; extra?: Record<string, unknown> }[] = [];
  const time = fakeTime();
  const store = new MemoryStortinget();
  const job = stortingetJob({
    configEntries: new InMemoryConfigEntryStore(),
    store,
    guard: stortingetGuard(twoSessions(), (url) =>
      failing() && url.includes('sesjoner') ? { status: 503 } : undefined,
    ).guard,
    log: (msg, extra) => lines.push({ msg, ...(extra ? { extra } : {}) }),
    now: time.now,
    sleep: time.sleep,
    ...(held ? { held } : {}),
  });
  return { job, lines, store };
};

describe('the stortinget job in the worker', () => {
  it('logs stortinget stale after two failed nights in a row', async () => {
    let failing = true;
    const { job, lines } = setup(() => failing);
    const stale = () => lines.filter((l) => l.msg === 'stortinget stale');

    await job.atStart();
    await job.nightly();
    expect(stale()).toHaveLength(0);
    await job.nightly();

    expect(stale()).toHaveLength(1);
    expect(stale()[0]?.extra).toMatchObject({
      failedNights: 2,
      error: expect.stringContaining('503'),
    });

    failing = false;
    await job.nightly();
    expect(stale()).toHaveLength(1);
  });

  it('fills at start only on the replica that holds the lease', async () => {
    const held = setup(() => false);
    const other = setup(() => false);

    await held.job.atStart({ tryAcquire: async () => true });
    await other.job.atStart({ tryAcquire: async () => false });

    expect((await held.store.sessions()).map((s) => s.session)).toEqual([
      '2024-2025',
      '2025-2026',
      '2026-2027',
    ]);
    expect(await other.store.sessions()).toEqual([]);
  });

  it('skips a night while the fill still runs', async () => {
    const { job, lines } = setup(() => false);

    await Promise.all([job.atStart(), job.nightly()]);

    expect(lines.filter((l) => l.msg === 'stortinget skipped')).toHaveLength(1);
  });
  it('stops the sync once this replica has lost the lease', async () => {
    const { job, lines, store } = setup(
      () => false,
      () => false,
    );

    await job.atStart({ tryAcquire: async () => true });

    expect(await store.sessions()).toEqual([]);
    expect(lines.find((l) => l.msg === 'stortinget')?.extra).toMatchObject({
      error: expect.stringContaining('lease'),
    });
  });
});
