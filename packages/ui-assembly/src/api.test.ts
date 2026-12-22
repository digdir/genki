import { ApiError, type StreamEvent } from '@genai/client';
import { emptyLayout, readFootnotes } from '@genai/ui-blocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type AssistantApi,
  createGenkiApi,
  DocumentUploadError,
  failureOf,
  filterSet,
  FilterTooLarge,
  type GenkiApiOptions,
  HttpError,
  sourceFromWire,
} from './api.js';
import { profileOf, type FieldSpec } from './profile.js';

// A service that cites excerpts: one document, two excerpts, `[1]` and `[2]` one each.
const wireSource = {
  index: 1,
  title: 'Årsrapport 2023',
  document_id: '42',
  excerpts: [
    { chunk_id: 'c1', text: 'Ventetiden gikk ned.', position: 0, markers: ['1'] },
    { chunk_id: 'c2', text: 'Svartiden var kort.', position: 1, markers: ['2'] },
  ],
  markers: ['1', '2'],
};
const wireMarkers = [
  { marker: '1', chunk_id: 'c1', document: '42' },
  { marker: '2', chunk_id: 'c2', document: '42' },
];
const markers = [
  { marker: '1', chunkId: 'c1', documentId: '42' },
  { marker: '2', chunkId: 'c2', documentId: '42' },
];

