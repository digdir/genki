import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { checkContent, docxType, pdfType } from '@genai/adapter-openai';
import type { Principal } from '@genai/contracts';
import { InMemoryConversationStore, userKey, type NewMessage } from '@genai/conversations';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { MemoryKeptDocuments, type KeptJob } from '@genai/jobs';
import { envSecrets } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { createLocalConverter } from '@genai/providers-documents';
import { createAdmin } from './admin.js';
import {
  answerDocumentOf,
  answerFileName,
  answerRenderMax,
  type AnswerReference,
  referenceText,
  blocksOf,
  referencesOf,
  type AnswerWords,
  type FoundAnswer,
} from './answer-document.js';
import { answerDocx } from './answer-docx.js';
import { answerPdf, winAnsiBytes } from './answer-pdf.js';
import { answerDocumentType, answerWords } from './answer-documents.js';
import { createPlatform } from './composition.js';
import { keptDocumentsModule } from './kept-documents.js';

const digdir = '991825827';
const nav = '889640782';
const issuer = 'https://test.ansattporten.no';
const kari: Principal = { kind: 'employee', issuer, subject: 'kari', tenant: digdir };
const principals: Record<string, Principal> = {
  kari,
  'kari-nav': { ...kari, tenant: nav },
  ingrid: { kind: 'employee', issuer, subject: 'ingrid', tenant: digdir },
  key: {
    kind: 'agency-system',
    issuer: 'genai-legacy-key',
    subject: 'key-1',
    tenant: digdir,
    confinedTo: { tenant: digdir, service: 'assistent' },
  },
};

const words: AnswerWords = {
  sources: 'Kilder',
  page: (page) => `s. ${page}`,
  untitled: 'Svar',
};

const report: NewMessage = {
  role: 'assistant',
  task: 'run-1',
  text: [
    '# Tilskudd til kommunene',
    '',
    'Kommunene fikk **mer** i 2025 [1] enn året før [2].',
    '',
    '## Funn',
    '',
    '- Økningen var størst i nord [1]',
    '- Se [rapporten](https://www.regjeringen.no/rapport)',
    '',
    '| År | Beløp |',
    '|---|---|',
    '| 2024 | 10 mrd |',
    '| 2025 | 12 mrd |',
  ].join('\n'),
  sources: [
    {
      title: 'Statsbudsjettet 2025',
      url: 'https://www.regjeringen.no/budsjett',
      published_at: '2025-10-07',
      excerpts: [{ chunk_id: 'c1', text: 'Økt tilskudd', page: 12 }],
    },
    {
      title: 'Kommuneproposisjonen',
      url: 'javascript:alert(1)',
      excerpts: [{ chunk_id: 'c2', text: 'Rammen' }],
    },
  ],
  markers: [
    { marker: '2', chunk_id: 'c2', document: 'd2' },
    { marker: '1', chunk_id: 'c1', document: 'd1' },
  ],
};

const found = (text = report.text): FoundAnswer => ({
  message: { ...report, text, id: 'm1', created: 0, tags: [], chunks: [] },
  topic: 'Ny tråd',
  question: 'Hvor mye fikk kommunene?',
});

const converter = createLocalConverter();

