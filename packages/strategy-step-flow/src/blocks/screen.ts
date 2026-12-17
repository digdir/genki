import { untrustedData } from '@genai/port-model';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import type { FlowChunk, FlowDocument } from '../services.js';
import { callModel, StepFailure, withUntrustedNote } from './model.js';
import { chunkSchema } from './retrieval.js';

const documentSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().optional(),
  url: z.string().optional(),
  publishedAt: z.string().optional(),
}) as unknown as z.ZodType<FlowDocument>;

const scopeSchema = z.looseObject({
  brief: z.string().optional(),
  term: z.string().optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
  subQuestions: z.array(z.string()).optional(),
});

const screenInput = z.looseObject({
  documents: z.array(documentSchema),
  chunks: z.array(chunkSchema).nullish(),
  searched: z.array(chunkSchema).nullish(),
  scope: scopeSchema.nullish(),
  query: z.string().nullish(),
  keep: z.array(z.string()).nullish(),
});

const screenParams = z.strictObject({
  floor: z.number().min(0).max(1).default(0.5),
  batch: z.number().int().min(1).max(60).default(20),
  temperature: z.number().min(0).max(2).default(0),
  excerpts: z.number().int().min(1).max(8).default(1),
  excerptChars: z.number().int().min(100).max(4000).default(400),
  keepWhenNone: z.number().int().min(0).max(50).default(0),
  keepWhenNoneFloor: z.number().min(0).max(1).default(0),
  mergeVersionsBy: z.array(z.string().min(1)).max(8).optional(),
});

export const maxReasonLength = 200;
export const maxDroppedListed = 60;

const verdictSchema = {
  type: 'object',
  properties: {
    verdicts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer' },
          keep: { type: 'boolean' },
          relevance: { type: 'number' },
          reason: { type: 'string' },
        },
        required: ['n', 'keep', 'relevance', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['verdicts'],
  additionalProperties: false,
};

export const screenSystemPrompt = [
  'You screen candidate documents for a research question before anyone reads them.',
  'For each numbered candidate, judge from its title and excerpt whether it meets the scope: it must fit the brief and the include rules and match none of the exclude rules. A word that only looks the same in another sense does not count.',
  'Give keep, a relevance from 0 to 1, and a reason of at most one short sentence in the language of the question.',
].join('\n\n');

type Scope = z.infer<typeof scopeSchema>;

const scopeText = (scope: Scope | null | undefined, query: string | null | undefined) =>
  [
    scope?.brief ? `Brief: ${scope.brief}` : query ? `Question: ${query}` : '',
    scope?.term ? `Term: ${scope.term}` : '',
    scope?.include?.length ? `Include:\n${scope.include.map((r) => `- ${r}`).join('\n')}` : '',
    scope?.exclude?.length ? `Exclude:\n${scope.exclude.map((r) => `- ${r}`).join('\n')}` : '',
    scope?.subQuestions?.length
      ? `Sub-questions:\n${scope.subQuestions.map((q) => `- ${q}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

const oneLine = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > maxReasonLength ? `${line.slice(0, maxReasonLength - 1)}…` : line;
};

const asScreener = (ctx: BlockContext): BlockContext => {
  const roles = (ctx.config.model as { roles?: Record<string, string | undefined> } | undefined)
    ?.roles;
  const id = roles?.screener ?? roles?.verifier;
  return id && ctx.config.model
    ? { ...ctx, config: { ...ctx.config, model: { ...ctx.config.model, primary: id } } }
    : ctx;
};

interface Verdict {
  keep: boolean;
  relevance: number;
  reason: string;
}

const verdictsOf = (content: string, size: number): Map<number, Verdict> | undefined => {
  const out = new Map<number, Verdict>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  const list = (parsed as { verdicts?: unknown } | null)?.verdicts;
  if (!Array.isArray(list)) return undefined;
  for (const raw of list) {
    const v = raw as Partial<Record<keyof Verdict | 'n', unknown>>;
    if (typeof v.n !== 'number' || v.n < 1 || v.n > size || out.has(v.n)) continue;
    if (typeof v.keep !== 'boolean' || typeof v.relevance !== 'number') continue;
    out.set(v.n, {
      keep: v.keep,
      relevance: v.relevance,
      reason: typeof v.reason === 'string' ? oneLine(v.reason) : '',
    });
  }
  return out;
};

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

const excerptsOf = (
  chunks: FlowChunk[],
  term: string | undefined,
  count: number,
  chars: number,
): Map<string, { text: string; ids: string[] }> => {
  const byDocument = new Map<string, FlowChunk[]>();
  const seen = new Set<string>();
  for (const chunk of chunks)
    if (chunk.document && chunk.content && !seen.has(chunk.chunkId)) {
      seen.add(chunk.chunkId);
      byDocument.set(chunk.document, [...(byDocument.get(chunk.document) ?? []), chunk]);
    }
  const wanted = term?.trim().toLocaleLowerCase('nb');
  const matches = (c: FlowChunk) =>
    wanted ? (c.content ?? '').toLocaleLowerCase('nb').includes(wanted) : false;
  return new Map(
    [...byDocument].map(([document, list]) => {
      const best =
        count === 1
          ? list.slice(0, 1)
          : [...list.filter(matches), ...list.filter((c) => !matches(c))];
      const picked: FlowChunk[] = [];
      const texts = new Set<string>();
      for (const c of best) {
        const text = flat(c.content ?? '');
        if (texts.has(text) || picked.length >= count) continue;
        texts.add(text);
        picked.push(c);
      }
      return [
        document,
        {
          text: picked.map((c) => flat(c.content ?? '').slice(0, chars)).join('\n…\n'),
          ids: picked.map((c) => c.chunkId),
        },
      ];
    }),
  );
};

const fieldText = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(fieldText).sort().join('|')
    : typeof value === 'string' || typeof value === 'number'
      ? String(value).trim().toLocaleLowerCase('nb')
      : '';

const fieldsKey = (doc: FlowDocument, fields: readonly string[], pinned: ReadonlySet<string>) => {
  const values = fields.map((f) => fieldText(doc.fields?.[f]));
  return !pinned.has(doc.id) && values.every(Boolean) ? values.join('\u0000') : undefined;
};

const titleWords = (doc: FlowDocument) =>
  new Set(
    (
      flat(doc.title ?? '')
        .toLocaleLowerCase('nb')
        .match(/[\p{L}\p{N}]+/gu) ?? []
    )
      .filter((w) => w.length >= 3)
      .map((w) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)),
  );