// A turn answered through MCP has no `sources`: here three chunks from two documents.
const chunks = [
  {
    chunkId: 'c1',
    docTitle: 'Årsrapport 2020',
    docNum: 'd20',
    contentMarkdown: 'Lønn var 153 mill.',
  },
  { chunkId: 'c2', docTitle: 'Årsrapport 2020', docNum: 'd20', contentMarkdown: '176 ansatte.' },
  { chunkId: 'c3', docTitle: 'Årsrapport 2022', docNum: 'd22', contentMarkdown: '169 ansatte.' },
];
const chunkMarkers = [
  { marker: '1', chunk_id: 'c3', document: 'd22' },
  { marker: '2', chunk_id: 'c1', document: 'd20' },
];

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const stream = (...frames: unknown[]) =>
  new Response(
    frames.map((f) => `data: ${typeof f === 'string' ? f : JSON.stringify(f)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );

const api = () => createGenkiApi({ baseUrl: '/genki', tenant: 'digdir' });

afterEach(() => vi.unstubAllGlobals());

describe("the host's fetch", () => {
  it('sends every request through it, the stream and a write too, never through the global one', async () => {
    const global = vi.fn(async () => json({}));
    vi.stubGlobal('fetch', global);
    const own = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith('/api/conversations')
        ? json({ conversation: { id: 't1' } })
        : String(url).endsWith('/chat/completions')
          ? stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]')
          : json({ data: [] }),
    );
    const sent = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      fetch: own,
      headers: () => ({ authorization: 'Bearer t' }),
    });
    await sent.loadModels();
    const events: StreamEvent[] = [];
    for await (const event of sent.ask({
      question: 'Hei?',
      model: 'ka__default',
      steps: false,
      signal: new AbortController().signal,
    }))
      events.push(event);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    await sent.renameThread({ id: 't1', title: 'Gammel' } as never, 'Ny');
    expect(global).not.toHaveBeenCalled();
    expect(own.mock.calls.map(([url]) => String(url))).toEqual([
      '/genki/v1/models',
      '/genki/api/conversations',
      '/genki/v1/chat/completions',
      '/genki/api/conversations/t1',
    ]);
    for (const [, init] of own.mock.calls as unknown as [string, RequestInit][])
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer t');
  });
});

describe('stopping a run', () => {
  it('cancels the run at /v1/tasks/{task}/cancel', async () => {
    const fetch = vi.fn(async () => json({ id: 'task-1', status: 'cancelled' }));
    vi.stubGlobal('fetch', fetch);
    await api().cancel?.('task-1');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/genki/v1/tasks/task-1/cancel');
    expect(init.method).toBe('POST');
  });

  it('takes a run that already ended or is gone as stopped', async () => {
    for (const [status, code] of [
      [409, 'run_finished'],
      [404, 'task_not_found'],
    ] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ error: { code, message: code } }), {
              status,
              headers: { 'content-type': 'application/json' },
            }),
        ),
      );
      await expect(api().cancel?.('task-1')).resolves.toBeUndefined();
    }
  });

  it('passes on any other failure to cancel', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }),
      ),
    );
    await expect(api().cancel?.('task-1')).rejects.toBeInstanceOf(ApiError);
  });
});

// «Dokumentene som blir med» (issue 1593): genki's list of what a filter keeps, and what is left out.
describe('the documents a filter keeps', () => {
  const filters = {
    fields: [{ field: 'type', type: 'multiselect' as const, 'selected-options': ['Årsrapport'] }],
  };

  it('asks /api/documents for a page under the collection’s owner, with the filter and search', async () => {
    const own = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      json({ documents: [{ id: '1', title: 'Årsrapport 2024', fields: {} }], total: 1 }),
    );
    const listed = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    const page = await listed.loadDocuments?.({ key: 'kudos', tenant: 'dfo' }, filters, {
      query: ' digdir ',
      limit: 25,
      offset: 50,
    });
    expect(page?.documents.map((document) => document.id)).toEqual(['1']);
    const [url] = own.mock.calls[0] ?? [];
    const asked = new URL(String(url), 'http://host');
    expect(asked.pathname).toBe('/genki/api/documents');
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      tenant: 'dfo',
      'dataset-config-key': 'kudos',
      filter: JSON.stringify(filters),
      q: 'digdir',
      limit: '25',
      offset: '50',
    });
  });

  it('asks nothing for an address too long for genki', async () => {
    const own = vi.fn(async () => json({ documents: [] }));
    const listed = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    const wide = {
      fields: [{ field: 'type', 'selected-options': Array.from({ length: 2000 }, (_, n) => n) }],
    };
    await expect(
      listed.loadDocuments?.({ key: 'kudos' }, wide, { limit: 25, offset: 0 }),
    ).rejects.toMatchObject({ status: 431 });
    expect(own).not.toHaveBeenCalled();
  });

  it('sends the documents the reader left out with the question as genai_left_out, and none for none', async () => {
    const own = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]'),
    );
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    for (const leftOut of [['7', '9'], []])
      for await (const _ of sent.ask({
        question: 'Hva sier rapportene?',
        model: 'ka__default',
        conversationId: 't1',
        filters,
        leftOut,
        steps: false,
        signal: new AbortController().signal,
      }))
        void _;
    const bodies = own.mock.calls
      .filter(([url]) => String(url).endsWith('/chat/completions'))
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies.map((body) => body.genai_left_out)).toEqual([['7', '9'], undefined]);
    expect(bodies[0]).toMatchObject({ filters });
  });
});

describe('files sent with a question (#1170)', () => {
  it('sends the question’s files to genki as genai_documents, in base64', async () => {
    const own = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).endsWith('/chat/completions')
        ? stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]')
        : json({}),
    );
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    for await (const _ of sent.ask({
      question: 'Hva sier notatet?',
      model: 'ka__default',
      conversationId: 't1',
      steps: false,
      files: [new File(['hei'], 'notat.txt', { type: 'text/plain' })],
      signal: new AbortController().signal,
    }))
      void _;
    const [, init] =
      own.mock.calls.find(([url]) => String(url).endsWith('/chat/completions')) ?? [];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      conversation_id: 't1',
      genai_documents: [{ name: 'notat.txt', media_type: 'text/plain', data: 'aGVp' }],
    });
  });

  it('reads the names of the files a stored question was sent with', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Rapporten', tags: [], created: 1 },
          messages: [
            {
              id: 'q',
              role: 'user',
              text: 'Hva sier rapporten?',
              created: 1,
              chunks: [],
              attachments: ['rapport.pdf', 7],
            },
            { id: 'a', role: 'assistant', text: 'Fristen er 1. mars.', created: 2, chunks: [] },
          ],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns[0]?.attachments).toEqual(['rapport.pdf']);
  });

  it('two refines with the same chip on different answers both stay after reload, each with its answer, a retried one does not', async () => {
    const message = (id: string, role: 'user' | 'assistant', text: string, extra = {}) => ({
      id,
      role,
      text,
      created: Number(id.slice(1)),
      chunks: [],
      ...extra,
    });
    const refine = (of: string) => ({ input: { refine: { of, ask: 'shorter' } } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Rapporter', tags: [], created: 1 },
          messages: [
            message('m1', 'user', 'Hva sier Nav?'),
            message('m2', 'assistant', 'Nav svar.', { task: 'task-1' }),
            message('m3', 'user', 'Hva sier Lånekassen?'),
            message('m4', 'assistant', 'Lånekassen svar.', { task: 'task-2' }),
            message('m5', 'user', 'Kortere', refine('task-1')),
            message('m6', 'assistant', 'Nav kort.'),
            message('m7', 'user', 'Kortere', refine('task-2')),
            message('m8', 'assistant', 'Lånekassen kort, første forsøk.'),
            message('m9', 'user', 'Kortere', refine('task-2')),
            message('m10', 'assistant', 'Lånekassen kort.'),
          ],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns.map((t) => [t.question, t.answer?.text])).toEqual([
      ['Hva sier Nav?', 'Nav svar.'],
      ['Hva sier Lånekassen?', 'Lånekassen svar.'],
      ['Kortere', 'Nav kort.'],
      ['Kortere', 'Lånekassen kort.'],
    ]);
    expect(turns.map((t) => t.steering?.refine?.of)).toEqual([
      undefined,
      undefined,
      'task-1',
      'task-2',
    ]);
  });
});

describe('projects', () => {
  it('moves a thread made from a project\u2019s page into the project before its first question', async () => {
    const seen: { method: string; url: string; body?: unknown }[] = [];
    const own = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({
        method: init?.method ?? 'GET',
        url: String(url),
        ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}),
      });
      const path = String(url);
      if (path.endsWith('/api/conversations')) return json({ conversation: { id: 't1' } });
      if (path.endsWith('/project')) return json({ conversation: { id: 't1', projectId: 'p1' } });
      return stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]');
    });
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    const events: StreamEvent[] = [];
    for await (const event of sent.ask({
      question: 'Hei?',
      model: 'ka__default',
      projectId: 'p1',
      steps: false,
      signal: new AbortController().signal,
    }))
      events.push(event);
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      'POST /genki/api/conversations',
      'PUT /genki/api/conversations/t1/project',
      'POST /genki/v1/chat/completions',
    ]);
    expect(seen[1]?.body).toEqual({ projectId: 'p1' });
  });

  it('asks nothing in a thread started in a project when the move fails, and leaves no loose thread', async () => {
    const seen: string[] = [];
    const own = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url);
      seen.push(`${init?.method ?? 'GET'} ${path}`);
      if (path.endsWith('/api/conversations')) return json({ conversation: { id: 't1' } });
      if (path.endsWith('/project'))
        return new Response(JSON.stringify({ code: 'internal_error' }), { status: 500 });
      if (init?.method === 'DELETE') return json({ success: true });
      return stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]');
    });
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    const events: StreamEvent[] = [];
    await expect(async () => {
      for await (const event of sent.ask({
        question: 'Hei?',
        model: 'ka__default',
        projectId: 'p1',
        steps: false,
        signal: new AbortController().signal,
      }))
        events.push(event);
    }).rejects.toThrow();
    expect(events).toEqual([]);
    expect(seen).toEqual([
      'POST /genki/api/conversations',
      'PUT /genki/api/conversations/t1/project',
      'DELETE /genki/api/conversations/t1',
    ]);
  });

  it('asks nothing in a project when its thread could not be made, so no answer goes without the goal', async () => {
    const seen: string[] = [];
    const own = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url);
      seen.push(`${init?.method ?? 'GET'} ${path}`);
      if (path.endsWith('/api/conversations'))
        return new Response(JSON.stringify({ code: 'internal_error' }), { status: 500 });
      return stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]');
    });
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    const events: StreamEvent[] = [];
    await expect(async () => {
      for await (const event of sent.ask({
        question: 'Hei?',
        model: 'ka__default',
        projectId: 'p1',
        steps: false,
        signal: new AbortController().signal,
      }))
        events.push(event);
    }).rejects.toThrow();
    expect(events).toEqual([]);
    expect(seen).toEqual(['POST /genki/api/conversations']);
  });

  it('reads the project a thread is in, and lists, makes, changes and deletes projects', async () => {
    const own = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url);
      const method = init?.method ?? 'GET';
      if (path.endsWith('/api/conversations?page_size=100&page_index=0'))
        return json({
          conversations: [
            { id: 't1', topic: 'Inne', tags: [], created: 1, projectId: 'p1' },
            { id: 't2', topic: 'Ute', tags: [], created: 2, projectId: null },
          ],
        });
      if (path.endsWith('/api/projects') && method === 'GET')
        return json({ projects: [{ id: 'p1', name: 'A', goal: 'Mål.', created: 1, updated: 1 }] });
      if (path.endsWith('/api/projects'))
        return json({ project: { id: 'p2', name: 'B', goal: 'Mål.', created: 1, updated: 1 } });
      if (method === 'PUT')
        return json({ project: { id: 'p1', name: 'C', goal: 'Nytt.', created: 1, updated: 2 } });
      return json({ success: true, threads: 3 });
    });
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    expect((await sent.loadThreads()).map((t) => [t.id, t.projectId])).toEqual([
      ['t1', 'p1'],
      ['t2', undefined],
    ]);
    expect(await sent.projects.list()).toEqual([
      { id: 'p1', name: 'A', goal: 'Mål.', updatedAt: 1 },
    ]);
    expect(await sent.projects.create({ name: 'B', goal: 'Mål.' })).toEqual({
      id: 'p2',
      name: 'B',
      goal: 'Mål.',
      updatedAt: 1,
    });
    expect(await sent.projects.update('p1', { name: 'C', goal: 'Nytt.' })).toMatchObject({
      name: 'C',
    });
    expect(await sent.projects.remove('p1')).toEqual({ threads: 3 });
  });
});

describe('a project’s last change', () => {
  it('is left out when the server sends none', async () => {
    const own = vi.fn(async () => json({ projects: [{ id: 'p1', name: 'A', goal: 'Mål.' }] }));
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    expect(await sent.projects.list()).toEqual([{ id: 'p1', name: 'A', goal: 'Mål.' }]);
  });
});

describe("a project's own documents", () => {
  const kept = (over: Record<string, unknown> = {}) => ({
    id: '0b6f3c1e-0000-4000-8000-000000000001',
    name: 'Notat.pdf',
    mediaType: 'application/pdf',
    size: 400_000,
    status: 'ready',
    createdAt: '2026-12-01T10:00:00Z',
    lastUsed: '2026-12-01T10:00:00Z',
    ...over,
  });
  const problem = (status: number, code: string) =>
    new Response(JSON.stringify({ type: 'about:blank', title: 'x', status, code }), {
      status,
      headers: { 'content-type': 'application/problem+json' },
    });

  it('counts a project’s documents when the server sends the count', async () => {
    const own = vi.fn(async () =>
      json({ projects: [{ id: 'p1', name: 'A', goal: 'Mål.', documents: 2 }] }),
    );
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    expect(await sent.projects.list()).toEqual([
      { id: 'p1', name: 'A', goal: 'Mål.', documents: 2 },
    ]);
  });

  it('lists, uploads and removes a project’s documents as rows, with the limit it was given', async () => {
    const seen: string[] = [];
    let body: BodyInit | null | undefined;
    const own = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      seen.push(`${method} ${String(url)}`);
      if (method === 'POST') {
        body = init?.body;
        return json(
          kept({
            id: 'd9',
            name: 'Tall.docx',
            status: 'reading',
            mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: 1_200_000,
          }),
        );
      }
      if (method === 'DELETE') return new Response(null, { status: 202 });
      return json({
        data: [
          kept({ status: 'reading' }),
          kept({
            id: 'd2',
            name: 'Tom.txt',
            mediaType: 'text/plain',
            status: 'refused',
            reason: 'document_no_text',
          }),
          kept({ id: 'd3', status: 'refused', reason: 'document_encrypted' }),
          kept({ id: 'd4', status: 'refused', reason: 'document_conversion_timeout' }),
          kept({ id: 'd5', status: 'refused', reason: 'unsupported_document_type' }),
        ],
      });
    });
    const docs = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      fetch: own,
    }).projectDocuments({
      maxBytes: 10 * 1024 * 1024,
    });
    expect(docs.maxBytes).toBe(10 * 1024 * 1024);
    expect(await docs.list('p 1')).toEqual([
      { id: kept().id, name: 'Notat.pdf', type: 'PDF', size: 400_000, status: 'reading' },
      { id: 'd2', name: 'Tom.txt', type: 'TXT', size: 400_000, status: 'failed', error: 'no-text' },
      {
        id: 'd3',
        name: 'Notat.pdf',
        type: 'PDF',
        size: 400_000,
        status: 'failed',
        error: 'encrypted',
      },
      {
        id: 'd4',
        name: 'Notat.pdf',
        type: 'PDF',
        size: 400_000,
        status: 'failed',
        error: 'timeout',
      },
      {
        id: 'd5',
        name: 'Notat.pdf',
        type: 'PDF',
        size: 400_000,
        status: 'failed',
        error: 'wrong-type',
      },
    ]);
    const file = new File(['b'], 'Tall.docx');
    expect(await docs.upload('p 1', file)).toEqual({
      id: 'd9',
      name: 'Tall.docx',
      type: 'Word',
      size: 1_200_000,
      status: 'reading',
    });
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get('file')).toBeInstanceOf(File);
    await docs.remove('p 1', 'd9');
    expect(seen).toEqual([
      'GET /genki/api/projects/p%201/documents',
      'POST /genki/api/projects/p%201/documents',
      'DELETE /genki/api/projects/p%201/documents/d9',
    ]);
  });

  it('«Dine dokumenter» lists, uploads and deletes at /api/kept-documents', async () => {
    const seen: string[] = [];
    const own = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      seen.push(`${method} ${String(url)}`);
      if (method === 'POST') return json(kept({ id: 'd9', status: 'reading' }));
      if (method === 'DELETE') return new Response(null, { status: 202 });
      return json({ data: [kept({ id: 'd2', status: 'refused', reason: 'document_encrypted' })] });
    });
    const docs = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own }).keptDocuments({
      maxBytes: 1024,
    });
    expect(docs.maxBytes).toBe(1024);
    expect(await docs.list()).toEqual([
      {
        id: 'd2',
        name: 'Notat.pdf',
        type: 'PDF',
        size: 400_000,
        status: 'failed',
        error: 'encrypted',
      },
    ]);
    expect((await docs.upload(new File(['a'], 'Notat.pdf'))).status).toBe('reading');
    await docs.remove('d9');
    expect(seen).toEqual([
      'GET /genki/api/kept-documents',
      'POST /genki/api/kept-documents',
      'DELETE /genki/api/kept-documents/d9',
    ]);
  });

  it('names why an upload was refused, from the status and the code the server gives', async () => {
    const answers = [
      problem(413, 'document_too_large'),
      problem(415, 'unsupported_document_type'),
      problem(422, 'document_encrypted'),
      problem(400, 'document_no_text'),
      problem(503, 'kept_documents_unavailable'),
      problem(404, 'project_not_found'),
      problem(409, 'kept_cap_reached'),
    ];
    const own = vi.fn(async () => answers.shift() as Response);
    const docs = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      fetch: own,
    }).projectDocuments({
      maxBytes: 1024,
    });
    const reasons: unknown[] = [];
    for (let i = 0; i < 7; i += 1)
      await docs
        .upload('p1', new File(['a'], 'a.pdf'))
        .catch((error: unknown) =>
          reasons.push(error instanceof DocumentUploadError ? error.reason : error),
        );
    expect(reasons).toEqual([
      'too-large',
      'wrong-type',
      'encrypted',
      'no-text',
      'unavailable',
      'failed',
      'full',
    ]);
  });
});

describe("a streamed answer's pages", () => {
  it('keeps the page of each excerpt and its link to that page, as a reloaded thread does', async () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    const paged = {
      ...wireSource,
      excerpts: [
        { chunk_id: 'c1', text: 'Sammendrag.', page: 6, page_end: 7, url: `${pdf}#page=6` },
        { chunk_id: 'c2', text: 'Risiko.', page: 9 },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/api/conversations')
          ? json({ conversation: { id: 't1' } })
          : stream(
              { id: 'a1', choices: [{ delta: { content: 'Ned [1], kort [2].' } }] },
              { id: 'a1', sources: [paged], citations: [], markers: wireMarkers },
              '[DONE]',
            ),
      ),
    );
    const events: StreamEvent[] = [];
    for await (const event of api().ask({
      question: 'Sykepenger?',
      model: 'ka__default',
      dataset: { tenant: 'digdir', key: 'kudos' },
      steps: false,
      signal: new AbortController().signal,
    }))
      events.push(event);
    const done = events.find((e) => e.type === 'done');
    const sources = done?.type === 'done' ? done.answer.sources : [];
    expect(
      sources.map((s, at) => sourceFromWire(s, undefined, at)).flatMap((s) => s.excerpts),
    ).toEqual([
      expect.objectContaining({ chunkId: 'c1', page: 6, pageEnd: 7, url: `${pdf}#page=6` }),
      expect.objectContaining({ chunkId: 'c2', page: 9 }),
    ]);
  });
});