describe('an answer as a document', () => {
  it('takes its title from the first heading and drops that heading from the text', () => {
    const document = answerDocumentOf(found(), words);
    expect(document.title).toBe('Tilskudd til kommunene');
    expect(document.body.startsWith('Kommunene fikk')).toBe(true);
  });

  it('takes the title the reader gives over the heading, and the question when there is neither', () => {
    expect(answerDocumentOf(found(), words, 'Mitt notat').title).toBe('Mitt notat');
    expect(answerDocumentOf(found('Bare tekst.'), words).title).toBe('Hvor mye fikk kommunene?');
  });

  it('lists the sources by footnote number with page and year, and never a link that is not http', () => {
    expect(referencesOf(found().message)).toEqual([
      {
        labels: ['1'],
        title: 'Statsbudsjettet 2025',
        pages: [12],
        year: 2025,
        url: 'https://www.regjeringen.no/budsjett',
      },
      { labels: ['2'], title: 'Kommuneproposisjonen', pages: [] },
    ]);
  });

  it('lists a source document once with all its pages and every marker that cites it', () => {
    const message = {
      ...found().message,
      sources: [
        {
          title: 'Årsrapport 2024',
          document_id: 'd1',
          excerpts: [
            { chunk_id: 'a', text: 'x', page: 14 },
            { chunk_id: 'b', text: 'y', page: 3 },
            { chunk_id: 'c', text: 'z', page: 3 },
          ],
        },
        { title: 'Annen', document_id: 'd2', excerpts: [{ chunk_id: 'd', text: 'w' }] },
      ],
      markers: [
        { marker: '1', chunk_id: 'a', document: 'd1' },
        { marker: '2', chunk_id: 'd', document: 'd2' },
        { marker: '3', chunk_id: 'b', document: 'd1' },
        { marker: '4', chunk_id: 'c', document: 'd1' },
      ],
    };
    const references = referencesOf(message);
    expect(references.map((r) => [r.title, r.labels, r.pages])).toEqual([
      ['Årsrapport 2024', ['1', '3', '4'], [3, 14]],
      ['Annen', ['2'], []],
    ]);
    expect(referenceText(references[0] as AnswerReference, words)).toBe(
      '[1, 3, 4] Årsrapport 2024, s. 3, s. 14.',
    );
  });

  it("links an excerpt's document when the excerpt's own link is not one an export may carry", () => {
    const message = {
      ...found().message,
      sources: [
        {
          title: 'AI-forordningen',
          url: 'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
          excerpts: [
            {
              chunk_id: 'c1',
              text: 'Idriftsettere skal',
              url: "https://eur-lex.europa.eu/eli/reg/2024/1689/oj#art_26'a",
            },
          ],
        },
      ],
      markers: [{ marker: '1', chunk_id: 'c1', document: 'd1' }],
    };
    expect(referencesOf(message).map((r) => r.url)).toEqual([
      'https://eur-lex.europa.eu/eli/reg/2024/1689/oj',
    ]);
  });

  it('shows the year a source is about over the year it was published', () => {
    const message = {
      ...found().message,
      sources: [
        {
          title: 'Årsrapport 2024',
          published_at: '2025-03-01',
          concerned_year: 2024,
          excerpts: [{ chunk_id: 'a', text: 'x' }],
        },
        { title: 'Uten', published_at: '2025-03-01', excerpts: [{ chunk_id: 'b', text: 'y' }] },
      ],
      markers: [
        { marker: '1', chunk_id: 'a', document: 'd1' },
        { marker: '2', chunk_id: 'b', document: 'd2' },
      ],
    };
    expect(referencesOf(message).map((r) => r.year)).toEqual([2024, 2025]);
  });

  it('drops trailing punctuation from the file name before the extension', () => {
    expect(answerFileName('Svar kort.', 'docx')).toBe('Svar kort.docx');
    expect(answerFileName('Hva er budsjettet?', 'pdf')).toBe('Hva er budsjettet.pdf');
    expect(answerFileName('...', 'md')).toBe('svar.md');
  });

  it('titles an answer with the whole first question, not a thread name cut short', () => {
    const question = 'Hvordan har tilskuddene til kommunene utviklet seg de siste årene i Norge?';
    const cut = { ...found('Bare tekst.'), question, topic: `${question.slice(0, 59)}…` };
    expect(answerDocumentOf(cut, words).title).toBe(question);
    const named = { ...cut, topic: 'Kommunetilskudd' };
    expect(answerDocumentOf(named, words).title).toBe('Kommunetilskudd');
  });

  it('reads footnotes, lists, links and tables out of the markdown', () => {
    const blocks = blocksOf(answerDocumentOf(found(), words).body);
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph', 'heading', 'item', 'item', 'table']);
    expect(blocks[0]).toMatchObject({
      inlines: expect.arrayContaining([
        { text: 'mer', bold: true },
        { text: '1', note: true },
      ]),
    });
    expect(blocks[3]).toMatchObject({
      inlines: expect.arrayContaining([
        { text: 'rapporten', href: 'https://www.regjeringen.no/rapport' },
      ]),
    });
  });

  it('the Word file is one genki itself reads back with the text, the table and the sources', async () => {
    const bytes = answerDocx(answerDocumentOf(found(), words), words);
    expect(checkContent('svar.docx', docxType, bytes)).toBeUndefined();
    const read = (await converter.convert({ name: 'svar.docx', bytes })).pages.join('\n');
    for (const text of [
      'Tilskudd til kommunene',
      'Økningen var størst i nord',
      '12 mrd',
      'Kilder',
      '[1] Statsbudsjettet 2025, s. 12 (2025).',
      'https://www.regjeringen.no/budsjett',
    ])
      expect(read).toContain(text);
    expect(read).not.toContain('javascript:');
  });

  it('the PDF is one genki itself reads back with Norwegian letters, the table and the sources', async () => {
    const bytes = answerPdf(answerDocumentOf(found(), words), words);
    expect(checkContent('svar.pdf', pdfType, bytes)).toBeUndefined();
    const read = (await converter.convert({ name: 'svar.pdf', bytes })).pages.join('\n');
    for (const text of [
      'Tilskudd til kommunene',
      'Økningen var størst i nord',
      '12 mrd',
      'Kilder',
      'Statsbudsjettet 2025, s. 12 (2025).',
    ])
      expect(read).toContain(text);
  });

  it('a long answer goes on over several PDF pages', async () => {
    const long = Array.from({ length: 120 }, (_, i) => `Avsnitt ${i + 1} med litt tekst.`).join(
      '\n\n',
    );
    const bytes = answerPdf(answerDocumentOf(found(long), words), words);
    const pages = (await converter.convert({ name: 'svar.pdf', bytes })).pages;
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.join('\n')).toContain('Avsnitt 120 med litt tekst.');
  });

  it('a table wider than 30 columns is written as text', () => {
    const wide = `|${' a |'.repeat(31)}\n|${' b |'.repeat(31)}`;
    expect(blocksOf(wide).map((b) => b.kind)).toEqual(['code']);
    expect(blocksOf(`|${' a |'.repeat(30)}`).map((b) => b.kind)).toEqual(['table']);
  });

  it('a table of more than 5000 cells is written as text', () => {
    const rows = (n: number) => Array.from({ length: n }, () => '| a | b |').join('\n');
    expect(blocksOf(rows(2501)).map((b) => b.kind)).toEqual(['code']);
    expect(blocksOf(rows(2500)).map((b) => b.kind)).toEqual(['table']);
  });

  it('a huge table in an answer still makes a Word file and a PDF', () => {
    const body = `|${'a|'.repeat(2000)}\n${'|a|\n'.repeat(2000)}`;
    const document = { title: 'Stor', body, references: [] };
    expect(answerDocx(document, words).byteLength).toBeGreaterThan(0);
    expect(answerPdf(document, words).byteLength).toBeGreaterThan(0);
  });

  it('writes a PDF link with Norwegian letters percent-encoded, as a URI must be', () => {
    const bytes = answerPdf(
      {
        title: 'Lenke',
        body: '[Rapport](https://example.no/s\u00f8k)',
        references: [],
      },
      words,
    );
    const hexOf = (text: string) => Buffer.from(text, 'latin1').toString('hex');
    expect(Buffer.from(bytes).toString('latin1')).toContain(
      `/URI <${hexOf('https://example.no/s%C3%B8k')}>`,
    );
  });

  it('writes a letter the PDF fonts lack as its base letter, or a question mark', () => {
    expect(winAnsiBytes('æøå ő 中')).toEqual([0xe6, 0xf8, 0xe5, 0x20, 0x6f, 0x20, 0x3f]);
  });
});

