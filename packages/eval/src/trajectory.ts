import type { Event } from '@genai/contracts';
import type { Evaluator } from './evaluators.js';
import type { Observation } from './observe.js';
import type { Score, TestCase } from './schema.js';

export const trajectoryId = 'trajectory';

const noticeOf = (event: Event) =>
  event.type === 'kernel.notice' ? (event.data as Record<string, unknown> | undefined) : undefined;

const answersAt = (event: Event) => {
  if (event.type === 'kernel.result') return true;
  if (event.type !== 'kernel.part.delta') return false;
  const text = (event.data as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' && text.trim() !== '';
};

const chunkIdOf = (c: unknown) => {
  if (typeof c !== 'object' || c === null) return undefined;
  const hit = c as { chunkId?: unknown; id?: unknown };
  if (typeof hit.chunkId === 'string') return hit.chunkId;
  return typeof hit.id === 'string' ? hit.id : undefined;
};

const chunkIdsOf = (value: unknown) =>
  Array.isArray(value)
    ? value.flatMap((c) => {
        const id = chunkIdOf(c);
        return id ? [id] : [];
      })
    : [];

export interface Trajectory {
  searches: number;
  searchedBeforeAnswer: boolean;
  read: Set<string>;
  reads: number;
}

export const trajectoryOf = (events: Event[]): Trajectory => {
  const answered = events.findIndex(answersAt);
  const until = answered < 0 ? events.length : answered;
  let searches = 0;
  let searchedBeforeAnswer = false;
  let reads = 0;
  const read = new Set<string>();
  events.forEach((event, i) => {
    const notice = noticeOf(event);
    if (notice?.kind === 'retrieval') {
      searches += 1;
      if (i < until) searchedBeforeAnswer = true;
    }
    if (notice?.kind === 'read') {
      reads += 1;
      for (const id of chunkIdsOf(notice.chunks)) read.add(id);
    }
  });
  return { searches, searchedBeforeAnswer, read, reads };
};

const refusalCase = (c: TestCase) => c.grounding === 'refusal-expected' || c.type === 'must_reject';

export const trajectoryChecks = (): Evaluator => {
  const score = (metric: string, value: number | null, reason?: string): Score =>
    value === null
      ? {
          evaluator: trajectoryId,
          version: '1',
          metric,
          value: null,
          applicable: false,
          state: 'not-applicable',
          ...(reason ? { reason } : {}),
        }
      : {
          evaluator: trajectoryId,
          version: '1',
          metric,
          value,
          applicable: true,
          state: 'scored',
          ...(reason ? { reason } : {}),
        };
  return {
    id: trajectoryId,
    version: '1',
    kind: 'deterministic',
    evaluate: async (c: TestCase, o: Observation) => {
      const path = trajectoryOf(o.events ?? []);
      const cited = [...new Set(o.citations.flatMap((s) => (s.chunkId ? [s.chunkId] : [])))];
      const unread = cited.filter((id) => !path.read.has(id));
      return [
        refusalCase(c)
          ? score('trajectory.searched-before-answer', null, 'a refusal is expected')
          : score(
              'trajectory.searched-before-answer',
              path.searchedBeforeAnswer ? 1 : 0,
              path.searches === 0 ? 'the run never searched' : undefined,
            ),
        cited.length === 0
          ? score('trajectory.cited-only-read', null, 'the answer cites nothing')
          : path.reads === 0
            ? score('trajectory.cited-only-read', null, 'the run reports no reads')
            : score(
                'trajectory.cited-only-read',
                (cited.length - unread.length) / cited.length,
                unread.length > 0 ? `cited without reading: ${unread.join(', ')}` : undefined,
              ),
      ];
    },
  };
};
