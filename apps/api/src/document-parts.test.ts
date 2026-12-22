import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { ContextualKnowledgeRouter } from '@genai/composition/knowledge-context';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { markdownParts, uploadDocumentId, uploadPrefix } from '@genai/ingest';
import { envSecrets, type PortContext } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import {
  KnowledgeError,
  type ConversionPart,
  type DocumentPartsChunk,
  type DocumentPartsRead,
  type DocumentPartsRequest,
  type IndexDocument,
  type KnowledgeAdapter,
  type KnowledgeConnection,
} from '@genai/port-knowledge';
import { fixtureFilters, memoryEngine, seedCorpus } from '@genai/port-knowledge/testing';
import type { Access } from './access.js';
import { createAdmin, InMemoryAdminRecords } from './admin.js';
import { policyKind } from './building-blocks.js';
import type { CatalogItem } from './catalog-registry.js';
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';
import { contentReasonRequiredType, requireContentReason } from './content-reason.js';
import {
  datasetDocumentFileType,
  datasetDocumentNotFoundType,
  datasetDocumentsUnsupportedType,
  datasetPartsNotReadyType,
  mountDatasetSearch,
  type DatasetSearchDeps,
} from './dataset-search.js';
import {
  pdfSource,
  reportWithoutFolders,
  sourceOfRun,
  withoutPath,
  type DocumentPartsAnswer,
  underPath,
} from './document-parts.js';
import { securityHeaders } from './hardening.js';
import { plugins, settingDefinitions } from './testkit.js';

const digdir = '991825827';
const other = '889640782';
const signal = new AbortController().signal;
const pdfOrigin = 'https://filer.example.no';
const pdfBytes = new TextEncoder().encode('%PDF-1.7 rapport');

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  erik: {
    kind: 'employee',
    issuer: 'test',
    subject: 'erik',
    tenant: digdir,
    authorizedFor: [{ org: digdir, actions: ['read', 'use-services'] }],
  },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
  odd: { kind: 'operator', issuer: 'test', subject: 'odd', tenant: digdir },
  nokkel: {
    kind: 'agency-system',
    issuer: 'test',
    subject: 'key-1',
    tenant: digdir,
    scopes: ['legacy:admin'],
  },
};

const datasets = {
  felles: { id: 'digdir/felles', scope: platformScope },
  kunNav: { id: 'digdir/kun-nav', scope: platformScope, tenants: [other] },
  filer: { id: `${digdir}/filer`, scope: digdir, tenants: [digdir] },
  apen: { id: `${other}/apen`, scope: other },
  hemmelig: { id: `${other}/hemmelig`, scope: other, tenants: [other] },
};

const upload = `${uploadPrefix(datasets.filer.id, digdir)}rapport.pdf`;
const uploaded = uploadDocumentId(digdir, upload);
const folderFile = 'personal/hemmelig-mappe/notat.docx';

const documents: IndexDocument[] = [
  {
    id: 'mappe',
    title: 'Notat',
    fields: { type: 'folder', path: folderFile, kategori: 'Notat' },
    chunks: [
      '# Innledning\n\nFørste avsnitt.',
      '| a | b |\n| --- | --- |\n| 1 | 2 |',
      ...Array.from({ length: 20 }, (_, i) => `Avsnitt ${i + 3}.`),
    ].map((text, position) => ({
      id: `mappe-${position}`,
      position,
      text,
      metadata: { path: folderFile, file: folderFile, kapittel: 'A' },
    })),
    phrases: [],
  },
  {
    id: 'veiledning',
    title: 'Veiledning',
    fields: { type: 'upload' },
    chunks: [
      {
        id: 'veiledning-0',
        position: 0,
        text: 'Veiledning\n\nFør du starter\n\nLes planen.\n\nVeiledning',
        metadata: { headingPath: ['Veiledning', 'Før du starter'] },
      },
    ],
    phrases: [],
  },
  {
    id: 'rapport',
    title: 'Årsrapport',
    fields: {
      files: [
        { url: `${pdfOrigin}/rapport.pdf`, mimetype: 'application/pdf', sha256: 'sha-1' },
        { url: 'https://andre.example.com/b.pdf', mimetype: 'application/pdf', sha256: 'sha-2' },
        {
          url: `${pdfOrigin}/stor.pdf`,
          mimetype: 'application/pdf',
          sha256: 'sha-3',
          size: 50 * 1024 * 1024 + 1,
        },
      ],
    },
    chunks: [{ id: 'rapport-0', position: 0, text: 'Kai | meter' }],
    phrases: [],
  },
  {
    id: uploaded,
    title: 'Rapport',
    fields: { type: 'upload' },
    chunks: [{ id: 'opplastet-0', position: 0, text: 'Opplastet.' }],
    phrases: [],
  },
];

