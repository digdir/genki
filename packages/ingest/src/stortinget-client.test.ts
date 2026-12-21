import { describe, expect, it } from 'vitest';
import { hostPacer } from './host-pacer.js';
import { stortingetClient, type StortingetRequest } from './stortinget-client.js';

/** A pacer on a fake clock that only its sleeps move. */
const fakeClock = () => {
  let at = 0;
  const sleep = async (ms: number) => {
    at += ms;
  };
  return {
    now: () => at,
    sleep,
    pacer: hostPacer({ now: () => at, sleep, random: () => 0, readRobots: async () => undefined }),
  };
};

describe('the Stortinget client', () => {
  it('a 429 holds data.stortinget.no for every caller on the same pacer', async () => {
    const clock = fakeClock();
    const refusing: StortingetRequest = async () => ({ status: 429, body: '' });
    const asked: number[] = [];
    const answering: StortingetRequest = async () => {
      asked.push(clock.now());
      return { status: 200, body: '{}' };
    };
    const sync = stortingetClient({ request: refusing, pacer: clock.pacer });
    const source = stortingetClient({ request: answering, pacer: clock.pacer });

    await expect(sync.json('sesjoner', {})).rejects.toThrow(/HTTP 429/);
    const refusedAt = clock.now();
    await source.json('publikasjoner', { sesjonid: '2025-2026' });

    expect(asked[0]).toBeGreaterThanOrEqual(refusedAt + 60_000);
  });

  it('a refusal from data.stortinget.no carries its status code and host, never the path', async () => {
    const clock = fakeClock();
    const missing: StortingetRequest = async () => ({ status: 404, body: '' });
    const client = stortingetClient({ request: missing, pacer: clock.pacer });
    await expect(client.json('publikasjoner', { sesjonid: '2025-2026' })).rejects.toMatchObject({
      name: 'HttpStatusError',
      code: 'http_404',
      status: 404,
      host: 'data.stortinget.no',
    });
  });
});
