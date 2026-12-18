import { describe, expect, it } from 'vitest';
import {
  crawlDelayOf,
  hostBlockedMs,
  hostBlockRefusals,
  HostBlocked,
  hostBlockedOf,
  hostPacer,
  robotsKeptMs,
  robotsRetryMs,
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
    readRobots: async (origin) => {
      robotsRead.push(new URL(origin).hostname);
      return undefined;
    },
    onWait: (wait) => waits.push(wait),
    ...options,
  });
  const times: Record<string, number[]> = {};
  const request = async (url: string, paceMs?: number, pipeline?: string) => {
    await pacer.take(url, { ...(paceMs ? { paceMs } : {}), ...(pipeline ? { pipeline } : {}) });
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
  it('gives data.stortinget.no its own gap of 650 ms and every other host one second', async () => {
    const { request, times } = clocked();
    for (let i = 0; i < 4; i++) await request(`https://data.stortinget.no/eksport/sak?sakid=${i}`);
    for (let i = 0; i < 4; i++) await request(`https://www.digdir.no/${i}`);

    expect(gaps(times['data.stortinget.no'])).toEqual([650, 650, 650]);
    expect(gaps(times['www.digdir.no'])).toEqual([1000, 1000, 1000]);
  });

  it('gives www.regjeringen.no its own gap of four seconds', async () => {
    const { request, times } = clocked();
    for (let i = 0; i < 4; i++) await request(`https://www.regjeringen.no/no/${i}`);

    expect(gaps(times['www.regjeringen.no'])).toEqual([4000, 4000, 4000]);
  });

  it('counts a 403 and a 429 among the refusals it reports for its host', () => {
    const { pacer } = clocked();
    const url = 'https://www.example.no/a';
    for (const status of [403, 429, 503]) pacer.refused(url, refusal(status), 0);

    expect(pacer.tally?.()).toEqual([
      { host: 'www.example.no', requests: 0, waitedMs: 0, refused: 3 },
    ]);
  });

  it('a host that refuses ten requests in a row with 403 or 429 is blocked, and its next turn fails without a request', async () => {
    const { pacer, request, times, waits } = clocked();
    const url = 'https://www.example.no/note';
    for (let i = 1; i < hostBlockRefusals; i++) pacer.refused(url, refusal(i % 2 ? 403 : 429), 0);
    let blocked: unknown;
    try {
      pacer.refused(url, refusal(403), 0);
    } catch (error) {
      blocked = error;
    }
    expect(blocked).toBeInstanceOf(HostBlocked);
    expect(blocked).toMatchObject({ host: 'www.example.no', status: 403, refusals: 10 });
    expect(waits.at(-1)).toEqual({
      host: 'www.example.no',
      waitMs: hostBlockedMs,
      cause: 'blocked',
    });

    await expect(request('https://www.example.no/other-note')).rejects.toBeInstanceOf(HostBlocked);
    expect(times['www.example.no']).toBeUndefined();
    // Another host goes on as before.
    await request('https://www.digdir.no/a');
    expect(times['www.digdir.no']).toHaveLength(1);
  });

  it('a blocked host gets one request again once the block is over, and an answer ends the block', async () => {
    const { pacer, request, times, advance } = clocked();
    const url = 'https://www.example.no/note';
    for (let i = 1; i < hostBlockRefusals; i++) pacer.refused(url, refusal(403), 0);
    expect(() => pacer.refused(url, refusal(403), 0)).toThrow(HostBlocked);
    advance(hostBlockedMs);

    await request('https://www.example.no/again');
    expect(times['www.example.no']).toHaveLength(1);
    // Still refused: blocked at once again.
    expect(() => pacer.refused(url, refusal(403), 0)).toThrow(HostBlocked);
    advance(hostBlockedMs);
    await request('https://www.example.no/again');
    pacer.served(url);
    pacer.refused(url, refusal(403), 0);
    await request('https://www.example.no/after');
    expect(times['www.example.no']).toHaveLength(3);
  });

  it('refusals with an answer between them never block the host', () => {
    const { pacer } = clocked();
    const url = 'https://www.example.no/note';
    for (let round = 0; round < 5; round++) {
      for (let i = 1; i < hostBlockRefusals; i++) pacer.refused(url, refusal(403), 0);
      pacer.served(url);
    }
    // A 503 is a busy host, not a block.
    for (let i = 0; i < hostBlockRefusals * 2; i++) pacer.refused(url, refusal(503), 0);
    expect(() => pacer.refused(url, refusal(429), 0)).not.toThrow();
  });

  it("a block's error and log name the host, the status and cf-mitigated, never the path or query", () => {
    const { pacer, waits } = clocked();
    const url = 'https://www.example.no/eos-notatbasen/notatene/secret-note?token=x';
    const refused = new HttpStatusError(
      403,
      `Website answered HTTP 403 for ${url}`,
      undefined,
      'challenge',
    );
    let blocked: unknown;
    for (let i = 0; i < hostBlockRefusals; i++)
      try {
        pacer.refused(url, refused, 0);
      } catch (error) {
        blocked = error;
      }
    expect((blocked as Error).message).toBe(
      'www.example.no refused 10 requests in a row (HTTP 403, cf-mitigated: challenge)',
    );
    expect(waits[0]?.cause).toBe('HTTP 403 cf-mitigated=challenge');
    expect(JSON.stringify(waits) + (blocked as Error).message).not.toMatch(/secret|token|notat/);
  });

  it('finds a block behind the errors that wrap it', () => {
    const block = new HostBlocked('www.example.no', 403, 10);
    expect(hostBlockedOf(new Error('fetch failed', { cause: block }))).toBe(block);
    expect(hostBlockedOf(new Error('other'))).toBeUndefined();
  });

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
      ...[1, 2, 3].map((page) => request(`https://www.example.no/${page}`)),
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
    const { pacer, request, times, now } = clocked();
    const url = 'https://www.regjeringen.no/a';
    await request(url);
    // With the jitter at its top: 5 s, then doubling up to two minutes.
    expect(pacer.refused(url, refusal(503), 0)).toBe(5_000);
    const heldAt = now();
    await request('https://www.regjeringen.no/other-job');
    expect(times['www.regjeringen.no']?.at(-1)).toBeGreaterThanOrEqual(heldAt + 5_000);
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

  it("a robots.txt group naming genki sets genki's Crawl-delay, in place of the group for every client", () => {
    expect(crawlDelayOf('User-agent: genki\nCrawl-delay: 10\n')).toBe(10_000);
    expect(
      crawlDelayOf('User-agent: *\nCrawl-delay: 2\n\nUser-agent: Genki\nCrawl-delay: 10\n'),
    ).toBe(10_000);
    expect(crawlDelayOf('User-agent: genki\nAllow: /\n\nUser-agent: *\nCrawl-delay: 10\n')).toBe(
      undefined,
    );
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

  it('a Retry-After past the limit holds the host for other jobs for the limit, no longer', async () => {
    for (const retryAfter of ['900', '86400']) {
      const { pacer, request, times, now } = clocked();
      await request('https://www.regjeringen.no/a');
      const tooLong = refusal(429, retryAfter);
      expect(() => pacer.refused('https://www.regjeringen.no/a', tooLong, 0)).toThrow(tooLong);
      const refusedAt = now();
      await request('https://www.regjeringen.no/b');
      expect(times['www.regjeringen.no']?.at(-1)).toBe(refusedAt + 600_000);
    }
  });

  it('a robots.txt that answers 503 is read again after five minutes, and a 404 is kept for the day', async () => {
    const answers: Record<string, Response[]> = {
      'www.example.no': [
        new Response('', { status: 503 }),
        new Response('User-agent: *\nCrawl-delay: 5\n'),
      ],
      'www.digdir.no': [
        new Response('', { status: 404 }),
        new Response('User-agent: *\nCrawl-delay: 5\n'),
      ],
    };
    const read: string[] = [];
    const web = {
      resolve: async () => ['93.184.216.34'],
      fetch: (async (url: string | URL | Request) => {
        const host = new URL(String(url)).hostname;
        read.push(host);
        return answers[host]?.shift() ?? new Response('', { status: 404 });
      }) as typeof fetch,
    };
    let clock = 0;
    const pacer = hostPacer({
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    for (const host of ['www.example.no', 'www.digdir.no']) {
      await pacer.take(`https://${host}/1`, { web });
      clock += robotsRetryMs;
      await pacer.take(`https://${host}/2`, { web });
    }
    expect(read).toEqual(['www.example.no', 'www.example.no', 'www.digdir.no']);
  });

  it('a timer that wakes late does not let the next request come early', async () => {
    let clock = 0;
    let late = 50;
    const pacer = hostPacer({
      now: () => clock,
      sleep: async (ms) => {
        clock += ms + late;
        late = 0;
      },
      readRobots: async () => undefined,
    });
    const sent: number[] = [];
    await Promise.all(
      ['a', 'b', 'c'].map(async (page) => {
        await pacer.take(`https://www.example.no/${page}`);
        sent.push(clock);
      }),
    );
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(1000);
  });

  it('a robots.txt read that fails is read again after five minutes, not a day', async () => {
    let reads = 0;
    const { request, times, advance } = clocked({
      readRobots: async () => {
        reads += 1;
        if (reads === 1) throw new Error('robots.txt timed out');
        return 'User-agent: *\nCrawl-delay: 5\n';
      },
    });
    await request('https://www.example.no/1');
    advance(robotsRetryMs);
    await request('https://www.example.no/2');
    await request('https://www.example.no/3');
    expect(reads).toBe(2);
    expect(gaps(times['www.example.no']).at(-1)).toBe(5000);
  });

  it("robots.txt is read from the site's own scheme and port", async () => {
    const read: string[] = [];
    const web = {
      resolve: async () => ['93.184.216.34'],
      fetch: (async (url: string | URL | Request) => {
        read.push(String(url));
        return new Response('User-agent: *\nCrawl-delay: 5\n');
      }) as typeof fetch,
    };
    let clock = 0;
    const sent: number[] = [];
    const pacer = hostPacer({
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    for (const page of [1, 2]) {
      await pacer.take(`http://www.example.no:8080/${page}`, { web });
      sent.push(clock);
    }
    expect(read).toEqual(['http://www.example.no:8080/robots.txt']);
    expect(gaps(sent)).toEqual([5000]);
  });

  it('a job cancelled while it waits in the host queue stops at once', async () => {
    const wakes: (() => void)[] = [];
    const pacer = hostPacer({
      now: () => 0,
      sleep: () => new Promise<void>((resolve) => wakes.push(resolve)),
      readRobots: async () => undefined,
    });
    // The first take waits for its second slot; the second queues behind it.
    void pacer.take('https://www.example.no/a').catch(() => undefined);
    const cancel = new AbortController();
    const queued = pacer.take('https://www.example.no/b', { signal: cancel.signal });
    cancel.abort(new Error('cancelled'));
    const settled = await Promise.race([
      queued.then(
        () => 'resolved',
        () => 'rejected',
      ),
      new Promise((resolve) => setTimeout(() => resolve('still waiting'), 20)),
    ]);
    expect(settled).toBe('rejected');
    for (const wake of wakes) wake();
  });

  it("a pipeline's pace slows only its own requests", async () => {
    const { request, times } = clocked();
    await request('https://www.example.no/robots-slot');
    await request('https://www.example.no/slow-1', 5000, 'slow');
    const slowAt = times['www.example.no']?.at(-1) as number;
    await request('https://www.example.no/fast');
    await request('https://www.example.no/slow-2', 5000, 'slow');
    const [, , fast, slow2] = times['www.example.no'] ?? [];
    expect(fast).toBe(slowAt + 1000);
    expect(slow2).toBe(slowAt + 5000);
  });

  it('a slow pipeline does not hold up another pipeline on the same host', async () => {
    // Timers that fire in time order, so two pipelines really wait side by side.
    let clock = 0;
    const timers: { at: number; wake: () => void }[] = [];
    const pacer = hostPacer({
      now: () => clock,
      sleep: (ms) => new Promise<void>((wake) => timers.push({ at: clock + ms, wake })),
      readRobots: async () => undefined,
    });
    const sent: Record<string, number[]> = { x: [], y: [] };
    const run = async (pipeline: 'x' | 'y', paceMs?: number) => {
      for (const page of [1, 2, 3]) {
        await pacer.take(`https://www.example.no/${pipeline}/${page}`, {
          ...(paceMs ? { paceMs } : {}),
          pipeline,
        });
        sent[pipeline]?.push(clock);
      }
    };
    const both = Promise.all([run('x', 60_000), run('y')]);
    let done = false;
    void both.then(() => (done = true));
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      if (!next) continue;
      clock = Math.max(clock, next.at);
      next.wake();
    }
    // y sends its three pages a second apart, while x keeps a minute between its own.
    expect(Math.max(...(sent.y ?? []))).toBeLessThan(10_000);
    for (const gap of gaps(sent.x)) expect(gap).toBeGreaterThanOrEqual(60_000);
  });

  it('the pacer reports a wait over 10 seconds and every hold with the host only, for the worker to log', async () => {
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
