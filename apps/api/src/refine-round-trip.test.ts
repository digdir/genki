import { describe, expect, it } from 'vitest';
import {
  answerSourcesOf,
  citationBundle,
  refineInput,
  sourcesOf,
  type CitedAnswer,
  type StoredSource,
} from '@genai/adapter-openai';
import type { Event, Figure, Part, Principal } from '@genai/contracts';
import { createKernel, type Strategy } from '@genai/kernel';
import type { ChatRequest, ChatResult, ModelPort } from '@genai/port-model';
import { builtinBlocks, withRefineTurn } from '@genai/strategy-step-flow';

const tenant = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant };

type Reply = string | { cut: string } | ((request: ChatRequest) => string);

const modelsOf = (replies: Reply[]) => {
  let turn = 0;
  const answer = async (request: ChatRequest): Promise<ChatResult> => {
    const reply = replies[Math.min(turn, replies.length - 1)] as Reply;
    turn += 1;
    const content =
      typeof reply === 'function' ? reply(request) : typeof reply === 'string' ? reply : reply.cut;
    return {
      content,
      toolCalls: [],
      finishReason: typeof reply === 'object' ? 'length' : 'stop',
      usage: { inputTokens: 1, outputTokens: 1, requests: 1 },
      servedModel: 'primary',
    };
  };
  return {
    open: (ref: { id: string }): ModelPort => ({
      info: () => ({ id: ref.id, residency: 'global', capabilities: ['json-schema', 'stream'] }),
      chat: answer,
      chatStream: async function* (request) {
        const result = await answer(request);
        yield { kind: 'delta', text: result.content };
        yield { kind: 'done', result };
      },
    }),
  };
};

const segmentsOf = (request: ChatRequest) =>
  [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩/g)].map((m) => Number(m[1]));

const supports =
  (chunkIds: string[], unsupported: number[] = []) =>
  (request: ChatRequest) =>
    JSON.stringify({
      supported: segmentsOf(request)
        .filter((id) => !unsupported.includes(id))
        .map((id) => ({ id, sources: chunkIds })),
      unsupported: segmentsOf(request).filter((id) => unsupported.includes(id)),
      notClaims: [],
      gaps: [],
    });

const searchingAgent: Strategy<unknown> = {
  id: 'agent-loop',
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },
  run: async function* () {
    yield { type: 'kernel.result', data: [] satisfies Part[] };
  },
};

const refined = async (earlier: CitedAnswer, replies: Reply[]) => {
  const model = modelsOf(replies);
  const kernel = createKernel({
    strategies: [
      withRefineTurn(searchingAgent, { blocks: builtinBlocks(), flows: () => undefined }),
    ],
    capabilities: [
      {
        descriptor: {
          id: 'agent',
          version: '1',
          tenant,
          title: 'agent',
          description: 'agent',
          input: {},
          interaction: ['unary'],
          accepts: ['text/plain'],
          produces: ['text/plain'],
          emits: [],
          oversight: { interrupts: true, riskClass: 'limited', aiDisclosure: 'KI' },
        },
        strategy: { id: 'agent-loop', version: '1' },
        config: { model: { primary: 'primary', tenant } },
        grants: [{ port: 'model', ref: { kind: 'model', id: 'primary', tenant } }],
      },
    ],
    ports: { model },
    policy: { decide: async () => ({ allow: true }) },
  });
  const refine = refineInput(earlier, { of: 'run-1', ask: 'shorter' });
  const started = await kernel.invoke(
    kari,
    'agent',
    { data: { query: 'Kortere', history: [] } },
    { steering: { refine } },
  );
  const parts = (await started.result) as Part[];
  const events: Event[] = [];
  for await (const e of started.events) events.push(e);
  const { cited } = answerSourcesOf(parts);
  return {
    text: parts.flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : [])).join(''),
    sources: citationBundle(cited, sourcesOf(parts)).sources,
    notices: events.filter((e) => e.type === 'kernel.notice').map((e) => e.data),
  };
};

const storedFields = [
  'title',
  'document_id',
  'version',
  'published_at',
  'publisher',
  'document_type',
  'concerned_year',
  'kind',
  'credit',
  'own',
] as const;

const fieldsOf = (source: Partial<StoredSource>) =>
  Object.fromEntries(
    storedFields.flatMap((f) => (source[f] === undefined ? [] : [[f, source[f]]])),
  );

const report: StoredSource = {
  index: 1,
  title: 'Årsrapport Digitaliseringsdirektoratet 2024',
  document_id: 'kudos:arsrapport-2024',
  version: '2',
  published_at: '2025-03-14T00:00:00Z',
  publisher: 'Digitaliseringsdirektoratet',
  document_type: 'Årsrapport',
  concerned_year: 2024,
  excerpts: [{ chunk_id: 'r1', text: 'Digdir startet en KI-lab i 2024.', page: 26 }],
};

const lookup: StoredSource = {
  index: 2,
  title: 'Oppslag i Statistikkbanken',
  document_id: 'ssb:07459',
  kind: 'lookup',
  credit: { text: 'Statistisk sentralbyrå', licence: 'CC BY 4.0' },
  excerpts: [{ chunk_id: 's1', text: 'Folketallet var 5 550 203.' }],
};

const ownFile: StoredSource = {
  index: 3,
  title: 'Notat om Lysglimt.pdf',
  document_id: 'own:lysglimt',
  own: 'conversation',
  excerpts: [{ chunk_id: 'o1', text: 'Prosjektet har et budsjett på 4,2 millioner kroner.' }],
};

const answer: CitedAnswer = {
  text: 'Digdir startet en lab [1] (s. 26). Folketallet var 5 550 203 [2]. Budsjettet er 4,2 millioner [3].',
  sources: [report, lookup, ownFile],
};

const figure: Figure = {
  title: { nb: 'Funn per dokument', en: 'Findings per document' },
  origin: 'extracted',
  table: {
    columns: [{ key: 'body', label: { nb: 'Virksomhet', en: 'Body' } }],
    rows: [{ body: 'Digdir' }],
  },
  source: { cite: { nb: 'Årsrapporter', en: 'Annual reports' } },
};

describe('a refine round trip, from the stored answer through refine@1 to the stored sources', () => {
  it('a refined answer keeps every stored field of a report, a lookup and an own file', async () => {
    const out = await refined(answer, [
      'Lab [1] (s. 26). Folketall [2]. Budsjett [3].',
      supports(['r1', 's1', 'o1']),
    ]);

    expect(out.sources.map(fieldsOf)).toEqual([report, lookup, ownFile].map(fieldsOf));
  });

  it('a refined answer says under the text how many unsupported claims it removed', async () => {
    const out = await refined(answer, [
      'Lab [1]. Folketall [2]. Budsjett [3].',
      supports(['r1', 's1'], [3]),
    ]);

    expect(out.text).toBe(
      'Lab [1]. Folketall [2].\n\nÉn påstand uten støtte i kildene er tatt ut av svaret.',
    );
  });

  it('a refined answer cut at the length limit says so under the text', async () => {
    const out = await refined(answer, [{ cut: 'Lab [1].' }, supports(['r1'])]);

    expect(out.text).toContain('*Svaret ble kuttet fordi det nådde lengdegrensen.');
    expect(out.notices).toContainEqual(expect.objectContaining({ stage: 'answer-truncated' }));
  });

  it('an answer with a table or figure is never rewritten without it: refine gets nothing to rewrite from', () => {
    expect(refineInput({ ...answer, figures: [figure] }, { of: 'run-1', ask: 'shorter' })).toEqual(
      expect.objectContaining({ chunks: [] }),
    );
  });
});