const part = (seq: number, more: Partial<ConversionPart> = {}): ConversionPart => ({
  seq,
  kind: 'text',
  layer: 'body',
  level: null,
  headingPath: [],
  text: `Del ${seq}`,
  start: seq * 100,
  end: seq * 100 + 90,
  regions: [{ unit: 1, start: seq * 100, end: seq * 100 + 90 }],
  native: `#/texts/${seq}`,
  ...more,
});

const chunk = (position: number, more: Partial<DocumentPartsChunk> = {}): DocumentPartsChunk => ({
  id: `c-${position}`,
  position,
  text: `Søkebit ${position}`,
  contextLine: 'Årsrapport > Kaier',
  headingPath: ['Kaier'],
  pageFrom: 1,
  pageTo: 1,
  metadata: { path: folderFile, file: folderFile },
  seqFrom: 1,
  seqTo: 1,
  textStart: 100 + position * 30,
  textEnd: 130 + position * 30,
  parts: [{ seq: 1, kind: 'table', level: null, unit: 1, text: 'Kai | meter' }],
  ...more,
});

const stored: DocumentPartsRead = {
  chunking: { strategy: 'parts', reads: 'parts' },
  files: ['sha-1', 'sha-2', 'sha-3'].map((sha256, i) => ({
    number: i + 1,
    sha256,
    source: 'index',
    conversion: {
      converter: 'docling',
      version: '2.146.0',
      derivation: 'docling-parts',
      derivationVersion: 3,
    },
    units: 88,
    unitKind: 'page',
    parts: 3,
    chunks: 3,
    positions: [0, 2],
  })),
  unit: {
    unit: 1,
    kind: 'page',
    label: '1',
    width: 595,
    height: 842,
    parts: [
      part(0, { layer: 'furniture', kind: 'page_header' }),
      part(1, { kind: 'table', html: '<table></table>' }),
      part(2),
    ],
    chunks: [chunk(0), chunk(1), chunk(2)],
  },
};

const problemOf = async (response: Response) => (await response.json()) as Record<string, unknown>;

const boot = async (
  options: {
    parts?: (request: DocumentPartsRequest) => DocumentPartsRead;
    without?: 'documents' | 'range';
    fetch?: typeof fetch;
    ingestion?: DatasetSearchDeps['ingestion'];
    /** The fields of the document `rapport`, in place of the fixture's. */
    fields?: Record<string, unknown>;
  } = {},
) => {
  let time = new Date('2026-12-22T09:00:00Z');
  const now = () => time;
  const engine = memoryEngine(
    options.without === 'range' ? { capabilities: ['search.text', 'fetch', 'filter.select'] } : {},
  );
  const asked: DocumentPartsRequest[] = [];
  const opened: PortContext[] = [];
  const adapter = {
    ...engine.adapter,
    connect: (endpoint: never) => {
      const connection: KnowledgeConnection = { ...engine.adapter.connect(endpoint) } as never;
      if (options.without === 'documents') delete connection.documents;
      const { parts } = options;
      if (parts)
        connection.documentParts = async (_dataset, request) => {
          asked.push(request);
          return parts(request);
        };
      return connection;
    },
  } as unknown as KnowledgeAdapter;
  const all = Object.values(datasets);
  const knowledge = new ContextualKnowledgeRouter({
    catalog: {
      endpoints: { local: { engine: 'memory' } },
      datasets: all.map((d) => ({
        id: d.id,
        endpoint: 'local',
        residency: 'norway',
        filters: fixtureFilters,
        ...('tenants' in d ? { tenants: d.tenants } : {}),
      })),
    },
    adapters: [adapter],
    secrets: envSecrets({}),
  });
  const open = knowledge.open.bind(knowledge);
  const owners: (string | undefined)[] = [];
  knowledge.open = (ref, ctx) => {
    opened.push(ctx);
    owners.push(ref.tenant);
    return open(ref, ctx);
  };
  const writer = engine.writer.connect({ options: {}, timeoutMs: 1000 }, { signal });
  for (const { id } of all)
    await seedCorpus(
      writer,
      { id, filters: fixtureFilters, options: {} } as never,
      documents.map((d) =>
        d.id === 'rapport' && options.fields ? { ...d, fields: options.fields } : d,
      ),
    );

  const items = all.map((d): CatalogItem => ({
    kind: 'dataset',
    id: d.id,
    scope: d.scope,
    origin: 'seed',
    version: 1,
    spec: { name: d.id },
  }));
  const configEntries = new InMemoryConfigEntryStore();
  await configEntries.append({
    kind: policyKind,
    scope: platformScope,
    id: 'default',
    version: 1,
    spec: { rules: [] },
    deleted: false,
    by: 'drift',
    at: '2026-10-07T08:00:00Z',
    reason: 'Ingen regler i testen',
  });
  const blobs = new InMemoryBlobStore();
  await blobs.put({ tenant: digdir, path: upload }, pdfBytes, 'application/pdf');
  const records = new InMemoryAdminRecords();
  const admin = createAdmin({
    store: new InMemoryDefinitionStore(plugins, now),
    plugins,
    settings: new SettingsRegistry(settingDefinitions, now),
    now,
    records,
  });
  const authenticate = async (request: Request) =>
    people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
  const access: Access = (principal, tenant) => {
    if (principal.kind === 'operator') return { ...principal, tenant, actor: principal };
    return principal.tenant === tenant ? principal : undefined;
  };
  const app = new Hono();
  app.use('*', requireContentReason(authenticate, admin));
  mountDatasetSearch(app, {
    knowledge,
    catalog: {
      get: (_kind, id) => items.find((i) => i.id === id),
      visibleTo: (tenant) =>
        items.filter((i) => {
          const shared = all.find((d) => d.id === i.id);
          return !shared || !('tenants' in shared) || shared.tenants.includes(tenant);
        }),
      qualify: (scope, id) => (id.startsWith(`${scope}/`) ? id : `${scope}/${id}`),
    },
    configEntries,
    platformTenant: digdir,
    authenticate,
    access,
    searchTask: async (principal, work) => ({
      value: await work({
        tenant: principal.tenant ?? '',
        principal,
        task: 'task-1',
        signal,
        meter: async () => undefined,
      }),
      task: 'task-1',
    }),
    reads: admin,
    remoteFile: {
      origins: [pdfOrigin],
      fetch:
        options.fetch ??
        (async () => new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } })),
    },
    blobs,
    ...(options.ingestion ? { ingestion: options.ingestion } : {}),
  });
  const get = (path: string, as: string) =>
    app.request(path, { headers: { authorization: `Bearer ${as}` } });
  const parts = async (path: string, as = 'kari') => {
    const response = await get(path, as);
    expect(response.status).toBe(200);
    return (await response.json()) as DocumentPartsAnswer;
  };
  const giveReason = (tenant: string) =>
    records.saveContentReason({
      id: 'grunn-1',
      operator: 'operator:test:odd',
      tenant,
      reason: 'Feilsøking',
      openedAt: '2026-12-01T08:00:00Z',
      expiresAt: '2026-12-31T23:00:00Z',
    });
  const log = async (tenant = digdir) => (await records.audit(tenant)).map((a) => a.target);
  return {
    app,
    get,
    parts,
    asked,
    owners,
    giveReason,
    log,
    blobs,
    setTime: (at: string) => (time = new Date(at)),
  };
};