describe('the excerpt markers a service names', () => {
  it('passes on the markers @genai/client reads off the stream, on `sources` and on the answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/api/conversations')
          ? json({ conversation: { id: 't1' } })
          : stream(
              { id: 'a1', choices: [{ delta: { content: 'Ned [1], kort [2].' } }] },
              { id: 'a1', sources: [wireSource], citations: [], markers: wireMarkers },
              '[DONE]',
            ),
      ),
    );
    const events: StreamEvent[] = [];
    for await (const event of api().ask({
      question: 'Ventetid?',
      model: 'ka__default',
      dataset: { tenant: 'digdir', key: 'kudos' },
      steps: false,
      signal: new AbortController().signal,
    }))
      events.push(event);
    const sources = events.find((e) => e.type === 'sources');
    const done = events.find((e) => e.type === 'done');
    expect(sources?.type === 'sources' && sources.markers).toEqual(markers);
    expect(done?.type === 'done' && done.answer.markers).toEqual(markers);
  });

  it('reads a stored turn’s markers off its excerpts when the turn keeps no list of its own', async () => {
    const { index, title, document_id, excerpts } = wireSource;
    const storedSource = { index, title, document_id, excerpts };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Ventetid', tags: ['corpus:kudos'], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Ventetid?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'Ned [1], kort [2].',
              created: 2,
              chunks: [],
              sources: [storedSource],
            },
          ],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns[0]?.answer?.markers).toEqual(markers);
  });

  const reloadTurn = async (turn: Record<string, unknown>) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Ventetid', tags: [], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Ventetid?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'Ned [1], kort [2].',
              created: 2,
              chunks: [],
              ...turn,
            },
          ],
        }),
      ),
    );
    return (await api().loadThread('t1')).turns[0]?.answer;
  };

  const reload = (sources: unknown[]) => reloadTurn({ text: 'Ned [1].', sources });

  it('shows a stored failed answer as failed, with the reason its failure code gives', async () => {
    const answer = await reloadTurn({
      text: '',
      task: 'run-1',
      failure: { code: 'deadline_exceeded' },
    });
    expect(answer).toMatchObject({
      text: '',
      status: 'failed',
      runId: 'run-1',
      failure: { kind: 'timeout' },
    });
  });

  it('shows a question whose run genki says failed or was stopped, with no answer stored, as such', async () => {
    const lastQuestion = async (runState: string) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          json({
            conversation: { id: 't1', topic: 'Ventetid', tags: [], created: 1 },
            messages: [
              { id: 'q', role: 'user', text: 'Ventetid?', created: 1, chunks: [], runState },
            ],
          }),
        ),
      );
      return (await api().loadThread('t1')).turns[0]?.answer;
    };
    expect(await lastQuestion('failed')).toMatchObject({
      status: 'failed',
      failure: { kind: 'unknown' },
    });
    expect(await lastQuestion('cancelled')).toMatchObject({ status: 'aborted' });
    expect(await lastQuestion('running')).toBeUndefined();
  });

  it('shows a stored answer the reader stopped as stopped, with the text it had come to', async () => {
    const answer = await reloadTurn({ text: 'Ned', stopped: true, task: 'task-1' });
    expect(answer).toMatchObject({ text: 'Ned', status: 'aborted', runId: 'task-1' });
    expect((await reloadTurn({}))?.status).toBe('complete');
  });

  it('keeps a stored decline a decline after reload, whichever spelling genki stores it under', async () => {
    expect(
      (await reloadTurn({ text: 'Kildene dekker ikke dette.', noAnswer: true }))?.noAnswer,
    ).toBe(true);
    expect(
      (await reloadTurn({ text: 'Kildene dekker ikke dette.', no_answer: true }))?.noAnswer,
    ).toBe(true);
    expect(await reloadTurn({ text: 'Svar.' })).not.toHaveProperty('noAnswer');
  });

  it('reads a stored source’s concerned year, and a lookup’s credit', async () => {
    const answer = await reloadTurn({
      sources: [
        { index: 1, title: 'Årsrapport', document_id: 'd1', concerned_year: 2023, excerpts: [] },
        {
          index: 2,
          title: 'Statsregnskapet',
          document_id: 'tool:1',
          kind: 'lookup',
          credit: { text: 'DFØ', licence: 'NLOD', url: 'javascript:alert(1)' },
          excerpts: [],
        },
      ],
    });
    expect(answer?.sources?.[0]?.concernedYear).toBe(2023);
    expect(answer?.sources?.[1]?.credit).toEqual({ text: 'DFØ', licence: 'NLOD' });
  });

  it('marks the last question running while genki says its run goes on', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Ventetid', tags: [], created: 1 },
          messages: [
            {
              id: 'q',
              role: 'user',
              text: 'Ventetid?',
              created: 1,
              chunks: [],
              runState: 'running',
            },
          ],
        }),
      ),
    );
    expect((await api().loadThread('t1')).turns[0]?.running).toBe(true);
  });

  it('shows the same question asked again later, with other turns between, as two exchanges', async () => {
    const message = (id: string, role: 'user' | 'assistant', text: string) => ({
      id,
      role,
      text,
      created: Number(id.slice(1)),
      chunks: [],
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Ventetid', tags: [], created: 1 },
          messages: [
            message('m1', 'user', 'Hva er fristen?'),
            message('m2', 'assistant', 'Første svar.'),
            message('m3', 'user', 'Hvem bestemmer?'),
            message('m4', 'assistant', 'Direktoratet.'),
            message('m5', 'user', 'Hva er fristen?'),
            message('m6', 'assistant', 'Andre svar.'),
          ],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns.map((t) => t.answer?.text)).toEqual([
      'Første svar.',
      'Direktoratet.',
      'Andre svar.',
    ]);
  });

  it('shows a stored answer’s follow-up questions when the thread is opened again', async () => {
    expect(
      (await reloadTurn({ followUps: ['Hva med 2024?', 'Hvem har ansvaret?', 7] }))?.followUps,
    ).toEqual(['Hva med 2024?', 'Hvem har ansvaret?']);
    expect((await reloadTurn({}))?.followUps).toBeUndefined();
  });

  it('keeps a stored answer’s figures when the thread is opened again, and drops one that is not', async () => {
    const figure = {
      title: { nb: 'Virksomheter', en: 'Units' },
      table: { columns: [{ key: 'name', label: { nb: 'Navn', en: 'Name' } }], rows: [] },
      source: { cite: { nb: 'Kilde: Enhetsregisteret.', en: 'Source: Enhetsregisteret.' } },
    };
    const answer = await reloadTurn({ figures: [figure, { title: 'no table' }] });

    expect(answer?.figures).toEqual([figure]);
  });

  it('keeps the words a stored marker rests on when the thread is opened again', async () => {
    const quote = {
      type: 'TextQuoteSelector',
      exact: 'Svartiden var kort.',
      prefix: '',
      suffix: '',
    };
    const answer = await reloadTurn({
      sources: [wireSource],
      markers: [wireMarkers[0], { ...wireMarkers[1], quote }],
    });

    expect(answer?.markers).toEqual([markers[0], { ...markers[1], quote }]);
  });

  it('leads a stored marker to the excerpt as drawn, also one without an id of its own', async () => {
    const answer = await reload([
      {
        index: 1,
        title: 'Årsrapport 2023',
        excerpts: [{ text: 'Ventetiden gikk ned.', markers: ['1'] }],
      },
    ]);
    const chunkId = answer?.sources?.[0]?.excerpts[0]?.chunkId;
    expect(chunkId).toMatch(/^minted:/);
    expect(answer?.markers).toEqual([{ marker: '1', chunkId }]);
  });

  it('opens a thread whose stored markers are not text, without those markers', async () => {
    const answer = await reload([
      {
        index: 1,
        title: 'Årsrapport 2023',
        document_id: '42',
        excerpts: [
          { chunk_id: 'c1', text: 'Ventetiden gikk ned.', markers: 7 },
          { chunk_id: 'c2', text: 'Svartiden var kort.', markers: [2, '2'] },
        ],
      },
    ]);
    expect(answer?.markers).toEqual([{ marker: '2', chunkId: 'c2', documentId: '42' }]);
  });

  it('reads the markers of a stored turn that cites excerpts from the turn’s own list', async () => {
    const { index, title, document_id } = wireSource;
    const excerpts = wireSource.excerpts.map(({ chunk_id, text, position }) => ({
      chunk_id,
      text,
      position,
    }));
    const answer = await reloadTurn({
      sources: [{ index, title, document_id, excerpts }],
      markers: wireMarkers,
    });
    expect(answer?.markers).toEqual(markers);
  });

  it('follows a stored turn’s own markers where its excerpts name others', async () => {
    const answer = await reloadTurn({
      sources: [wireSource],
      markers: [
        { marker: '1', chunk_id: 'c2', document: '42' },
        { marker: '2', chunk_id: 'c1', document: '42' },
      ],
    });
    expect(answer?.markers).toEqual([
      { marker: '1', chunkId: 'c2', documentId: '42' },
      { marker: '2', chunkId: 'c1', documentId: '42' },
    ]);
  });

  it('gives a chunks-only stored turn its stored markers, not positions', async () => {
    const answer = await reloadTurn({ chunks, markers: chunkMarkers });
    expect(answer?.markers).toEqual([
      { marker: '1', chunkId: 'c3', documentId: 'd22' },
      { marker: '2', chunkId: 'c1', documentId: 'd20' },
    ]);
  });

  it('keeps only the stored markers that name their excerpt and document', async () => {
    const answer = await reloadTurn({
      chunks,
      markers: [
        chunkMarkers[0],
        { marker: '2', chunk_id: 'c1' },
        { marker: 3, chunk_id: 'c2', document: 'd20' },
        { chunk_id: 'c2', document: 'd20' },
        '4',
        null,
      ],
    });
    expect(answer?.markers).toEqual([{ marker: '1', chunkId: 'c3', documentId: 'd22' }]);
  });

  it('reads a chunks-only stored turn by document when none of its markers names an excerpt', async () => {
    const answer = await reloadTurn({ chunks, markers: [{ marker: '1' }, '2'] });
    expect(answer?.markers).toBeUndefined();
    expect(answer?.sources?.map((s) => [s.index, s.documentId])).toEqual([
      [1, 'd20'],
      [2, 'd22'],
    ]);
  });

  it('numbers a chunks-only stored turn without markers by document, never by chunk position', async () => {
    const answer = await reloadTurn({ chunks });
    expect(answer?.markers).toBeUndefined();
    expect(answer?.sources?.map((s) => [s.index, s.documentId])).toEqual([
      [1, 'd20'],
      [2, 'd22'],
    ]);
    expect(answer?.sources?.[0]?.excerpts.map((e) => e.chunkId)).toEqual(['c1', 'c2']);
  });

  it('pairs each footnote of a reloaded answer with its excerpt', async () => {
    const answer = await reloadTurn({ chunks, markers: chunkMarkers });
    const { pairing } = readFootnotes(answer?.text ?? '', answer?.sources, answer?.markers);
    expect(pairing.mode).toBe('excerpt');
    expect(pairing.targets).toEqual(['c3', 'c1']);
    expect(pairing.unpaired).toEqual([]);
  });

  it('names no markers for a service that cites documents', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Ventetid', tags: [], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Ventetid?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'Ned [1].',
              created: 2,
              chunks: [],
              sources: [{ index: 1, title: 'Årsrapport 2023', document_id: '42' }],
            },
          ],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns[0]?.answer?.markers).toBeUndefined();
  });
});

