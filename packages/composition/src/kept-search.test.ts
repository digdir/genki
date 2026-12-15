import type { Principal } from '@genai/contracts';
import { guestKeptLogin, MemoryKeptDocuments } from '@genai/jobs';
import type { InvocationContext } from '@genai/kernel';
import type { KnowledgePort } from '@genai/port-knowledge';
import type { PrivateHit, PrivateReach } from '@genai/providers-pgvector';
import { describe, expect, it } from 'vitest';
import { keptKnowledge, keptSource, keptTitle, type KeptSearchDeps } from './kept-search.js';
import { conversationSource } from './conversation-files.js';
import {
  datasetPorts,
  narrowedKnowledge,
  openRetrievalPorts,
  runSourcesOf,
  searchesAnything,
} from './retrieval-ports.js';

const digdir = '991825827';
const nav = '889640782';
const issuer = 'https://test.ansattporten.no';
const now = new Date('2026-12-02T10:00:00Z');

const person = (subject: string, tenant = digdir, extra: Partial<Principal> = {}): Principal =>
  ({ kind: 'employee', issuer, subject, tenant, ...extra }) as Principal;

const kari = person('kari');
const ingrid = person('ingrid');

interface Chunk {
  tenant: string;
  scope: string;
  document: string;
  position: number;
  page?: number;
  headingPath?: string[];
  text: string;
}

/** The private space's read functions: only the reach's tenant and scopes, as the database checks. */
const privateSpace = (chunks: Chunk[]) => {
  const reads: string[] = [];
  const within = (reach: PrivateReach) =>
    chunks.filter((c) => c.tenant === reach.tenant && reach.scopes.includes(c.scope));
  const hit = (c: Chunk): PrivateHit => ({
    id: `${c.document}#${c.position}`,
    scope: c.scope,
    document: c.document,
    position: c.position,
    ...(c.page === undefined ? {} : { page: c.page }),
    ...(c.headingPath ? { headingPath: c.headingPath } : {}),
    text: c.text,
    score: 1,
  });
  return {
    reads,
    space: {
      // As kn_private_search: at most `limit` hits, 10 when none is asked for, never over 50.
      search: async (reach: PrivateReach, request: { query: string; limit?: number }) => {
        reads.push(`search:${reach.tenant}:${reach.scopes.join(',')}`);
        const words = request.query.toLowerCase().split(/\s+/);
        return within(reach)
          .filter((c) => words.some((w) => c.text.toLowerCase().includes(w)))
          .slice(0, Math.min(Math.max(request.limit ?? 10, 1), 50))
          .map(hit);
      },
      fetch: async (reach: PrivateReach, ids: string[]) =>
        within(reach)
          .filter((c) => ids.includes(`${c.document}#${c.position}`))
          .map(hit),
      range: async (reach: PrivateReach, document: string, from: number, to: number) =>
        within(reach)
          .filter((c) => c.document === document && c.position >= from && c.position <= to)
          .map(hit),
    },
  };
};