const boot = async (options: { lockdown?: boolean } = {}) => {
  const now = () => new Date('2026-12-07T10:00:00Z');
  const store = new MemoryKeptDocuments(now);
  const blobs = new InMemoryBlobStore();
  const conversations = new InMemoryConversationStore(() => 1_765_000_000_000);
  const reads: KeptJob[] = [];
  const platform = await createPlatform({
    catalogs: {
      models: { endpoints: {}, models: [] },
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({}),
    definitions: (plugins) => new InMemoryDefinitionStore(plugins),
    policy: { decide: async () => ({ allow: true }) },
    blobStore: blobs,
    conversations,
    ...(options.lockdown ? { lockdown: { configuredKeys: new Set<string>() } } : {}),
    kept: {
      store,
      sendRead: async (job) => {
        reads.push(job);
      },
      sendDelete: async () => undefined,
      now,
    },
    authenticate: async (request) => {
      const principal = principals[request.headers.get('authorization')?.slice(7) ?? ''];
      return principal ? { principal } : undefined;
    },
    modules: [keptDocumentsModule],
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  platform.mount(app, admin);
  const call = (
    path: string,
    as: string,
    init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.request(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        authorization: `Bearer ${as}`,
        'content-type': 'application/json',
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const threadOf = async (as: string, text = report.text) => {
    const principal = principals[as] as Principal;
    const owner = { tenant: principal.tenant ?? '', user: userKey(principal) };
    const thread = await conversations.create(owner, { agentId: 'assistent', userId: 'x' });
    await conversations.append(owner, thread.id, {
      role: 'user',
      task: 'run-1',
      text: 'Hvor mye fikk kommunene?',
    });
    await conversations.append(owner, thread.id, { ...report, text });
    return thread.id;
  };
  const projectOf = async (as: string) =>
    (
      (await (
        await call('/api/projects', as, { body: { name: 'Utredning', goal: 'Svar kort.' } })
      ).json()) as { project: { id: string } }
    ).project.id;
  return { app, store, blobs, reads, call, threadOf, projectOf, audit: () => admin.audit(digdir) };
};

describe('saving an answer in a project', () => {
  it("stores the answer as a Markdown document in the caller's own project, with its sources, and reads it in", async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('kari');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'kari', {
      body: { conversation, task: 'run-1' },
    });
    expect(res.status).toBe(202);
    const saved = (await res.json()) as { id: string; name: string; mediaType: string };
    expect(saved).toMatchObject({
      name: 'Tilskudd til kommunene.md',
      mediaType: 'text/markdown',
      status: 'reading',
    });
    expect(b.reads).toEqual([{ tenant: digdir, document: saved.id }]);
    const file = await b.call(`/api/projects/${project}/documents/${saved.id}/file`, 'kari');
    const text = await file.text();
    expect(text).toContain('# Tilskudd til kommunene');
    expect(text).toContain('Kommunene fikk **mer** i 2025 [1]');
    expect(text).toContain(
      '- [1] Statsbudsjettet 2025, s. 12 (2025). <https://www.regjeringen.no/budsjett>',
    );
  });

  it("refuses to save into another user's project as if it did not exist", async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('ingrid');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'ingrid', {
      body: { conversation, task: 'run-1' },
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('project_not_found');
    expect(b.store.documents.size).toBe(0);
    expect(await b.blobs.list(digdir, '')).toEqual([]);
  });

  it("refuses to save another user's answer into one's own project", async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    const project = await b.projectOf('ingrid');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'ingrid', {
      body: { conversation, task: 'run-1' },
    });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { code: string }).code).toBe('answer_not_found');
    expect(b.store.documents.size).toBe(0);
  });

  it('the same person in another organisation reaches neither the project nor the thread', async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('kari');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'kari-nav', {
      body: { conversation, task: 'run-1' },
    });
    expect(res.status).toBe(404);
    expect(b.store.documents.size).toBe(0);
  });

  it('an API key that names a user in x-user-id saves nothing', async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('kari');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'key', {
      body: { conversation, task: 'run-1' },
      headers: { 'x-user-id': 'kari' },
    });
    expect([401, 403]).toContain(res.status);
    expect(b.store.documents.size).toBe(0);
  });

  it('refuses to save in lockdown for a person who may not use models', async () => {
    const b = await boot({ lockdown: true });
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('kari');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'kari', {
      body: { conversation, task: 'run-1' },
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe('model_use_refused');
    expect(b.store.documents.size).toBe(0);
  });

  it('audits the save with the project, never the title', async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('kari');
    const { id } = (await (
      await b.call(`/api/projects/${project}/documents/answers`, 'kari', {
        body: { conversation, task: 'run-1' },
      })
    ).json()) as { id: string };
    const entries = (await b.audit()).filter((e) => e.action === 'platform.kept-document.add');
    expect(entries).toEqual([
      expect.objectContaining({ target: `kept-document:${id}`, outcome: 'applied' }),
    ]);
    expect(JSON.stringify(entries)).toContain(`project:${project}`);
    expect(JSON.stringify(entries)).not.toContain('Tilskudd');
  });

  it('refuses a request body over 16 kB with its own reason', async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'kari', {
      body: { conversation: 'x', task: 'y', pad: 'a'.repeat(17 * 1024) },
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { code: string }).code).toBe('request_too_large');
  });

  it('refuses a request without the thread and the run of the answer', async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    for (const body of [{}, { conversation: 'x' }, { conversation: 'x', task: 1 }]) {
      const res = await b.call(`/api/projects/${project}/documents/answers`, 'kari', { body });
      expect(res.status).toBe(400);
    }
  });

  it('a stopped or failed answer is not saved', async () => {
    const b = await boot();
    const project = await b.projectOf('kari');
    const conversation = await b.threadOf('kari');
    const res = await b.call(`/api/projects/${project}/documents/answers`, 'kari', {
      body: { conversation, task: 'run-2' },
    });
    expect(res.status).toBe(404);
  });
});

