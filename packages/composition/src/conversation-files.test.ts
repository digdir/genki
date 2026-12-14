import type { Principal } from '@genai/contracts';
import {
  conversationChunksName,
  conversationPiecesName,
  MemoryKeptDocuments,
  type KeptJob,
} from '@genai/jobs';
import { KernelError, type InvocationContext } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import type { PrivateHit, PrivateReach } from '@genai/providers-pgvector';
import { describe, expect, it } from 'vitest';
import {
  conversationKnowledge,
  embedOnRun,
  type ConversationFileDeps,
} from './conversation-files.js';
import { openRetrievalPorts } from './retrieval-ports.js';

const digdir = '991825827';
const kari = {
  kind: 'employee',
  issuer: 'https://test.ansattporten.no',
  subject: 'kari',
  tenant: digdir,
} as Principal;
const folder = (upload: string) =>
  `run-documents/${digdir}.assistent.default/conversations/c-samtale-1/${upload}`;
const file = '44444444-4444-4444-8444-444444444444';

const context = (extra: Partial<InvocationContext> = {}): InvocationContext =>
  ({
    tenant: digdir,
    principal: kari,
    task: 'task-1',
    thread: 'samtale-1',
    entryPoint: 'openai',
    capability: { id: `${digdir}/assistent/default`, version: '1' },
    signal: new AbortController().signal,
    use: async () => undefined,
    ...extra,
  }) as unknown as InvocationContext;

const config = { uploads: { conversation: true } };

/** The worker's part: writes the embedded chunks into the private space and settles the file. */
const setUp = async (
  options: { workerWrites?: boolean; embed?: ConversationFileDeps['embed'] } = {},
) => {
  const store = new MemoryKeptDocuments();
  const blobs = new InMemoryBlobStore();
  await store.addConversationFile(digdir, {
    id: file,
    conversation: 'samtale-1',
    folder: folder('u1'),
    name: 'arsrapport-2024.pdf',
    mediaType: 'application/pdf',
    size: 10,
  });
  await blobs.put(
    { tenant: digdir, path: `${folder('u1')}/${conversationPiecesName}` },
    new TextEncoder().encode(
      JSON.stringify({ pieces: [{ text: 'Driftsresultatet var 42 millioner.', page: 118 }] }),
    ),
    'application/json',
  );
  const space: (PrivateHit & { tenant: string })[] = [];
  const written: KeptJob[] = [];
  const embedded: { task: string; texts: string[] }[] = [];
  const deps: ConversationFileDeps = {
    reads: {
      search: async (reach: PrivateReach) =>
        space.filter((c) => c.tenant === reach.tenant && reach.scopes.includes(c.scope)),
      fetch: async () => [],
      range: async () => [],
    },
    store,
    blobs,
    write: async (job) => {
      written.push(job);
      if (options.workerWrites === false) return;
      space.push({
        tenant: job.tenant,
        id: `${job.document}#0`,
        scope: 'conversation:samtale-1',
        document: job.document,
        position: 0,
        page: 118,
        headingPath: ['3 Økonomi'],
        text: 'Driftsresultatet var 42 millioner.',
        score: 1,
      });
      await store.settle(job.tenant, job.document, { status: 'ready' });
    },
    embed:
      options.embed ??
      (async (ctx, texts) => {
        embedded.push({ task: ctx.task, texts });
        return { model: 'small', vectors: texts.map(() => [0.1, 0.2]) };
      }),
    waitMs: 3,
    pollMs: 1,
    sleep: async () => undefined,
  };
  return { store, blobs, deps, space, written, embedded };
};