const setUp = async () => {
  const store = new MemoryKeptDocuments(() => now);
  const kariUser = (await store.userOf({ tenant: digdir, issuer, subject: 'kari' }, true)) ?? '';
  const ingridUser =
    (await store.userOf({ tenant: digdir, issuer, subject: 'ingrid' }, true)) ?? '';
  const kariInNav = (await store.userOf({ tenant: nav, issuer, subject: 'kari' }, true)) ?? '';
  const guestUser =
    (await store.userOf(guestKeptLogin(digdir, 'assistent-web', issuer, 'guest-key'), true)) ?? '';
  const kariDoc = await store.add(digdir, {
    id: '11111111-1111-4111-8111-111111111111',
    user: kariUser,
    name: 'Kari sin sykemelding.pdf',
    mediaType: 'application/pdf',
    size: 10,
  });
  await store.settle(digdir, kariDoc.id, { status: 'ready' });
  const { space, reads } = privateSpace([
    {
      tenant: digdir,
      scope: `user:${kariUser}`,
      document: kariDoc.id,
      position: 0,
      page: 3,
      headingPath: ['2 Sommer', '2.1 Juli'],
      text: 'Ferieplanen for juli',
    },
    {
      tenant: digdir,
      scope: `user:${ingridUser}`,
      document: '22222222-2222-4222-8222-222222222222',
      position: 0,
      page: 1,
      text: 'Ingrid sin ferieplan',
    },
    {
      tenant: nav,
      scope: `user:${kariInNav}`,
      document: '33333333-3333-4333-8333-333333333333',
      position: 0,
      text: 'Ferieplan i Nav',
    },
    {
      tenant: digdir,
      scope: `user:${guestUser}`,
      document: '44444444-4444-4444-8444-444444444444',
      position: 0,
      text: 'Gjestens søknadsutkast',
    },
  ]);
  const marked: string[] = [];
  const deps: KeptSearchDeps = {
    reads: space,
    store: {
      userOf: (login, create) => store.userOf(login, create),
      touch: (...args) => store.touch(...args),
      deleting: (tenant) => store.deleting(tenant),
      list: (tenant, user) => store.list(tenant, user),
      listProject: (tenant, user, project) => store.listProject(tenant, user, project),
      markTurn: async (tenant, task, thread) => {
        marked.push(task);
        await store.markTurn(tenant, task, thread);
      },
    },
    now: () => now,
  };
  return { store, deps, reads, marked, kariDoc };
};

const context = (
  principal: Principal,
  extra: Partial<InvocationContext> = {},
  datasets: Record<string, KnowledgePort> = {},
): InvocationContext =>
  ({
    tenant: principal.tenant ?? digdir,
    principal,
    task: 'task-1',
    entryPoint: 'openai',
    capability: { id: `${digdir}/assistent/default`, version: '1' },
    signal: new AbortController().signal,
    use: async (_port: string, ref: { id: string }) => datasets[ref.id],
    ...extra,
  }) as unknown as InvocationContext;

const kept = { uploads: { kept: true } };

const searchFor = async (
  ctx: InvocationContext,
  deps: KeptSearchDeps,
  config: unknown = kept,
  query = 'ferieplan',
) => {
  const port = await keptKnowledge(ctx, config, deps);
  return port ? (await port.search({ query })).hits : [];
};

const dataset = (id: string, text: string): KnowledgePort => ({
  info: () => ({ id, residency: 'norway', filters: {}, profiles: ['content'] }),
  search: async () => ({
    hits: [{ id: `${id}-1`, score: 1, text, title: 'Kudos', fields: {} }],
    found: 1,
  }),
  searchMany: async (requests) =>
    requests.map(() => ({ hits: [{ id: `${id}-1`, score: 1, text, title: 'Kudos', fields: {} }] })),
  fetch: async () => [],
  range: async () => [],
  facets: async () => ({}),
});

