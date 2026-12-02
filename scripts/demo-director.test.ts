import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  briefTokens,
  callUsd,
  directorUrl,
  estimateReviseUsd,
  estimateUsd,
  revise,
  imageTokens,
  parseReview,
  proofTimes,
  summaryOf,
  usd,
} from './demo-director.ts';
import { OverCap } from './demo-voice.ts';
import { baselineEdl, rubric } from './demo-edl.ts';
import { estimatedWords, type CaptureLog } from './demo-events.ts';
import { directorCostUsd, editCostUsd } from '../packages/contracts/src/demo-voices.ts';

const log: CaptureLog = {
  viewport: [1920, 1080],
  scale: 1.5,
  seconds: 20,
  language: 'nb-NO',
  steps: [0, 1, 2].map((i) => ({
    say: 'Her er tjenestene.',
    start: i * 6,
    ...(i ? { navigateAt: i * 6 + 0.5 } : {}),
    cue: i * 6 + (i ? 2 : 0),
    end: i * 6 + 6,
    voice: { file: 'a.mp3', seconds: 3 },
    words: estimatedWords('Her er tjenestene.', 3),
    landmarks: [{ kind: 'h1', text: 'Tjenester', box: { x: 0, y: 0, width: 300, height: 40 } }],
    moves: [],
    clicks: [],
    scrolls: [],
    ...(i === 1 ? { focus: { x: 100, y: 100, width: 500, height: 300 } } : {}),
  })),
};