describe('a source from the wire', () => {
  it('gives each excerpt without an id one of its own, the same on every read', () => {
    const raw = {
      title: 'Årsrapport 2023',
      document_id: '7',
      excerpts: [{ text: 'Først.' }, { text: 'Så.' }, { chunk_id: 'c9', text: 'Med id.' }],
    };
    const ids = sourceFromWire(raw).excerpts.map((excerpt) => excerpt.chunkId);
    expect(ids).toEqual(['minted:7:0', 'minted:7:1', 'c9']);
    expect(sourceFromWire(raw).excerpts.map((excerpt) => excerpt.chunkId)).toEqual(ids);
  });

  it("reads whether a source is the person's own file, and nothing else in that field (#1377)", () => {
    const own = (value: unknown) =>
      sourceFromWire({ title: 'x', own: value, excerpts: [] } as never).own;

    expect([own('conversation'), own('kept'), own('dataset'), own(undefined)]).toEqual([
      'conversation',
      'kept',
      undefined,
      undefined,
    ]);
  });

  it('keeps the minted ids of two sources without a document id apart, by their place', () => {
    const raw = { title: 'Uten nummer', excerpts: [{ text: 'Et utdrag.' }] };
    const first = sourceFromWire(raw, undefined, 0).excerpts[0]?.chunkId;
    const second = sourceFromWire(raw, undefined, 1).excerpts[0]?.chunkId;
    expect(first).not.toBe(second);
  });

  it('a source read from the wire keeps its document type', () => {
    expect(sourceFromWire({ document_type: 'Årsrapport', excerpts: [] }).documentType).toBe(
      'Årsrapport',
    );
    expect(sourceFromWire({ document_type: '  ', excerpts: [] })).not.toHaveProperty(
      'documentType',
    );
    const odd = { document_type: 42, excerpts: [] } as unknown as Parameters<
      typeof sourceFromWire
    >[0];
    expect(sourceFromWire(odd)).not.toHaveProperty('documentType');
  });

  it('a source read from the wire keeps its publisher', () => {
    expect(
      sourceFromWire({ publisher: 'Justis- og beredskapsdepartementet', excerpts: [] }).publisher,
    ).toBe('Justis- og beredskapsdepartementet');
    expect(sourceFromWire({ publisher: '  ', excerpts: [] })).not.toHaveProperty('publisher');
    const odd = { publisher: 42, excerpts: [] } as unknown as Parameters<typeof sourceFromWire>[0];
    expect(sourceFromWire(odd)).not.toHaveProperty('publisher');
  });

  it('reads the publish date as genki sends it, `published_at`', () => {
    expect(sourceFromWire({ published_at: '2022-03-01', excerpts: [] }).publishedAt).toBe(
      '2022-03-01',
    );
    expect(sourceFromWire({ publishedAt: '2023-01-01', excerpts: [] }).publishedAt).toBe(
      '2023-01-01',
    );
  });

  it('leaves a missing title empty, for the blocks to name in the reader’s language', () => {
    expect(sourceFromWire({ excerpts: [] }).title).toBe('');
  });

  it("keeps each excerpt's heading for the Sources block to title it by", () => {
    const { excerpts } = sourceFromWire({
      title: 'Tildelingsbrev',
      document_id: '7',
      excerpts: [
        { chunk_id: 'c1', text: 'Først.', heading: '1 Innledning' },
        { chunk_id: 'c7', text: 'Så.', heading: '3 Styringsparametere › 3.2 Mål' },
      ],
    });
    expect(excerpts.map((excerpt) => excerpt.heading)).toEqual([
      '1 Innledning',
      '3 Styringsparametere › 3.2 Mål',
    ]);
  });

  it('leaves the heading out when the excerpt has none, or a stored one that is not text', () => {
    const { excerpts } = sourceFromWire({
      title: 'Tildelingsbrev',
      document_id: '7',
      excerpts: [
        { chunk_id: 'c1', text: 'Først.', heading: '1 Innledning' },
        { chunk_id: 'c2', text: 'Så.' },
        { chunk_id: 'c3', text: 'Til slutt.', heading: 3 as unknown as string },
      ],
    });
    expect(excerpts.map((excerpt) => 'heading' in excerpt)).toEqual([true, false, false]);
  });

  it('keeps the boxes of an excerpt with a page, live and stored alike', () => {
    const region = { page: 12, box: [0.1, 0.2, 0.9, 0.3], start: 0, end: 5 };
    const { excerpts } = sourceFromWire({
      title: 'Evaluering',
      document_id: 'kudos:d1',
      excerpts: [
        { chunk_id: 'c1', text: 'Først.', page: 12, regions: [region, { page: 12 }] },
        { chunk_id: 'c2', text: 'Så.', regions: [region] },
        { chunk_id: 'c3', text: 'Eldre svar.', page: 14 },
      ],
    });
    expect(excerpts.map((e) => e.regions)).toEqual([[region], undefined, undefined]);
  });

  it("keeps an excerpt's page, the page it ends on and its link to that page", () => {
    const pdf = 'https://kudos.dfo.no/dokument/d1/filer/f1.pdf';
    const { excerpts } = sourceFromWire({
      title: 'Evaluering',
      document_id: 'kudos:d1',
      excerpts: [
        { chunk_id: 'c1', text: 'Først.', page: 12, page_end: 13, url: `${pdf}#page=12` },
        { chunk_id: 'c2', text: 'Så.', page: 14 },
        { chunk_id: 'c3', text: 'Til slutt.', page: '15' as unknown as number, url: 7 as never },
        { chunk_id: 'c4', text: 'Lenke.', page: 16, url: 'javascript:alert(1)//#page=16' },
      ],
    });
    expect(excerpts.map((e) => [e.chunkId, e.page, e.pageEnd, e.url])).toEqual([
      ['c1', 12, 13, `${pdf}#page=12`],
      ['c2', 14, undefined, undefined],
      ['c3', undefined, undefined, undefined],
      // Only an http or https address is a link, whatever it ends in.
      ['c4', 16, undefined, undefined],
    ]);
  });

  it('the client keeps an excerpt url that opens its element and has no page', () => {
    const page = 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj';
    const { excerpts } = sourceFromWire({
      title: 'AI-forordningen',
      document_id: 'eu:32024R1689',
      excerpts: [
        { chunk_id: 'c1', text: 'Artikkel 26.', url: `${page}#art_26` },
        { chunk_id: 'c2', text: 'Uten anker.', url: page },
        { chunk_id: 'c3', text: 'Skript.', url: 'javascript:alert(1)//#art_26' },
      ],
    });
    expect(excerpts.map((e) => [e.chunkId, e.page, e.url])).toEqual([
      ['c1', undefined, `${page}#art_26`],
      // Without a page, only a link to an element on the page is kept.
      ['c2', undefined, undefined],
      ['c3', undefined, undefined],
    ]);
  });

  it('a stored turn from before this change shows its sources as before', async () => {
    const stored = {
      index: 1,
      title: 'Tildelingsbrev',
      url: 'https://kudos.dfo.no/dokument/d1',
      document_id: 'kudos:d1',
      excerpts: [{ chunk_id: 'c1', text: 'Først.', position: 0, heading: '1 Innledning' }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Mål', tags: [], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Mål?', created: 1, chunks: [] },
            {
              id: 'a',
              role: 'assistant',
              text: 'Mål [1].',
              created: 2,
              chunks: [],
              sources: [stored],
            },
          ],
        }),
      ),
    );
    const sources = (await api().loadThread('t1')).turns[0]?.answer?.sources;
    expect(sources).toStrictEqual([
      {
        index: 1,
        title: 'Tildelingsbrev',
        url: 'https://kudos.dfo.no/dokument/d1',
        documentId: 'kudos:d1',
        excerpts: [{ chunkId: 'c1', text: 'Først.', position: 0, heading: '1 Innledning' }],
      },
    ]);
  });

  it('links a source without a link of its own from the collection’s templates, and keeps one it has', () => {
    const corpus = { documentLinks: { digits: 'https://example.org/documents/{id}' } };
    expect(sourceFromWire({ document_id: '7', excerpts: [] }, corpus).url).toBe(
      'https://example.org/documents/7',
    );
    expect(
      sourceFromWire({ document_id: '7', url: 'https://source.example/7', excerpts: [] }, corpus)
        .url,
    ).toBe('https://source.example/7');
  });

  it('drops a source’s own link unless it is an http or https address', () => {
    expect(sourceFromWire({ url: 'javascript:alert(1)', excerpts: [] }).url).toBeUndefined();
    expect(sourceFromWire({ url: 'https://data.example.no/', excerpts: [] }).url).toBe(
      'https://data.example.no/',
    );
  });

  it('never links a tool’s source from the collection’s templates, only by a link of its own', () => {
    const corpus = { documentLinks: { any: 'https://example.org/d/{id}' } };
    expect(sourceFromWire({ document_id: 'tool:run-1:1', excerpts: [] }, corpus).url).toBe(
      undefined,
    );
    expect(
      sourceFromWire(
        { document_id: 'tool:run-1:1', url: 'https://data.example.no/', excerpts: [] },
        corpus,
      ).url,
    ).toBe('https://data.example.no/');
  });

  it('builds no link from the collection’s templates for a tool’s chunk in a stored turn', async () => {
    const tool = {
      chunkId: 'tool:run-1:1',
      docTitle: 'Stortinget',
      docNum: 'tool:run-1:1',
      contentMarkdown: 'Sak.',
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Sak', tags: ['corpus:kudos'], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Sak?', created: 1, chunks: [] },
            { id: 'a', role: 'assistant', text: 'Saken [1].', created: 2, chunks: [tool] },
          ],
        }),
      ),
    );
    const linked = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: { corpora: { kudos: { documentLinks: { any: 'https://example.org/d/{id}' } } } },
    });
    const sources = (await linked.loadThread('t1')).turns[0]?.answer?.sources;
    expect(sources?.map((source) => source.url)).toEqual([undefined]);
  });

  it('links each document of a stored turn of chunks from the collection’s templates', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          conversation: { id: 't1', topic: 'Ansatte', tags: ['corpus:kudos'], created: 1 },
          messages: [
            { id: 'q', role: 'user', text: 'Ansatte?', created: 1, chunks: [] },
            { id: 'a', role: 'assistant', text: '176 [1].', created: 2, chunks },
          ],
        }),
      ),
    );
    const linked = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: { corpora: { kudos: { documentLinks: { any: 'https://example.org/d/{id}' } } } },
    });
    const sources = (await linked.loadThread('t1')).turns[0]?.answer?.sources;
    expect(sources?.map((source) => source.url)).toEqual([
      'https://example.org/d/d20',
      'https://example.org/d/d22',
    ]);
  });

  // A stored thread with these tags; none is one asked in another client.
  const storedThread = (tags: string[]) =>
    vi.fn(async () =>
      json({
        conversation: { id: 't1', topic: 'Ventetid', tags, created: 1 },
        messages: [
          { id: 'q', role: 'user', text: 'Ventetid?', created: 1, chunks: [] },
          {
            id: 'a',
            role: 'assistant',
            text: 'Ned [1].',
            created: 2,
            chunks: [],
            sources: [wireSource],
          },
        ],
      }),
    );
  const kudos = { documentLinks: { digits: 'https://example.org/documents/{id}' } };
  const linksIn = async (api: AssistantApi) =>
    (await api.loadThread('t1')).turns[0]?.answer?.sources?.map((source) => source.url);

  it('links the documents of a thread that names no collection from the profile’s only collection', async () => {
    vi.stubGlobal('fetch', storedThread([]));
    const linked = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: { corpora: { kudos } },
    });
    expect(await linksIn(linked)).toEqual(['https://example.org/documents/42']);
  });

  it('names no collection for a thread that names none, though its documents are linked', async () => {
    vi.stubGlobal('fetch', storedThread([]));
    const linked = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: { corpora: { kudos } },
    });
    expect((await linked.loadThread('t1')).corpus).toBeUndefined();
  });

  it('guesses no collection for a thread that names none when the profile describes several', async () => {
    vi.stubGlobal('fetch', storedThread([]));
    const several = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: {
        corpora: { kudos, other: { documentLinks: { any: 'https://other.example/{id}' } } },
      },
    });
    expect(await linksIn(several)).toEqual([undefined]);
  });

  it('links no document of a thread whose collection the profile does not describe', async () => {
    vi.stubGlobal('fetch', storedThread(['corpus:other']));
    const linked = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: { corpora: { kudos } },
    });
    expect(await linksIn(linked)).toEqual([undefined]);
  });
});