const tenantDoc = (dataset: string, doc: string, rest = '', tenant = digdir) =>
  `/tenants/${tenant}/datasets/${encodeURIComponent(dataset)}/documents/${encodeURIComponent(doc)}${rest}`;
const operatorDocs = (dataset: string, rest = '') =>
  `/operator/datasets/${encodeURIComponent(dataset)}/documents${rest}`;

describe("reading a document's parts", () => {
  it('asks the index for one file, one page and where to go on from', async () => {
    const { parts, asked } = await boot({ parts: () => stored });

    const answer = await parts(
      tenantDoc(datasets.filer.id, 'rapport', '/parts?file=2&unit=14&from=300'),
    );

    expect(asked).toEqual([{ document: 'rapport', file: 2, unit: 14, from: 300 }]);
    expect(answer).toMatchObject({ dataset: datasets.filer.id, document: 'rapport', file: 2 });
  });

  it('refuses a page, file or start that is not a whole number', async () => {
    const { get, asked } = await boot({ parts: () => stored });

    for (const query of ['unit=0', 'unit=1.5', 'file=x', 'from=-1'])
      expect(
        (await get(tenantDoc(datasets.filer.id, 'rapport', `/parts?${query}`), 'kari')).status,
        query,
      ).toBe(422);
    expect(asked).toEqual([]);
  });

  it('a table cut into three chunks lists all three, with the text span of each', async () => {
    const { parts } = await boot({ parts: () => stored });

    const answer = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));

    expect(answer.unit?.parts.map((p) => [p.key, p.searched, p.chunks])).toEqual([
      ['0', false, []],
      [
        '1',
        true,
        [
          { id: 'c-0', position: 0, start: 100, end: 130 },
          { id: 'c-1', position: 1, start: 130, end: 160 },
          { id: 'c-2', position: 2, start: 160, end: 190 },
        ],
      ],
      ['2', false, []],
    ]);
    expect(answer.unit?.chunks[0]).toMatchObject({
      contextLine: 'Årsrapport > Kaier',
      parts: [{ key: '1', kind: 'table', unit: 1 }],
    });
  });

  it("the document's metadata names the reader and version the active index used", async () => {
    const { parts } = await boot({ parts: () => stored });

    const answer = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));

    expect(answer.title).toBe('Årsrapport');
    expect(answer.chunking).toEqual({ strategy: 'parts', reads: 'parts' });
    expect(answer.files[0]).toMatchObject({
      source: 'index',
      conversion: { converter: 'docling', version: '2.146.0', derivationVersion: 3 },
      units: 88,
      parts: 3,
      chunks: 3,
    });
  });

  it('never says whether search reads a part the index was not cut from', async () => {
    const newest: DocumentPartsRead = {
      ...stored,
      files: stored.files.map((f) => ({ ...f, source: 'newest' })),
    };
    const { parts } = await boot({ parts: () => newest });

    const answer = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));

    expect(answer.unit?.parts.every((p) => !('searched' in p) && p.chunks.length === 0)).toBe(true);
    expect(answer.unit?.chunks).toHaveLength(3);
  });

  it('knows a heading whose marks the chunking took out, by the chunk’s heading path', async () => {
    const { parts } = await boot();
    const { unit } = await parts(tenantDoc(datasets.filer.id, 'veiledning', '/parts'));
    expect(unit?.parts.map((p) => [p.text, p.kind])).toEqual([
      ['Veiledning', 'section_header'],
      ['Før du starter', 'section_header'],
      ['Les planen.', 'text'],
      ['Veiledning', 'text'],
    ]);
    expect(unit?.parts.map((p) => p.headingPath)).toEqual([
      [],
      ['Veiledning'],
      ['Veiledning', 'Før du starter'],
      ['Veiledning', 'Før du starter'],
    ]);
    expect(unit?.chunks[0]?.parts.map((p) => p.kind)).toEqual([
      'section_header',
      'section_header',
      'text',
      'text',
    ]);
  });

  it.each([
    [
      'a line of the text that is also a heading is still text',
      ['Årsrapport', 'Økonomi'],
      'Økonomien er god.\n\nØkonomi\n\nMer tekst.',
      [
        ['text', ['Årsrapport', 'Økonomi']],
        ['text', ['Årsrapport', 'Økonomi']],
        ['text', ['Årsrapport', 'Økonomi']],
      ],
    ],
    [
      'a heading named as the one above it stands under that one',
      ['Mål', 'Mål'],
      'Mål\n\nMål\n\nTekst.',
      [
        ['section_header', []],
        ['section_header', ['Mål']],
        ['text', ['Mål', 'Mål']],
      ],
    ],
    [
      'text before the next heading is not said to be under it',
      ['Mål', 'Tiltak'],
      'Mål\n\nInnledning.\n\nTiltak',
      [
        ['section_header', []],
        ['text', ['Mål']],
        ['text', ['Mål']],
      ],
    ],
  ])('by the chunk’s heading path: %s', (_rule, path, text, expected) => {
    const found = underPath(
      markdownParts(text).flatMap((u) => u.parts),
      path,
    );
    expect(found.map((p) => [p.kind, p.headingPath])).toEqual(expected);
  });

  it('knows a part as outside search when it can be in no chunk that was left out', async () => {
    const picture = part(3, { kind: 'picture', text: '' });
    const unit = stored.unit && { ...stored.unit, parts: [...stored.unit.parts, picture] };
    const { parts } = await boot({
      parts: () => ({ ...stored, unit: { ...unit, chunksCut: true } }) as DocumentPartsRead,
    });
    const answer = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));
    expect(answer.unit?.parts.map((p) => p.searched)).toEqual([false, true, undefined, false]);
  });

  it('does not know whether search reads a part after the last chunk read, when chunks were left out', async () => {
    const cut = { ...stored, unit: { ...stored.unit, chunksCut: true } } as DocumentPartsRead;
    const { parts } = await boot({ parts: () => cut });
    const { unit } = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));
    expect(unit?.parts.map((p) => p.searched)).toEqual([false, true, undefined]);
  });

  it('makes parts from each chunk when a document has no stored parts, and ties each part to its chunk', async () => {
    const { parts } = await boot();

    const first = await parts(tenantDoc(datasets.filer.id, 'mappe', '/parts'));
    const second = await parts(tenantDoc(datasets.filer.id, 'mappe', '/parts?unit=2'));
    const past = await parts(tenantDoc(datasets.filer.id, 'mappe', '/parts?unit=3'));

    expect(first.files).toEqual([
      {
        number: 1,
        sha256: null,
        source: 'chunks',
        chunks: 22,
        positions: [0, 21],
        units: 2,
        unitKind: 'section',
        pdf: { available: false, reason: 'not-listed' },
      },
    ]);
    expect(first.unit?.parts.slice(0, 3).map((p) => [p.key, p.kind, p.chunks])).toEqual([
      ['0.0', 'section_header', [{ id: 'mappe-0', position: 0 }]],
      ['0.1', 'text', [{ id: 'mappe-0', position: 0 }]],
      ['1.0', 'text', [{ id: 'mappe-1', position: 1 }]],
    ]);
    expect(first.unit?.chunks).toHaveLength(20);
    expect(second.unit?.chunks.map((c) => c.position)).toEqual([20, 21]);
    expect(past.unit).toBeUndefined();
  });

  it('answers that parts are not ready when the database has no read function yet', async () => {
    const { get } = await boot({
      parts: () => {
        throw new KnowledgeError('unsupported', 'the knowledge server cannot read the parts');
      },
    });

    const response = await get(tenantDoc(datasets.filer.id, 'rapport', '/parts'), 'kari');

    expect(response.status).toBe(503);
    expect(await problemOf(response)).toMatchObject({ type: datasetPartsNotReadyType });
  });

  it.each(['documents', 'range'] as const)(
    'a dataset on another search engine answers that it cannot give out documents: no %s',
    async (without) => {
      const { get } = await boot({ without });

      for (const rest of ['/parts', '/file']) {
        const response = await get(tenantDoc(datasets.filer.id, 'mappe', rest), 'kari');
        expect(response.status).toBe(422);
        expect(await problemOf(response)).toMatchObject({ type: datasetDocumentsUnsupportedType });
      }
    },
  );

  it('answers an unknown document with a typed 404', async () => {
    const { get } = await boot({ parts: () => stored });

    const response = await get(tenantDoc(datasets.filer.id, 'finnes-ikke', '/parts'), 'kari');

    expect(response.status).toBe(404);
    expect(await problemOf(response)).toMatchObject({ type: datasetDocumentNotFoundType });
  });
});