export const minSharedTitle = 0.5;

const sameReport = (a: FlowDocument, b: FlowDocument) => {
  const x = titleWords(a);
  const y = titleWords(b);
  if (x.size === 0 || y.size === 0) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / new Set([...x, ...y]).size >= minSharedTitle;
};

export const mergeVersions = (
  documents: FlowDocument[],
  fields: readonly string[] | undefined,
  pinned: ReadonlySet<string> = new Set(),
): { documents: FlowDocument[]; merged: { doc: FlowDocument; into: FlowDocument }[] } => {
  if (!fields?.length) return { documents, merged: [] };
  const groups: FlowDocument[][] = [];
  const groupOf = new Map<string, FlowDocument[]>();
  for (const doc of documents) {
    const key = fieldsKey(doc, fields, pinned);
    const group =
      key === undefined
        ? undefined
        : groups.find(
            (g) =>
              fieldsKey(g[0] as FlowDocument, fields, pinned) === key &&
              g.some((d) => sameReport(d, doc)),
          );
    if (group) group.push(doc);
    else groups.push([doc]);
    groupOf.set(doc.id, group ?? (groups.at(-1) as FlowDocument[]));
  }
  const newest = (list: FlowDocument[]) =>
    list.reduce((best, d) => ((d.publishedAt ?? '') > (best.publishedAt ?? '') ? d : best));
  const chosen = new Map(groups.map((g) => [g, newest(g)]));
  const merged: { doc: FlowDocument; into: FlowDocument }[] = [];
  const kept: FlowDocument[] = [];
  const placed = new Set<FlowDocument[]>();
  for (const doc of documents) {
    const group = groupOf.get(doc.id) as FlowDocument[];
    const into = chosen.get(group) as FlowDocument;
    if (into.id !== doc.id) merged.push({ doc, into });
    if (!placed.has(group)) {
      placed.add(group);
      kept.push(into);
    }
  }
  return { documents: kept, merged };
};

const listed = (d: FlowDocument) => ({
  id: d.id,
  ...(d.title ? { title: d.title } : {}),
  ...(d.url ? { url: d.url } : {}),
});

export const keptAnywayNote =
  'No document clearly met the scope, so the closest were read. Say first that the sources cover the question only in part, and do not present them as a direct answer.';

export interface Dropped {
  doc: FlowDocument;
  reason: string;
}

