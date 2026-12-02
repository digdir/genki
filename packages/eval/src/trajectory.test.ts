import { describe, expect, it } from 'vitest';
import type { Event } from '@genai/contracts';
import { testCase, testSetEvaluator } from './schema.js';
import { trajectoryChecks } from './trajectory.js';

const context = { servedModels: ['m'], modelFamily: () => 'a' };

const event = (type: string, data: unknown, seq: number): Event =>
  ({ type, data, seq, at: '2026-12-01T10:00:00Z', task: 't' }) as unknown as Event;

const search = (seq: number) => event('kernel.notice', { kind: 'retrieval', hits: [] }, seq);
const read = (seq: number, ...ids: string[]) =>
  event('kernel.notice', { kind: 'read', chunks: ids.map((id) => ({ id })) }, seq);
const answer = (seq: number) => event('kernel.part.delta', { text: 'Svaret er 1. mai.' }, seq);

const criteria = testCase.parse({
  id: 'c',
  split: 'validation',
  input: 'Når er fristen?',
  type: 'criteria',
  expected: { criteria: { criteria: 'Oppgir fristen' } },
});

const observation = (events: Event[], cited: string[] = []) => ({
  answer: 'Svaret er 1. mai.',
  retrieved: [],
  citations: cited.map((chunkId) => ({ chunkId })),
  events,
});

const score = async (events: Event[], cited: string[] = [], c = criteria) =>
  Object.fromEntries(
    (await trajectoryChecks().evaluate(c, observation(events, cited), context)).map((s) => [
      s.metric,
      s.value,
    ]),
  );

describe('trajectory checks', () => {
  it('scores searching as done when the run searched before the answer started', async () => {
    expect(await score([search(1), read(2, 'c1'), answer(3)])).toMatchObject({
      'trajectory.searched-before-answer': 1,
    });
  });

  it('scores searching as missing when the answer started before any search', async () => {
    expect(await score([answer(1), search(2)])).toMatchObject({
      'trajectory.searched-before-answer': 0,
    });
    expect(await score([answer(1)])).toMatchObject({ 'trajectory.searched-before-answer': 0 });
  });

  it('does not score searching on a case that expects a refusal', async () => {
    const refusal = testCase.parse({
      ...criteria,
      type: 'must_reject',
      grounding: 'refusal-expected',
    });

    expect(await score([answer(1)], [], refusal)).toMatchObject({
      'trajectory.searched-before-answer': null,
    });
  });

  it('scores the share of cited chunks the run read before citing them', async () => {
    expect(await score([search(1), read(2, 'c1'), answer(3)], ['c1', 'c2'])).toMatchObject({
      'trajectory.cited-only-read': 0.5,
    });
  });

  it('reads chunk ids from the hits the agent loop sends as well as from chunkId', async () => {
    const legacy = event('kernel.notice', { kind: 'read', chunks: [{ chunkId: 'c2' }] }, 3);
    expect(await score([search(1), read(2, 'c1'), legacy, answer(4)], ['c1', 'c2'])).toMatchObject({
      'trajectory.cited-only-read': 1,
    });
  });

  it('does not score reading when the answer cites nothing or the run reports no reads', async () => {
    expect(await score([search(1), answer(2)])).toMatchObject({
      'trajectory.cited-only-read': null,
    });
    expect(await score([search(1), answer(2)], ['c1'])).toMatchObject({
      'trajectory.cited-only-read': null,
    });
  });

  it('refuses a judge model on the trajectory checks, which call no model', () => {
    expect(testSetEvaluator.safeParse({ id: 'trajectory', model: 'm' }).success).toBe(false);
    expect(testSetEvaluator.safeParse({ id: 'claim-support', model: 'm' }).success).toBe(true);
  });
});
