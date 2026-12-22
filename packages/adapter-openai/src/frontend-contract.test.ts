import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  figuresPart,
  maxLeftOut,
  textPart,
  type CapabilityDescriptor,
  type Figure,
  type Part,
  type Principal,
  type RegionBox,
} from '@genai/contracts';
import { createKernel, type Capability, type Emitted, type Strategy } from '@genai/kernel';
import {
  SOURCES_MIME,
  createOpenAiAdapter,
  type AskConversations,
  type AskTurn,
  type CapabilityResolver,
  type FilterIssue,
  type SourceRecord,
} from './index.js';

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };

const chunks: SourceRecord[] = [
  {
    chunkId: 'c1',
    title: 'Tildelingsbrev',
    url: 'https://x.no/d1',
    text: 'Første',
    document: 'd1',
    position: 0,
  },
  { chunkId: 'c2', title: 'Årsrapport', text: 'Andre', document: 'd2', position: 0 },
  {
    chunkId: 'c1b',
    title: 'Tildelingsbrev',
    url: 'https://x.no/d1',
    text: 'Tredje',
    document: 'd1',
    position: 4,
  },
];
let pool = chunks;

const seen: { history?: unknown; overrides?: unknown; leftOut?: unknown } = {};

const byDocument = {
  answer: 'Svar [1] og [2].',
  meta: {
    citations: [
      { index: 1, chunkId: 'c1' },
      { index: 2, chunkId: 'c2' },
    ],
  } as Record<string, unknown>,
};
let reply = byDocument;
let extraParts: Part[] = [];
let notices: Record<string, unknown>[] = [];
let models: string[] = [];

const strategy: Strategy = {
  id: 'echo',
  version: '1',
  requires: { kernel: 1, ports: [], features: [] },
  run: async function* (_ctx, input): AsyncIterable<Emitted> {
    const data = input.data as { history?: unknown; overrides?: unknown; leftOut?: unknown };
    seen.history = data.history;
    seen.overrides = data.overrides;
    seen.leftOut = data.leftOut;
    yield { type: 'kernel.notice', data: { event: 'agent/iteration-started', iteration: 1 } };
    yield { type: 'kernel.notice', data: { kind: 'retrieval', hits: 3 } };
    for (const data of notices) yield { type: 'kernel.notice', data };
    yield { type: 'kernel.part.delta', data: { text: reply.answer } };
    const parts: Part[] = [
      { ...textPart(reply.answer), meta: reply.meta },
      { mime: SOURCES_MIME, body: { kind: 'json', json: { sources: pool } } },
      ...extraParts,
    ];
    yield { type: 'kernel.result', data: parts };
  },
};

const descriptor: CapabilityDescriptor = {
  id: 'echo',
  version: '1',
  tenant: TENANT,
  title: 'echo',
  description: 'echo',
  input: { type: 'object', properties: { query: { type: 'string' } } },
  interaction: ['unary', 'stream'],
  accepts: [],
  produces: [],
  emits: [],
  oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
};

const capability: Capability = {
  descriptor,
  strategy: { id: 'echo', version: '1' },
  config: {},
  grants: [],
};

const resolver: CapabilityResolver = {
  list: async () => [],
  resolve: async () => ({
    ok: true,
    entry: {
      id: 'ka__default',
      capability: 'echo',
      agentId: 'ka-agent',
      datasets: ['digdir/kudos'],
    },
  }),
};

const fakeConversations = () => {
  const stored = new Map<string, AskTurn[]>();
  const conversations: AskConversations = {
    open: async (_request, { conversationId }) => {
      if (conversationId === undefined) {
        stored.set('conv-1', []);
        return { ok: true, id: 'conv-1', history: [] };
      }
      const turns = stored.get(conversationId);
      if (!turns)
        return { ok: false, code: 'conversation_not_found', message: 'Conversation not found' };
      return {
        ok: true,
        id: conversationId,
        history: turns.map((t) => ({ role: t.role, text: t.text })),
      };
    },
    append: async (_request, id, turn) => {
      stored.get(id)?.push(turn);
    },
    discard: async (_request, id) => {
      stored.delete(id);
    },
  };
  return { stored, conversations };
};

const filterIssues = async (
  _principal: Principal,
  _entry: unknown,
  filters: unknown,
): Promise<FilterIssue[]> => {
  const fields = (filters as { fields?: { field: string }[] }).fields ?? [];
  return fields.flatMap((f, i) =>
    f.field === 'type'
      ? []
      : [{ path: `filters.fields[${i}].field`, message: `Unknown filter field "${f.field}".` }],
  );
};

const setup = (
  kernelOptions: Partial<Parameters<typeof createKernel>[0]> = {},
  conversations?: (memory: AskConversations) => AskConversations,
) => {
  const kernel = createKernel({
    strategies: [strategy],
    capabilities: [capability],
    ports: {},
    policy: { decide: async () => ({ allow: true }) },
    ...kernelOptions,
  });
  const memory = fakeConversations();
  const app = createOpenAiAdapter({
    kernel,
    resolver,
    auth: { authenticate: async () => kari },
    conversations: conversations ? conversations(memory.conversations) : memory.conversations,
    filterIssues,
    overridePolicy: { check: () => ({ ok: true }) },
    newId: () => 'fixed',
    modelsOf: async () => models,
  });
  const ask = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        model: 'ka__default',
        messages: [{ role: 'user', content: 'Hva?' }],
        ...body,
      }),
    });
  return { ask, kernel, ...memory };
};

type Source = {
  index?: number;
  title: string;
  url?: string;
  document_id?: string;
  excerpts: { chunk_id: string; text: string; page?: number; url?: string }[];
  kind?: string;
  credit?: unknown;
};