export const screenBlock: Block<z.infer<typeof screenInput>, z.infer<typeof screenParams>> = {
  name: 'screen',
  version: '1',
  seconds: () => 9,
  models: [{ use: 'verifier', fallback: 'primary' }],
  description:
    'Keep or drop each candidate document against the scope with a one-line reason, before any is read',
  input: screenInput,
  params: screenParams,
  output: z.looseObject({
    kept: z.array(documentSchema),
    dropped: z.array(z.looseObject({ doc: documentSchema, reason: z.string() })),
  }),
  run: async function* (ctx, input, params) {
    const seen = new Set<string>();
    const unique = input.documents.filter((d) => !seen.has(d.id) && seen.add(d.id));
    const addedBack = new Set(input.keep ?? []);
    const versions = mergeVersions(unique, params.mergeVersionsBy, addedBack);
    const candidates = versions.documents;
    const toJudge = candidates.filter((d) => !addedBack.has(d.id));
    const alias = new Map(versions.merged.map((m) => [m.doc.id, m.into.id]));
    const excerpts = excerptsOf(
      [...(input.chunks ?? []), ...(input.searched ?? [])].map((c): FlowChunk => {
        const into = c.document ? alias.get(c.document) : undefined;
        return into ? { ...c, document: into } : c;
      }),
      input.scope?.term,
      params.excerpts,
      params.excerptChars,
    );
    const scope = scopeText(input.scope, input.query);
    const verdicts = new Map<string, Verdict>();
    const judge = async function* (batch: FlowDocument[]) {
      const list = batch
        .map((d, i) =>
          untrustedData(
            `candidate ${i + 1}`,
            `${d.title ?? d.id}\n${excerpts.get(d.id)?.text ?? ''}`,
          ),
        )
        .join('\n\n');
      const reply = yield* callModel(asScreener(ctx), {
        messages: [
          { role: 'system', content: withUntrustedNote(ctx, screenSystemPrompt) },
          { role: 'user', content: `${untrustedData('scope', scope)}\n\nCandidates:\n\n${list}` },
        ],
        jsonSchema: { name: 'screening', schema: verdictSchema },
        temperature: params.temperature,
        maxTokens: 120 * batch.length + 200,
      });
      const truncated = reply.finishReason === 'length';
      return {
        said: truncated ? undefined : verdictsOf(reply.content, batch.length),
        truncated,
      };
    };
    const keep = (batch: FlowDocument[], said: Map<number, Verdict>) =>
      batch.forEach((d, i) => {
        const verdict = said.get(i + 1);
        if (verdict) verdicts.set(d.id, verdict);
      });
    for (let at = 0; at < toJudge.length; at += params.batch) {
      const batch = toJudge.slice(at, at + params.batch);
      const first = yield* judge(batch);
      if (first.said) {
        keep(batch, first.said);
        continue;
      }
      const half = Math.ceil(batch.length / 2);
      for (const part of [batch.slice(0, half), batch.slice(half)].filter((p) => p.length)) {
        const again = yield* judge(part);
        if (!again.said)
          throw again.truncated
            ? new StepFailure('output_truncated', 'the screening reply was cut off twice')
            : new StepFailure('invalid_json', 'the screening reply was not valid JSON twice');
        keep(part, again.said);
      }
    }
    const passed = new Set<string>();
    for (const doc of candidates) {
      const verdict = addedBack.has(doc.id) ? undefined : verdicts.get(doc.id);
      if (!verdict || (verdict.keep && verdict.relevance >= params.floor)) passed.add(doc.id);
    }
    const refill = candidates
      .filter((d) => !passed.has(d.id))
      .filter((d) => (verdicts.get(d.id)?.relevance ?? 0) >= params.keepWhenNoneFloor)
      .toSorted(
        (a, b) => (verdicts.get(b.id)?.relevance ?? 0) - (verdicts.get(a.id)?.relevance ?? 0),
      )
      .slice(0, passed.size === 0 ? params.keepWhenNone : 0);
    for (const doc of refill) passed.add(doc.id);
    const kept = candidates.filter((d) => passed.has(d.id));
    const dropped: Dropped[] = candidates.flatMap((doc) =>
      passed.has(doc.id) ? [] : [{ doc, reason: verdicts.get(doc.id)?.reason ?? '' }],
    );
    yield {
      type: 'kernel.notice',
      data: {
        kind: 'screened',
        step: ctx.step,
        count: candidates.length,
        kept: kept.length,
        dropped: dropped.slice(0, maxDroppedListed).map((d) => ({
          ...listed(d.doc),
          reason: d.reason,
          judged: excerpts.get(d.doc.id)?.ids ?? [],
        })),
        ...(refill.length ? { keptAnyway: refill.map((d) => d.id) } : {}),
        ...(versions.merged.length
          ? {
              merged: versions.merged
                .slice(0, maxDroppedListed)
                .map((m) => ({ ...listed(m.doc), into: m.into.id })),
            }
          : {}),
      },
    };
    return {
      kept,
      dropped,
      ...(refill.length ? { note: keptAnywayNote } : {}),
    };
  },
};
