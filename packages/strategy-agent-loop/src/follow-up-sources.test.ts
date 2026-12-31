import { describe, expect, it } from 'vitest';
import {
  baseConfig,
  call,
  chunk,
  localKaConfig,
  result,
  retrieval,
  run,
  type Script,
} from './harness.test-utils.js';
import type { AgentLoopRuntimeConfig } from './index.js';

const store = new Map([
  [
    'c1',
    chunk(1, { title: 'IT i praksis', content: 'IT i praksis viser at 60 prosent bruker KI.' }),
  ],
  ['c2', chunk(2, { content: 'Annet innhold.' })],
]);

const plainHistory = [
  { role: 'user', text: 'Hva sier IT i praksis om KI?' },
  { role: 'assistant', text: 'IT i praksis sier at 60 prosent bruker KI [1].' },
];

const citedHistory = [
  plainHistory[0],
  {
    ...plainHistory[1],
    sources: [{ title: 'IT i praksis', document_id: 'd1', chunk_ids: ['c1'] }],
  },
];

const withFollowUps = (config: AgentLoopRuntimeConfig, on: boolean): AgentLoopRuntimeConfig => ({
  ...config,
  strategy: { ...config.strategy, citeBy: 'excerpt', ...(on ? { followUpSources: true } : {}) },
});

const writes: Record<string, Script> = {
  primary: {
    loop: [
      () => result('', [call('generate_response', { query: 'mer om rapporten' })]),
      () => result('Rapporten sier mer [1].'),
    ],
    synth: [() => 'Rapporten sier mer [1].'],
  },
};

const followUp = (config: AgentLoopRuntimeConfig, history: unknown[]) => {
  const fake = retrieval({}, store);
  return run({
    retrieval: fake.impl,
    config,
    question: 'Hva står det mer i det dokumentet?',
    data: { history },
    scripts: {
      primary: { loop: [() => result('Rapporten sier mer.')] },
    },
  }).then((out) => ({ out, calls: fake.calls }));
};

describe('sources of earlier answers in a follow-up', () => {
  it("a follow-up's generate_response gets the excerpts the previous answer cited when followUpSources is on", async () => {
    const fake = retrieval({}, store);
    const out = await run({
      retrieval: fake.impl,
      config: withFollowUps(baseConfig, true),
      question: 'Hva står det mer i det dokumentet?',
      data: { history: citedHistory },
      scripts: writes,
    });
    const system = out.loops[0]?.messages[0]?.content ?? '';
    const written = out.seen.find((s) => s.kind === 'synth')?.request.messages[1]?.content ?? '';

    expect(fake.calls).toContainEqual({ op: 'read', args: ['c1'] });
    expect(system).toContain('Answer 1: «IT i praksis»');
    expect(system).toContain('--- chunk_id=c1 cite_as=[1] ');
    expect(written).toContain('IT i praksis viser at 60 prosent bruker KI.');
    expect(out.notices).not.toContainEqual(expect.objectContaining({ stage: 'error' }));
  });

  it('names no documents and reads nothing when no earlier answer cited a source', async () => {
    const { out, calls } = await followUp(withFollowUps(baseConfig, true), plainHistory);

    expect(calls.filter((c) => c.op === 'read')).toEqual([]);
    expect(out.loops[0]?.messages[0]?.content).not.toContain(
      'Earlier answers in this conversation',
    );
  });

  it('never seeds the person’s own files from history, since they are read again as attachments', async () => {
    const own = [
      plainHistory[0],
      {
        ...plainHistory[1],
        sources: [{ title: 'Min fil', chunk_ids: ['c2'], own: 'conversation' }],
      },
    ];
    const { calls } = await followUp(withFollowUps(baseConfig, true), own);

    expect(calls.filter((c) => c.op === 'read')).toEqual([]);
  });

  it('names only the documents of the last five answers, however long the thread', async () => {
    const turns = Array.from({ length: 7 }, (_, i) => [
      { role: 'user', text: `Spørsmål ${i + 1}` },
      {
        role: 'assistant',
        text: `Svar ${i + 1} [1].`,
        sources: [{ title: `Rapport ${i + 1}`, chunk_ids: ['c1'] }],
      },
    ]).flat();
    const { out } = await followUp(withFollowUps(baseConfig, true), turns);
    const system = out.loops[0]?.messages[0]?.content ?? '';

    expect(system).not.toContain('«Rapport 2»');
    expect(system).toContain('Answer 3: «Rapport 3»');
    expect(system).toContain('Answer 7: «Rapport 7»');
  });

  it('never names the person’s own files among the earlier answers’ documents', async () => {
    const mixed = [
      plainHistory[0],
      {
        ...plainHistory[1],
        sources: [
          { title: 'IT i praksis', chunk_ids: ['c1'] },
          { title: 'Min private fil', chunk_ids: ['c2'], own: 'conversation' },
        ],
      },
    ];
    const { out } = await followUp(withFollowUps(baseConfig, true), mixed);
    const system = out.loops[0]?.messages[0]?.content ?? '';

    expect(system).toContain('Answer 1: «IT i praksis»');
    expect(system).not.toContain('Min private fil');
  });

  it("KA i dag's path is unchanged with followUpSources off: same history, same prompts, no extra read", async () => {
    const ka: AgentLoopRuntimeConfig = { ...baseConfig, strategy: localKaConfig() };
    const cited = await followUp(ka, citedHistory);
    const plain = await followUp(ka, plainHistory);

    expect(ka.strategy.followUpSources).toBeUndefined();
    expect(cited.calls.filter((c) => c.op === 'read')).toEqual([]);
    expect(cited.out.seen.map((s) => s.request.messages)).toEqual(
      plain.out.seen.map((s) => s.request.messages),
    );
    expect(cited.out.loops[0]?.messages.slice(1, 3)).toEqual([
      { role: 'user', content: 'Hva sier IT i praksis om KI?' },
      { role: 'assistant', content: 'IT i praksis sier at 60 prosent bruker KI [1].' },
    ]);
    expect(cited.out.text).toBe(plain.out.text);
  });
});