describe('downloading an answer', () => {
  it('gives the owner the answer as Word, PDF or Markdown as an attachment', async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    for (const [format, type] of [
      ['docx', docxType],
      ['pdf', pdfType],
      ['md', 'text/markdown; charset=utf-8'],
    ] as const) {
      const res = await b.call(
        `/api/conversations/${conversation}/answers/run-1/document?format=${format}`,
        'kari',
      );
      expect(res.status, format).toBe(200);
      expect(res.headers.get('content-type')).toBe(type);
      expect(res.headers.get('content-disposition')).toContain(
        `filename*=UTF-8''Tilskudd%20til%20kommunene.${format}`,
      );
      expect(res.headers.get('content-disposition')?.startsWith('attachment;')).toBe(true);
    }
  });

  it("sends exactly the PDF's bytes and nothing else", async () => {
    const b = await boot();
    const text = 'Kort svar.';
    const conversation = await b.threadOf('kari', text);
    const res = await b.call(
      `/api/conversations/${conversation}/answers/run-1/document?format=pdf`,
      'kari',
    );
    const sent = new Uint8Array(await res.arrayBuffer());
    const expected = answerPdf(answerDocumentOf(found(text), answerWords()), answerWords());
    expect(Buffer.from(sent.subarray(0, 5)).toString('latin1')).toBe('%PDF-');
    expect(Buffer.from(sent).equals(Buffer.from(expected))).toBe(true);
  });

  it("another user gets 404 on someone else's answer", async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    for (const as of ['ingrid', 'kari-nav']) {
      const res = await b.call(`/api/conversations/${conversation}/answers/run-1/document`, as);
      expect(res.status, as).toBe(404);
    }
  });

  it('refuses a format it does not make', async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    const res = await b.call(
      `/api/conversations/${conversation}/answers/run-1/document?format=html`,
      'kari',
    );
    expect(res.status).toBe(400);
  });

  it('refuses a title over 200 characters', async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    const res = await b.call(
      `/api/conversations/${conversation}/answers/run-1/document?title=${'a'.repeat(201)}`,
      'kari',
    );
    expect(res.status).toBe(400);
  });

  it('makes an answer over 200 000 characters only as Markdown', async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari', 'a '.repeat(answerRenderMax / 2 + 1));
    const path = `/api/conversations/${conversation}/answers/run-1/document`;
    const refused = await b.call(`${path}?format=pdf`, 'kari');
    expect(refused.status).toBe(413);
    expect(((await refused.json()) as { code: string }).code).toBe('answer_too_long');
    expect((await b.call(`${path}?format=md`, 'kari')).status).toBe(200);
  });

  it('answers every refusal as a problem of its own urn type with a code', async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    const long = await b.threadOf('kari', 'a '.repeat(answerRenderMax / 2 + 1));
    const path = (id: string, query = '') =>
      `/api/conversations/${id}/answers/run-1/document${query}`;
    for (const [url, as, status, code] of [
      [path(conversation, '?format=html'), 'kari', 400, 'invalid_format'],
      [path(conversation, `?title=${'a'.repeat(201)}`), 'kari', 400, 'invalid_request'],
      [path(conversation), 'nobody', 401, undefined],
      [path(conversation), 'ingrid', 404, 'answer_not_found'],
      [path(long, '?format=pdf'), 'kari', 413, 'answer_too_long'],
    ] as const) {
      const res = await b.call(url, as);
      expect(res.status, url).toBe(status);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      expect(await res.json(), url).toMatchObject({
        type: answerDocumentType,
        status,
        ...(code ? { code } : {}),
      });
    }
  });

  it('asks for a login', async () => {
    const b = await boot();
    const conversation = await b.threadOf('kari');
    const res = await b.call(`/api/conversations/${conversation}/answers/run-1/document`, 'nobody');
    expect(res.status).toBe(401);
  });
});
