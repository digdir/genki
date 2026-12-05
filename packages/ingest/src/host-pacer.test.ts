import { describe, expect, it } from 'vitest';
import {
  crawlDelayOf,
  hostPacer,
  robotsKeptMs,
  type HostPacerOptions,
  type HostWait,
} from './host-pacer.js';
import { HttpStatusError } from './website.js';

const clocked = (options: Partial<HostPacerOptions> = {}) => {
  let clock = 0;
  const waits: HostWait[] = [];
  const robotsRead: string[] = [];
  const pacer = hostPacer({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    random: () => 1,
    readRobots: async (host) => {
      robotsRead.push(host);
      return undefined;
    },
    onWait: (wait) => waits.push(wait),
    ...options,
  });
  const times: Record<string, number[]> = {};
  const request = async (url: string, paceMs?: number) => {
    await pacer.take(url, paceMs ? { paceMs } : {});
    const host = new URL(url).hostname;
    (times[host] ??= []).push(clock);
  };
  return {
    pacer,
    times,
    waits,
    robotsRead,
    request,
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

const gaps = (times: number[] = []) => times.slice(1).map((t, i) => t - (times[i] as number));

const refusal = (status: number, retryAfter?: string) =>
  new HttpStatusError(status, `Website answered HTTP ${status}`, retryAfter);

describe('host pacer', () => {
  it('eight jobs on one host get one request a second between them', async () => {
    const { request, times } = clocked();
    await Promise.all(
      Array.from({ length: 8 }, (_, job) =>
        Promise.all([1, 2, 3].map((page) => request(`https://www.regjeringen.no/${job}/${page}`))),
      ),
    );
    expect(times['www.regjeringen.no']).toHaveLength(24);
    for (const gap of gaps(times['www.regjeringen.no'])) expect(gap).toBeGreaterThanOrEqual(1000);
  });

  it('two hosts do not wait for each other', async () => {
    const { request, times, now } = clocked();
    await Promise.all([
      ...[1, 2, 3].map((page) => request(`https://www.regjeringen.no/${page}`)),
      ...[1, 2, 3].map((page) => request(`https://www.digdir.no/${page}`)),
    ]);
    // Each host: one slot for robots.txt and three pages, a second apart, side by side.
    expect(now()).toBe(3000);
    expect(gaps(times['www.digdir.no'])).toEqual([1000, 1000]);
  });

  it('a Retry-After from one job holds the host for all jobs', async () => {
    const { pacer, request, times, now } = clocked();
    await request('https://www.regjeringen.no/a');
    pacer.refused('https://www.regjeringen.no/a', refusal(429, '120'), 0);
    const held = now();
    await Promise.all([
      request('https://www.regjeringen.no/b'),
      request('https://www.regjeringen.no/c'),
    ]);
    const [, b, c] = times['www.regjeringen.no'] ?? [];
    expect(b).toBeGreaterThanOrEqual(held + 120_000);
    expect(c).toBeGreaterThanOrEqual(held + 121_000);
  });

  it('a 429 or 503 without Retry-After holds the host with the Kudos downloads’ backoff', async () => {
    const { pacer } = clocked();
    const url = 'https://www.regjeringen.no/a';
    // With the jitter at its top: 5 s, then doubling up to two minutes.
    expect(pacer.refused(url, refusal(503), 0)).toBe(5_000);
    expect(pacer.refused(url, refusal(429), 0)).toBe(10_000);
    expect(pacer.refused(url, refusal(503), 0)).toBe(20_000);
    pacer.served(url);
    expect(pacer.refused(url, refusal(503), 0)).toBe(5_000);
  });

  it('a longer Crawl-delay in robots.txt is used', async () => {
    const { request, times } = clocked({
      readRobots: async () => 'User-agent: *\nCrawl-delay: 5\nDisallow: /sok?\n',
    });
    await Promise.all([1, 2, 3].map((page) => request(`https://www.example.no/${page}`)));
    expect(gaps(times['www.example.no'])).toEqual([5000, 5000]);
  });

  it('a Crawl-delay over 60 seconds counts as 60', async () => {
    expect(crawlDelayOf('User-agent: *\nCrawl-delay: 3600\n')).toBe(60_000);
    expect(
      crawlDelayOf('User-agent: googlebot\nCrawl-delay: 30\n\nUser-agent: *\nAllow: /\n'),
    ).toBe(undefined);
    const { request, times } = clocked({
      readRobots: async () => 'User-agent: *\nCrawl-delay: 3600',
    });
    await Promise.all([1, 2].map((page) => request(`https://www.example.no/${page}`)));
    expect(gaps(times['www.example.no'])).toEqual([60_000]);
  });

  it('a host without robots.txt keeps one request a second', async () => {
    const { request, times } = clocked({ readRobots: async () => undefined });
    await Promise.all([1, 2, 3].map((page) => request(`https://www.example.no/${page}`)));
    expect(gaps(times['www.example.no'])).toEqual([1000, 1000]);
  });

  it('robots.txt is read once per host and again after 24 hours', async () => {
    const { request, robotsRead, advance } = clocked();
    await request('https://www.example.no/1');
    await request('https://www.example.no/2');
    await request('https://www.digdir.no/1');
    expect(robotsRead).toEqual(['www.example.no', 'www.digdir.no']);
    advance(robotsKeptMs);
    await request('https://www.example.no/3');
    expect(robotsRead).toEqual(['www.example.no', 'www.digdir.no', 'www.example.no']);
  });

  it('a request held more than 10 minutes fails and the job is retried by the queue', () => {
    const { pacer } = clocked();
    const url = 'https://www.regjeringen.no/a';
    const held = pacer.refused(url, refusal(429, '300'), 0);
    expect(held).toBe(300_000);
    const third = refusal(429, '301');
    // The job fails with the refusal itself, and the queue's own retry takes it later.
    expect(() => pacer.refused(url, third, held)).toThrow(third);
  });

  it("a pipeline's pace slows only its own requests", async () => {
    const { request, times } = clocked();
    await request('https://www.example.no/robots-slot');
    await request('https://www.example.no/slow-1', 5000);
    const slowAt = times['www.example.no']?.at(-1) as number;
    await request('https://www.example.no/fast');
    await request('https://www.example.no/slow-2', 5000);
    const [, , fast, slow2] = times['www.example.no'] ?? [];
    expect(fast).toBe(slowAt + 1000);
    expect(slow2).toBe((fast as number) + 5000);
  });

  it('the worker logs a wait over 10 seconds and every hold with the host only', async () => {
    const { pacer, request, waits } = clocked({
      readRobots: async () => 'User-agent: *\nCrawl-delay: 20',
    });
    await request('https://www.example.no/a?q=secret');
    await Promise.all([1, 2].map((page) => request(`https://www.example.no/p/${page}`)));
    pacer.refused('https://www.example.no/b?token=x', refusal(503, '7'), 0);
    // Short queueing stays quiet; a one-second queue at a fast host logs nothing.
    const quiet = clocked();
    await Promise.all([1, 2, 3].map((page) => quiet.request(`https://www.digdir.no/${page}`)));
    expect(quiet.waits).toEqual([]);

    expect(waits.map((w) => w.cause)).toEqual(['crawl-delay', 'turn', 'turn', 'turn', 'HTTP 503']);
    for (const wait of waits) {
      expect(Object.keys(wait).sort()).toEqual(['cause', 'host', 'waitMs']);
      expect(wait.host).toBe('www.example.no');
    }
    expect(JSON.stringify(waits)).not.toMatch(/secret|token|\/p\//);
  });
});