const figure: Figure = {
  title: { nb: 'Virksomheter under DFD', en: 'Units under DFD' },
  table: {
    columns: [{ key: 'name', label: { nb: 'Navn', en: 'Name' } }],
    rows: [{ name: 'Digitaliseringsdirektoratet' }],
  },
  tree: { root: 'DFD', items: ['Digitaliseringsdirektoratet'] },
  source: { cite: { nb: 'Kilde: Enhetsregisteret.', en: 'Source: Enhetsregisteret.' } },
};

describe('/v1 frontend contract: figures', () => {
  const withFigure = () => {
    reply = byDocument;
    extraParts = [figuresPart([figure])];
  };
  const reset = () => {
    extraParts = [];
  };

  it("gives a tool's figures as top-level figures beside the answer", async () => {
    withFigure();
    const body = (await (await setup().ask({})).json()) as { figures?: unknown };
    reset();

    expect(body.figures).toEqual([figure]);
  });

  it('sends the figures in their own chunk when the answer is streamed', async () => {
    withFigure();
    const text = await (await setup().ask({ stream: true })).text();
    reset();

    expect(text).toContain(`"figures":${JSON.stringify([figure])}`);
  });

  it('keeps the figures on the stored turn, so a reopened thread shows them', async () => {
    withFigure();
    const { ask, stored } = setup();
    await (await ask({ genai_conversation: true, stream: true })).text();
    reset();

    expect(stored.get('conv-1')?.[1]?.figures).toEqual([figure]);
  });

  it('an answer without figures has no figures field', async () => {
    reset();
    reply = byDocument;
    const body = (await (await setup().ask({})).json()) as Record<string, unknown>;

    expect('figures' in body).toBe(false);
  });
});

describe('/v1 frontend contract: conversations', () => {
  it('stays stateless without conversation_id: no id in the response and nothing stored', async () => {
    const { ask, stored } = setup();

    const body = (await (await ask({})).json()) as Record<string, unknown>;

    expect(body).not.toHaveProperty('conversation_id');
    expect(stored.size).toBe(0);
  });

  it('creates a conversation on genai_conversation and stores the user and assistant turn with sources', async () => {
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as {
      conversation_id: string;
    };

    expect(body.conversation_id).toBe('conv-1');
    expect(stored.get('conv-1')?.map((t) => t.role)).toEqual(['user', 'assistant']);
    expect(stored.get('conv-1')?.[1]?.chunks?.map((c) => c.chunkId)).toEqual(['c1', 'c2', 'c1b']);
  });

  it('stores the sources of an assistant turn with index, title and url so [N] resolves when reopened', async () => {
    const { ask, stored } = setup();

    await ask({ genai_conversation: true });

    expect(stored.get('conv-1')?.[1]?.sources).toEqual([
      expect.objectContaining({ index: 1, title: 'Tildelingsbrev', url: 'https://x.no/d1' }),
      expect.objectContaining({ index: 2, title: 'Årsrapport', document_id: 'd2' }),
    ]);
    expect(stored.get('conv-1')?.[1]?.sources?.[1]).not.toHaveProperty('url');
  });

  it("stores a source's version and publish date with the turn, so a reopened thread keeps the year", async () => {
    pool = chunks.map((c) =>
      c.document === 'd1' ? { ...c, version: 3, publishedAt: '2025-01-15' } : c,
    );
    try {
      const { ask, stored } = setup();

      await ask({ genai_conversation: true });

      expect(stored.get('conv-1')?.[1]?.sources?.map((s) => [s.version, s.published_at])).toEqual([
        ['3', '2025-01-15'],
        [undefined, undefined],
      ]);
      expect(stored.get('conv-1')?.[1]?.sources?.[1]).not.toHaveProperty('published_at');
    } finally {
      pool = chunks;
    }
  });

  it('stores a turn that cites documents as before, with no markers on the turn, its sources or their excerpts', async () => {
    const { ask, stored } = setup();

    await ask({ genai_conversation: true });
    const turn = stored.get('conv-1')?.[1];

    expect(turn).not.toHaveProperty('markers');
    expect(turn?.sources).toStrictEqual([
      {
        index: 1,
        title: 'Tildelingsbrev',
        url: 'https://x.no/d1',
        document_id: 'd1',
        excerpts: [
          { chunk_id: 'c1', text: 'Første', position: 0 },
          { chunk_id: 'c1b', text: 'Tredje', position: 4 },
        ],
      },
      {
        index: 2,
        title: 'Årsrapport',
        document_id: 'd2',
        excerpts: [{ chunk_id: 'c2', text: 'Andre', position: 0 }],
      },
    ]);
  });

  it('creates no conversation when the request fails validation', async () => {
    const { ask, stored } = setup();

    const refused = await ask({
      genai_conversation: true,
      genai_documents: [{ name: 'a.txt', media_type: 'text/plain', data: 'aGVp' }],
    });

    expect(refused.status).toBe(400);
    expect(stored.size).toBe(0);
  });

  it('loads stored history for a given conversation_id instead of trusting the messages array', async () => {
    const { ask } = setup();
    await ask({ genai_conversation: true });

    await ask({
      conversation_id: 'conv-1',
      messages: [
        { role: 'assistant', content: 'påstand fra klienten' },
        { role: 'user', content: 'Og så?' },
      ],
    });

    expect(seen.history).toEqual([
      { role: 'user', text: 'Hva?' },
      { role: 'assistant', text: 'Svar [1] og [2].' },
    ]);
  });

  it('answers 404 conversation_not_found for an unknown conversation_id', async () => {
    const response = await setup().ask({ conversation_id: 'nope' });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'conversation_not_found' } });
  });

  it('refuses a conversation_id that is not a string', async () => {
    const response = await setup().ask({ conversation_id: 7 });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_conversation_id' } });
  });

  it('announces the conversation id in the first stream frame and the genai-conversation header', async () => {
    const response = await setup().ask({ genai_conversation: true, stream: true });

    const text = await response.text();

    expect(response.headers.get('genai-conversation')).toBe('conv-1');
    expect(text.split('\n\n')[0]).toContain('"conversation_id":"conv-1"');
  });

  it('stores the question with the id of the run that answers it', async () => {
    const { ask, stored } = setup();

    const response = await ask({ genai_conversation: true });

    expect(stored.get('conv-1')?.[0]).toMatchObject({
      role: 'user',
      task: response.headers.get('genai-task'),
    });
  });

  it('stores no question in a continued conversation when the run is refused', async () => {
    let refuse = false;
    const { ask, stored } = setup({
      policy: {
        decide: async (_principal, action) =>
          refuse && action === 'invoke' ? { allow: false, reason: 'refused' } : { allow: true },
      },
    });
    await ask({ genai_conversation: true });
    refuse = true;

    const refused = await ask({ conversation_id: 'conv-1' });

    expect(refused.status).toBe(403);
    expect(stored.get('conv-1')?.map((t) => t.role)).toEqual(['user', 'assistant']);
  });

  describe('when the question cannot be stored', () => {
    const unstored = () => {
      const waiting: Strategy = {
        ...strategy,
        run: async function* (ctx): AsyncIterable<Emitted> {
          await new Promise((resolve) =>
            ctx.signal.addEventListener('abort', resolve, { once: true }),
          );
          yield { type: 'kernel.result', data: [] };
        },
      };
      return setup({ strategies: [waiting], newId: () => 'run-1' }, (memory) => ({
        ...memory,
        append: async (request, id, turn) => {
          if (turn.role === 'user') throw new Error('store unavailable');
          await memory.append(request, id, turn);
        },
      }));
    };

    it('cancels the run', async () => {
      const { ask, kernel } = unstored();

      await ask({ genai_conversation: true });

      await vi.waitFor(async () =>
        expect((await kernel.task(kari, 'run-1')).status).toBe('cancelled'),
      );
    });

    it('answers 500 in the OpenAI error shape and leaves no new conversation behind', async () => {
      const { ask, stored } = unstored();

      const response = await ask({ genai_conversation: true });

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: { code: 'internal_error' } });
      expect(stored.has('conv-1')).toBe(false);
    });
  });
});