// The run feedback is sent on, from `task` on a stored message.
describe('the run behind an answer', () => {
  it('is kept from the stored message for a thread opened again', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          conversation: { id: 't1', topic: 'Tråd', tags: [] },
          messages: [
            { id: 'm1', role: 'user', text: 'Hva er fast?', created: 1, chunks: [] },
            { id: 'm2', role: 'assistant', text: 'Svar.', created: 2, chunks: [], task: 'task-7' },
          ],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns[0]?.answer?.runId).toBe('task-7');
  });

  it('is left out of a stored message that names none', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          conversation: { id: 't1', topic: 'Tråd', tags: [] },
          messages: [{ id: 'm2', role: 'assistant', text: 'Svar.', created: 2, chunks: [] }],
        }),
      ),
    );
    const { turns } = await api().loadThread('t1');
    expect(turns[0]?.answer).not.toHaveProperty('runId');
  });
});

// A host that calls genki with the person's token.
describe('the host’s credentials', () => {
  // genki, refusing with 401 where `refused` says; returns each request's address and headers.
  const genki = (refused: (url: string) => boolean = () => false, threadStatus = 200) => {
    const sent: { url: string; headers: Headers }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        sent.push({ url, headers: new Headers(init?.headers) });
        if (refused(url)) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const path = url.split('?')[0];
        if (path === '/genki/api/conversations' && init?.method === 'POST')
          return threadStatus === 200
            ? json({ conversation: { id: 't1' } })
            : Response.json({ error: 'not here' }, { status: threadStatus });
        if (path === '/genki/v1/models') return json({ data: [] });
        if (path === '/genki/api/conversations') return json({ conversations: [] });
        if (path === '/genki/api/conversations/t1')
          return json({ conversation: { id: 't1', topic: null, tags: [] }, messages: [] });
        if (path === '/genki/api/datasets') return json({ datasets: [] });
        if (path === '/genki/api/datasets/kudos')
          return json({ dataset: { filters: [{ field: 'year', kinds: ['multiselect'] }] } });
        if (path === '/genki/api/facets') return json({ fields: [] });
        return stream({ id: 'a1', choices: [{ delta: { content: 'Svar.' } }] }, '[DONE]');
      }),
    );
    return sent;
  };

  const withHeaders = (headers: GenkiApiOptions['headers']) =>
    createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', headers });

  const ask = async (assistant: AssistantApi, conversationId?: string) => {
    const events: StreamEvent[] = [];
    for await (const event of assistant.ask({
      question: 'Ventetid?',
      model: 'ka__default',
      conversationId,
      steps: true,
      signal: new AbortController().signal,
    }))
      events.push(event);
    return events;
  };

  const bearer = () => ({ authorization: 'Bearer tok' });

  it('sends the host’s headers with every read', async () => {
    const sent = genki();
    const reads = withHeaders(bearer);
    await reads.loadModels();
    await reads.loadThreads();
    await reads.loadThread('t1');
    await reads.loadCorpora();
    await reads.loadFacets({}, { key: 'kudos' }, await reads.loadFields('kudos'));
    expect(sent.map((r) => [r.url.split('?')[0], r.headers.get('authorization')])).toEqual([
      ['/genki/v1/models', 'Bearer tok'],
      ['/genki/api/conversations', 'Bearer tok'],
      ['/genki/api/conversations/t1', 'Bearer tok'],
      ['/genki/api/datasets', 'Bearer tok'],
      ['/genki/api/datasets/kudos', 'Bearer tok'],
      ['/genki/api/facets', 'Bearer tok'],
    ]);
  });

  it('sends the host’s headers with the new thread and with the question’s stream', async () => {
    const sent = genki();
    await ask(withHeaders(async () => bearer()));
    expect(sent.map((r) => [r.url, r.headers.get('authorization')])).toEqual([
      ['/genki/api/conversations', 'Bearer tok'],
      ['/genki/v1/chat/completions', 'Bearer tok'],
    ]);
  });

  it('asks the host for its headers before each request, so a renewed token is used', async () => {
    const sent = genki();
    let renewed = 0;
    await ask(
      withHeaders(() => {
        renewed += 1;
        return { authorization: `Bearer tok-${renewed}` };
      }),
    );
    expect(sent.map((r) => r.headers.get('authorization'))).toEqual([
      'Bearer tok-1',
      'Bearer tok-2',
    ]);
  });

  it('keeps the assembly’s own Accept and Content-Type over the host’s', async () => {
    const sent = genki();
    await ask(
      withHeaders(() => ({ ...bearer(), accept: 'text/html', 'content-type': 'text/plain' })),
    );
    expect(sent.map((r) => [r.headers.get('accept'), r.headers.get('content-type')])).toEqual([
      ['application/json', 'application/json'],
      ['text/event-stream', 'application/json'],
    ]);
  });

  it('adds no credentials for a host that passes none, as one behind a proxy', async () => {
    const sent = genki();
    const plain = api();
    await plain.loadModels();
    await ask(plain);
    expect(sent.map((r) => r.headers.has('authorization'))).toEqual([false, false, false]);
  });

  it('fails a read refused with 401 with that status, which the assembly calls access', async () => {
    genki(() => true);
    const error = await withHeaders(bearer)
      .loadModels()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(401);
    expect(failureOf(error)).toEqual({ kind: 'access' });
  });

  it('fails a question whose stream is refused with 401 with that status, as access', async () => {
    genki((url) => url.endsWith('/v1/chat/completions'));
    const error = await ask(withHeaders(bearer), 't1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect(failureOf(error)).toEqual({ kind: 'access' });
  });

  it('tells a refusal by a locked environment in genki’s own words', () => {
    const locked = new ApiError(403, 'Testmiljøet er låst.', 'locked-environment');
    expect(failureOf(locked)).toEqual({ kind: 'access', message: 'Testmiljøet er låst.' });
    expect(failureOf(new ApiError(403, 'Forbidden', 'other'))).toEqual({ kind: 'access' });
  });

  it('tells a run that failed in the stream by its failure code', () => {
    expect(failureOf(new ApiError(500, 'x', 'deadline_exceeded'))).toEqual({ kind: 'timeout' });
    expect(failureOf(new ApiError(500, 'x', 'model_error'))).toEqual({ kind: 'model' });
    expect(failureOf(new ApiError(500, 'x', 'strategy_error'))).toEqual({ kind: 'unknown' });
  });

  it('stops at a new thread refused with 401, without sending the question', async () => {
    const sent = genki((url) => url.endsWith('/api/conversations'));
    const error = await ask(withHeaders(bearer)).catch((e: unknown) => e);
    expect((error as HttpError).status).toBe(401);
    expect(failureOf(error)).toEqual({ kind: 'access' });
    expect(sent.map((r) => r.url)).toEqual(['/genki/api/conversations']);
  });

  it('asks without a thread when the new thread fails for another reason', async () => {
    const sent = genki(() => false, 404);
    const events = await ask(withHeaders(bearer));
    expect(sent.map((r) => r.url)).toEqual([
      '/genki/api/conversations',
      '/genki/v1/chat/completions',
    ]);
    expect(events.some((e) => e.type === 'conversation')).toBe(false);
  });
});

