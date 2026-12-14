import { takesConversationFiles } from '@genai/definitions';
import { storedDocumentName } from '@genai/ingest';
import {
  conversationChunks,
  conversationChunksName,
  conversationPieces,
  conversationPiecesName,
  type KeptDocument,
  type KeptDocumentStore,
  type KeptJob,
  runDocumentServiceFolder,
  serviceDocumentFolder,
} from '@genai/jobs';
import type { Principal } from '@genai/contracts';
import { KernelError, type InvocationContext, type PortContext } from '@genai/kernel';
import type { BlobStore } from '@genai/port-blob';
import type { Hit, KnowledgePort, SearchRequest } from '@genai/port-knowledge';
import type { PrivateHit, PrivateReach } from '@genai/providers-pgvector';
import type { KeptSearchDeps } from './kept-search.js';

/** The source name a conversation's searched files have beside the service's datasets. */
export const conversationSource = '@conversation';

export interface ConversationFileDeps {
  reads: KeptSearchDeps['reads'];
  store: Pick<KeptDocumentStore, 'conversationFiles'>;
  blobs: Pick<BlobStore, 'get' | 'put' | 'head'>;
  /** Sends `kept.read` for a file whose chunks are embedded: the worker writes them (ADR 0077). */
  write(job: KeptJob): Promise<unknown>;
  /**
   * The pieces' vectors, through the model gate on the run's own account: metered on the run and
   * the person's quota, and refused in lockdown as the run's other model calls are (#1170 Q10).
   */
  embed?(
    ctx: InvocationContext,
    texts: string[],
  ): Promise<{ model: string; vectors: number[][] } | undefined>;
  /** The question's vector, with the model the files were embedded with. */
  embedQuery?(
    ctx: InvocationContext,
    text: string,
  ): Promise<{ model: string; vector: number[] } | undefined>;
  /** How long a run waits for its files to be written before it answers without them (#1170 Q9). */
  waitMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/**
 * The conversation whose files this run may search: only one the `/v1` adapter opened after it found
 * the conversation owned by the caller. A2A and MCP pass a thread id the caller chose, so they reach
 * no conversation's files (ADR 0077 Search, #1170 Q2).
 */
export const conversationOfRun = (ctx: InvocationContext): string | undefined => {
  if (ctx.entryPoint !== 'openai') return undefined;
  if (ctx.capability.id.startsWith('platform/')) return undefined;
  return ctx.thread;
};

const contentOnly = (request: SearchRequest) =>
  Object.keys(request.filters ?? {}).length === 0 &&
  (request.profile === undefined || request.profile === 'content');

const decoded = (body: Uint8Array) => JSON.parse(new TextDecoder().decode(body)) as unknown;

/**
 * Embeds a searched file's pieces on the run's account and has the worker write them, once: a file
 * whose chunks are already embedded is left to its job.
 */
const embedAndWrite = async (
  ctx: InvocationContext,
  deps: ConversationFileDeps,
  file: KeptDocument,
) => {
  const folder = file.folder;
  if (!folder) return false;
  const chunksPath = { tenant: ctx.tenant, path: `${folder}/${conversationChunksName}` };
  if (!(await deps.blobs.head(chunksPath))) {
    const stored = await deps.blobs.get({
      tenant: ctx.tenant,
      path: `${folder}/${conversationPiecesName}`,
    });
    if (!stored) return false;
    const { pieces } = conversationPieces.parse(decoded(stored.body));
    const embedded = deps.embed
      ? await deps.embed(
          ctx,
          pieces.map((p) => p.text),
        )
      : undefined;
    const chunks = conversationChunks.parse({
      ...(embedded ? { model: embedded.model } : {}),
      chunks: pieces.map((p, i) => ({
        ...p,
        ...(embedded?.vectors[i] ? { vector: embedded.vectors[i] } : {}),
      })),
    });
    await deps.blobs.put(
      chunksPath,
      new TextEncoder().encode(JSON.stringify(chunks)),
      'application/json',
    );
  }
  await deps.write({ tenant: ctx.tenant, document: file.id });
  return true;
};

/**
 * A knowledge port over the searched files of the run's own conversation, or undefined when the run
 * may search none (#1170). Files still `reading` are embedded first, and the run waits a while for
 * the worker to write them; one not written by then is still being read, and a later turn searches
 * it (#1170 Q9).
 */
export const conversationKnowledge = async (
  ctx: InvocationContext,
  config: unknown,
  deps: ConversationFileDeps | undefined,
): Promise<KnowledgePort | undefined> => {
  if (!deps || !takesConversationFiles(config)) return undefined;
  const conversation = conversationOfRun(ctx);
  if (!conversation) return undefined;
  // A conversation is not bound to one service: a run searches only the files its own service took,
  // as it reads again only its own service's whole files.
  const own = serviceDocumentFolder(ctx.capability.id);
  const ownFiles = async () =>
    (await deps.store.conversationFiles(ctx.tenant, conversation)).filter(
      (f) => f.folder !== undefined && runDocumentServiceFolder(f.folder) === own,
    );
  let files = await ownFiles();
  if (files.length === 0) return undefined;
  // Waited for only when its job was sent: a file with nothing to write is not waited on.
  const sent = new Set<string>();
  for (const file of files.filter((f) => f.status === 'reading'))
    if (await embedAndWrite(ctx, deps, file)) sent.add(file.id);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const until = now() + (deps.waitMs ?? 30_000);
  const waiting = () => files.some((f) => f.status === 'reading' && sent.has(f.id));
  while (waiting() && now() < until && !ctx.signal.aborted) {
    await sleep(deps.pollMs ?? 1000);
    files = await ownFiles();
  }
  const names = new Map(files.map((f) => [f.id, storedDocumentName(f.name)]));
  const reach: PrivateReach = { tenant: ctx.tenant, scopes: [`conversation:${conversation}`] };
  const ofOwn = (hit: PrivateHit) => names.has(hit.document);
  const hitOf = (hit: PrivateHit): Hit => ({
    id: hit.id,
    score: hit.score,
    text: hit.text,
    title: names.get(hit.document) ?? '',
    document: hit.document,
    position: hit.position,
    fields: {
      conversationFile: hit.document,
      // The person's own file, which the card marks with a document icon (#1377 Q8).
      own: 'conversation',
      ...(hit.page === undefined ? {} : { page: hit.page }),
      ...(hit.headingPath ? { headingPath: hit.headingPath } : {}),
    },
  });
  const search = async (request: { query: string; limit?: number }) => {
    const embedded = request.query.trim() ? await deps.embedQuery?.(ctx, request.query) : undefined;
    const hits = await deps.reads.search(reach, {
      query: request.query,
      ...(embedded ? { vector: embedded.vector, model: embedded.model } : {}),
      ...(request.limit === undefined ? {} : { limit: request.limit }),
    });
    const kept = hits.filter(ofOwn);
    return { hits: kept.map(hitOf), found: kept.length };
  };
  return {
    info: () => ({
      id: conversationSource,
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
    fetch: async (ids) => (await deps.reads.fetch(reach, ids)).filter(ofOwn).map(hitOf),
    range: async (document, from, to) =>
      names.has(document)
        ? (await deps.reads.range(reach, document, from, to)).filter(ofOwn).map(hitOf)
        : [],
    facets: async () => ({}),
  };
};

/** An embedder as the model gate opens it. */
export type OpenEmbedder = (
  ref: { kind: 'embedder'; id: string },
  ctx: PortContext,
) => { embed(texts: string[]): Promise<{ vectors: number[][] }> };

const embedBatch = 64;

/**
 * Embeds through the model gate on the run's own account: as the run's principal, so lockdown
 * refuses a login without model access, and charged to the run like its other calls, so it counts
 * on the run and the person's quota (#1170 Q10).
 */
export const embedOnRun =
  (
    open: OpenEmbedder,
    model: () => string | undefined,
    admits?: (principal: Principal) => boolean,
  ) =>
  async (ctx: InvocationContext, texts: string[]) => {
    const id = model();
    if (!id) return undefined;
    // The gate keeps embedders open, so lockdown is checked here, as for the run's model calls (#1170 Q10).
    if (admits && !admits(ctx.principal))
      throw new KernelError('forbidden', 'models are closed to this login in lockdown');
    const port = open(
      { kind: 'embedder', id },
      {
        tenant: ctx.tenant,
        principal: ctx.principal,
        task: ctx.task,
        capability: ctx.capability.id,
        signal: ctx.signal,
        meter: (usage, used) => ctx.budget.charge(usage, used),
      },
    );
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += embedBatch)
      vectors.push(...(await port.embed(texts.slice(i, i + embedBatch))).vectors);
    return { model: id, vectors };
  };