describe("who reads a document's parts and file", () => {
  it("a caller without the right to read the dataset's content gets no parts and no file", async () => {
    const { get, asked } = await boot({ parts: () => stored });

    for (const rest of ['/parts', '/file']) {
      const own = tenantDoc(datasets.filer.id, 'rapport', rest);
      const statuses = await Promise.all([
        get(own, 'ingen'),
        get(own, 'erik'),
        get(own, 'nokkel'),
        get(own, 'ola'),
        get(tenantDoc(datasets.hemmelig.id, 'rapport', rest), 'kari'),
      ]);
      expect(statuses.map((r) => r.status)).toEqual([401, 403, 403, 404, 404]);
    }
    expect(asked).toEqual([]);
  });

  it('another organisation reading an open dataset gets parts but no uploaded file', async () => {
    const { get, parts } = await boot({
      parts: () => ({ ...stored, files: stored.files.slice(0, 1) }),
    });

    const answer = await parts(tenantDoc(datasets.apen.id, uploaded, '/parts'));
    const file = await get(tenantDoc(datasets.apen.id, uploaded, '/file'), 'kari');

    expect(answer.unit?.parts).toHaveLength(3);
    expect(answer.files[0]?.pdf).toEqual({ available: false, reason: 'owner-only' });
    expect(file.status).toBe(404);
    expect(await problemOf(file)).toMatchObject({
      type: datasetDocumentFileType,
      reason: 'owner-only',
    });
  });

  it("an operator reading an organisation's document gives a reason first", async () => {
    const { get, giveReason, asked } = await boot({ parts: () => stored });
    const paths = ['', '/parts', '/file'].map((r) => tenantDoc(datasets.filer.id, 'rapport', r));

    for (const path of paths) {
      const refused = await get(path, 'odd');
      expect(refused.status).toBe(403);
      expect(await problemOf(refused)).toMatchObject({ type: contentReasonRequiredType });
    }
    expect(asked).toEqual([]);
    await giveReason(digdir);
    for (const path of paths) expect((await get(path, 'odd')).status).toBe(200);
  });

  it.each(['', '/parts', '/file'])(
    "an operator's first read of a document that day adds one log line naming it, whichever route reads it: %s",
    async (rest) => {
      const { get, giveReason, log } = await boot({ parts: () => stored });
      await giveReason(digdir);

      await get(tenantDoc(datasets.filer.id, 'rapport', rest), 'odd');

      expect(await log()).toEqual([`content:document:${datasets.filer.id}:rapport`]);
    },
  );

  it('turning pages adds no log line', async () => {
    const { get, giveReason, log, setTime } = await boot({ parts: () => stored });
    await giveReason(digdir);
    const line = (doc: string) => `content:document:${datasets.filer.id}:${doc}`;

    for (const rest of ['', '/parts', '/parts?unit=2', '/parts?unit=3', '/file', ''])
      await get(tenantDoc(datasets.filer.id, 'rapport', rest), 'odd');
    expect(await log()).toEqual([line('rapport')]);

    await get(tenantDoc(datasets.filer.id, 'mappe', '/parts'), 'odd');
    expect((await log()).sort()).toEqual([line('mappe'), line('rapport')]);

    // Half past midnight in Oslo is still the day before in UTC.
    setTime('2026-12-22T23:30:00Z');
    await get(tenantDoc(datasets.filer.id, 'rapport', '/parts?unit=4'), 'odd');
    expect((await log()).filter((l) => l === line('rapport'))).toHaveLength(2);
  });

  it("an employee's reads and an unknown document add no log line", async () => {
    const { get, giveReason, log } = await boot({ parts: () => stored });
    await giveReason(digdir);

    await get(tenantDoc(datasets.filer.id, 'rapport', '/parts'), 'kari');
    await get(tenantDoc(datasets.filer.id, 'finnes-ikke', '/parts'), 'odd');

    expect(await log()).toEqual([]);
  });

  it("an operator reads a platform dataset's documents and parts without a reason, and nobody else can", async () => {
    const { get, log } = await boot({ parts: () => stored });
    const paths = ['', '/rapport', '/rapport/parts', '/rapport/file'].map((rest) =>
      operatorDocs(datasets.felles.id, rest),
    );

    for (const path of paths) {
      expect((await get(path, 'odd')).status, path).toBe(200);
      const others = await Promise.all(['kari', 'nokkel', 'ingen'].map((who) => get(path, who)));
      expect(
        others.map((r) => r.status),
        path,
      ).toEqual([403, 403, 401]);
    }
    expect(await log()).toEqual([]);
  });

  it('a platform dataset shared with listed organisations is read as the first of them', async () => {
    const { get, owners } = await boot({ parts: () => stored });

    const response = await get(operatorDocs(datasets.kunNav.id, '/rapport/parts'), 'odd');

    expect(response.status).toBe(200);
    expect(owners).toEqual([other]);
  });

  it('an operator reads a document only through the organisation that owns the dataset', async () => {
    const { get, giveReason, log, asked } = await boot({ parts: () => stored });
    await giveReason(digdir);

    for (const rest of ['/parts', '/file'])
      expect((await get(tenantDoc(datasets.apen.id, 'rapport', rest), 'odd')).status).toBe(404);
    expect(asked).toEqual([]);
    expect(await log()).toEqual([]);

    await giveReason(other);
    const owned = await get(tenantDoc(datasets.apen.id, 'rapport', '/parts', other), 'odd');
    expect(owned.status).toBe(200);
    expect(await log(other)).toEqual([`content:document:${datasets.apen.id}:rapport`]);
  });

  it("an operator route refuses an organisation's dataset", async () => {
    const { get, asked } = await boot({ parts: () => stored });

    for (const rest of ['', '/rapport', '/rapport/parts', '/rapport/file'])
      for (const { id } of [datasets.filer, datasets.apen])
        expect((await get(operatorDocs(id, rest), 'odd')).status).toBe(404);
    expect(asked).toEqual([]);
  });
});

