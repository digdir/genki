import { describe, expect, it } from 'vitest';
import { ApiError, apiErrorFrom, createClient, selection } from './index.js';

const sse = (chunks: unknown[], headers: Record<string, string> = {}) =>
  new Response(
    [
      ...chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`),
      ': keep-alive\n\n',
      'data: [DONE]\n\n',
    ].join(''),
    { headers: { 'content-type': 'text/event-stream', ...headers } },
  );

const frame = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: 'chatcmpl-1',
  object: 'chat.completion.chunk',
  choices: [{ index: 0, delta, finish_reason: null }],
  ...extra,
});

const recording = (respond: (url: string, init: RequestInit) => Response) => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return respond(String(input), init);
  };
  return { calls, fetchFn: fetchFn as typeof fetch };
};

const bodyOf = (call: { init: RequestInit } | undefined) =>
  JSON.parse(String(call?.init.body)) as Record<string, unknown>;

const excerptBody = {
  id: 'c',
  choices: [{ message: { content: 'Første [1], tredje [2] og andre [3].' } }],
  sources: [
    {
      index: 1,
      title: 'Tildelingsbrev',
      document_id: 'd1',
      excerpts: [
        { chunk_id: 'c1', text: 'Første', position: 0, markers: ['1'] },
        { chunk_id: 'c1b', text: 'Tredje', position: 4, markers: ['2'] },
        { chunk_id: 'c1c', text: 'Ikke sitert', position: 7 },
      ],
      markers: ['1', '2'],
    },
    {
      index: 3,
      title: 'Årsrapport',
      document_id: 'd2',
      excerpts: [{ chunk_id: 'c2', text: 'Andre', position: 0, markers: ['3'] }],
      markers: ['3'],
    },
  ],
  markers: [
    { marker: '1', chunk_id: 'c1', document: 'd1' },
    { marker: '2', chunk_id: 'c1b', document: 'd1' },
    { marker: '3', chunk_id: 'c2', document: 'd2' },
  ],
};

const excerptMarkers = [
  { marker: '1', chunkId: 'c1', documentId: 'd1' },
  { marker: '2', chunkId: 'c1b', documentId: 'd1' },
  { marker: '3', chunkId: 'c2', documentId: 'd2' },
];

const excerptSources = [
  {
    index: 1,
    title: 'Tildelingsbrev',
    documentId: 'd1',
    excerpts: [
      { chunkId: 'c1', text: 'Første', position: 0, markers: ['1'] },
      { chunkId: 'c1b', text: 'Tredje', position: 4, markers: ['2'] },
      { chunkId: 'c1c', text: 'Ikke sitert', position: 7 },
    ],
    markers: ['1', '2'],
  },
  {
    index: 3,
    title: 'Årsrapport',
    documentId: 'd2',
    excerpts: [{ chunkId: 'c2', text: 'Andre', position: 0, markers: ['3'] }],
    markers: ['3'],
  },
];

// Each excerpt's own section, in the shape the client reads when a response carries one.
const headedSource = {
  index: 1,
  title: 'Tildelingsbrev',
  document_id: 'd1',
  excerpts: [
    { chunk_id: 'c1', text: 'Første', position: 0, heading: '1 Innledning' },
    { chunk_id: 'c7', text: 'Mål', position: 4, heading: '3 Styringsparametere › 3.2 Mål' },
  ],
};

const headedExcerpts = [
  { chunkId: 'c1', text: 'Første', position: 0, heading: '1 Innledning' },
  { chunkId: 'c7', text: 'Mål', position: 4, heading: '3 Styringsparametere › 3.2 Mål' },
];

describe('@genai/client requests', () => {
  it('lists the documents a filter keeps with q, limit and offset in the documented names', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({
        documents: [{ id: '16334', title: 'Evaluering', fields: { orgs_short: ['DFØ'] } }],
        total: 812,
        limit: 25,
        offset: 25,
      }),
    );
    const client = createClient({ baseUrl: 'http://api', apiKey: 'k', fetch: fetchFn });
    const filter = { fields: [selection('concerned_years', [2024])] };

    const list = await client.documents({
      tenant: 'digdir',
      datasetConfigKey: 'kudos',
      filter,
      query: 'dfø',
      limit: 25,
      offset: 25,
    });

    const url = new URL(calls[0]?.url ?? '');
    expect(url.pathname).toBe('/api/documents');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      tenant: 'digdir',
      'dataset-config-key': 'kudos',
      filter: JSON.stringify(filter),
      q: 'dfø',
      limit: '25',
      offset: '25',
    });
    expect(list).toEqual({
      documents: [{ id: '16334', title: 'Evaluering', fields: { orgs_short: ['DFØ'] } }],
      total: 812,
      limit: 25,
      offset: 25,
    });
  });

  it('sends the API key, the end user and the pinned version as the contract headers', async () => {
    const { calls, fetchFn } = recording(() => Response.json({ data: [] }));
    const client = createClient({
      baseUrl: 'http://api/',
      apiKey: 'k',
      userId: 'ola',
      version: 3,
      fetch: fetchFn,
    });

    await client.listServices();

    const headers = new Headers(calls[0]?.init.headers);
    expect(calls[0]?.url).toBe('http://api/v1/models');
    expect([
      headers.get('x-api-key'),
      headers.get('x-user-id'),
      headers.get('genai-version'),
    ]).toEqual(['k', 'ola', '3']);
  });

  it('sends a bearer token from a function for browser clients, never an API key', async () => {
    const { calls, fetchFn } = recording(() => Response.json({ data: [] }));
    const client = createClient({ baseUrl: 'http://api', token: async () => 't1', fetch: fetchFn });

    await client.listServices();

    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('authorization')).toBe('Bearer t1');
    expect(headers.has('x-api-key')).toBe(false);
  });

  it('puts conversation, filters and dataset on the ask in the documented field names', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Svar' } }],
        conversation_id: 'k1',
      }),
    );
    const client = createClient({ baseUrl: 'http://api', apiKey: 'k', fetch: fetchFn });
    const filters = { fields: [selection('concerned_years', [2024, 2025])] };

    const answer = await client.ask({
      service: 'ka__default',
      question: 'Hva?',
      newConversation: true,
      filters,
      dataset: { tenant: 'digdir', key: 'kudos' },
    });

    expect(bodyOf(calls[0])).toMatchObject({
      model: 'ka__default',
      messages: [{ role: 'user', content: 'Hva?' }],
      genai_conversation: true,
      tenant: 'digdir',
      dataset_config_key: 'kudos',
      filters: {
        fields: [
          { field: 'concerned_years', 'value-type': 'integer', 'selected-options': [2024, 2025] },
        ],
      },
    });
    expect(answer.conversationId).toBe('k1');
  });

  it('sends the documents the person left out as genai_left_out beside the filter, and nothing for none', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Svar' } }] }),
    );
    const client = createClient({ baseUrl: 'http://api', apiKey: 'k', fetch: fetchFn });
    const filters = { fields: [selection('type', ['Evaluering'])] };

    await client.ask({ service: 'ka__default', question: 'Hva?', filters, leftOut: ['16334'] });
    await client.ask({ service: 'ka__default', question: 'Hva?', filters, leftOut: [] });

    expect(bodyOf(calls[0])).toMatchObject({ filters, genai_left_out: ['16334'] });
    expect(bodyOf(calls[1])).not.toHaveProperty('genai_left_out');
  });

  it('maps the sources to one document each with indexed excerpts and the task id', async () => {
    const { fetchFn } = recording(
      () =>
        new Response(
          JSON.stringify({
            id: 'c',
            choices: [{ message: { content: 'Se [1].' } }],
            sources: [
              {
                index: 1,
                title: 'Tildelingsbrev',
                url: 'https://x.no/d1',
                document_id: 'd1',
                excerpts: [
                  { chunk_id: 'c1', text: 'A', position: 0 },
                  { chunk_id: 'c2', text: 'B' },
                ],
              },
            ],
          }),
          { headers: { 'genai-task': 't-9', 'content-type': 'application/json' } },
        ),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.taskId).toBe('t-9');
    expect(answer.sources).toEqual([
      {
        index: 1,
        title: 'Tildelingsbrev',
        url: 'https://x.no/d1',
        documentId: 'd1',
        excerpts: [
          { chunkId: 'c1', text: 'A', position: 0 },
          { chunkId: 'c2', text: 'B' },
        ],
      },
    ]);
  });

  it('keeps a source’s publisher, type, concerned year, lookup credit and own kind, so a live answer shows what a reloaded one does', async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1] og [2].' } }],
        sources: [
          {
            index: 1,
            title: 'Årsrapport',
            document_id: 'd1',
            publisher: 'Digdir',
            document_type: 'Årsrapport',
            concerned_year: 2023,
            own: 'kept',
            excerpts: [],
          },
          {
            index: 2,
            title: 'Statsregnskapet',
            document_id: 'tool:1',
            kind: 'lookup',
            credit: { text: 'DFØ', licence: 'NLOD', url: 'https://dfo.no' },
            excerpts: [],
          },
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]).toMatchObject({
      publisher: 'Digdir',
      documentType: 'Årsrapport',
      concernedYear: 2023,
      own: 'kept',
    });
    expect(answer.sources[1]).toMatchObject({
      kind: 'lookup',
      credit: { text: 'DFØ', licence: 'NLOD', url: 'https://dfo.no' },
    });
  });

  it('passes on the excerpt each marker cites when the service cites excerpts', async () => {
    const { fetchFn } = recording(() => Response.json(excerptBody));

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.markers).toEqual(excerptMarkers);
    expect(answer.sources).toEqual(excerptSources);
  });

  it('passes on the cited words of a marker as a TextQuoteSelector and drops a malformed one', async () => {
    const quote = { type: 'TextQuoteSelector', exact: 'Tredje', prefix: '', suffix: '' };
    const located = {
      ...excerptBody,
      markers: excerptBody.markers.map((m) =>
        m.marker === '2' ? { ...m, quote } : m.marker === '3' ? { ...m, quote: { exact: 3 } } : m,
      ),
    };
    const expected = excerptMarkers.map((m) => (m.marker === '2' ? { ...m, quote } : m));
    const { fetchFn } = recording(() => Response.json(located));

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.markers).toEqual(expected);
  });

  it('leaves the markers out when the service cites documents', async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1].' } }],
        sources: [{ index: 1, title: 'T', excerpts: [{ chunk_id: 'c1', text: 'A' }] }],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer).not.toHaveProperty('markers');
    expect(answer.sources[0]).not.toHaveProperty('markers');
    expect(answer.sources[0]?.excerpts[0]).not.toHaveProperty('markers');
  });

  it('drops a marker that does not name its excerpt and document', async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        ...excerptBody,
        markers: [
          { marker: '1', chunk_id: 'c1', document: 'd1' },
          { marker: '2', document: 'd1' },
          { marker: '3', chunk_id: 'c2' },
          { chunk_id: 'c2', document: 'd2' },
          '4',
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.markers).toEqual([{ marker: '1', chunkId: 'c1', documentId: 'd1' }]);
  });

  it('answers without markers when none of the listed markers names its excerpt and document', async () => {
    const { fetchFn } = recording(() =>
      Response.json({ ...excerptBody, markers: [{ marker: '1' }, '2'] }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer).not.toHaveProperty('markers');
  });

  it('keeps only the markers that are text on a source and an excerpt', async () => {
    const [first] = excerptBody.sources;
    const { fetchFn } = recording(() =>
      Response.json({
        ...excerptBody,
        sources: [
          {
            ...first,
            markers: ['1', 2, null],
            excerpts: [{ chunk_id: 'c1', text: 'Første', markers: ['1', { n: 1 }] }],
          },
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]?.markers).toEqual(['1']);
    expect(answer.sources[0]?.excerpts[0]?.markers).toEqual(['1']);
  });

  it("keeps each excerpt's heading from the answer", async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1].' } }],
        sources: [headedSource],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]?.excerpts).toEqual(headedExcerpts);
  });

  it("keeps each excerpt's page, the page it ends on and its link to that page", async () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1].' } }],
        sources: [
          {
            index: 1,
            title: 'Sykepenger',
            excerpts: [
              { chunk_id: 'c1', text: 'Sammendrag.', page: 6, page_end: 7, url: `${pdf}#page=6` },
              { chunk_id: 'c2', text: 'Risiko.', page: '9', url: 9 },
            ],
          },
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]?.excerpts).toEqual([
      { chunkId: 'c1', text: 'Sammendrag.', page: 6, pageEnd: 7, url: `${pdf}#page=6` },
      { chunkId: 'c2', text: 'Risiko.' },
    ]);
  });

  it('the client keeps the boxes of an excerpt, and drops a malformed one', async () => {
    const region = { page: 6, box: [0.1, 0.2, 0.9, 0.3], start: 0, end: 11 };
    const regions = [region, { ...region, box: [0.1, 0.2] }, { ...region, page: 0 }, 'x'];
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1].' } }],
        sources: [
          {
            index: 1,
            title: 'Sykepenger',
            excerpts: [
              { chunk_id: 'c1', text: 'Sammendrag.', page: 6, regions },
              { chunk_id: 'c2', text: 'Risiko.', page: 9, regions: 'x' },
            ],
          },
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]?.excerpts).toEqual([
      { chunkId: 'c1', text: 'Sammendrag.', page: 6, regions: [region] },
      { chunkId: 'c2', text: 'Risiko.', page: 9 },
    ]);
  });

  it('the client keeps an excerpt url that opens its element and has no page', async () => {
    const page = 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj';
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1].' } }],
        sources: [
          {
            index: 1,
            title: 'AI-forordningen',
            excerpts: [
              { chunk_id: 'c1', text: 'Artikkel 26.', url: `${page}#art_26` },
              { chunk_id: 'c2', text: 'Uten anker.', url: page },
              { chunk_id: 'c3', text: 'Skript.', url: 'javascript:alert(1)//#art_26' },
            ],
          },
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]?.excerpts).toEqual([
      { chunkId: 'c1', text: 'Artikkel 26.', url: `${page}#art_26` },
      { chunkId: 'c2', text: 'Uten anker.' },
      { chunkId: 'c3', text: 'Skript.' },
    ]);
  });

  it('leaves the heading out when the excerpt has none', async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Se [1].' } }],
        sources: [
          {
            index: 1,
            title: 'T',
            excerpts: [
              { chunk_id: 'c1', text: 'A', heading: '1 Innledning' },
              { chunk_id: 'c2', text: 'B' },
              { chunk_id: 'c3', text: 'C', heading: 3 },
            ],
          },
        ],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.sources[0]?.excerpts).toStrictEqual([
      { chunkId: 'c1', text: 'A', heading: '1 Innledning' },
      { chunkId: 'c2', text: 'B' },
      { chunkId: 'c3', text: 'C' },
    ]);
  });

  it('turns an error body into an ApiError with status, code and field errors', async () => {
    const { fetchFn } = recording(() =>
      Response.json(
        {
          error: { code: 'invalid_filters', message: 'Unknown field' },
          errors: [{ path: 'filters.fields[0].field', message: 'Unknown field' }],
        },
        { status: 400 },
      ),
    );
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    const error = await client.ask({ service: 's', question: 'q' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'invalid_filters',
      fieldErrors: [{ path: 'filters.fields[0].field', message: 'Unknown field' }],
    });
  });

  it('cancels a run by its task id with the same credentials, and says where the stop has got to', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({ id: 'task/1', object: 'task', status: 'running' }, { status: 202 }),
    );
    const client = createClient({
      baseUrl: 'http://api',
      apiKey: 'k',
      userId: 'ola',
      fetch: fetchFn,
    });

    const cancelled = await client.cancel('task/1');

    expect(calls[0]?.url).toBe('http://api/v1/tasks/task%2F1/cancel');
    expect(calls[0]?.init.method).toBe('POST');
    expect(new Headers(calls[0]?.init.headers).get('x-user-id')).toBe('ola');
    expect(cancelled).toEqual({ taskId: 'task/1', status: 'running' });
  });

  it('takes the code from a genki problem type when the body names no code', async () => {
    const problem = {
      type: 'urn:genai:problem:locked-environment',
      status: 403,
      title: 'Låst miljø',
      detail: 'Testmiljøet er låst for denne tjenesten.',
    };
    const error = await apiErrorFrom(
      new Response(JSON.stringify(problem), {
        status: 403,
        headers: { 'content-type': 'application/problem+json' },
      }),
    );
    expect(error).toMatchObject({
      status: 403,
      code: 'locked-environment',
      message: 'Testmiljøet er låst for denne tjenesten.',
    });
    const other = await apiErrorFrom(
      new Response(JSON.stringify({ ...problem, type: 'https://example.no/problem' }), {
        status: 403,
      }),
    );
    expect(other.code).toBeUndefined();
  });

  it('throws the refusal of a cancel for a finished run as an ApiError', async () => {
    const { fetchFn } = recording(() =>
      Response.json(
        { error: { code: 'run_finished', message: 'The run has already finished.' } },
        { status: 409 },
      ),
    );
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    await expect(client.cancel('t1')).rejects.toMatchObject({ status: 409, code: 'run_finished' });
  });
});