describe('AI director', () => {
  it('reads a review that follows the rubric', () => {
    const review = parseReview(
      'Here it is: {"pass": false, "score": 6, "issues": [{"rule": "lands-on-word", "at": 12.4, "problem": "late", "fix": "anchor to word 3"}]}',
    );
    expect(review.issues[0]?.rule).toBe('lands-on-word');
  });

  it('refuses a review that names a rule outside the rubric', () => {
    expect(() =>
      parseReview(
        '{"pass": true, "score": 9, "issues": [{"rule": "vibes", "at": 1, "problem": "x", "fix": "y"}]}',
      ),
    ).toThrow();
    expect(() => parseReview('no json here')).toThrow();
  });

  it('estimates the edit of a 19-line film well under the 5 dollar budget', () => {
    const long: CaptureLog = {
      ...log,
      steps: Array.from({ length: 19 }, () => log.steps[1] as CaptureLog['steps'][number]),
    };
    expect(estimateUsd(long)).toBeLessThan(5);
    expect(usd(1_000_000, 0)).toBe(5);
    expect(imageTokens([960, 540])).toBe(765);
  });

  it('never estimates the director or an edit above the price the console asks a person to approve, for a busy page', () => {
    const say = Array.from({ length: 30 }, (_, i) => `ordet${i}`).join(' ');
    const busy = (steps: number): CaptureLog => ({
      ...log,
      steps: Array.from({ length: steps }, (_, i) => ({
        ...(log.steps[1] as CaptureLog['steps'][number]),
        say,
        words: estimatedWords(say, 12),
        landmarks: Array.from({ length: 24 }, (_, j) => ({
          kind: 'section',
          text: `Seksjon ${j} med en lang overskrift om datasett og modeller ${i}`,
          box: { x: 1000, y: 1000, width: 1000, height: 1000 },
        })),
      })),
    });
    for (const steps of [1, 5, 19, 50]) {
      const film = busy(steps);
      expect(estimateUsd(film)).toBeLessThanOrEqual(directorCostUsd(steps));
      expect(estimateReviseUsd(film, baselineEdl(film))).toBeLessThanOrEqual(editCostUsd(steps));
    }
  });

  it('samples proof frames around every camera move and every cut, and never too many', () => {
    const times = proofTimes(baselineEdl(log), log);
    expect(times.length).toBeGreaterThan(3);
    expect(times.length).toBeLessThanOrEqual(36);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('shows the model the words with their index and time, so moves can be tied to a word', () => {
    expect(summaryOf(log).steps[0]?.words).toMatch(/^0:Her@0\.00 1:er@/);
  });

  const link = (reply: (url: string, init: RequestInit) => Response) => {
    const sent: { url: string; init: RequestInit }[] = [];
    return {
      sent,
      link: {
        api: 'https://api.genki.example/',
        auth: async () => ({ 'x-recorder-key': ['k', 'ey'].join('') }),
        recording: 'r1',
        send: (async (url: string, init: RequestInit) => {
          sent.push({ url, init });
          return reply(url, init);
        }) as unknown as typeof fetch,
      },
    };
  };

  it('asks the director through the API route of the recording, with the recorder credentials and what it has spent', async () => {
    const charged: number[] = [];
    const { link: to, sent } = link(() =>
      Response.json({
        text: JSON.stringify(baselineEdl(log)),
        usage: { inputTokens: 10_000, outputTokens: 2_000 },
        costUsd: 0.3,
      }),
    );

    const result = await revise(log, baselineEdl(log), 'hold longer', {
      link: to,
      budgetUsd: 5,
      spentUsd: () => 1.25,
      charge: (usd) => void charged.push(usd),
    });

    expect(sent[0]?.url).toBe('https://api.genki.example/recorder/recordings/r1/director');
    expect(sent[0]?.init.headers).toMatchObject({ 'x-recorder-key': 'key' });
    expect(JSON.parse(String(sent[0]?.init.body))).toMatchObject({
      task: 'revise',
      spentUsd: 1.25,
    });
    expect(charged).toEqual([0.3]);
    expect(result.costUsd).toBe(0.3);
  });

  it('charges the film what the API reports a failed call cost', async () => {
    const charged: number[] = [];
    const { link: to } = link(
      () =>
        new Response(JSON.stringify({ type: 'urn:genai:problem:director-failed', costUsd: 0.2 }), {
          status: 502,
        }),
    );

    await expect(
      revise(log, baselineEdl(log), 'hold longer', {
        link: to,
        budgetUsd: 5,
        charge: (usd) => void charged.push(usd),
      }),
    ).rejects.toThrow(/502/);
    expect(charged).toEqual([0.2]);
  });

  it('stops as over the cap when the API says the next call could pass it', async () => {
    const { link: to } = link(
      () =>
        new Response(JSON.stringify({ type: 'urn:genai:problem:cost-cap-reached' }), {
          status: 409,
        }),
    );

    await expect(
      revise(log, baselineEdl(log), 'hold longer', { link: to, budgetUsd: 5 }),
    ).rejects.toBeInstanceOf(OverCap);
  });

  it('prices the next director call at its prompt, its images and a full answer, before it is made', () => {
    const image = { type: 'image' as const, mediaType: 'image/jpeg' as const, data: 'AAEC' };

    expect(callUsd([{ type: 'text', text: 'y'.repeat(3500) }, image])).toBeCloseTo(
      usd(briefTokens + 1000 + imageTokens([1024, 576]), 16_000),
      10,
    );
  });

  it('refuses an edit request that would cost more than the edit budget, before calling the model', async () => {
    const { link: to, sent } = link(() => Response.json({}));
    const edl = baselineEdl(log);
    expect(estimateReviseUsd(log, edl)).toBeGreaterThan(0.01);
    await expect(revise(log, edl, 'hold longer', { link: to, budgetUsd: 0.01 })).rejects.toThrow(
      /over the budget of 0.01/,
    );
    expect(sent).toHaveLength(0);
  });

  it('builds the route of a recording without letting its id change the path', () => {
    expect(
      directorUrl({ api: 'https://a.example', auth: async () => ({}), recording: '../x' }),
    ).toBe('https://a.example/recorder/recordings/..%2Fx/director');
  });

  it('gives the director in genki every rule of the rubric, word for word', () => {
    for (const prompt of ['demo-director-cut.md', 'demo-director-review.md']) {
      const text = readFileSync(
        join(import.meta.dirname, '..', 'apps', 'api', 'config', 'local', 'prompts', prompt),
        'utf8',
      );
      for (const [id, rule] of Object.entries(rubric)) expect(text).toContain(`- ${id}: ${rule}`);
    }
  });
});
