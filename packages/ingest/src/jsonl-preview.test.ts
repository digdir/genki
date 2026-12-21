import { InMemoryBlobStore } from '@genai/port-blob';
import { describe, expect, it } from 'vitest';
import { previewSource, sourcePreviewSpec, uploadPrefix } from './pipeline-sources.js';
import { SourceRefused } from './source-refused.js';

const scope = { tenant: '991825827', dataset: '991825827/tiltak' };
const encode = (text: string) => new TextEncoder().encode(text);
const line = (row: Record<string, unknown>) => `${JSON.stringify(row)}\n`;

// Rows shaped as ki.norge.no's ki-tiltak.jsonl publishes them.
const tiltak = [
  {
    id: 't1',
    navn: 'Chatbot for byggesøknader',
    beskrivelse: 'Svarer på spørsmål om byggesøknader.',
    fase: 'I drift',
    virksomhet: ['Oslo kommune'],
    antall: 3,
  },
  {
    id: 't2',
    navn: 'Sortering av post',
    beskrivelse: 'Fordeler innkommende post.',
    fase: 'Pilot',
    virksomhet: ['Skatteetaten'],
    antall: null,
    url: 'https://ki.norge.no/ki-tiltak?tiltak=t2',
  },
];
const file = tiltak.map(line).join('');
const mapping = {
  fields: { id: 'id', title: 'navn', text: ['beskrivelse'], metadata: ['fase', 'virksomhet'] },
};

const uploads = async (name: string, body: string) => {
  const blobs = new InMemoryBlobStore();
  await blobs.put(
    { tenant: scope.tenant, path: `${uploadPrefix(scope.dataset, scope.tenant)}${name}` },
    encode(body),
    'application/jsonl',
  );
  return blobs;
};
const spec = (source: Record<string, unknown>) =>
  sourcePreviewSpec.parse({ kind: 'jsonl', ...source });

const web = (body: () => Response, resolve = async () => ['93.184.216.34']) => {
  const fetched: string[] = [];
  return {
    fetched,
    web: {
      resolve,
      fetch: (async (url: string | URL | Request) => {
        fetched.push(String(url));
        return body();
      }) as typeof fetch,
    },
  };
};

describe('JSONL preview', () => {
  it('previews an uploaded file as its keys with their JSON types, first rows and the documents they become', async () => {
    const preview = await previewSource(
      spec({ upload: { name: 'ki-tiltak.jsonl' }, mapping }),
      { uploads: await uploads('ki-tiltak.jsonl', file) },
      scope,
    );

    expect(preview?.columns).toEqual([
      { name: 'id', type: 'string' },
      { name: 'navn', type: 'string' },
      { name: 'beskrivelse', type: 'string' },
      { name: 'fase', type: 'string' },
      { name: 'virksomhet', type: 'array' },
      { name: 'antall', type: 'number' },
      { name: 'url', type: 'string' },
    ]);
    expect(preview?.files).toBe(1);
    expect(preview?.rows[1]).toMatchObject({ id: 't2', antall: null });
    expect(preview?.missing).toEqual([]);
    expect(preview?.refused).toEqual([]);
    expect(preview?.sampled).toBe(false);
    expect(preview?.documents.map((d) => [d.sourceId, d.title, d.fields])).toEqual([
      ['t1', 'Chatbot for byggesøknader', { fase: 'I drift', virksomhet: ['Oslo kommune'] }],
      ['t2', 'Sortering av post', { fase: 'Pilot', virksomhet: ['Skatteetaten'] }],
    ]);
    expect(preview?.file).toBe('upload://991825827/tiltak/ki-tiltak.jsonl');
  });

  it('names the mapped keys no line has, and makes no documents then', async () => {
    const preview = await previewSource(
      spec({
        upload: { name: 'ki-tiltak.jsonl' },
        mapping: { fields: { id: 'id', title: 'navn', text: ['tekst'] } },
      }),
      { uploads: await uploads('ki-tiltak.jsonl', file) },
      scope,
    );

    expect(preview?.missing).toEqual(['tekst']);
    expect(preview?.documents).toEqual([]);
  });

  it('names the lines a run would refuse by number, without quoting them', async () => {
    const preview = await previewSource(
      spec({ upload: { name: 'ki-tiltak.jsonl' } }),
      { uploads: await uploads('ki-tiltak.jsonl', `${file}{"navn": "hemmelig\n[1]\n`) },
      scope,
    );

    expect(preview?.refused).toEqual([
      { line: 3, reason: 'not valid JSON' },
      { line: 4, reason: 'not a JSON object' },
    ]);
    expect(JSON.stringify(preview?.refused)).not.toContain('hemmelig');
  });

  it('reads a URL through the egress guard, and a refused read names no URL', async () => {
    const net = web(
      () => new Response(file),
      async () => ['10.0.0.5'],
    );
    const url = 'https://ki.norge.no/data/ki-tiltak.jsonl';

    const error = await previewSource(spec({ url }), { web: net.web }, scope).catch(
      (e: unknown) => e as Error,
    );
    expect(net.fetched).toEqual([]);
    expect(error).toBeInstanceOf(SourceRefused);
    expect((error as Error).message).toBe('the JSONL file could not be fetched (private_address)');
  });

  it("refuses a preview whose server is busy as a read that failed, not the platform's fault", async () => {
    const net = web(() => new Response('busy', { status: 503 }));

    const error = await previewSource(
      spec({ url: 'https://ki.norge.no/data/ki-tiltak.jsonl' }),
      { web: net.web },
      scope,
    ).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(SourceRefused);
    expect((error as Error).message).toBe('the JSONL file could not be fetched (http_503)');
  });

  it('a platform without uploads previews no uploaded JSONL file', async () => {
    expect(await previewSource(spec({ upload: { name: 'a.jsonl' } }), {}, scope)).toBe(undefined);
  });

  it('takes exactly one of url and upload, and only a .jsonl upload', () => {
    const url = 'https://ki.norge.no/data/ki-tiltak.jsonl';
    expect(sourcePreviewSpec.safeParse({ kind: 'jsonl' }).success).toBe(false);
    expect(
      sourcePreviewSpec.safeParse({ kind: 'jsonl', url, upload: { name: 'a.jsonl' } }).success,
    ).toBe(false);
    expect(
      sourcePreviewSpec.safeParse({ kind: 'jsonl', upload: { name: 'a.parquet' } }).success,
    ).toBe(false);
    expect(sourcePreviewSpec.safeParse({ kind: 'jsonl', url }).success).toBe(true);
  });
});