describe('@genai/client stored conversations', () => {
  const conversation = {
    id: 'k1',
    topic: 'Ventetid',
    serviceId: 's',
    agentId: 's',
    userId: 'u',
    tags: [],
    created: 1,
  };
  const question = {
    id: 'm1',
    role: 'user',
    text: 'Hva?',
    created: 1,
    tags: [],
    filterValue: null,
    chunks: [],
  };
  const stored = (answer: Record<string, unknown>) =>
    recording(() => Response.json({ conversation, messages: [question, answer] }));
  const reply = {
    id: 'm2',
    role: 'assistant',
    text: excerptBody.choices[0]?.message.content,
    created: 2,
    tags: [],
    filterValue: null,
    chunks: [
      { chunkId: 'c1', docTitle: 'Tildelingsbrev', docNum: 'd1', contentMarkdown: 'Første' },
    ],
    task: 't-1',
  };

  it('reads the markers of a stored turn that cites excerpts', async () => {
    const { sources, markers } = excerptBody;
    const { fetchFn } = stored({ ...reply, sources, markers });

    const { messages } = await createClient({
      baseUrl: 'http://api',
      fetch: fetchFn,
    }).conversations.get('k1');

    expect(messages[1]?.markers).toEqual(excerptMarkers);
    expect(messages[1]?.sources).toEqual(excerptSources);
  });

  it('reads a stored turn whose run was cancelled as stopped, with the text it had made', async () => {
    const { fetchFn } = stored({ ...reply, text: 'Første [1]', chunks: [], stopped: true });

    const { messages } = await createClient({
      baseUrl: 'http://api',
      fetch: fetchFn,
    }).conversations.get('k1');

    expect(messages[1]).toMatchObject({ text: 'Første [1]', stopped: true });
    expect(messages[0]).not.toHaveProperty('stopped');
  });

  it('reads the sources of a stored turn in the same shape as an answer gives them', async () => {
    const { fetchFn } = stored({ ...reply, sources: [headedSource] });

    const { messages } = await createClient({
      baseUrl: 'http://api',
      fetch: fetchFn,
    }).conversations.get('k1');

    expect(messages[1]?.sources).toEqual([
      { index: 1, title: 'Tildelingsbrev', documentId: 'd1', excerpts: headedExcerpts },
    ]);
    expect(messages[1]).not.toHaveProperty('markers');
  });

  it('leaves out stored markers when none of them names its excerpt and document', async () => {
    const { sources } = excerptBody;
    const { fetchFn } = stored({ ...reply, sources, markers: [{ marker: '1' }, '2'] });

    const { messages } = await createClient({
      baseUrl: 'http://api',
      fetch: fetchFn,
    }).conversations.get('k1');

    expect(messages[1]).not.toHaveProperty('markers');
  });

  it('reads a stored turn without sources or markers as before, every field kept', async () => {
    const { fetchFn } = stored(reply);

    const body = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).conversations.get(
      'k1',
    );

    expect(body).toStrictEqual({ conversation, messages: [question, reply] });
  });
});