describe('/v1 frontend contract: filters', () => {
  const filters = { fields: [{ field: 'type', 'selected-options': ['Tildelingsbrev'] }] };

  it('hands filters to retrieval as retrieve-filter-by', async () => {
    const response = await setup().ask({ filters });

    expect(response.status).toBe(200);
    expect(seen.overrides).toEqual({ 'retrieve-filter-by': filters });
  });

  it('answers 400 invalid_filters with a path per field the dataset does not declare', async () => {
    const response = await setup().ask({
      filters: { fields: [{ field: 'secret', 'selected-options': ['x'] }] },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: 'invalid_filters' },
      errors: [{ path: 'filters.fields[0].field' }],
    });
  });

  it('refuses filters together with overrides.retrieve-filter-by', async () => {
    const response = await setup().ask({
      filters,
      overrides: { 'retrieve-filter-by': filters },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_filters' } });
  });
});

describe('/v1 frontend contract: left-out documents', () => {
  const filters = { fields: [{ field: 'type', 'selected-options': ['Tildelingsbrev'] }] };

  it('hands the left-out documents to the run beside the filter, once each, with the dataset the question names', async () => {
    const response = await setup().ask({
      filters,
      tenant: 'digdir',
      dataset_config_key: 'kudos',
      genai_left_out: ['d2', 'd7', 'd2'],
    });

    expect(response.status).toBe(200);
    expect(seen.overrides).toEqual({ 'retrieve-filter-by': filters });
    expect(seen.leftOut).toEqual({ documents: ['d2', 'd7'], dataset: 'digdir/kudos' });
  });

  it('leaves them out of every dataset of the service when the question names none', async () => {
    const response = await setup().ask({ genai_left_out: ['d2'] });

    expect(response.status).toBe(200);
    expect(seen.leftOut).toEqual({ documents: ['d2'] });
  });

  it('leaves nothing out for an empty list', async () => {
    const response = await setup().ask({ genai_left_out: [] });

    expect(response.status).toBe(200);
    expect(seen.leftOut).toBeUndefined();
  });

  it(`takes at most ${maxLeftOut} left-out documents and answers 400 invalid_left_out past that`, async () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `d${i}`);

    const most = await setup().ask({ genai_left_out: ids(maxLeftOut) });
    expect(most.status).toBe(200);
    expect((seen.leftOut as { documents: string[] }).documents).toHaveLength(maxLeftOut);

    const over = await setup().ask({ genai_left_out: ids(maxLeftOut + 1) });
    expect(over.status).toBe(400);
    expect(await over.json()).toMatchObject({ error: { code: 'invalid_left_out' } });
  });

  it.each([
    ['not a list', 'd2'],
    ['an empty id', ['']],
    ['an id of whitespace only', ['  ']],
    ['an id that is not text', [7]],
    ['an id over 200 characters', ['x'.repeat(201)]],
  ])('answers 400 invalid_left_out to %s', async (_, value) => {
    const response = await setup().ask({ genai_left_out: value });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_left_out' } });
  });

  it('trims each left-out id and sends it once', async () => {
    const response = await setup().ask({ genai_left_out: [' d1', 'd1 ', 'd2'] });

    expect(response.status).toBe(200);
    expect(seen.leftOut).toMatchObject({ documents: ['d1', 'd2'] });
  });
});