// genki's filter takes at most 100 values a field (`maxOptions` in adapter-rest's filters.ts).
describe('the filter as genki takes it', () => {
  const names = (count: number, from = 1) =>
    Array.from({ length: count }, (_, i) => `Virksomhet ${from + i}`);
  const organisations = [{ id: 'org', label: 'Virksomheter' }];
  const listed = (id: string, values: readonly string[]) => [
    { id, label: id, options: values.map((value) => ({ value, count: 1 })) },
  ];

  it('sends a field with at most 100 chosen as the values chosen', () => {
    expect(filterSet({ org: names(100) }, organisations, listed('org', names(150)))).toEqual({
      fields: [
        {
          field: 'org',
          type: 'multiselect',
          'value-type': 'string',
          'selected-options': names(100),
        },
      ],
    });
  });

  it('sends a field with more than 100 chosen and at most 100 left out as the values left out', () => {
    expect(filterSet({ org: names(101) }, organisations, listed('org', names(150)))).toEqual({
      fields: [
        {
          field: 'org',
          type: 'not-in-set',
          'value-type': 'string',
          'selected-options': names(49, 102),
        },
      ],
    });
  });

  it('leaves out a year field’s years as integers', () => {
    const years = Array.from({ length: 150 }, (_, i) => String(1900 + i));
    expect(
      filterSet(
        { year: years.slice(0, 101) },
        [{ id: 'year', label: 'År', kind: 'year', integer: true }],
        listed('year', years),
      ),
    ).toEqual({
      fields: [
        {
          field: 'year',
          type: 'not-in-set',
          'value-type': 'integer',
          'selected-options': Array.from({ length: 49 }, (_, i) => 2001 + i),
        },
      ],
    });
  });

  it('refuses a field with more than 100 chosen and more than 100 left out, naming it', () => {
    expect(() => filterSet({ org: names(101) }, organisations, listed('org', names(202)))).toThrow(
      new FilterTooLarge('org'),
    );
  });

  it('refuses a field with more than 100 chosen when the values it has are not known', () => {
    expect(() => filterSet({ org: names(101) }, organisations)).toThrow(FilterTooLarge);
  });
});