describe("a document's PDF", () => {
  it('serves an uploaded PDF from the blob store, and a listed PDF only from an allowed origin', async () => {
    const fetched: string[] = [];
    const { get, parts } = await boot({
      parts: (request) =>
        request.document === uploaded ? { ...stored, files: stored.files.slice(0, 1) } : stored,
      fetch: async (url) => {
        fetched.push(String(url));
        return new Response(pdfBytes, { headers: { 'content-type': 'application/pdf' } });
      },
    });

    const own = await get(tenantDoc(datasets.filer.id, uploaded, '/file'), 'kari');
    expect(own.status).toBe(200);
    expect(new Uint8Array(await own.arrayBuffer())).toEqual(pdfBytes);
    expect(own.headers.get('cache-control')).toBe('private, no-store');
    expect(own.headers.get('x-content-type-options')).toBe('nosniff');
    expect(fetched).toEqual([]);

    const listed = await get(tenantDoc(datasets.filer.id, 'rapport', '/file'), 'kari');
    expect(new Uint8Array(await listed.arrayBuffer())).toEqual(pdfBytes);
    const elsewhere = await get(tenantDoc(datasets.filer.id, 'rapport', '/file?file=2'), 'kari');
    expect(elsewhere.status).toBe(404);
    expect(await problemOf(elsewhere)).toMatchObject({ reason: 'not-listed' });
    expect(fetched).toEqual([`${pdfOrigin}/rapport.pdf`]);

    const answer = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));
    expect(answer.files.map((f) => [f.name, f.pdf])).toEqual([
      ['rapport.pdf', { available: true }],
      [undefined, { available: false, reason: 'not-listed' }],
      [undefined, { available: false, reason: 'too-large' }],
    ]);
  });

  it('never gives a PDF genki may not have read', () => {
    const remote = { origins: [pdfOrigin] };
    const pdf = (url: string, sha256?: string) => ({ url, mimetype: 'application/pdf', sha256 });
    const own = `${pdfOrigin}/a.pdf`;
    const source = (files: unknown[], sha256: string | null, only = true) =>
      pdfSource({
        document: { id: 'd', fields: { files } },
        file: { sha256 },
        only,
        othersDataset: false,
        remote,
      });
    const given = { kind: 'listed', url: own, name: 'a.pdf' };
    const refused = { refused: 'not-listed' };

    expect(source([pdf(own)], 'sha')).toEqual(given);
    expect(source([pdf(own, 'sha'), pdf(`${pdfOrigin}/b.pdf`)], 'sha')).toEqual(given);
    expect(source([pdf(own)], 'sha', false)).toEqual(refused);
    expect(source([pdf(own, 'annen')], 'sha')).toEqual(refused);
    expect(source([pdf(own), pdf(`${pdfOrigin}/b.pdf`)], 'sha')).toEqual(refused);
    const word = { url: `${pdfOrigin}/b.docx`, sha256: 'sha' };
    expect(source([word, pdf(own)], 'sha')).toEqual(refused);
    expect(source([{ sha256: 'sha' }, pdf(own)], 'sha')).toEqual(refused);
    expect(source([word], 'sha')).toEqual(refused);
    // The document's own address is a second file unless the record lists it.
    const beside = (url: string) =>
      pdfSource({
        document: { id: 'd', url, fields: { files: [pdf(own)] } },
        file: { sha256: 'sha' },
        only: true,
        othersDataset: false,
        remote,
      });
    expect(beside(`${pdfOrigin}/b.pdf`)).toEqual(refused);
    expect(beside(own)).toEqual(given);
    // The other file counts though genki may not fetch it.
    expect(source([pdf(own), pdf('https://andre.example.com/b.pdf')], null)).toEqual(refused);
  });

  it("gives a PDF with no sha256 in the record only when it is the document's one file", async () => {
    const read = (files: number) => ({
      ...stored,
      files: stored.files.slice(0, files).map((f) => ({ ...f, sha256: null })),
    });
    const fields = { files: [{ url: `${pdfOrigin}/a.pdf`, mimetype: 'application/pdf' }] };
    for (const [files, status] of [
      [1, 200],
      [2, 404],
    ] as const) {
      const { get, parts } = await boot({ parts: () => read(files), fields });
      const answer = await parts(tenantDoc(datasets.filer.id, 'rapport', '/parts'));
      expect(answer.files[0]?.pdf?.available).toBe(status === 200);
      const file = await get(tenantDoc(datasets.filer.id, 'rapport', '/file'), 'kari');
      expect(file.status).toBe(status);
    }
  });

  it('gives no uploaded file that is not a PDF', async () => {
    const { get, blobs } = await boot({
      parts: () => ({ ...stored, files: stored.files.slice(0, 1) }),
    });
    await blobs.put({ tenant: digdir, path: upload }, pdfBytes, 'text/html');

    const file = await get(tenantDoc(datasets.filer.id, uploaded, '/file'), 'kari');

    expect(file.status).toBe(404);
  });

  it('is sent with a locked policy the security headers keep', async () => {
    const { app } = await boot({ parts: () => stored });
    const hardened = new Hono();
    hardened.use('*', securityHeaders);
    hardened.route('/', app);

    const file = await hardened.request(tenantDoc(datasets.filer.id, 'rapport', '/file'), {
      headers: { authorization: 'Bearer kari' },
    });

    expect(file.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    expect(file.headers.get('x-frame-options')).toBe('DENY');
  });

  it('refuses a PDF over 50 MiB', async () => {
    const { get } = await boot({
      parts: () => stored,
      fetch: async () =>
        new Response(pdfBytes, {
          headers: {
            'content-type': 'application/pdf',
            'content-length': String(50 * 1024 * 1024 + 1),
          },
        }),
    });

    const recorded = await get(tenantDoc(datasets.filer.id, 'rapport', '/file?file=3'), 'kari');
    const answered = await get(tenantDoc(datasets.filer.id, 'rapport', '/file'), 'kari');

    expect(recorded.status).toBe(413);
    expect(await problemOf(recorded)).toMatchObject({ reason: 'too-large' });
    expect(answered.status).toBe(502);
    expect(await problemOf(answered)).toMatchObject({ reason: 'unavailable' });
  });
});

