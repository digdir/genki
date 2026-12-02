import type { ChatResult } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { baseConfig, call, chunk, result, retrieval, run } from './harness.test-utils.js';
import type { AgentLoopRuntimeConfig } from './index.js';

const store = new Map([
  ['c1', chunk(1, { content: 'Juss er den største hindringen. Mange er usikre på hjemmel.' })],
  ['c2', chunk(2, { content: 'Turnover var 8 prosent. Sykefraværet var 5,1 prosent.' })],
]);

const readAll = [
  () => result('', [call('search', { queries: ['hindringer'] })]),
  () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
];

const cut = (content: string): ChatResult => ({ ...result(content), finishReason: 'length' });

const byExcerpt: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, citeBy: 'excerpt' as const },
};

const turns: {
  question: string;
  config: AgentLoopRuntimeConfig;
  synth?: (() => string | ChatResult)[];
  final?: ChatResult;
}[] = [
  {
    question: 'Hva hindrer deling?',
    config: byExcerpt,
    synth: [() => 'Juss er hindringen [1:1].'],
  },
  {
    question: 'Og turnover?',
    config: byExcerpt,
    synth: [() => 'Rapporten har to avsnitt.', () => 'Noe annet.'],
  },
  {
    question: 'Si mer.',
    config: byExcerpt,
    synth: [() => cut('Turnover var 8 prosent [2:1].³ Mange er usik')],
  },
  { question: 'Og dokumentene?', config: baseConfig, synth: [() => 'Rapporten har to avsnitt.'] },
  {
    question: 'Oppsummer.',
    config: { ...byExcerpt, strategy: { ...byExcerpt.strategy, maxIterations: 3 } },
    final: cut('Beste svar ut fra det jeg fant ¹'),
  },
];

const timeless = (key: string, value: unknown) =>
  /duration|elapsed|seconds/i.test(key) ? undefined : value;

const recorded = async () => {
  const history: { role: 'user' | 'assistant'; text: string }[] = [];
  const out = [];
  for (const turn of turns) {
    const r = await run({
      question: turn.question,
      history: [...history],
      config: turn.config,
      retrieval: retrieval({}, store).impl,
      scripts: {
        primary: {
          loop: turn.final ? readAll : [...readAll],
          ...(turn.synth ? { synth: turn.synth } : {}),
          ...(turn.final ? { final: turn.final } : {}),
        },
      },
    });
    history.push({ role: 'user', text: turn.question }, { role: 'assistant', text: r.text ?? '' });
    out.push({
      events: r.events.map((e) => ({ type: e.type, data: e.data })),
      parts: r.parts,
      requests: r.seen.map((s) => ({ kind: s.kind, request: s.request })),
    });
  }
  return out;
};

describe('an agent-loop service without strict answers', () => {
  it('streams, answers, cites and prompts exactly as before strict answers existed, over a conversation with uncited and cut answers', async () => {
    await expect(JSON.stringify(await recorded(), timeless, 1)).toMatchFileSnapshot(
      './__snapshots__/default-output.json',
    );
  });
});