describe('the tenant a collection’s facets are asked under', () => {
  // genki, listing the collections given; returns each facets request's query.
  const genki = (datasets: unknown[] = []) => {
    const asked: URLSearchParams[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const [path, query] = url.split('?');
        if (path === '/genki/api/datasets') return json({ datasets });
        asked.push(new URLSearchParams(query));
        return json({ fields: [{ field: 'type', options: [{ value: 'Årsrapport', count: 1 }] }] });
      }),
    );
    return asked;
  };
  const field: FieldSpec = { id: 'type', label: 'Type' };
  // The host's tenant is the organisation number; Kudos is digdir's, shared with it.
  const hosted = (profile?: GenkiApiOptions['profile']) =>
    createGenkiApi({ baseUrl: '/genki', tenant: '991825827', profile });
  const sent = (asked: URLSearchParams[]) =>
    asked.map((q) => [q.get('tenant'), q.get('dataset-config-key')]);

  it('asks a shared collection’s facets under the tenant that owns it, not the host’s', async () => {
    const asked = genki();
    await hosted().loadFacets({}, { key: 'kudos', tenant: 'digdir' }, [field]);
    expect(sent(asked)).toEqual([['digdir', 'kudos']]);
  });

  it('asks a collection with no owner named under the host’s tenant', async () => {
    const asked = genki();
    await hosted().loadFacets({}, { key: 'own' }, [field]);
    expect(sent(asked)).toEqual([['991825827', 'own']]);
  });

  it('asks the line under a document under the collection’s owner, apart from the host’s', async () => {
    const asked = genki();
    const about = { idField: 'doc_num', fields: ['type'] };
    const assistant = hosted({ corpora: { kudos: { about } } });
    expect(await assistant.loadAbout({ key: 'kudos', tenant: 'digdir' }, '7')).toEqual([
      'Årsrapport',
    ]);
    await assistant.loadAbout({ key: 'kudos' }, '7');
    expect(sent(asked)).toEqual([
      ['digdir', 'kudos'],
      ['991825827', 'kudos'],
    ]);
  });

  it('lists each collection with the tenant that owns it', async () => {
    genki([
      { id: 'kudos', tenant: 'digdir', name: 'Kudos', description: null },
      { id: 'own', name: 'Egen', description: null },
    ]);
    expect(await hosted().loadCorpora()).toEqual([
      { key: 'kudos', label: 'Kudos', tenant: 'digdir' },
      { key: 'own', label: 'Egen' },
    ]);
  });
});

// A layout's profile says nothing of the wire; the dataset does.
describe('the fields a profile chooses', () => {
  const dataset = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          dataset: {
            filters: [
              { field: 'type', kinds: ['multiselect'], 'value-type': 'string' },
              { field: 'concerned_years', kinds: ['multiselect'], 'value-type': 'integer' },
              { field: 'doc_num', kinds: ['multiselect'], 'value-type': 'integer' },
            ],
          },
        }),
      ),
    );
  const withFields = (fields: readonly FieldSpec[]) =>
    createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: { corpora: { kudos: { fields } } },
    });

  it('takes whether a field’s values are integers from the dataset where the profile does not say', async () => {
    dataset();
    const fields = await withFields([
      { id: 'type', label: 'Dokumenttyper' },
      { id: 'concerned_years', label: 'År', kind: 'year' },
    ]).loadFields('kudos');
    expect(fields).toEqual([
      { id: 'type', label: 'Dokumenttyper' },
      { id: 'concerned_years', label: 'År', kind: 'year', integer: true },
    ]);
  });

  it('keeps what the profile says of integers, and leaves out a field the dataset does not offer', async () => {
    dataset();
    const fields = await withFields([
      { id: 'concerned_years', label: 'År', integer: false },
      { id: 'gone', label: 'Borte' },
    ]).loadFields('kudos');
    expect(fields).toEqual([{ id: 'concerned_years', label: 'År', integer: false }]);
  });

  it('offers a layout’s fields in its words when the host passes its profile through profileOf', async () => {
    dataset();
    const year = {
      id: 'concerned_years',
      label: 'År',
      kind: 'year',
      years: { first: 1990 },
    } as const;
    const layout = { ...emptyLayout, profile: { corpora: { kudos: { fields: [year] } } } };
    const reads = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      profile: profileOf(layout),
    });
    expect(await reads.loadFields('kudos')).toEqual([{ ...year, integer: true }]);
  });
});

describe('the writes a host sends through genki', () => {
  const sent = () => {
    const calls: { url: string; method: string; body: unknown; headers: Headers }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({
          url,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
          headers: new Headers(init?.headers),
        });
        return json({ ok: true, success: true, task: 'r1', conversation: { id: 't1' } });
      }),
    );
    return calls;
  };
  const writer = () =>
    createGenkiApi({
      baseUrl: '/api',
      tenant: 'digdir',
      headers: () => ({ 'genai-csrf': '1' }),
    });
  const row = { id: 't 1', title: 'Gammel', updatedAt: 0 };

  it('rates an answer on its run, with the host’s headers', async () => {
    const calls = sent();
    await writer().sendFeedback({
      answerId: 'a1',
      runId: 'r1',
      rating: 'down',
      reasons: ['Feil'],
      comment: 'Mangler kilde',
    });
    expect(calls).toEqual([
      expect.objectContaining({
        url: '/api/api/feedback',
        method: 'POST',
        body: { task: 'r1', rating: 'down', reasons: ['Feil'], comment: 'Mangler kilde' },
      }),
    ]);
    expect(calls[0]?.headers.get('genai-csrf')).toBe('1');
  });

  it('sends no rating for an answer without a run', async () => {
    const calls = sent();
    await expect(
      writer().sendFeedback({ answerId: 'a1', rating: 'up', reasons: [] }),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('renames and deletes a thread at its own address', async () => {
    const calls = sent();
    await writer().renameThread(row, 'Ny');
    await writer().deleteThread(row);
    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ['PUT', '/api/api/conversations/t%201', { title: 'Ny' }],
      ['DELETE', '/api/api/conversations/t%201', undefined],
    ]);
  });

  it('fails a write genki refuses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    await expect(writer().deleteThread(row)).rejects.toBeInstanceOf(HttpError);
  });
});