describe('what a document read never tells', () => {
  it("a folder file's path is in no answer: parts, documents, document or search", async () => {
    const { app, get } = await boot({
      ingestion: {
        list: async () => [{ id: 'mappe', spec: { source: { kind: 'folder' } } }] as never,
        executions: async () =>
          [
            {
              id: 'run-1',
              startedAt: '2026-12-22T08:00:00Z',
              state: 'succeeded',
              report: {
                failed: [],
                skippedDocuments: [{ document: folderFile, reason: 'no_text' }],
              },
            },
          ] as never,
        versions: async () => [],
      },
    });
    const search = (path: string, as: string) =>
      app.request(path, {
        method: 'POST',
        headers: { authorization: `Bearer ${as}`, 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'avsnitt' }),
      });
    const own = `/tenants/${digdir}/datasets/${encodeURIComponent(datasets.filer.id)}`;
    const answers = await Promise.all([
      get(tenantDoc(datasets.filer.id, 'mappe', '/parts'), 'kari'),
      get(tenantDoc(datasets.filer.id, 'mappe', '?chunks=0-3'), 'kari'),
      get(`${own}/documents`, 'kari'),
      get(`${own}/documents?status=failed`, 'kari'),
      get(operatorDocs(datasets.felles.id), 'odd'),
      get(operatorDocs(datasets.felles.id, '/mappe/parts'), 'odd'),
      search(`${own}/search`, 'kari'),
      search(`/operator/datasets/${encodeURIComponent(datasets.felles.id)}/search`, 'odd'),
    ]);

    for (const [i, answer] of answers.entries()) {
      const text = await answer.text();
      expect(answer.status, text).toBe(200);
      expect(text, String(i)).not.toContain('hemmelig-mappe');
      expect(text, String(i)).not.toContain('"path"');
      // The file's own name is no secret, and tells the reader which file it is.
      if (i !== 0) expect(text, String(i)).toMatch(/notat\.docx|"mappe"/);
    }
  });

  it("a folder file's path is in no stored chunk's metadata", async () => {
    const { get } = await boot({ parts: () => stored });

    const text = await (await get(tenantDoc(datasets.filer.id, 'mappe', '/parts'), 'kari')).text();

    expect(text).not.toContain('hemmelig-mappe');
    expect(text).toContain('notat.docx');
  });

  it('another source keeps every field, also one named path or file', () => {
    const fields = { type: 'postgres', path: 'a/b', file: 'Sak 12/3456' };

    expect(withoutPath({ id: 'rad-1', fields })).toEqual(fields);
  });

  it('lists two failed folder files with one name as two, for operators too', async () => {
    const run = {
      id: 'run-1',
      startedAt: '2026-12-22T08:00:00Z',
      state: 'succeeded',
      report: {
        failed: [],
        skippedDocuments: ['a/notat.docx', 'b/notat.docx'].map((document) => ({
          document,
          reason: 'no_text',
        })),
      },
    };
    const { get } = await boot({
      ingestion: {
        list: async () => [{ id: 'mappe', spec: { source: { kind: 'folder' } } }] as never,
        executions: async () => [run] as never,
        versions: async () => [],
      },
    });

    const answer = (await (
      await get(operatorDocs(datasets.felles.id, '?status=failed'), 'odd')
    ).json()) as { total: number; documents: { id: string; title: string }[] };

    expect(answer.total).toBe(2);
    expect(answer.documents.map((d) => d.title)).toEqual(['notat.docx', 'notat.docx']);
    expect(new Set(answer.documents.map((d) => d.id)).size).toBe(2);
    expect(JSON.stringify(answer)).not.toMatch(/[ab]\/notat/);
  });

  it("a folder run's report names a skipped file without its folders", () => {
    const report = {
      failed: ['folder:platform/1a2b'],
      skippedDocuments: [{ document: folderFile, reason: 'no_text' as const }],
    };
    const clean = {
      failed: ['folder:platform/1a2b'],
      skippedDocuments: [{ document: 'notat.docx', reason: 'no_text' }],
    };

    expect(reportWithoutFolders(report, 'folder')).toEqual(clean);
    // Nobody knows the source: a path goes and an address stays.
    expect(reportWithoutFolders(report, undefined)).toEqual(clean);
    expect(reportWithoutFolders(report, 'postgres')).toBe(report);
    const website = { failed: ['https://digdir.no/om/'] };
    expect(reportWithoutFolders(website, undefined)).toEqual(website);
  });

  it('a run is read by the source it had, also after its pipeline changed or is gone', async () => {
    const version = (number: number, kind: string) =>
      ({ version: number, spec: { source: { kind } } }) as never;
    const ingestion = { versions: async () => [version(1, 'folder'), version(2, 'website')] };
    const run = (pipelineVersion: number) => ({ dataset: 'd', pipeline: 'p', pipelineVersion });

    expect(await sourceOfRun(ingestion, digdir, version(2, 'website'), run(1))).toBe('folder');
    expect(await sourceOfRun(ingestion, digdir, version(2, 'website'), run(2))).toBe('website');
    expect(await sourceOfRun(ingestion, digdir, undefined, run(1))).toBe('folder');
    expect(await sourceOfRun(ingestion, digdir, undefined, run(9))).toBeUndefined();
  });

  it('a blob path is in no answer', async () => {
    const { get } = await boot({ parts: () => stored });

    for (const rest of ['', '/parts'])
      expect(
        await (await get(tenantDoc(datasets.filer.id, uploaded, rest), 'kari')).text(),
      ).not.toContain(uploadPrefix(datasets.filer.id, digdir));
    const file = await get(tenantDoc(datasets.filer.id, uploaded, '/file'), 'kari');
    expect(JSON.stringify([...file.headers])).not.toContain('rapport.pdf');
  });
});