describe('searching kept documents in a run', () => {
  it('a service without kept documents switched on never reads them', async () => {
    const { deps, reads } = await setUp();

    expect(await searchFor(context(kari), deps, {})).toEqual([]);
    expect(await searchFor(context(kari), deps, { uploads: { kept: false } })).toEqual([]);
    expect(reads).toEqual([]);
    expect(searchesAnything({})).toBe(false);
  });

  it("searches a person's own documents only with uploads.kept on", async () => {
    const { deps, reads } = await setUp();
    const projectsOnly = { uploads: { kept: false, projectDocuments: true } };

    expect(await keptKnowledge(context(kari), projectsOnly, deps)).toBeUndefined();
    expect(reads).toEqual([]);
    expect(searchesAnything(projectsOnly)).toBe(true);
  });

  it('a service with kept documents and no dataset searches them', async () => {
    const { deps } = await setUp();
    const config = { model: { tenant: digdir }, ...kept };

    expect(searchesAnything(config)).toBe(true);
    const ports = await openRetrievalPorts(context(kari), config, {}, deps);
    const { hits } = await ports.knowledge.search({ query: 'ferieplan' });

    expect(hits.map((h) => h.text)).toEqual(['Ferieplanen for juli']);
    expect(Object.keys(ports.sources)).toEqual([keptSource]);
  });

  it("searches kept documents beside the service's datasets", async () => {
    const { deps } = await setUp();
    const ctx = context(kari, {}, { kudos: dataset('kudos', 'Tildelingsbrev 2026') });
    const config = { model: { tenant: digdir }, knowledge: { datasets: [{ dataset: 'kudos' }] } };

    const ports = await openRetrievalPorts(ctx, { ...config, ...kept }, {}, deps);
    const { hits } = await ports.knowledge.search({ query: 'ferieplan' });

    expect(hits.map((h) => h.fields?.dataset).sort()).toEqual(['@kept', 'kudos']);
    // The same service with kept documents off searches its datasets only.
    const without = await openRetrievalPorts(ctx, config, {}, deps);
    expect(Object.keys(without.sources)).toEqual(['kudos']);
  });

  it('a person with no kept document is searched for nothing, and nothing fails', async () => {
    const { deps } = await setUp();
    const ports = await openRetrievalPorts(context(person('ola')), kept, {}, deps);

    expect((await ports.knowledge.search({ query: 'ferieplan' })).hits).toEqual([]);
  });

  it('another user in the same organisation never gets my documents in a run', async () => {
    const { deps } = await setUp();

    expect((await searchFor(context(ingrid), deps)).map((h) => h.text)).toEqual([
      'Ingrid sin ferieplan',
    ]);
  });

  it('a guest’s own chat turn searches its kept documents, and no one else’s turn does', async () => {
    const { deps } = await setUp();
    const guestOf = (client: string, tenant = digdir): Principal => ({
      kind: 'guest',
      issuer,
      subject: 'guest-key',
      tenant,
      confinedTo: { tenant, service: 'assistent', client },
    });

    expect(
      (await searchFor(context(guestOf('assistent-web')), deps, kept, 'søknadsutkast')).map(
        (h) => h.text,
      ),
    ).toEqual(['Gjestens søknadsutkast']);
    for (const other of [
      guestOf('assistent-b'),
      guestOf('assistent-web', nav),
      person('guest-key'),
      { ...guestOf('assistent-web'), confinedTo: { tenant: nav, service: 'assistent' } },
    ] as Principal[])
      expect(await searchFor(context(other), deps, kept, 'søknadsutkast')).toEqual([]);
  });

  it('a batch, eval, playground or test run never reads kept documents', async () => {
    const { deps, reads } = await setUp();
    const runs: Partial<InvocationContext>[] = [
      { entryPoint: undefined },
      { entryPoint: 'kernel' },
      { capability: { id: 'platform/draft/991825827/assistent', version: '1' } },
      { capability: { id: 'platform/eval/991825827/assistent', version: '1' } },
    ] as Partial<InvocationContext>[];

    for (const run of runs) expect(await searchFor(context(kari, run), deps)).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('gives an operator acting in an organisation, an API key or a Maskinporten client no kept documents', async () => {
    const { deps, reads } = await setUp();
    const callers = [
      { kind: 'operator', issuer, subject: 'ola', tenant: digdir },
      person('kari', digdir, { actor: { kind: 'operator', issuer, subject: 'ola' } as Principal }),
      { kind: 'api-key', issuer: 'genki', subject: 'key-1', tenant: digdir },
      { kind: 'agency-system', issuer: 'maskinporten', subject: 'client', tenant: digdir },
    ] as Principal[];

    for (const caller of callers)
      expect(await searchFor(context(caller, { tenant: digdir }), deps)).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('a person signed in through the hosted assistant or a registered client searches their own kept documents', async () => {
    const { deps } = await setUp();
    // A login through a registered client, such as the hosted assistant, is confined to its service.
    const hosted = person('kari', digdir, {
      client: 'ka-web',
      confinedTo: { tenant: digdir, service: 'assistent', client: 'ka-web' },
    });

    expect((await searchFor(context(hosted), deps)).map((h) => h.text)).toEqual([
      'Ferieplanen for juli',
    ]);
  });

  it("a shared service searches the caller's organisation's kept documents, not the owner's", async () => {
    const { deps } = await setUp();
    // A service Digdir owns and shares with Nav: Kari, signed in for Nav, reads her Nav documents.
    const ctx = context(person('kari', nav), {
      capability: { id: `${digdir}/assistent/default`, version: '1' },
    } as Partial<InvocationContext>);
    const ports = await openRetrievalPorts(ctx, { model: { tenant: digdir }, ...kept }, {}, deps);

    expect((await ports.knowledge.search({ query: 'ferieplan' })).hits.map((h) => h.text)).toEqual([
      'Ferieplan i Nav',
    ]);
  });

  it('a document marked for deletion is never found by the next search', async () => {
    const { deps, store, kariDoc } = await setUp();
    const kariUser = (await store.userOf({ tenant: digdir, issuer, subject: 'kari' }, false)) ?? '';
    expect(await store.markDeleting(digdir, kariUser, kariDoc.id)).toBe(true);
    const port = await keptKnowledge(context(kari), kept, deps);

    // Its chunks are still in the private space until the delete job has run.
    expect((await port?.search({ query: 'ferieplan' }))?.hits).toEqual([]);
    expect(await port?.fetch([`${kariDoc.id}#0`])).toEqual([]);
    expect(await port?.range(kariDoc.id, 0, 10)).toEqual([]);
  });

  it('a document marked for deletion leaves room for the other hits within the limit', async () => {
    const { deps, store, kariDoc } = await setUp();
    const kariUser = (await store.userOf({ tenant: digdir, issuer, subject: 'kari' }, false)) ?? '';
    const other = '44444444-4444-4444-8444-444444444444';
    const { space } = privateSpace([
      ...[0, 1, 2].map((position) => ({
        tenant: digdir,
        scope: `user:${kariUser}`,
        document: kariDoc.id,
        position,
        text: `Ferieplanen for juli, del ${position}`,
      })),
      {
        tenant: digdir,
        scope: `user:${kariUser}`,
        document: other,
        position: 0,
        text: 'Ferieplan',
      },
    ]);
    expect(await store.markDeleting(digdir, kariUser, kariDoc.id)).toBe(true);
    const port = await keptKnowledge(context(kari), kept, { ...deps, reads: space });

    const found = await port?.search({ query: 'ferieplan', limit: 2 });
    expect(found?.hits.map((h) => h.id)).toEqual([`${other}#0`]);
  });

  it('cites a kept document by its id and page, and a hit carries no file name', async () => {
    const { deps, kariDoc } = await setUp();
    const [hit] = await searchFor(context(kari), deps);

    expect(hit).toMatchObject({
      id: `${kariDoc.id}#0`,
      document: kariDoc.id,
      title: keptTitle,
      fields: { kept: true, keptDocument: kariDoc.id, page: 3 },
    });
    expect(JSON.stringify(hit)).not.toContain('sykemelding');
  });

  it('a kept piece keeps its heading path to the card (#1377)', async () => {
    const { deps } = await setUp();
    const [hit] = await searchFor(context(kari), deps);

    expect(hit?.fields.headingPath).toEqual(['2 Sommer', '2.1 Juli']);
  });

  it("a source of a conversation file or a kept document says it is the person's own: a kept one (#1377)", async () => {
    const { deps } = await setUp();
    const [hit] = await searchFor(context(kari), deps);

    expect(hit?.fields.own).toBe('kept');
  });

  it('a kept document is still cited as «Eget dokument» by the API (#1377)', async () => {
    const { deps, kariDoc } = await setUp();
    const port = await keptKnowledge(context(kari), kept, deps);

    const hits = [
      ...((await port?.search({ query: 'ferieplan' }))?.hits ?? []),
      ...((await port?.fetch([`${kariDoc.id}#0`])) ?? []),
      ...((await port?.range?.(kariDoc.id, 0, 9)) ?? []),
    ];

    expect(hits.length).toBe(3);
    for (const hit of hits) expect(hit.title).toBe(keptTitle);
    expect(JSON.stringify(hits)).not.toContain('sykemelding');
  });

  it('reading a kept document into a turn restarts its idle clock, and marks the turn once', async () => {
    const { deps, store, marked, kariDoc } = await setUp();
    const before = (await store.find(digdir, kariDoc.id))?.lastUsed;
    const later = new Date(now.getTime() + 86_400_000);
    const port = await keptKnowledge(context(kari), kept, { ...deps, now: () => later });

    await port?.search({ query: 'ferieplan' });
    await port?.fetch([`${kariDoc.id}#0`]);

    expect(before).toBe(now.toISOString());
    expect((await store.find(digdir, kariDoc.id))?.lastUsed).toBe(later.toISOString());
    expect(marked).toEqual(['task-1']);
    expect(await store.keptTurns(digdir, [{ id: 'task-1' }, { id: 'task-2' }])).toEqual(
      new Set(['task-1']),
    );
  });

  it('marks the turn on a later read when the first mark failed', async () => {
    const { deps, store, kariDoc } = await setUp();
    let tries = 0;
    const port = await keptKnowledge(context(kari), kept, {
      ...deps,
      store: {
        ...deps.store,
        markTurn: async (tenant, task) => {
          tries += 1;
          if (tries === 1) throw new Error('database down');
          await store.markTurn(tenant, task);
        },
      },
    });

    await expect(port?.search({ query: 'ferieplan' })).rejects.toThrow('database down');
    await port?.fetch([`${kariDoc.id}#0`]);

    expect(await store.keptTurns(digdir, [{ id: 'task-1' }])).toEqual(new Set(['task-1']));
  });

  it('marks a kept turn with its conversation, so its later turns are hidden too', async () => {
    const { deps, store } = await setUp();

    await searchFor(context(kari, { thread: 'conv-1' }), deps);

    // A later turn in the same conversation reads no kept chunk, but its history holds the answer.
    expect(
      await store.keptTurns(digdir, [
        { id: 'task-2', thread: 'conv-1' },
        { id: 'task-3', thread: 'conv-2' },
        { id: 'task-4' },
      ]),
    ).toEqual(new Set(['task-2']));
  });

  it('a search that finds no kept chunk neither touches the clock nor marks the turn', async () => {
    const { deps, marked } = await setUp();

    expect(await searchFor(context(kari), deps, kept, 'budsjett')).toEqual([]);
    expect(marked).toEqual([]);
  });

  it('a search with a filter or a title profile gets nothing from kept documents', async () => {
    const { deps } = await setUp();
    const port = await keptKnowledge(context(kari), kept, deps);

    expect((await port?.search({ query: 'ferieplan', filters: { year: '2026' } }))?.hits).toEqual(
      [],
    );
    expect((await port?.search({ query: 'ferieplan', profile: 'title' }))?.hits).toEqual([]);
  });
});

describe("searching a project's documents in a run (#1188)", () => {
  const project = 'pRoSjEkT1';
  const projectChunk = (tenant = digdir): Chunk => ({
    tenant,
    scope: `project:${project}`,
    document: '44444444-4444-4444-8444-444444444444',
    position: 2,
    page: 4,
    text: 'Mandatet for utredningen sier at fristen er 1. mars',
  });

  const withProject = async () => {
    const set = await setUp();
    const { space, reads } = privateSpace([projectChunk()]);
    return { ...set, deps: { ...set.deps, reads: space }, reads };
  };

  it("a thread in a project cites the project's documents", async () => {
    const { deps, reads } = await withProject();
    const ctx = context(kari, { thread: 'thread-1', project });

    const hits = await searchFor(ctx, deps, kept, 'mandatet fristen');

    expect(hits).toEqual([
      {
        id: '44444444-4444-4444-8444-444444444444#2',
        score: 1,
        text: 'Mandatet for utredningen sier at fristen er 1. mars',
        title: keptTitle,
        document: '44444444-4444-4444-8444-444444444444',
        position: 2,
        fields: {
          kept: true,
          keptDocument: '44444444-4444-4444-8444-444444444444',
          own: 'kept',
          keptScope: 'project',
          page: 4,
        },
      },
    ]);
    expect(reads.at(-1)).toMatch(new RegExp(`,project:${project}$`));
  });

  it('a thread outside the project never finds its documents', async () => {
    const { deps, reads } = await withProject();

    const hits = await searchFor(context(kari, { thread: 'thread-2' }), deps, kept, 'mandatet');

    expect(hits).toEqual([]);
    expect(reads.at(-1)).not.toContain('project:');
  });

  it("an API key's run in a project thread searches no project documents", async () => {
    const { deps, reads } = await withProject();
    const key = person('key-1', digdir, {
      kind: 'agency-system',
      issuer: 'genai-legacy-key',
      confinedTo: { tenant: digdir, service: 'assistent' },
    });

    const hits = await searchFor(context(key, { project }), deps, kept, 'mandatet');

    expect(hits).toEqual([]);
    expect(reads).toEqual([]);
  });

  it('a turn that reads a project document is hidden from operators and traces', async () => {
    const { deps, marked, store } = await withProject();
    const ctx = context(kari, { task: 'task-9', thread: 'thread-1', project });

    await searchFor(ctx, deps, kept, 'mandatet');

    expect(marked).toEqual(['task-9']);
    expect(await store.keptTurns(digdir, [{ id: 'task-7', thread: 'thread-1' }])).toEqual(
      new Set(['task-7']),
    );
  });

  it("searches a project's documents only in its threads, only with project documents on", async () => {
    const { deps, reads } = await withProject();
    const inProject = context(kari, { thread: 'thread-1', project });
    const projectsOnly = { uploads: { kept: false, projectDocuments: true } };

    expect(await searchFor(inProject, deps, projectsOnly, 'mandatet')).toHaveLength(1);
    expect(reads.at(-1)).toBe(`search:${digdir}:project:${project}`);
    // Outside a project the same service searches nothing of the person's.
    expect(await keptKnowledge(context(kari, { thread: 'thread-2' }), projectsOnly, deps)).toBe(
      undefined,
    );
    // Project documents off: a project thread searches only the person's own.
    await searchFor(inProject, deps, { uploads: { kept: true, projectDocuments: false } });
    expect(reads.at(-1)).not.toContain('project:');
  });

  it('a service without uploads.kept neither shows nor searches project documents', async () => {
    const { deps, reads } = await withProject();
    const ctx = context(kari, { thread: 'thread-1', project });

    expect(await keptKnowledge(ctx, { uploads: { kept: false } }, deps)).toBeUndefined();
    expect(await keptKnowledge(ctx, {}, deps)).toBeUndefined();
    expect(reads).toEqual([]);
  });
});

describe('which scope a kept hit is from', () => {
  it("marks a project document's hit as kept in the project, and a person's own as theirs", async () => {
    const store = new MemoryKeptDocuments(() => now);
    const user = (await store.userOf({ tenant: digdir, issuer, subject: 'kari' }, true)) ?? '';
    const { space } = privateSpace([
      {
        tenant: digdir,
        scope: `user:${user}`,
        document: 'own-doc',
        position: 0,
        text: 'Ferieplan',
      },
      {
        tenant: digdir,
        scope: 'project:p1',
        document: 'project-doc',
        position: 0,
        text: 'Ferieplan',
      },
    ]);
    const deps: KeptSearchDeps = {
      reads: space,
      store: {
        userOf: (login, create) => store.userOf(login, create),
        touch: (...args) => store.touch(...args),
        list: (tenant, user) => store.list(tenant, user),
        listProject: (tenant, user, project) => store.listProject(tenant, user, project),
        deleting: (tenant) => store.deleting(tenant),
        markTurn: async () => undefined,
      },
      now: () => now,
    };

    const hits = await searchFor(context(kari, { project: 'p1' }), deps);

    expect(hits.map((h) => [h.document, h.fields.keptScope]).sort()).toEqual([
      ['own-doc', 'user'],
      ['project-doc', 'project'],
    ]);
  });
});

describe("the run's source list and choosing sources (#1528)", () => {
  const project = 'pRoSjEkT1';
  const inProject = { thread: 'thread-1', project };
  const both = { uploads: { kept: true, projectDocuments: true } };
  const withDataset = { ...both, knowledge: { datasets: [{ dataset: 'kudos' }] } };

  /** Kari's own file, a file in her project, and files she may not read. */
  const withFiles = async () => {
    const set = await setUp();
    const { store } = set;
    const kariUser = (await store.userOf({ tenant: digdir, issuer, subject: 'kari' }, false)) ?? '';
    const ingridUser =
      (await store.userOf({ tenant: digdir, issuer, subject: 'ingrid' }, false)) ?? '';
    const kariInNav = (await store.userOf({ tenant: nav, issuer, subject: 'kari' }, false)) ?? '';
    const add = async (
      tenant: string,
      id: string,
      user: string,
      name: string,
      extra: { project?: string; status?: 'ready' | 'reading' } = {},
    ) => {
      await store.add(tenant, {
        id,
        user,
        name,
        mediaType: 'application/pdf',
        size: 10,
        ...(extra.project ? { project: extra.project } : {}),
      });
      if (extra.status !== 'reading') await store.settle(tenant, id, { status: 'ready' });
    };
    await add(digdir, '44444444-4444-4444-8444-444444444444', kariUser, '28045427.pdf', {
      project,
    });
    await add(digdir, '55555555-5555-4555-8555-555555555555', kariUser, 'annet-prosjekt.pdf', {
      project: 'other',
    });
    await add(digdir, '66666666-6666-4666-8666-666666666666', ingridUser, 'ingrid.pdf');
    await add(nav, '77777777-7777-4777-8777-777777777777', kariInNav, 'nav-fil.pdf');
    await add(digdir, '88888888-8888-4888-8888-888888888888', kariUser, 'leses-ennå.pdf', {
      status: 'reading',
    });
    const { space, reads } = privateSpace([
      {
        tenant: digdir,
        scope: `user:${kariUser}`,
        document: set.kariDoc.id,
        position: 0,
        text: 'Ferieplanen for juli',
      },
      {
        tenant: digdir,
        scope: `project:${project}`,
        document: '44444444-4444-4444-8444-444444444444',
        position: 0,
        text: 'Faktura og ferieplan for prosjektet',
      },
    ]);
    return { ...set, deps: { ...set.deps, reads: space }, reads, kariUser };
  };

  const opened = async (deps: KeptSearchDeps, config: unknown = withDataset, extra = {}) =>
    openRetrievalPorts(
      context(kari, { ...inProject, ...extra }, { kudos: dataset('kudos', 'Kudos-ferieplan') }),
      config as never,
      {},
      deps,
    );

  it("the run's source list names the project's documents and the person's own, each under its own id", async () => {
    const { deps, kariDoc } = await withFiles();

    const sources = await runSourcesOf(await opened(deps));

    expect(sources).toEqual([
      { id: 'kudos', kind: 'dataset' },
      {
        id: 'own',
        kind: 'own',
        files: [{ document: `@kept::${kariDoc.id}`, name: 'Kari sin sykemelding.pdf' }],
      },
      {
        id: 'project',
        kind: 'project',
        files: [{ document: '@kept::44444444-4444-4444-8444-444444444444', name: '28045427.pdf' }],
      },
    ]);
  });

  it("the service card names only documents the run may read (another user's, another project's and another tenant's never)", async () => {
    const { deps } = await withFiles();

    const names = JSON.stringify(await runSourcesOf(await opened(deps)));

    expect(names).not.toContain('annet-prosjekt');
    expect(names).not.toContain('ingrid.pdf');
    expect(names).not.toContain('nav-fil');
    // Not read yet, so nothing in it can be found.
    expect(names).not.toContain('leses-ennå');
    // Outside the project's thread the project's files are not listed.
    const outside = await runSourcesOf(await opened(deps, withDataset, { project: undefined }));
    expect(outside.map((s) => s.id)).toEqual(['kudos', 'own']);
  });

  it('the service card leaves out a document being deleted', async () => {
    const { deps, store, kariUser } = await withFiles();
    await store.markProjectDeleting(digdir, kariUser, project);

    const sources = await runSourcesOf(await opened(deps));

    expect(sources.find((s) => s.id === 'project')?.files).toEqual([]);
  });

  it('a turn whose service card names a kept file is hidden from operators even when it read none', async () => {
    const { deps, marked } = await withFiles();

    await runSourcesOf(await opened(deps, withDataset, { task: 'task-5' }));

    expect(marked).toEqual(['task-5']);
  });

  it('a turn whose list names no kept file is not marked', async () => {
    const { deps, marked } = await setUp();

    await runSourcesOf(await opened(deps, { uploads: { projectDocuments: true } }));

    expect(marked).toEqual([]);
  });

  it('search with sources searches only those sources, and conversation files always', async () => {
    const { deps } = await withFiles();
    const ports = await opened(deps);
    const searched: string[] = [];
    const watched = (id: string, port: (typeof ports.sources)[string]) => ({
      ...dataset(id, `${id} ferieplan`),
      info: () => port.info(),
      searchMany: async (requests: { query: string }[]) => {
        searched.push(id);
        return requests.map(() => ({ hits: [] }));
      },
      search: async () => {
        searched.push(id);
        return { hits: [] };
      },
    });
    ports.sources[conversationSource] = watched(conversationSource, dataset('c', 'c'));
    ports.sources.kudos = watched('kudos', dataset('kudos', 'k'));

    const knowledge = narrowedKnowledge(ports, ['project']);
    const found = await knowledge?.search({ query: 'ferieplan' });

    expect(searched).toEqual([conversationSource]);
    expect(found?.hits.map((h) => h.id)).toEqual(['@kept::44444444-4444-4444-8444-444444444444#0']);
  });

  it("searching the project source reads none of the person's own documents", async () => {
    const { deps, reads } = await withFiles();
    const ports = await opened(deps);

    const found = await narrowedKnowledge(ports, ['project'])?.search({ query: 'ferieplan' });

    expect(reads.at(-1)).toBe(`search:${digdir}:project:${project}`);
    expect(JSON.stringify(found)).not.toContain('Ferieplanen for juli');
  });

  it('a narrowed search keeps the ids a full search gives, so a later read finds its hits', async () => {
    const { deps } = await withFiles();
    const ports = await opened(deps);

    const narrowed = await narrowedKnowledge(ports, ['own', 'project'])?.search({
      query: 'ferieplan',
    });
    const full = await ports.knowledge.search({ query: 'ferieplan' });

    const keptIds = (hits: { id: string }[] = []) =>
      hits.map((h) => h.id).filter((id) => id.startsWith('@kept::'));
    expect(keptIds(narrowed?.hits).sort()).toEqual(keptIds(full.hits).sort());
  });

  it("the card's facts leave the person's own files out, so the card has no @kept line", async () => {
    const { deps } = await withFiles();
    const ports = await opened(deps);

    expect(Object.keys(ports.sources)).toContain(keptSource);
    expect(Object.keys(datasetPorts(ports.sources))).toEqual(['kudos']);
  });

  it('a dataset named like a kept source keeps that id, and the kept files of that kind are not listed', async () => {
    const { deps, reads } = await withFiles();
    const searched: string[] = [];
    const ports = await openRetrievalPorts(
      context(kari, inProject, {
        project: {
          ...dataset('project', 'Prosjektdatasett ferieplan'),
          search: async () => {
            searched.push('project');
            return { hits: [] };
          },
          searchMany: async (requests: unknown[]) => {
            searched.push('project');
            return requests.map(() => ({ hits: [] }));
          },
        },
      }),
      { ...both, knowledge: { datasets: [{ dataset: 'project' }] } } as never,
      {},
      deps,
    );

    const sources = await runSourcesOf(ports);
    const before = reads.length;
    await narrowedKnowledge(ports, ['project'])?.search({ query: 'ferieplan' });

    expect(sources.map((s) => [s.id, s.kind])).toEqual([
      ['project', 'dataset'],
      ['own', 'own'],
    ]);
    expect(searched).toEqual(['project']);
    expect(reads.slice(before)).toEqual([]);
  });

  it('a source list asked for after the run stopped is refused', async () => {
    const { deps } = await withFiles();
    const stopped = new AbortController();
    stopped.abort();

    await expect(runSourcesOf(await opened(deps), stopped.signal)).rejects.toThrow();
  });

  it('gives no narrowed search for an id that is not a source of the run', async () => {
    const { deps } = await withFiles();

    expect(narrowedKnowledge(await opened(deps), ['kudos', 'eu'])).toBeUndefined();
  });
});