describe('a cited document’s file through genki', () => {
  const answering = (body: unknown, status = 200) => {
    const asked: { url: string; accept: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        asked.push({ url, accept: new Headers(init?.headers).get('accept') });
        return status === 200 ? json(body) : new Response('{}', { status });
      }),
    );
    return asked;
  };
  const files = (corpora: Record<string, object> = { kudos: {} }) =>
    createGenkiApi({ baseUrl: '/api', tenant: 'digdir', profile: { corpora } });
  const signal = new AbortController().signal;
  const pdf = 'https://kilde.example/dokument/d1/filer/f1.pdf';

  it('frames the PDF genki serves at the file route, asked for the opened excerpt’s file', async () => {
    const asked = answering({ kind: 'served', mediaType: 'application/pdf', source: pdf });
    const file = await files().documentFile('kudos:d1', signal, { file: pdf });
    const address = `/api/api/datasets/kudos/documents/kudos%3Ad1/file?file=${encodeURIComponent(pdf)}`;
    expect(asked).toEqual([{ url: address, accept: 'application/json' }]);
    expect(file).toEqual({ url: address, mediaType: 'application/pdf', source: pdf });
  });

  it('frames an uploaded PDF at the route, and takes the dataset from a qualified number', async () => {
    const asked = answering({ kind: 'original', mediaType: 'application/pdf', name: 'a.pdf' });
    const file = await files({}).documentFile('digdir/notater::n1', signal);
    expect(asked[0]?.url).toBe('/api/api/datasets/digdir/notater/documents/n1/file');
    expect(file).toEqual({
      url: '/api/api/datasets/digdir/notater/documents/n1/file',
      mediaType: 'application/pdf',
    });
  });

  it('shows no file for a source page, a document without a file or a number with no dataset', async () => {
    answering({ kind: 'source', url: 'https://kilde.example/dokument/d1', mediaType: null });
    expect(await files().documentFile('kudos:d1', signal)).toBeUndefined();
    answering({}, 404);
    expect(await files().documentFile('kudos:d1', signal)).toBeUndefined();
    const asked = answering({});
    expect(await files({ a: {}, b: {} }).documentFile('d1', signal)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('frames no PDF that only the source site serves, so the view shows the excerpts', async () => {
    answering({ kind: 'source', url: pdf, mediaType: 'application/pdf' });
    expect(await files().documentFile('kudos:d1', signal, { file: pdf })).toBeUndefined();
  });

  it('fails when genki cannot read the file now', async () => {
    answering({}, 502);
    await expect(files().documentFile('kudos:d1', signal)).rejects.toBeInstanceOf(HttpError);
  });
});

describe('a sign-in that has ended', () => {
  const refusing = (body: unknown) =>
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status: 401,
          headers: { 'content-type': 'application/problem+json' },
        }),
    );
  const ended = { type: 'urn:genai:problem:signed-out', code: 'signed-out', status: 401 };
  const api = (fetch: typeof globalThis.fetch, onSignedOut: () => void) =>
    createGenkiApi({
      baseUrl: '/api',
      tenant: 'digdir',
      profile: { corpora: { kudos: {} } },
      fetch,
      onSignedOut,
    });
  const asking = (genki: ReturnType<typeof api>) =>
    (async () => {
      for await (const _ of genki.ask({ question: 'Hva?', model: 'ka__default' })) void _;
    })();

  it('is told to the host from a question, a document’s file and the thread list, and fails them', async () => {
    const onSignedOut = vi.fn();
    const genki = api(refusing(ended), onSignedOut);
    const question = await asking(genki).catch((error: unknown) => error);
    const file = await genki
      .documentFile('kudos::d1', new AbortController().signal)
      .catch((error: unknown) => error);
    const threads = await genki.loadThreads().catch((error: unknown) => error);
    expect(onSignedOut).toHaveBeenCalledTimes(3);
    for (const error of [question, file, threads])
      expect(error).toMatchObject({ status: 401, code: 'signed-out' });
  });

  it('is told for a 401 with no reason, as the API answers once the session is gone', async () => {
    const onSignedOut = vi.fn();
    const genki = api(refusing({ type: 'about:blank', status: 401 }), onSignedOut);
    await expect(genki.loadThreads()).rejects.toBeInstanceOf(HttpError);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('is not told for a 401 that gives another reason', async () => {
    const onSignedOut = vi.fn();
    const genki = api(refusing({ code: 'invalid-token', status: 401 }), onSignedOut);
    await expect(genki.loadThreads()).rejects.toBeInstanceOf(HttpError);
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe('memory from the assistant (ADR 0088)', () => {
  it('asks genki to learn only from the assistant’s own questions, where «Husket» is shown', async () => {
    const own = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).endsWith('/chat/completions')
        ? stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]')
        : json({ data: [] }),
    );
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    for await (const _ of sent.ask({
      question: 'Hei',
      model: 'ka__default',
      conversationId: 't1',
      steps: false,
      signal: new AbortController().signal,
    }))
      void _;
    await sent.loadModels();
    for (const [url, init] of own.mock.calls as unknown as [string, RequestInit][])
      expect(new Headers(init?.headers).get('genai-memory')).toBe(
        String(url).endsWith('/chat/completions') ? 'learn' : null,
      );
  });
});

describe('the language of the progress labels', () => {
  it('asks in the app’s language, so the steps genki names follow it, not the browser’s', async () => {
    const own = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).endsWith('/chat/completions')
        ? stream({ id: 'a1', choices: [{ delta: { content: 'Yes.' } }] }, '[DONE]')
        : json({ data: [] }),
    );
    const sent = createGenkiApi({
      baseUrl: '/genki',
      tenant: 'digdir',
      language: 'en',
      fetch: own,
    });
    for await (const _ of sent.ask({
      question: 'Hi',
      model: 'ka__default',
      conversationId: 't1',
      steps: true,
      signal: new AbortController().signal,
    }))
      void _;
    const [, init] = own.mock.calls.find(([url]) => String(url).endsWith('/chat/completions')) as [
      string,
      RequestInit,
    ];
    expect(new Headers(init.headers).get('accept-language')).toBe('en');
  });
});

describe('a source from a tool with its own data on the wire (#758)', () => {
  it('keeps a tool source as a lookup, and a document source as a document', () => {
    const lookup = sourceFromWire({
      title: 'Statsregnskapet (DFØ), 2022: sum',
      document_id: 'state-accounts:abc',
      kind: 'lookup',
      excerpts: [{ chunk_id: 'state-accounts:abc', text: 'Utgifter: 428 682,00 kr' }],
    });
    const document = sourceFromWire({
      title: 'Årsrapport 2023',
      document_id: '7',
      kind: 'something-else',
      excerpts: [{ chunk_id: 'c9', text: 'Et utdrag.' }],
    });

    expect(lookup.kind).toBe('lookup');
    expect(document).not.toHaveProperty('kind');
  });
});

describe("a new thread's title (kunnskapsassistenten #289)", () => {
  const titleSent = async (question: string) => {
    const own = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/conversations') && init?.method === 'POST')
        return json({ conversation: { id: 't1' } });
      return stream({ id: 'a1', choices: [{ delta: { content: 'Ja.' } }] }, '[DONE]');
    });
    const sent = createGenkiApi({ baseUrl: '/genki', tenant: 'digdir', fetch: own });
    for await (const _ of sent.ask({
      question,
      model: 'ka__default',
      steps: false,
      signal: new AbortController().signal,
    }))
      void _;
    const [, init] = own.mock.calls.find(([url]) => String(url).endsWith('/api/conversations')) as [
      string,
      RequestInit,
    ];
    return (JSON.parse(init.body as string) as { title: string }).title;
  };

  it('names a thread by its question’s first line, cut at 120 characters with «…», as genki does', async () => {
    const question = `  Lag en prompt til deg selv ut fra dette:   Vi har fått en bestilling fra departementet om å kartlegge KI-bruken i statlige virksomheter og kommuner
Delprompt 1: finn eksempler fra staten.
Delprompt 2: finn eksempler fra kommunene.`;

    const title = await titleSent(question);

    expect(title).toBe(
      'Lag en prompt til deg selv ut fra dette: Vi har fått en bestilling fra departementet om å kartlegge KI-bruken i statlig…',
    );
    expect([...title]).toHaveLength(120);
  });

  it('keeps a whole question of up to 120 characters as the thread’s name', async () => {
    const question =
      'Hvordan har lønnsutgiftene i Digitaliseringsdirektoratet utviklet seg fra 2020 til 2024, fordelt på kvinner og menn?';
    expect([...question].length).toBeGreaterThan(60);
    expect([...question].length).toBeLessThanOrEqual(120);
    expect(await titleSent(question)).toBe(question);
  });

  it('keeps a short question whole, its spaces as one', async () => {
    expect(await titleSent('  Hva   tjente kvinner i Helsedirektoratet 2023? ')).toBe(
      'Hva tjente kvinner i Helsedirektoratet 2023?',
    );
  });
});
