import { keepsOwnDocuments, projectDocumentsOn, searchesKeptDocuments } from '@genai/definitions';
import {
  keptLoginOf,
  type KeptDocument,
  type KeptDocumentStore,
  type KeptLogin,
} from '@genai/jobs';
import type { InvocationContext } from '@genai/kernel';
import type { Hit, KnowledgePort, SearchRequest } from '@genai/port-knowledge';
import { privateSearchLimit, type PrivateHit, type PrivateReach } from '@genai/providers-pgvector';

/** The source name a person's kept documents have beside the service's datasets in a search. */
export const keptSource = '@kept';

/** What a run that read kept chunks shows in its steps, never the file's name (ADR 0077). */
export const keptTitle = 'Eget dokument';

export interface KeptSearchDeps {
  reads: {
    search(
      reach: PrivateReach,
      request: { query: string; vector?: number[]; model?: string; limit?: number },
    ): Promise<PrivateHit[]>;
    fetch(reach: PrivateReach, ids: string[]): Promise<PrivateHit[]>;
    range(reach: PrivateReach, document: string, from: number, to: number): Promise<PrivateHit[]>;
  };
  /**
   * `markTurn` hides the run, and its conversation, from others once it read a kept chunk.
   * `deleting` names the documents whose chunks stay until the delete job has run: no read gets them.
   */
  store: Pick<
    KeptDocumentStore,
    'userOf' | 'touch' | 'markTurn' | 'deleting' | 'list' | 'listProject'
  >;
  /** The question's vector with the model kept documents are embedded with, through the gate. */
  embed?(
    ctx: InvocationContext,
    text: string,
  ): Promise<{ model: string; vector: number[] } | undefined>;
  now?: () => Date;
}

/** True when the service searches kept documents: a person's own, or their project's (#1374). */
export const searchesKept = (config: unknown) => searchesKeptDocuments(config);

/**
 * The login whose kept documents this run may search: only a person's own chat turn, through `/v1`
 * or the hosted assistant, on a published service. Never a playground, builder, trial, test, eval or
 * batch run (they run as a draft, an eval, or a child of another run), an API key or a Maskinporten
 * client, or an operator acting in the organisation. The organisation is the caller's, also in a
 * service another organisation shares (ADR 0077, #1169 Q3 and Q12).
 */
export const keptLoginOfRun = (ctx: InvocationContext): KeptLogin | undefined => {
  if (ctx.entryPoint !== 'openai') return undefined;
  if (ctx.capability.id.startsWith('platform/')) return undefined;
  const login = keptLoginOf(ctx.principal);
  if (!login || login.tenant !== ctx.tenant) return undefined;
  return login;
};

/**
 * Kept documents are searched by their text only: a filter on a dataset's field, or a profile for
 * titles or metadata, has no meaning here, so such a search gets nothing from them.
 */
const contentOnly = (request: SearchRequest) =>
  Object.keys(request.filters ?? {}).length === 0 &&
  (request.profile === undefined || request.profile === 'content');

const hitOf = (hit: PrivateHit): Hit => ({
  id: hit.id,
  score: hit.score,
  text: hit.text,
  title: keptTitle,
  document: hit.document,
  position: hit.position,
  fields: {
    kept: true,
    keptDocument: hit.document,
    // The person's own document, still cited as «Eget dokument» and never by its name (#1377 Q8).
    own: 'kept',
    ...(hit.page === undefined ? {} : { page: hit.page }),
    ...(hit.headingPath ? { headingPath: hit.headingPath } : {}),
  },
});

/**
 * The scopes this run may read: the person's own documents where the service keeps them
 * (`uploads.kept`), and in a thread of one of their projects that project's documents where the
 * service has project documents on (#1374). `ctx.project` is set by the server only after it found
 * the thread's project owned by the caller (#1188); a request never names it.
 */
export const keptScopesOf = (ctx: InvocationContext, user: string, config: unknown) => [
  ...(keepsOwnDocuments(config) ? [`user:${user}`] : []),
  ...(ctx.project !== undefined && projectDocumentsOn(config) ? [`project:${ctx.project}`] : []),
];

/** The two kinds of kept files a run may read, each a source of its own (#1528 Q9). */
export type KeptKind = 'own' | 'project';

/**
 * The kept documents' port, with the files a run may read listed by kind, and a port over one kind.
 * `files` marks the turn kept as a read does once it names a file: the names reach the model, so
 * the turn is hidden from operators even when it reads none (#1528 Q3).
 */
export interface KeptPort extends KnowledgePort {
  files(): Promise<{ kind: KeptKind; files: KeptDocument[] }[]>;
  only(kind: KeptKind): KnowledgePort | undefined;
}

/**
 * A knowledge port over the person's own kept documents and their project's, or undefined when this
 * run may not read them or they have none. Every read is scoped to the user id the verified login was
 * given, and to the project of the caller's own thread.
 */
