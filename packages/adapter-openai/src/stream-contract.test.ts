import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { textPart, type CapabilityDescriptor, type Part, type Principal } from '@genai/contracts';
import { createKernel, type Emitted, type Strategy } from '@genai/kernel';
import { SOURCES_MIME, createOpenAiAdapter, type CapabilityResolver } from './index.js';
import { checkStream, streamRules } from './stream-contract.js';

const rules = streamRules(
  readFileSync(new URL('../../../docs/frontend-contract.md', import.meta.url), 'utf8'),
);

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };

const sources = [
  {
    chunkId: 'c1',
    title: 'Årsrapport',
    url: 'https://x.no/d1',
    text: 'Første',
    document: 'd1',
    position: 0,
  },
  {
    chunkId: 'c2',
    title: 'Årsrapport',
    url: 'https://x.no/d1',
    text: 'Andre',
    document: 'd1',
    position: 3,
  },
  { chunkId: 'c3', title: 'Tildelingsbrev', text: 'Tredje', document: 'd3', position: 0 },
];

const notice = (data: Record<string, unknown>): Emitted => ({ type: 'kernel.notice', data });
const delta = (text: string): Emitted => ({ type: 'kernel.part.delta', data: { text } });
const result = (parts: Part[]): Emitted => ({ type: 'kernel.result', data: parts });
const sourcesPart = (json: Record<string, unknown> = {}): Part => ({
  mime: SOURCES_MIME,
  body: { kind: 'json', json: { sources, ...json } },
});

const runs: Record<string, () => AsyncIterable<Emitted>> = {
  agent: async function* () {
    yield notice({ event: 'agent/iteration-started', iteration: 0, 'max-iterations': 12 });
    yield notice({ event: 'tool/call', stage: 'tool', tool: 'search', iteration: 0 });
    yield notice({
      event: 'agent/turn-completed',
      iteration: 0,
      'tool-calls': [
        {
          tool: 'search',
          args: { queries: ['q'] },
          'ok?': true,
          'duration-ms': 5,
          'result-summary': 'x',
        },
        {
          tool: 'read_chunks',
          args: { chunk_ids: ['c1'] },
          'ok?': true,
          'duration-ms': 2,
          'result-summary': 'y',
        },
      ],
    });
    yield notice({ event: 'tool/call', stage: 'tool', tool: 'generate_response', iteration: 1 });
    yield delta('Utkast [1].');
    yield notice({ stage: 'answer-discarded' });
    yield notice({ stage: 'agent' });
    yield notice({ stage: 'evidence' });
    yield notice({ stage: 'sentence-citations' });
    yield notice({ stage: 'citations' });
    yield notice({ stage: 'verifier' });
    yield notice({ event: 'tool/call', stage: 'tool', tool: 'generate_response', iteration: 2 });
    yield delta('A [1]. B [2]. C [3]. D [9].');
    yield notice({ event: 'agent/finalized', iteration: 2 });
    yield result([
      {
        ...textPart('A [1]. B [2]. C [3]. D [9].'),
        meta: {
          citeBy: 'excerpt',
          citations: [
            { index: 1, chunkId: 'c1', document: 'd1' },
            { index: 2, chunkId: 'c2', document: 'd1' },
            { index: 3, chunkId: 'c1', document: 'd1' },
            { index: 9, chunkId: 'gone', document: 'dx' },
          ],
        },
      },
      sourcesPart(),
    ]);
  },
  flow: async function* () {
    yield notice({ kind: 'step', block: 'retrieve@1', status: 'started' });
    yield notice({ kind: 'documents', count: 2, documents: [{ id: 'd1', title: 'Årsrapport' }] });
    yield notice({ kind: 'step', block: 'read-document@1', status: 'started', item: 1, items: 2 });
    yield notice({ kind: 'step', block: 'synthesize@1', status: 'started' });
    yield notice({ kind: 'step', block: 'source-check@1', status: 'started' });
    yield delta('Svar [1].');
    yield result([
      { ...textPart('Svar [1].'), meta: { citations: [{ index: 1, chunkId: 'c3' }] } },
      sourcesPart(),
    ]);
  },
  declined: async function* () {
    yield delta('Jeg fant ikke svaret i kildene.');
    yield result([
      { ...textPart('Jeg fant ikke svaret i kildene.'), meta: { citations: [], noAnswer: true } },
      sourcesPart({ sources: [] }),
    ]);
  },
  empty: async function* () {
    yield result([textPart(''), sourcesPart({ sources: [] })]);
  },
  clarifying: async function* () {
    yield delta('Hvilket år?');
    yield result([
      { ...textPart('Hvilket år?'), meta: { citations: [] } },
      sourcesPart({
        sources: [],
        clarification: { question: 'Hvilket år?', options: ['2024'], 'context-summary': '' },
      }),
    ]);
  },
  failing: async function* () {
    yield delta('Halvt utkast');
    throw new Error('the model went away');
  },
};

const strategies: Strategy[] = Object.entries(runs).map(([id, run]) => ({
  id,
  version: '1',
  requires: { kernel: 1, ports: [], features: [] },
  run,
}));