describe('@genai/client streaming', () => {
  const live = [
    frame({ role: 'assistant' }, { conversation_id: 'k1' }),
    frame({ content: 'Første utkast' }),
    frame({}, { retract: true }),
    frame({ content: 'Svar [1].' }),
    frame({}, { genai_step: { event: 'agent/iteration-started', iteration: 1 } }),
    frame({}, { sources: [{ index: 1, title: 'T', excerpts: [] }], citations: ['u'] }),
    { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ];

  it('replays the retract so the visible text is only the final answer', async () => {
    const { fetchFn } = recording(() => sse(live, { 'genai-task': 't1' }));
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });
    const shown: string[] = [''];

    const answer = await client.ask(
      { service: 's', question: 'q' },
      {
        onText: (t) => (shown[0] += t),
        onRetract: () => (shown[0] = ''),
      },
    );

    expect(shown[0]).toBe('Svar [1].');
    expect(answer).toMatchObject({
      text: 'Svar [1].',
      conversationId: 'k1',
      taskId: 't1',
      citations: ['u'],
    });
    expect(answer.sources[0]?.index).toBe(1);
  });

  it('tells the task id before the first text, so a stream can be stopped while it runs', async () => {
    const { fetchFn } = recording(() => sse(live, { 'genai-task': 't1' }));
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });
    const types: string[] = [];

    for await (const event of client.stream({ service: 's', question: 'q' })) {
      types.push(event.type);
      if (event.type === 'task') expect(event.taskId).toBe('t1');
    }

    expect(types.slice(0, 3)).toEqual(['task', 'conversation', 'text']);
  });

  it('asks for live streaming, and for steps only when a step handler is given', async () => {
    const { calls, fetchFn } = recording(() => sse(live));
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    await client.ask({ service: 's', question: 'q' }, { onText: () => undefined });
    await client.ask({ service: 's', question: 'q' }, { onStep: () => undefined });

    expect(bodyOf(calls[0])).toMatchObject({ stream: true, genai_stream: 'live' });
    expect(bodyOf(calls[0])).not.toHaveProperty('genai_steps');
    expect(bodyOf(calls[1])).toMatchObject({ genai_steps: true });
  });

  it('yields typed events in order and throws when the run fails inside the stream', async () => {
    const failing = [
      frame({ content: 'Error: modellen svarte ikke' }),
      {
        ...frame({}),
        choices: [{ index: 0, delta: {}, finish_reason: 'error' }],
        error: { message: 'modellen svarte ikke', failure_code: 'model_error' },
      },
    ];
    const ok = recording(() => sse(live));
    const bad = recording(() => sse(failing));

    const types = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: ok.fetchFn }).stream(
      { service: 's', question: 'q' },
      { steps: true },
    ))
      types.push(e.type);
    const error = await createClient({ baseUrl: 'http://api', fetch: bad.fetchFn })
      .ask({ service: 's', question: 'q' }, {})
      .catch((e: unknown) => e);

    expect(types).toEqual(['conversation', 'text', 'retract', 'text', 'step', 'sources', 'done']);
    expect(error).toMatchObject({ code: 'model_error', message: 'modellen svarte ikke' });
  });

  it('sends files with the question as genai_documents', async () => {
    const { calls, fetchFn } = recording(() => sse(live));
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    const events = [];
    for await (const e of client.stream({
      service: 's',
      question: 'q',
      documents: [{ name: 'notat.txt', mediaType: 'text/plain', data: 'aGVp' }],
    }))
      events.push(e);
    expect(events.at(-1)).toMatchObject({ type: 'done' });

    expect(bodyOf(calls[0])).toMatchObject({
      genai_documents: [{ name: 'notat.txt', media_type: 'text/plain', data: 'aGVp' }],
    });
  });

  it('tells which files are being read, and which were searched, when the stream says so', async () => {
    const { fetchFn } = recording(() =>
      sse([
        frame({}, { genai_reading: { documents: ['rapport.pdf'] } }),
        frame({ content: 'Svar.' }),
        frame(
          {},
          {
            searched_documents: [
              { name: 'rapport.pdf', state: 'searched' },
              { name: 'vedlegg.pdf', state: 'reading' },
              { name: 7, state: 'searched' },
            ],
          },
        ),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    const searched = [
      { name: 'rapport.pdf', state: 'searched' },
      { name: 'vedlegg.pdf', state: 'reading' },
    ];
    expect(events[0]).toEqual({ type: 'reading', documents: ['rapport.pdf'] });
    expect(events).toContainEqual({ type: 'searched', documents: searched });
    expect(events.at(-1)).toMatchObject({ type: 'done', answer: { searchedDocuments: searched } });
  });

  it('asks for follow-up questions with genai_follow_ups only when the request says so', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Svar.' } }] }),
    );
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    await client.ask({ service: 's', question: 'q', followUps: true });
    await client.ask({ service: 's', question: 'q' });

    expect(bodyOf(calls[0]).genai_follow_ups).toBe(true);
    expect(bodyOf(calls[1])).not.toHaveProperty('genai_follow_ups');
  });

  it('asks for deep research with genai_research only when the request says so', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Svar.' } }] }),
    );
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    await client.ask({ service: 's', question: 'q', research: true });
    await client.ask({ service: 's', question: 'q' });

    expect(bodyOf(calls[0]).genai_research).toBe(true);
    expect(bodyOf(calls[1])).not.toHaveProperty('genai_research');
  });

  it('asks in a mode of the service with genai_mode only when the request names one', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Svar.' } }] }),
    );
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    await client.ask({ service: 's', question: 'q', mode: 'summary' });
    await client.ask({ service: 's', question: 'q' });

    expect(bodyOf(calls[0]).genai_mode).toBe('summary');
    expect(bodyOf(calls[1])).not.toHaveProperty('genai_mode');
  });

  it('yields the follow-up questions as their own event and keeps them on the answer', async () => {
    const { fetchFn } = recording(() =>
      sse([
        frame({ content: 'Svar.' }),
        frame({}, { follow_ups: ['Hva med 2023?', 7, 'Hvem målte?'] }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    expect(events).toContainEqual({
      type: 'follow-ups',
      questions: ['Hva med 2023?', 'Hvem målte?'],
    });
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      answer: { followUps: ['Hva med 2023?', 'Hvem målte?'] },
    });
  });

  it('reads the follow-up questions of an answer that is not streamed', async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Svar.' } }],
        follow_ups: ['Hva med 2023?', 'Hvem målte?'],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.followUps).toEqual(['Hva med 2023?', 'Hvem målte?']);
  });

  it('says the run has started when a stream that read its files first sends genai_task', async () => {
    const { fetchFn } = recording(() =>
      sse([
        frame({}, { genai_reading: { documents: ['rapport.pdf'] } }),
        frame({}, { genai_task: 'task-1' }),
        frame({ content: 'Svar.' }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    expect(events.slice(0, 3)).toEqual([
      { type: 'reading', documents: ['rapport.pdf'] },
      { type: 'task', taskId: 'task-1' },
      { type: 'text', text: 'Svar.' },
    ]);
    expect(events.at(-1)).toMatchObject({ type: 'done', answer: { taskId: 'task-1' } });
  });

  it('reads the searched files of an answer that is not streamed', async () => {
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Svar.' } }],
        searched_documents: [{ name: 'rapport.pdf', state: 'searched' }],
      }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.searchedDocuments).toEqual([{ name: 'rapport.pdf', state: 'searched' }]);
  });

  const figure = {
    title: { nb: 'Virksomheter', en: 'Units' },
    table: { columns: [{ key: 'name', label: { nb: 'Navn', en: 'Name' } }], rows: [{ name: 'A' }] },
    source: { cite: { nb: 'Kilde: X.', en: 'Source: X.' } },
  };

  it('keeps the figures of a streamed answer, and leaves out one without a cite line', async () => {
    const { fetchFn } = recording(() =>
      sse([
        frame({ content: 'Svar (figur 1).' }),
        frame({}, { figures: [figure, { ...figure, source: {} }] }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    expect(events.at(-1)).toMatchObject({ type: 'done', answer: { figures: [figure] } });
  });

  it('reads the figures of an answer that is not streamed', async () => {
    const { fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Svar.' } }], figures: [figure] }),
    );

    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.figures).toEqual([figure]);
  });

  it('passes the markers on with the streamed sources and with the finished answer', async () => {
    const { sources, markers } = excerptBody;
    const { fetchFn } = recording(() =>
      sse([
        frame({ content: 'Første [1], tredje [2] og andre [3].' }),
        frame({}, { sources, markers }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    expect(events.at(-2)).toEqual({
      type: 'sources',
      sources: excerptSources,
      citations: [],
      markers: excerptMarkers,
    });
    expect(events.at(-1)).toMatchObject({
      type: 'done',
      answer: { sources: excerptSources, markers: excerptMarkers },
    });
  });

  it('hands the markers to onSources along with the sources', async () => {
    const { sources, markers } = excerptBody;
    const { fetchFn } = recording(() =>
      sse([
        frame({ content: 'Første [1].' }),
        frame({}, { sources, markers }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );
    const seen: unknown[] = [];

    await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask(
      { service: 's', question: 'q' },
      { onSources: (_sources, markers) => seen.push(markers) },
    );

    expect(seen).toEqual([excerptMarkers]);
  });

  it('streams no markers when the service cites documents', async () => {
    const { fetchFn } = recording(() => sse(live));

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    const done = events.at(-1);
    expect(events.find((e) => e.type === 'sources')).not.toHaveProperty('markers');
    expect(done?.type === 'done' && done.answer).not.toHaveProperty('markers');
  });

  it("keeps each excerpt's heading in the streamed sources and the finished answer", async () => {
    const { fetchFn } = recording(() =>
      sse([
        frame({ content: 'Se [1].' }),
        frame({}, { sources: [headedSource] }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );

    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    const streamed = events.find((e) => e.type === 'sources');
    const done = events.at(-1);
    expect(streamed?.type === 'sources' && streamed.sources[0]?.excerpts).toEqual(headedExcerpts);
    expect(done?.type === 'done' && done.answer.sources[0]?.excerpts).toEqual(headedExcerpts);
  });
});

describe('@genai/client plans and refines', () => {
  const plan = {
    questions: ['Hva hindrer deling?', 'Hva er gjort?'],
    scope: { types: ['Årsrapport'], years: [2023] },
    format: 'bullets' as const,
    depth: 'thorough' as const,
    estimateSeconds: 60,
  };

  it('genai_plan and genai_refine are sent as given', async () => {
    const { calls, fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Svar.' } }] }),
    );
    const client = createClient({ baseUrl: 'http://api', fetch: fetchFn });

    await client.ask({ service: 's', question: 'q', conversationId: 't', plan });
    await client.ask({
      service: 's',
      question: 'Kortere',
      conversationId: 't',
      refine: { of: 'task-1', ask: 'scope', scope: 'Årsrapport' },
    });

    expect(bodyOf(calls[0]).genai_plan).toEqual(plan);
    expect(bodyOf(calls[1]).genai_refine).toEqual({
      of: 'task-1',
      ask: 'scope',
      scope: 'Årsrapport',
    });
    expect(bodyOf(calls[1])).not.toHaveProperty('genai_plan');
  });

  it('plan is read from the answer, streamed or not', async () => {
    const plain = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'Forslag.' } }], plan }),
    );
    const answer = await createClient({ baseUrl: 'http://api', fetch: plain.fetchFn }).ask({
      service: 's',
      question: 'q',
    });
    const streamed = recording(() =>
      sse([
        frame({ content: 'Forslag.' }),
        frame({}, { plan }),
        { ...frame({}), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    );
    const events = [];
    for await (const e of createClient({ baseUrl: 'http://api', fetch: streamed.fetchFn }).stream({
      service: 's',
      question: 'q',
    }))
      events.push(e);

    expect(answer.plan).toEqual(plan);
    expect(events.at(-1)).toMatchObject({ type: 'done', answer: { plan } });
  });

  it('a plan’s scope is read with its choice and estimate, and its sub-questions are the plan’s questions', async () => {
    const research = {
      brief: 'Hva evalueringer sier om digital veiledning.',
      term: 'digital veiledning',
      include: ['Chat'],
      exclude: ['Lærere'],
      subQuestions: ['Noe annet'],
      filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 }, extra: 1 },
      format: 'report',
      estimate: { kr: 3.5, seconds: 110 },
      ambiguity: { question: 'Hva mener du?', options: ['Innbyggere', 'Lærere'] },
    };
    const { fetchFn } = recording(() =>
      Response.json({
        id: 'c',
        choices: [{ message: { content: 'Forslag.' } }],
        plan: { ...plan, research },
      }),
    );
    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer.plan?.research).toEqual({
      ...research,
      subQuestions: plan.questions,
      filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
    });
  });

  it('a plan without a question is left out', async () => {
    const { fetchFn } = recording(() =>
      Response.json({ id: 'c', choices: [{ message: { content: 'x' } }], plan: { questions: [] } }),
    );
    const answer = await createClient({ baseUrl: 'http://api', fetch: fetchFn }).ask({
      service: 's',
      question: 'q',
    });

    expect(answer).not.toHaveProperty('plan');
  });
});

describe('a dropped stream', () => {
  const cutAfter = (text: string) => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(text));
        },
        pull(controller) {
          controller.error(new TypeError('network error'));
        },
      }),
      { headers: { 'content-type': 'text/event-stream', 'genai-task': 't1' } },
    );
  };
  const first = `data: ${JSON.stringify(frame({ role: 'assistant' }))}\n\nid: 4\ndata: ${JSON.stringify(frame({ content: 'Hei' }))}\n\n`;

  it('resumes from the last event id it got and keeps the text it had', async () => {
    const { calls, fetchFn } = recording((url) =>
      url.includes('/v1/tasks/')
        ? sse([
            frame({ content: ' der' }),
            frame({}, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
          ])
        : cutAfter(first),
    );
    const client = createClient({ baseUrl: 'https://genki.test', fetch: fetchFn });
    const texts: string[] = [];
    let answer = '';
    for await (const event of client.stream(
      { service: 's', question: 'q' },
      { steps: true, resumeDelaysMs: [0] },
    )) {
      if (event.type === 'text') texts.push(event.text);
      if (event.type === 'done') answer = event.answer.text;
    }
    expect(texts).toEqual(['Hei', ' der']);
    expect(answer).toBe('Hei der');
    const resume = new URL(calls[1]?.url ?? '');
    expect(resume.pathname).toBe('/v1/tasks/t1/stream');
    expect(resume.searchParams.get('after')).toBe('4');
    expect(resume.searchParams.get('steps')).toBe('true');
    expect(calls[1]?.init.method).toBe('GET');
  });

  it('tries to pick the run up once per delay it has, and then gives up with the cut', async () => {
    const { calls, fetchFn } = recording((url) => {
      if (url.includes('/v1/tasks/')) throw new TypeError('offline');
      return cutAfter(first);
    });
    const client = createClient({ baseUrl: 'https://genki.test', fetch: fetchFn });
    const drain = async () => {
      for await (const event of client.stream(
        { service: 's', question: 'q' },
        { resumeDelaysMs: [0, 0, 0] },
      ))
        void event;
    };
    await expect(drain()).rejects.toBeInstanceOf(TypeError);
    expect(calls.filter((c) => c.url.includes('/v1/tasks/'))).toHaveLength(3);
  });

  it('stops waiting to pick the run up when the question is stopped', async () => {
    const { calls, fetchFn } = recording(() => cutAfter(first));
    const client = createClient({ baseUrl: 'https://genki.test', fetch: fetchFn });
    const controller = new AbortController();
    const drain = async () => {
      for await (const event of client.stream(
        { service: 's', question: 'q' },
        { resumeDelaysMs: [60_000], signal: controller.signal },
      ))
        if (event.type === 'text') controller.abort(new DOMException('stopped', 'AbortError'));
    };
    await expect(drain()).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(1);
  });

  it('gives up with the cut when the run cannot be picked up', async () => {
    const { fetchFn } = recording((url) =>
      url.includes('/v1/tasks/')
        ? Response.json({ error: { code: 'task_not_found' } }, { status: 404 })
        : cutAfter(first),
    );
    const client = createClient({ baseUrl: 'https://genki.test', fetch: fetchFn });
    const drain = async () => {
      for await (const event of client.stream(
        { service: 's', question: 'q' },
        { resumeDelaysMs: [0, 0] },
      ))
        void event;
    };
    await expect(drain()).rejects.toBeInstanceOf(TypeError);
  });
});