export const keptKnowledge = async (
  ctx: InvocationContext,
  config: unknown,
  deps: KeptSearchDeps | undefined,
): Promise<KeptPort | undefined> => {
  if (!deps || !searchesKept(config)) return undefined;
  const login = keptLoginOfRun(ctx);
  if (!login) return undefined;
  const user = await deps.store.userOf(login, false);
  if (!user) return undefined;
  const scopes = keptScopesOf(ctx, user, config);
  if (scopes.length === 0) return undefined;
  const scopeOf = (kind: KeptKind) =>
    scopes.find((s) => s.startsWith(kind === 'own' ? 'user:' : 'project:'));
  const now = deps.now ?? (() => new Date());
  let marked = false;
  /** A document marked for deletion is gone at once from every answer, before its chunks are (#1171). */
  const gone = async () => new Set(await deps.store.deleting(login.tenant));
  const live = async (hits: PrivateHit[]) => {
    if (hits.length === 0) return hits;
    const deleting = await gone();
    return deleting.size === 0 ? hits : hits.filter((hit) => !deleting.has(hit.document));
  };
  /**
   * Restarts the idle clock of the documents read into this turn, and marks the turn and its
   * conversation as kept: a later turn carries this one's answer in its history.
   */
  const used = async (hits: PrivateHit[]) => {
    if (hits.length === 0) return;
    await deps.store.touch(
      login.tenant,
      user,
      [...new Set(hits.map((h) => h.document))],
      now().toISOString(),
    );
    // Marked once per run, and only once the mark is stored: a failed mark is tried on the next read.
    if (!marked) {
      await deps.store.markTurn(ctx.tenant, ctx.task, ctx.thread);
      marked = true;
    }
  };
  const portOver = (reach: PrivateReach): KnowledgePort => {
    const search = async (request: { query: string; limit?: number }) => {
      const embedded = request.query.trim() ? await deps.embed?.(ctx, request.query) : undefined;
      // While a document is being deleted its chunks still rank: ask for as many as the space gives
      // (50) and fill the limit with the live ones among them. One with 50 or more matching chunks
      // can still crowd them out until its delete job has run.
      const deleting = await gone();
      const limit = request.limit ?? 10;
      const found = await deps.reads.search(reach, {
        query: request.query,
        ...(embedded ? { vector: embedded.vector, model: embedded.model } : {}),
        ...(deleting.size > 0
          ? { limit: privateSearchLimit }
          : request.limit === undefined
            ? {}
            : { limit: request.limit }),
      });
      const hits =
        deleting.size === 0
          ? found
          : found.filter((hit) => !deleting.has(hit.document)).slice(0, limit);
      await used(hits);
      return { hits: hits.map(hitOf), found: hits.length };
    };
    return {
      info: () => ({
        id: keptSource,
        residency: 'norway',
        filters: {},
        profiles: ['content'],
        capabilities: ['search.hybrid', 'search.text', 'fetch', 'range'],
      }),
      search: (request) => (contentOnly(request) ? search(request) : Promise.resolve({ hits: [] })),
      searchMany: (requests) =>
        Promise.all(
          requests.map((r) => (contentOnly(r) ? search(r) : Promise.resolve({ hits: [] }))),
        ),
      fetch: async (ids) => {
        const hits = await live(await deps.reads.fetch(reach, ids));
        await used(hits);
        return hits.map(hitOf);
      },
      range: async (document, from, to) => {
        const hits = await live(await deps.reads.range(reach, document, from, to));
        await used(hits);
        return hits.map(hitOf);
      },
      facets: async () => ({}),
    };
  };
  const port = portOver({ tenant: login.tenant, scopes });
  let listed: Promise<{ kind: KeptKind; files: KeptDocument[] }[]> | undefined;
  const files = async () => {
    const kinds = (['own', 'project'] as const).filter((kind) => scopeOf(kind));
    const found = await Promise.all(
      kinds.map(async (kind) => ({
        kind,
        files: (kind === 'own'
          ? await deps.store.list(login.tenant, user)
          : await deps.store.listProject(login.tenant, user, ctx.project ?? '')
        ).filter((d) => d.status === 'ready'),
      })),
    );
    if (found.some((k) => k.files.length > 0) && !marked) {
      await deps.store.markTurn(ctx.tenant, ctx.task, ctx.thread);
      marked = true;
    }
    return found;
  };
  return Object.assign(port, {
    // Listed once per run, and again after a failure: a failed mark is tried on the next call.
    files: () =>
      (listed ??= files().catch((error: unknown) => {
        listed = undefined;
        throw error;
      })),
    only: (kind: KeptKind) => {
      const scope = scopeOf(kind);
      return scope ? portOver({ tenant: login.tenant, scopes: [scope] }) : undefined;
    },
  });
};