const descriptor = (id: string): CapabilityDescriptor => ({
  id,
  version: '1',
  tenant: TENANT,
  title: id,
  description: id,
  input: { type: 'object', properties: { query: { type: 'string' } } },
  interaction: ['unary', 'stream'],
  accepts: [],
  produces: [],
  emits: [],
  oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
});

const resolver: CapabilityResolver = {
  list: async () => [],
  resolve: async (_principal, name) => ({
    ok: true,
    entry: { id: name, capability: name.split('__')[0] ?? name, agentId: 'svc' },
  }),
};

const app = createOpenAiAdapter({
  kernel: createKernel({
    strategies,
    capabilities: strategies.map((s) => ({
      descriptor: descriptor(s.id),
      strategy: { id: s.id, version: '1' },
      config: {},
      grants: [],
    })),
    ports: {},
    policy: { decide: async () => ({ allow: true }) },
    limits: { deltaFlushMs: 0 },
  }),
  resolver,
  auth: { authenticate: async () => kari },
  modelsOf: async () => ['gpt-test'],
});

const streamOf = async (service: string, live: boolean) =>
  (
    await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: `${service}__default`,
        messages: [{ role: 'user', content: 'Hva?' }],
        stream: true,
        genai_steps: true,
        ...(live ? { genai_stream: 'live' } : {}),
      }),
    })
  ).text();

describe('the stream contract read from docs/frontend-contract.md', () => {
  it('names the step members, stages, events and tool-call members a frontend may get', () => {
    expect([...rules.members]).toEqual(
      expect.arrayContaining(['event', 'stage', 'label', 'tool-calls']),
    );
    expect([...rules.stages]).toEqual(
      expect.arrayContaining(['search', 'verify', 'verifier', 'answer-discarded']),
    );
    expect([...rules.events]).toEqual(
      expect.arrayContaining(['agent/iteration-started', 'tool/call']),
    );
    expect([...rules.unlabelled]).toEqual(expect.arrayContaining(['agent', 'answer-discarded']));
    expect(rules.unlabelled.has('verifier')).toBe(false);
    expect([...rules.toolCallMembers].sort()).toEqual([
      'args',
      'count',
      'duration-ms',
      'ok',
      'tool',
    ]);
  });
});

describe('every stream the adapter sends keeps the documented contract', () => {
  for (const service of Object.keys(runs))
    for (const live of [false, true])
      it(`${service}, ${live ? 'live' : 'whole'}`, async () => {
        expect(checkStream(await streamOf(service, live), rules, { live })).toEqual([]);
      });
});

describe('the stream contract check', () => {
  const stream = (...frames: Record<string, unknown>[]) =>
    `${frames
      .map(
        (f) =>
          `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'm', ...f })}`,
      )
      .join('\n\n')}\n\ndata: [DONE]\n\n`;
  const choice = (delta: Record<string, unknown>, finish: string | null = null) => ({
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

  it('finds a step member, stage or tool argument the contract does not name, and a stage without a label', () => {
    const problems = checkStream(
      stream(
        { ...choice({}), genai_step: { stage: 'secret-stage' } },
        { ...choice({}), genai_step: { stage: 'verify' } },
        { ...choice({}), genai_step: { internal: 1 } },
        {
          ...choice({}),
          genai_step: {
            'tool-calls': [{ tool: 'search', args: { queries: ['q'] }, 'result-summary': 'x' }],
          },
        },
        choice({}, 'stop'),
      ),
      rules,
    );

    expect(problems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('undocumented stage secret-stage'),
        expect.stringContaining('stage verify has no label'),
        expect.stringContaining('undocumented step member internal'),
        expect.stringContaining('tool call carries result-summary'),
        expect.stringContaining('tool call carries argument queries'),
      ]),
    );
  });

  it('finds an [N] that resolves to no marker, an error as answer text, and an empty answer without no_answer', () => {
    expect(
      checkStream(
        stream(
          choice({ content: 'Svar [2].' }),
          { ...choice({}), markers: [{ marker: '1' }] },
          choice({}, 'stop'),
        ),
        rules,
      ),
    ).toEqual(['[2] in the text resolves to no source']);
    expect(
      checkStream(
        stream(choice({ content: 'Error: x' }), { ...choice({}, 'error'), error: {} }),
        rules,
      ),
    ).toEqual(['frame 0: an error as answer text', 'an error end without failure_code']);
    expect(checkStream(stream(choice({}, 'stop')), rules)).toEqual([
      'an empty answer without no_answer',
    ]);
  });
});

const recordings = process.env.GENAI_STREAM_RECORDINGS;

describe.runIf(recordings)('recorded streams keep the documented contract', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? files(join(dir, e.name))
        : e.name.endsWith('.sse')
          ? [join(dir, e.name)]
          : [],
    );
  for (const file of recordings ? files(recordings) : [])
    it(file, () => {
      expect(checkStream(readFileSync(file, 'utf8'), rules, { live: true })).toEqual([]);
    });
});