describe('/v1 frontend contract: sources', () => {
  describe("an excerpt's page", () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    afterEach(() => {
      pool = chunks;
    });
    const paged = (c1: Partial<SourceRecord>, c1b: Partial<SourceRecord> = {}) => {
      pool = chunks.map((c) =>
        c.chunkId === 'c1' ? { ...c, ...c1 } : c.chunkId === 'c1b' ? { ...c, ...c1b } : c,
      );
    };

    it("a source's excerpt carries the page and heading of its chunk", async () => {
      paged({ page: 12, pageEnd: 13, headers: ['3 Funn'] }, { page: 14 });
      const { ask, stored } = setup();
      const body = (await (await ask({ genai_conversation: true })).json()) as {
        sources: Source[];
      };

      const excerpts = [
        { chunk_id: 'c1', text: 'Første', position: 0, heading: '3 Funn', page: 12, page_end: 13 },
        { chunk_id: 'c1b', text: 'Tredje', position: 4, page: 14 },
      ];
      expect(body.sources[0]?.excerpts).toStrictEqual(excerpts);
      expect(stored.get('conv-1')?.[1]?.sources?.[0]?.excerpts).toStrictEqual(excerpts);
    });

    it('an excerpt of a PDF carries its boxes in the answer and in the stored turn', async () => {
      const region = { page: 12, box: [0.1, 0.2, 0.9, 0.3] as RegionBox, start: 0, end: 6 };
      const broken = { ...region, box: [2, 0, 0, 0] as RegionBox };
      paged(
        { page: 12, fileUrl: pdf, regions: [region, broken] },
        // Without a PDF to draw them on, boxes say nothing.
        { page: 14, regions: [{ ...region, page: 14 }] },
      );
      const { ask, stored } = setup();
      const body = (await (await ask({ genai_conversation: true })).json()) as {
        sources: Source[];
      };

      const boxes = (sources?: { excerpts: object[] }[]) =>
        sources?.[0]?.excerpts.map((e) => ('regions' in e ? e.regions : undefined));
      expect(boxes(body.sources)).toEqual([[region], undefined]);
      expect(boxes(stored.get('conv-1')?.[1]?.sources)).toEqual([[region], undefined]);
    });

    it("an excerpt links to its file's address at its page", async () => {
      paged({ page: 12, pageEnd: 13, fileUrl: pdf });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts[0]).toMatchObject({ page: 12, url: `${pdf}#page=12` });
      // The source's own link stays the document's page.
      expect(body.sources[0]?.url).toBe('https://x.no/d1');
    });

    it("an HTML excerpt links to its document's url at #<id>", async () => {
      paged({ elementId: 'art_26' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts.map((e) => [e.chunk_id, e.page, e.url])).toEqual([
        ['c1', undefined, 'https://x.no/d1#art_26'],
        ['c1b', undefined, undefined],
      ]);
      // The source's own link stays the document's page.
      expect(body.sources[0]?.url).toBe('https://x.no/d1');
    });

    it("an excerpt's id is percent-encoded into the link's fragment", async () => {
      paged({ elementId: '1. ledd/a"<b>' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts[0]?.url).toBe('https://x.no/d1#1.%20ledd%2Fa%22%3Cb%3E');
    });

    it("an excerpt's anchor replaces a fragment the document's url already has", async () => {
      paged({ url: 'https://x.no/d1?lang=nb#top', elementId: 'art_26' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts[0]?.url).toBe('https://x.no/d1?lang=nb#art_26');
    });

    it('an excerpt with an id but no http(s) document url gets no link', async () => {
      paged({ url: 'javascript:alert(1)', elementId: 'art_26' }, { url: '', elementId: 'art_27' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts.map((e) => e.url)).toEqual([undefined, undefined]);
    });

    it('an excerpt with an empty id gets no link', async () => {
      paged({ elementId: '' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts[0]?.url).toBeUndefined();
    });

    it("a PDF excerpt's link stays #page=N", async () => {
      paged({ page: 12, fileUrl: pdf, elementId: 'art_26' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts[0]).toMatchObject({ page: 12, url: `${pdf}#page=12` });
    });

    it("an excerpt whose file has no address in the document's record gets no page link", async () => {
      paged({ page: 12 }, { page: 14, fileUrl: 'javascript:alert(1)' });
      const body = (await (await setup().ask({})).json()) as { sources: Source[] };

      expect(body.sources[0]?.excerpts.map((e) => [e.chunk_id, e.page, e.url])).toEqual([
        ['c1', 12, undefined],
        ['c1b', 14, undefined],
      ]);
    });
  });

  it('gives one source per cited document, indexed by the [N] in the answer, with every chunk as an excerpt', async () => {
    const body = (await (await setup().ask({})).json()) as { sources: Source[] };

    expect(body.sources.map((s) => s.index)).toEqual([1, 2]);
    expect(body.sources[0]).toMatchObject({
      title: 'Tildelingsbrev',
      url: 'https://x.no/d1',
      document_id: 'd1',
      excerpts: [
        { chunk_id: 'c1', text: 'Første' },
        { chunk_id: 'c1b', text: 'Tredje' },
      ],
    });
    expect(body.sources[1]).toMatchObject({ title: 'Årsrapport', document_id: 'd2' });
    expect(body.sources[1]).not.toHaveProperty('url');
    expect(body).not.toHaveProperty('markers');
  });

  describe('when the answer cites excerpts', () => {
    afterEach(() => {
      reply = byDocument;
    });
    const byExcerpt = {
      answer: 'Første [1], tredje [2] og andre [3].',
      meta: {
        citations: [
          { index: 1, chunkId: 'c1', document: 'd1' },
          { index: 2, chunkId: 'c1b', document: 'd1' },
          { index: 3, chunkId: 'c2', document: 'd2' },
        ],
        citeBy: 'excerpt',
      },
    };
    const markers = [
      { marker: '1', chunk_id: 'c1', document: 'd1' },
      { marker: '2', chunk_id: 'c1b', document: 'd1' },
      { marker: '3', chunk_id: 'c2', document: 'd2' },
    ];

    it('resolves every marker to one excerpt, and lists on each excerpt the markers that cite it', async () => {
      reply = byExcerpt;
      const body = (await (await setup().ask({})).json()) as {
        sources: (Source & { markers?: string[] })[];
        markers?: unknown;
      };

      expect(body.markers).toEqual(markers);
      expect(body.sources.map((s) => [s.document_id, s.index, s.markers])).toEqual([
        ['d1', 1, ['1', '2']],
        ['d2', 3, ['3']],
      ]);
      expect(body.sources[0]?.excerpts).toEqual([
        { chunk_id: 'c1', text: 'Første', position: 0, markers: ['1'] },
        { chunk_id: 'c1b', text: 'Tredje', position: 4, markers: ['2'] },
      ]);
    });

    it('sends the same markers when the answer is streamed', async () => {
      reply = byExcerpt;
      const text = await (await setup().ask({ stream: true })).text();

      expect(text).toContain(`"markers":${JSON.stringify(markers)}`);
    });

    it('keeps the markers of an answer that cites excerpts when the turn is stored', async () => {
      reply = byExcerpt;
      const { ask, stored } = setup();

      const body = (await (await ask({ genai_conversation: true })).json()) as {
        markers?: unknown;
      };
      const turn = stored.get('conv-1')?.[1];

      expect(turn?.markers).toEqual(markers);
      expect(turn?.markers).toEqual(body.markers);
      expect(turn?.sources?.map((s) => [s.document_id, s.index, s.markers])).toEqual([
        ['d1', 1, ['1', '2']],
        ['d2', 3, ['3']],
      ]);
      expect(turn?.sources?.[0]?.excerpts).toStrictEqual([
        { chunk_id: 'c1', text: 'Første', position: 0, markers: ['1'] },
        { chunk_id: 'c1b', text: 'Tredje', position: 4, markers: ['2'] },
      ]);
    });

    it('stores each excerpt of a turn exactly as the answer gave it, every field kept', async () => {
      reply = byExcerpt;
      const { ask, stored } = setup();

      const body = (await (await ask({ genai_conversation: true })).json()) as {
        sources: Source[];
      };

      expect(stored.get('conv-1')?.[1]?.sources?.map((s) => s.excerpts)).toStrictEqual(
        body.sources.map((s) => s.excerpts),
      );
    });

    it('keeps the same markers on the stored turn when the answer is streamed', async () => {
      reply = byExcerpt;
      const { ask, stored } = setup();

      await (await ask({ genai_conversation: true, stream: true })).text();
      const turn = stored.get('conv-1')?.[1];

      expect(turn?.markers).toEqual(markers);
      expect(turn?.sources?.map((s) => s.markers)).toEqual([['1', '2'], ['3']]);
      expect(turn?.sources?.[0]?.excerpts.map((e) => e.markers)).toEqual([['1'], ['2']]);
    });
    describe('when the model cited sentences of an excerpt', () => {
      const quote = {
        type: 'TextQuoteSelector',
        exact: 'Tredje',
        prefix: '',
        suffix: '',
      };
      const located = {
        ...byExcerpt,
        meta: {
          ...byExcerpt.meta,
          citations: byExcerpt.meta.citations.map((c) => (c.index === 2 ? { ...c, quote } : c)),
        },
      };
      const withQuote = markers.map((m) => (m.marker === '2' ? { ...m, quote } : m));

      it('carries the cited words on their marker as a TextQuoteSelector, and only there', async () => {
        reply = located;
        const body = (await (await setup().ask({})).json()) as { markers?: unknown };

        expect(body.markers).toEqual(withQuote);
      });

      it('sends the quote when the answer is streamed and keeps it on the stored turn', async () => {
        reply = located;
        const { ask, stored } = setup();
        const text = await (await ask({ genai_conversation: true, stream: true })).text();

        expect(text).toContain(`"markers":${JSON.stringify(withQuote)}`);
        expect(stored.get('conv-1')?.[1]?.markers).toEqual(withQuote);
      });
    });
  });

  describe('when the chunks carry section headings', () => {
    afterEach(() => {
      pool = chunks;
    });
    const headed: SourceRecord[] = [
      { ...chunks[0], chunkId: 'c1', headers: ['# **1 Innledning**'] },
      { ...chunks[1], chunkId: 'c2' },
      { ...chunks[2], chunkId: 'c1b', headers: ['## **3 Styringsparametere**', '3.2 Mål'] },
    ];
    type Headed = Omit<Source, 'excerpts'> & {
      metadata: { name?: string }[];
      excerpts: { chunk_id: string; text: string; heading?: string }[];
    };
    const answer = async () => {
      pool = headed;
      return ((await (await setup().ask({})).json()) as { sources: Headed[] }).sources;
    };

    it("gives each excerpt its own heading, not the first excerpt's", async () => {
      const sources = await answer();

      expect(sources[0]?.excerpts.map((e) => [e.chunk_id, e.heading])).toEqual([
        ['c1', '1 Innledning'],
        ['c1b', '3 Styringsparametere › 3.2 Mål'],
      ]);
    });

    it('writes the heading as the document breadcrumb is written, plain levels joined by ›', async () => {
      const [first] = await answer();

      expect(first?.excerpts[1]?.heading).toBe('3 Styringsparametere › 3.2 Mål');
      expect(first?.metadata[0]?.name).toBe(`Tildelingsbrev › ${first?.excerpts[0]?.heading}`);
    });

    it('leaves the heading out when the chunk has no headers', async () => {
      const sources = await answer();

      expect(sources[1]?.excerpts).toHaveLength(1);
      expect(sources[1]?.excerpts[0]).not.toHaveProperty('heading');
    });

    it("keeps the document breadcrumb as it was, the first excerpt's under the title", async () => {
      const sources = await answer();

      expect(sources[0]?.metadata).toEqual([
        { source: 'c1', chunk_id: 'c1', name: 'Tildelingsbrev › 1 Innledning' },
      ]);
      expect(sources[1]?.metadata).toEqual([{ source: 'c2', chunk_id: 'c2' }]);
    });

    it('sends each excerpt its heading when the answer is streamed', async () => {
      pool = headed;
      const text = await (await setup().ask({ stream: true })).text();

      expect(text).toContain('"heading":"1 Innledning"');
      expect(text).toContain('"heading":"3 Styringsparametere › 3.2 Mål"');
    });
  });

  describe("when the headings carry Marker's page anchors", () => {
    afterEach(() => {
      pool = chunks;
    });
    const anchored: SourceRecord[] = [
      { ...chunks[0], chunkId: 'c1', headers: ['<span id="page-2-0"></span>1. Innledning'] },
      {
        ...chunks[1],
        chunkId: 'c2',
        headers: ['[DEL 3 – Aktiviteter og](#page-12-0) [resultater i 2024](#page-12-0)'],
      },
      {
        ...chunks[2],
        chunkId: 'c1b',
        headers: ['<span id="page-8-3"></span>', '5.2 Tildelingsbrev'],
      },
    ];
    type Headed = Omit<Source, 'excerpts'> & {
      metadata: { name?: string }[];
      excerpts: { chunk_id: string; heading?: string }[];
    };
    const answer = async (records: SourceRecord[]) => {
      pool = records;
      return ((await (await setup().ask({})).json()) as { sources: Headed[] }).sources;
    };

    it("gives a heading without Marker's page anchors", async () => {
      const [first] = await answer(anchored);

      expect(first?.excerpts[0]?.heading).toBe('1. Innledning');
    });

    it("gives a heading without Marker's links to its page anchors", async () => {
      const sources = await answer(anchored);

      expect(sources[1]?.excerpts[0]?.heading).toBe('DEL 3 – Aktiviteter og resultater i 2024');
    });

    it("gives a heading without Marker's underline and superscript tags", async () => {
      const [first] = await answer([
        { ...chunks[0], chunkId: 'c1', headers: ['<u>Styrken til porteføljen</u>'] },
        { ...chunks[2], chunkId: 'c1b', headers: ['Note <sup>a)</sup>'] },
      ]);

      expect(first?.excerpts.map((e) => e.heading)).toEqual(['Styrken til porteføljen', 'Note a)']);
    });

    it('raises a footnote number in a heading, written as a superscript or as a link to its page', async () => {
      const [first] = await answer([
        {
          ...chunks[0],
          chunkId: 'c1',
          headers: ['Tilgang i året <sup>1</sup>', 'KOSTRA – Gruppering[[11]](#page-35-0)'],
        },
        {
          ...chunks[2],
          chunkId: 'c1b',
          headers: ['Mål[\\[2\\]](#page-4-0) og tiltak[3](#page-5-1)'],
        },
      ]);

      expect(first?.excerpts.map((e) => e.heading)).toEqual([
        'Tilgang i året ¹ › KOSTRA – Gruppering¹¹',
        'Mål² og tiltak³',
      ]);
    });

    it('leaves out a heading level that is only markup', async () => {
      const [first] = await answer(anchored);
      const [bare] = await answer([
        { ...chunks[0], chunkId: 'c1', headers: ['<span id="page-3-0"></span>'] },
      ]);
      const [untitled] = await answer([
        {
          chunkId: 'c9',
          text: 'Niende',
          document: 'd9',
          headers: ['<span id="page-1-0"></span>', 'Mål'],
        },
      ]);

      expect(first?.excerpts[1]?.heading).toBe('5.2 Tildelingsbrev');
      expect(bare?.excerpts[0]).not.toHaveProperty('heading');
      expect(bare?.metadata).toEqual([{ source: 'c1', chunk_id: 'c1' }]);
      expect(untitled?.title).toBe('Mål');
    });

    it('keeps the breadcrumb plain text', async () => {
      const [first] = await answer(anchored);
      const [untitled] = await answer([
        {
          chunkId: 'c9',
          text: 'Niende',
          document: 'd9',
          headers: ['<span id="page-2-0"></span>1. Innledning', '1.1 Mål'],
        },
      ]);

      expect(first?.metadata[0]?.name).toBe('Tildelingsbrev › 1. Innledning');
      expect(untitled?.title).toBe('1. Innledning');
      expect(untitled?.metadata[0]?.name).toBe('1. Innledning › 1.1 Mål');
    });
  });
});

describe('/v1 frontend contract: steps', () => {
  const stepFrames = (text: string) => text.split('\n\n').filter((f) => f.includes('genai_step'));

  it('streams step events only when genai_steps is true', async () => {
    const { ask } = setup();

    const plain = await (await ask({ stream: true })).text();
    const stepped = await (await ask({ stream: true, genai_steps: true })).text();

    expect(stepFrames(plain)).toEqual([]);
    expect(stepFrames(stepped)[0]).toContain(
      '"genai_step":{"event":"agent/iteration-started","iteration":1}',
    );
  });

  it('never sends a step frame without any of the documented step members', async () => {
    const { ask } = setup();

    const stepped = await (await ask({ stream: true, genai_steps: true })).text();

    expect(stepFrames(stepped)).toHaveLength(1);
    expect(stepped).not.toContain('"genai_step":{}');
  });
});

describe("/v1 frontend contract: a source's document type", () => {
  afterEach(() => {
    pool = chunks;
  });

  it("an answer's source and a reopened conversation's source name the document's type", async () => {
    pool = chunks.map((c) => (c.document === 'd1' ? { ...c, documentType: 'Årsrapport' } : c));
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as {
      sources: { document_type?: string }[];
    };

    expect(body.sources.map((s) => s.document_type)).toEqual(['Årsrapport', undefined]);
    expect(stored.get('conv-1')?.[1]?.sources?.map((s) => s.document_type)).toEqual([
      'Årsrapport',
      undefined,
    ]);
  });
});

describe("/v1 frontend contract: a source of the person's own file", () => {
  afterEach(() => {
    pool = chunks;
  });

  it("a reopened conversation's source still says it is the person's own file (#1377)", async () => {
    pool = chunks.map((c) => (c.document === 'd1' ? { ...c, own: 'kept' as const } : c));
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as {
      sources: { own?: string }[];
    };

    expect(body.sources.map((s) => s.own)).toEqual(['kept', undefined]);
    expect(stored.get('conv-1')?.[1]?.sources?.map((s) => (s as { own?: string }).own)).toEqual([
      'kept',
      undefined,
    ]);
  });
});

describe("/v1 frontend contract: a source's publisher", () => {
  afterEach(() => {
    pool = chunks;
  });

  it("a reopened conversation's source keeps its publisher", async () => {
    pool = chunks.map((c) =>
      c.document === 'd1' ? { ...c, publisher: 'Justis- og beredskapsdepartementet' } : c,
    );
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as {
      sources: { publisher?: string }[];
    };

    expect(body.sources.map((s) => s.publisher)).toEqual([
      'Justis- og beredskapsdepartementet',
      undefined,
    ]);
    expect(stored.get('conv-1')?.[1]?.sources?.map((s) => s.publisher)).toEqual([
      'Justis- og beredskapsdepartementet',
      undefined,
    ]);
  });
});

describe('/v1 frontend contract: sources from a tool with its own data (#758)', () => {
  const credit =
    'Inneholder data under norsk lisens for offentlige data (NLOD) tilgjengeliggjort av DFØ.';
  const lookup: SourceRecord = {
    chunkId: 'state-accounts:abc',
    document: 'state-accounts:abc',
    title: 'Statsregnskapet (DFØ), 2022: sum',
    url: 'https://statsregnskapet.dfo.no/',
    text: `Utgifter: 428 682,00 kr\n\nKilde: Statsregnskapet (DFØ), 2022.\n${credit}`,
    kind: 'lookup',
    credit: { text: credit, licence: 'https://data.norge.no/nlod/no/2.0' },
  };

  afterEach(() => {
    pool = chunks;
    reply = byDocument;
  });

  it("keeps a tool source's kind and credit through /v1 and a reopened turn, with no number", async () => {
    pool = [...chunks, lookup];
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as {
      sources: Source[];
    };
    const sent = body.sources.find((s) => s.document_id === 'state-accounts:abc');
    const kept = stored.get('conv-1')?.[1]?.sources?.find((s) => s.document_id === lookup.document);

    expect(sent).toMatchObject({ kind: 'lookup', credit: lookup.credit });
    expect(sent).not.toHaveProperty('index');
    expect(sent?.excerpts[0]?.text).toContain(credit);
    expect(kept).toMatchObject({ kind: 'lookup', credit: lookup.credit });
    expect(kept?.excerpts[0]?.text).toContain(credit);
  });

  it('lists a tool source when the answer cites nothing, however many documents were read', async () => {
    const read = Array.from({ length: 12 }, (_, i) => ({
      ...chunks[0],
      chunkId: `r${i}`,
      document: `read-${i}`,
    })) as SourceRecord[];
    pool = [...read, lookup];
    reply = { answer: 'Digdir brukte 428 682 kroner.', meta: { citations: [] } };
    const { ask } = setup();

    const body = (await (await ask({})).json()) as { sources: Source[] };

    expect(body.sources.map((s) => s.document_id)).toContain('state-accounts:abc');
  });

  it('lists a tool source the answer does not cite after the cited ones', async () => {
    pool = [...chunks, lookup];
    const { ask } = setup();

    const body = (await (await ask({})).json()) as { sources: Source[] };

    expect(body.sources.map((s) => [s.index, s.document_id])).toEqual([
      [1, 'd1'],
      [2, 'd2'],
      [undefined, 'state-accounts:abc'],
    ]);
  });
});

describe('/v1 frontend contract: answers that are not answers', () => {
  afterEach(() => {
    reply = byDocument;
    extraParts = [];
  });

  it("marks a decline written in the service's own words with no_answer and gives those words as the notice", async () => {
    const declined = 'Jeg fant ikke svaret i kildene.';
    reply = { answer: declined, meta: { citations: [], noAnswer: true } };
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as Record<
      string,
      unknown
    >;
    const streamed = await (await setup().ask({ stream: true })).text();

    expect(body).toMatchObject({ no_answer: true, notice: declined });
    expect(body.choices).toEqual([
      expect.objectContaining({ message: { role: 'assistant', content: declined } }),
    ]);
    expect(streamed).toContain(`"no_answer":true,"notice":"${declined}"`);
    expect(stored.get('conv-1')?.[1]).toMatchObject({ text: declined, noAnswer: true });
  });

  it('gives a clarifying question its options, also when streamed', async () => {
    const clarification = {
      question: 'Hvilket år?',
      options: ['2023', '2024'],
      'context-summary': 'x',
    };
    reply = { answer: 'Hvilket år?', meta: { citations: [] } };
    extraParts = [
      { mime: SOURCES_MIME, body: { kind: 'json', json: { sources: [], clarification } } },
    ];

    const body = (await (await setup().ask({})).json()) as Record<string, unknown>;
    const streamed = await (await setup().ask({ stream: true })).text();

    expect(body.clarification).toEqual({ question: 'Hvilket år?', options: ['2023', '2024'] });
    expect(streamed).toContain(
      '"clarification":{"question":"Hvilket år?","options":["2023","2024"]}',
    );
  });
});

describe('/v1 frontend contract: every [N] resolves', () => {
  afterEach(() => {
    reply = byDocument;
  });

  it('takes a marker whose source is not listed out of the answer text', async () => {
    reply = {
      answer: 'Svar [1] og [5].',
      meta: {
        citations: [
          { index: 1, chunkId: 'c1' },
          { index: 5, chunkId: 'gone' },
        ],
      },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ask, stored } = setup();

    const body = (await (await ask({ genai_conversation: true })).json()) as {
      choices: { message: { content: string } }[];
    };
    const warned = warn.mock.calls.length;
    warn.mockRestore();

    expect(body.choices[0]?.message.content).toBe('Svar [1] og.');
    expect(stored.get('conv-1')?.[1]?.text).toBe('Svar [1] og.');
    expect(warned).toBeGreaterThan(0);
  });

  it("gives each excerpt one number, in the order the excerpts are first cited, and keeps every place's quote, when the service cites excerpts", async () => {
    reply = {
      answer: 'A [1]. B [2]. C [3]. D [4].',
      meta: {
        citeBy: 'excerpt',
        citations: [
          {
            index: 1,
            chunkId: 'c1',
            document: 'd1',
            quote: { type: 'TextQuoteSelector', exact: 'Første', prefix: '', suffix: '' },
          },
          { index: 2, chunkId: 'c1b', document: 'd1' },
          {
            index: 3,
            chunkId: 'c1',
            document: 'd1',
            quote: { type: 'TextQuoteSelector', exact: 'Første', prefix: 'x', suffix: '' },
          },
          { index: 4, chunkId: 'c2', document: 'd2' },
        ],
      },
    };

    const body = (await (await setup().ask({})).json()) as {
      choices: { message: { content: string } }[];
      markers: { marker: string; chunk_id: string; quote?: unknown }[];
    };

    expect(body.choices[0]?.message.content).toBe('A [1]. B [2]. C [1]. D [3].');
    expect(body.markers.map((m) => [m.marker, m.chunk_id])).toEqual([
      ['1', 'c1'],
      ['2', 'c1b'],
      ['3', 'c2'],
    ]);
    expect(body.markers[0]?.quote).toMatchObject({ exact: 'Første', prefix: '' });
    expect(body.markers[0]).toHaveProperty('quotes', [
      { type: 'TextQuoteSelector', exact: 'Første', prefix: '', suffix: '' },
      { type: 'TextQuoteSelector', exact: 'Første', prefix: 'x', suffix: '' },
    ]);
    expect(body.markers[1]).not.toHaveProperty('quotes');
  });

  it("lists a source's excerpts in marker order, not in the order they stand in the document", async () => {
    reply = {
      answer: 'A [1]. B [2].',
      meta: {
        citeBy: 'excerpt',
        citations: [
          { index: 1, chunkId: 'c1b', document: 'd1' },
          { index: 2, chunkId: 'c1', document: 'd1' },
        ],
      },
    };

    const body = (await (await setup().ask({})).json()) as { sources: Source[] };

    expect(body.sources[0]?.excerpts.map((e) => e.chunk_id)).toEqual(['c1b', 'c1']);
  });

  it('names a source without a title in the language the caller asked for', async () => {
    pool = [{ chunkId: 'u1', text: 'Tekst', document: 'u' }];
    reply = { answer: 'Svar [1].', meta: { citations: [{ index: 1, chunkId: 'u1' }] } };
    const titleIn = async (language: string) =>
      (
        (await (await setup().ask({}, { 'accept-language': language })).json()) as {
          sources: Source[];
        }
      ).sources[0]?.title;
    try {
      expect(await titleIn('nb')).toBe('Kilde uten tittel');
      expect(await titleIn('en')).toBe('Untitled source');
    } finally {
      pool = chunks;
    }
  });
});

describe('/v1 frontend contract: what a step frame carries', () => {
  afterEach(() => {
    notices = [];
    models = [];
  });
  const stepsOf = async (headers: Record<string, string> = {}) =>
    (await (await setup().ask({ stream: true, genai_steps: true }, headers)).text())
      .split('\n\n')
      .flatMap((f) => {
        const data = f.split('\n').find((l) => l.startsWith('data: {'));
        const step = data
          ? (JSON.parse(data.slice(6)) as { genai_step?: unknown }).genai_step
          : undefined;
        return step === undefined ? [] : [step as Record<string, unknown>];
      });

  it("sends a turn's tool calls as tool, ok, time and count, never their arguments or results", async () => {
    notices = [
      {
        event: 'agent/turn-completed',
        iteration: 1,
        'tool-calls': [
          {
            tool: 'search',
            args: { queries: ['a', 'b'] },
            'ok?': true,
            'duration-ms': 40,
            'result-summary': '<untrusted_data>x',
          },
          {
            tool: 'read_chunks',
            args: { chunk_ids: ['c1', 'c2'] },
            'ok?': true,
            'duration-ms': 9,
            'result-summary': 'y',
          },
        ],
      },
    ];

    const turn = (await stepsOf()).find((s) => s.event === 'agent/turn-completed');

    expect(turn?.['tool-calls']).toEqual([
      { tool: 'search', ok: true, 'duration-ms': 40, count: 2 },
      {
        tool: 'read_chunks',
        ok: true,
        'duration-ms': 9,
        count: 2,
        args: { chunk_ids: ['c1', 'c2'] },
      },
    ]);
  });

  it('labels the verifier stage in the language the caller asked for', async () => {
    notices = [{ stage: 'verifier' }];

    expect((await stepsOf()).find((s) => s.stage === 'verifier')?.label).toBe(
      'Sjekker svaret mot kildene',
    );
    expect(
      (await stepsOf({ 'accept-language': 'en' })).find((s) => s.stage === 'verifier')?.label,
    ).toBe('Checking the answer against the sources');
  });

  it('names the model that answered in the stop frame, since a stream cannot send the header', async () => {
    models = ['gpt-test'];
    const text = await (await setup().ask({ stream: true })).text();
    const stop = text.split('\n\n').find((f) => f.includes('"finish_reason":"stop"'));

    expect(stop).toContain('"genai_model":"gpt-test"');
  });
});