describe('a conversation file too big for the prompt', () => {
  it('is embedded on the run and searched in its own conversation', async () => {
    const { deps, embedded, blobs } = await setUp();
    const port = await conversationKnowledge(context(), config, deps);
    const { hits } = (await port?.search({ query: 'driftsresultat' })) ?? { hits: [] };

    // Stored by its file name before #1377, it is shown by its cleaned name.
    expect(hits.map((h) => [h.title, h.fields?.page])).toEqual([['arsrapport 2024', 118]]);
    expect(embedded).toEqual([{ task: 'task-1', texts: ['Driftsresultatet var 42 millioner.'] }]);
    expect(
      await blobs.head({ tenant: digdir, path: `${folder('u1')}/${conversationChunksName}` }),
    ).toBeTruthy();
  });

  it('a searched piece keeps its heading path to the card (#1377)', async () => {
    const { deps } = await setUp();
    const port = await conversationKnowledge(context(), config, deps);
    const { hits } = (await port?.search({ query: 'driftsresultat' })) ?? { hits: [] };

    expect(hits.map((h) => h.fields?.headingPath)).toEqual([['3 Økonomi']]);
  });

  it("a source of a searched conversation file says it is the person's own (#1377)", async () => {
    const { deps } = await setUp();
    const port = await conversationKnowledge(context(), config, deps);
    const { hits } = (await port?.search({ query: 'driftsresultat' })) ?? { hits: [] };

    expect(hits.map((h) => h.fields?.own)).toEqual(['conversation']);
  });

  it('a searched file stored by its readable name keeps that name on its hits (#1377)', async () => {
    const { deps, store } = await setUp();
    await store.addConversationFile(digdir, {
      id: '0b6c7a52-4a7e-4c9b-9a51-2f7d3c1e8a10',
      conversation: 'samtale-1',
      folder: folder('u2'),
      name: 'Innspill til KI-strategien',
      mediaType: 'application/pdf',
      size: 10,
    });
    deps.reads = {
      ...deps.reads,
      range: async () => [
        {
          id: 'x#0',
          scope: 'conversation:samtale-1',
          document: '0b6c7a52-4a7e-4c9b-9a51-2f7d3c1e8a10',
          position: 0,
          text: 'Vi støtter strategien.',
          score: 0,
        },
      ],
    };
    const again = await conversationKnowledge(context(), config, deps);
    const [hit] = (await again?.range?.('0b6c7a52-4a7e-4c9b-9a51-2f7d3c1e8a10', 0, 1)) ?? [];
    expect(hit?.title).toBe('Innspill til KI-strategien');
  });

  it('a thread id from A2A or MCP reaches the files of no conversation', async () => {
    for (const entryPoint of ['a2a', 'mcp', 'rest']) {
      const { deps, written, embedded } = await setUp();
      // The caller names Kari's conversation as its thread: it is still not searched.
      expect(await conversationKnowledge(context({ entryPoint }), config, deps)).toBeUndefined();
      expect(written).toEqual([]);
      expect(embedded).toEqual([]);
    }
  });

  it('another conversation of the same organisation finds none of its chunks', async () => {
    const { deps } = await setUp();
    await conversationKnowledge(context(), config, deps);

    expect(await conversationKnowledge(context({ thread: 'samtale-2' }), config, deps)).toBe(
      undefined,
    );
  });

  it.each([
    ['a publish pins a new version', `${digdir}/assistent/default@2`],
    ['the person switches variant', `${digdir}/assistent/kort`],
    ['research mode runs it', `${digdir}/assistent/default.research@3`],
  ])(
    'a thread file is still searched when %s, since files are keyed by tenant and service',
    async (_case, id) => {
      const { deps } = await setUp();
      const port = await conversationKnowledge(
        context({ capability: { id, version: '1' } as never }),
        config,
        deps,
      );

      expect(
        ((await port?.search({ query: 'driftsresultat' }))?.hits ?? []).map((h) => h.title),
      ).toEqual(['arsrapport 2024']);
    },
  );

  it('another service in the same conversation searches none of the files the first one took', async () => {
    const { deps, store, space, embedded } = await setUp();
    await conversationKnowledge(context(), config, deps);
    // The same person goes on in samtale-1 with another service, which takes a file of its own.
    const other = '55555555-5555-4555-8555-555555555555';
    const otherFolder = `run-documents/${digdir}.annen.default/conversations/c-samtale-1/u2`;
    await store.addConversationFile(digdir, {
      id: other,
      conversation: 'samtale-1',
      folder: otherFolder,
      name: 'budsjett.pdf',
      mediaType: 'application/pdf',
      size: 10,
    });
    await store.settle(digdir, other, { status: 'ready' });
    space.push({
      tenant: digdir,
      id: `${other}#0`,
      scope: 'conversation:samtale-1',
      document: other,
      position: 0,
      text: 'Budsjettet er 7 millioner.',
      score: 1,
    });
    deps.reads.fetch = async (reach) =>
      space.filter((c) => c.tenant === reach.tenant && reach.scopes.includes(c.scope));
    deps.reads.range = async (reach, document) =>
      space.filter(
        (c) =>
          c.tenant === reach.tenant && reach.scopes.includes(c.scope) && c.document === document,
      );
    embedded.length = 0;

    const annen = await conversationKnowledge(
      context({ capability: { id: `${digdir}/annen/default`, version: '1' } as never }),
      config,
      deps,
    );
    const titles = async (port: typeof annen) => ({
      search: ((await port?.search({ query: 'millioner' }))?.hits ?? []).map((h) => h.title),
      fetch: ((await port?.fetch([`${file}#0`, `${other}#0`])) ?? []).map((h) => h.title),
      range: ((await port?.range?.(file, 0, 9)) ?? []).map((h) => h.title),
    });

    expect(await titles(annen)).toEqual({
      search: ['budsjett'],
      fetch: ['budsjett'],
      range: [],
    });
    expect(embedded).toEqual([]);
    expect(await titles(await conversationKnowledge(context(), config, deps))).toEqual({
      search: ['arsrapport 2024'],
      fetch: ['arsrapport 2024'],
      range: ['arsrapport 2024'],
    });
  });

  it('a file not yet written is still being read, and a later turn searches it', async () => {
    const { deps, store, written, space } = await setUp({ workerWrites: false });
    const first = await conversationKnowledge(context(), config, deps);

    expect((await first?.search({ query: 'driftsresultat' }))?.hits).toEqual([]);
    expect((await store.conversationFiles(digdir, 'samtale-1'))[0]?.status).toBe('reading');
    // The worker writes it after the first turn answered.
    space.push({
      tenant: digdir,
      id: `${file}#0`,
      scope: 'conversation:samtale-1',
      document: file,
      position: 0,
      text: 'Driftsresultatet var 42 millioner.',
      score: 1,
    });
    await store.settle(digdir, file, { status: 'ready' });
    const later = await conversationKnowledge(context({ task: 'task-3' }), config, deps);

    expect((await later?.search({ query: 'driftsresultat' }))?.hits).toHaveLength(1);
    // Embedded once; the later turn sends no second job for a written file.
    expect(written).toHaveLength(1);
  });

  it('the run waits 30 seconds for a file it sent, then answers without it', async () => {
    const { deps, store } = await setUp({ workerWrites: false });
    delete deps.waitMs;
    let clock = 0;
    deps.now = () => clock;
    deps.sleep = async (ms) => void (clock += ms);

    await conversationKnowledge(context(), config, deps);

    expect(clock).toBe(30_000);
    expect((await store.conversationFiles(digdir, 'samtale-1'))[0]?.status).toBe('reading');
  });

  it('the run waits for a file it sent to be written before it searches', async () => {
    const { deps, store, space } = await setUp({ workerWrites: false });
    let polls = 0;
    // The worker writes the file only while the run is waiting for it.
    deps.sleep = async () => {
      polls += 1;
      if (polls !== 2) return;
      space.push({
        tenant: digdir,
        id: `${file}#0`,
        scope: 'conversation:samtale-1',
        document: file,
        position: 0,
        text: 'Driftsresultatet var 42 millioner.',
        score: 1,
      });
      await store.settle(digdir, file, { status: 'ready' });
    };
    let clock = 0;
    deps.now = () => clock++;
    deps.waitMs = 100;
    const port = await conversationKnowledge(context(), config, deps);

    expect((await port?.search({ query: 'driftsresultat' }))?.hits).toHaveLength(1);
    expect(polls).toBe(2);
  });

  it('embedding a conversation file is refused in lockdown', async () => {
    const { deps, blobs, written } = await setUp({
      embed: async () => {
        throw new KernelError('forbidden', 'models are closed to this login in lockdown');
      },
    });

    await expect(conversationKnowledge(context(), config, deps)).rejects.toThrow(/lockdown/);
    expect(
      await blobs.head({ tenant: digdir, path: `${folder('u1')}/${conversationChunksName}` }),
    ).toBeFalsy();
    expect(written).toEqual([]);
  });

  it('is searched beside the service datasets, also with none', async () => {
    const { deps } = await setUp();
    const ports = await openRetrievalPorts(context(), config, {}, undefined, deps);

    expect(Object.keys(ports.sources)).toEqual(['@conversation']);
    expect((await ports.knowledge.search({ query: 'driftsresultat' })).hits).toHaveLength(1);
  });

  it('embedding on the run is refused in lockdown for a login without model access, before any embedder opens', async () => {
    const opened: unknown[] = [];
    const embed = embedOnRun(
      (ref) => {
        opened.push(ref);
        return { embed: async (texts) => ({ vectors: texts.map(() => [1]) }) };
      },
      () => 'small',
      () => false,
    );

    await expect(embed(context(), ['Driftsresultatet'])).rejects.toThrow(/lockdown/);
    expect(opened).toEqual([]);
  });

  it("embedding a conversation file is metered on the run and the person's quota", async () => {
    const charged: unknown[] = [];
    const opened: { principal: unknown; task: string }[] = [];
    const embed = embedOnRun(
      (_ref, ctx) => {
        opened.push({ principal: ctx.principal, task: ctx.task });
        return {
          embed: async (texts) => {
            await ctx.meter({ inputTokens: texts.length * 10 }, { kind: 'embedder', id: 'small' });
            return { vectors: texts.map(() => [1]) };
          },
        };
      },
      () => 'small',
    );
    const ctx = context({
      budget: {
        remaining: () => undefined,
        charge: async (usage: unknown, model: unknown) => void charged.push({ usage, model }),
      },
    } as Partial<InvocationContext>);

    await embed(ctx, ['a', 'b']);

    expect(opened).toEqual([{ principal: kari, task: 'task-1' }]);
    expect(charged).toEqual([
      { usage: { inputTokens: 20 }, model: { kind: 'embedder', id: 'small' } },
    ]);
  });
});
