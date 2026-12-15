import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import type { FlowChunk, FlowDocument, FlowRetrieval } from '../services.js';
import { chunkSchema, retrievalFor } from './retrieval.js';
import { mergeVersions } from './screen.js';
import {
  mentions,
  namedTypes,
  scopeFieldParams,
  scopeFilters,
  scopeLabel,
  scopeLookupGroups,
  scopeSchema,
  scopeSummary,
  unmatchedNote,
  unmatchedValues,
  type ScopeFilters,
} from './scope-filters.js';

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const clause = z.union([
  scalar,
  z.array(z.union([z.string(), z.number()])),
  z.strictObject({ not: z.array(z.union([z.string(), z.number()])) }),
  z.strictObject({ contains: z.array(z.string()) }),
  z.strictObject({
    gte: z.union([z.number(), z.string()]).optional(),
    lte: z.union([z.number(), z.string()]).optional(),
  }),
]);
const filterValue = z.union([clause, z.strictObject({ all: z.array(clause) })]);

const unset = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

const filterMap = z
  .record(z.string(), z.unknown())
  .optional()
  .transform((filters, ctx) => {
    const kept = Object.entries(filters ?? {}).filter(([, v]) => !unset(v));
    const out: Record<string, z.infer<typeof filterValue>> = {};
    for (const [field, value] of kept) {
      const parsed = filterValue.safeParse(value);
      if (!parsed.success) {
        ctx.addIssue({
          code: 'custom',
          path: [field],
          message: `filter ${field} has an unsupported value`,
        });
        return z.NEVER;
      }
      out[field] = parsed.data;
    }
    return out;
  });

const documentSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().optional(),
  url: z.string().optional(),
  publishedAt: z.string().optional(),
}) as unknown as z.ZodType<FlowDocument>;

const supporting = async <K extends 'documents' | 'readDocument'>(
  ctx: BlockContext,
  method: K,
): Promise<FlowRetrieval & Required<Pick<FlowRetrieval, K>>> => {
  const retrieval = await retrievalFor(ctx, undefined);
  if (!retrieval[method])
    throw new Error(`step ${ctx.step}: the service's datasets cannot be read document by document`);
  return retrieval as FlowRetrieval & Required<Pick<FlowRetrieval, K>>;
};

const detectionSchema = z.looseObject({
  kind: z.string(),
  field: z.string().min(1),
  values: z.array(z.union([z.string(), z.number()]).transform(String)),
});

const documentsInput = z.looseObject({
  ids: z
    .array(z.string())
    .nullish()
    .transform((ids) => (ids ?? []).filter((id) => id.trim())),
  filters: filterMap,
  chunks: z.array(z.looseObject({ document: z.string().optional() })).nullish(),
  detections: z.array(detectionSchema).nullish(),
  query: z.string().nullish(),
  scope: scopeSchema,
});
const documentsParams = z.strictObject({
  filters: filterMap,
  limit: z.number().int().positive().max(1000).default(50),
  mergeVersionsBy: z.array(z.string().min(1)).max(8).optional(),
  onePerOrganisation: z.boolean().default(false),
  ...scopeFieldParams,
});

type Detection = z.infer<typeof detectionSchema>;

export interface Narrowing {
  organisations: string[];
  years: string[];
  types: string[];
  missing: string[];
  capped: boolean;
  fallback: boolean;
}

const fold = (text: string) => text.normalize('NFC').toLowerCase();

const valuesOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(valuesOf)
    : typeof value === 'string' || typeof value === 'number'
      ? [String(value)]
      : [];

const unique = (documents: FlowDocument[]) => {
  const seen = new Set<string>();
  return documents.filter((d) => {
    if (seen.has(d.id)) return false;
    seen.add(d.id);
    return true;
  });
};

const narrowed = async (
  retrieval: FlowRetrieval & Required<Pick<FlowRetrieval, 'documents'>>,
  detections: Detection[],
  query: string,
  filters: Record<string, unknown>,
  rank: Map<string, number>,
  params: z.infer<typeof documentsParams>,
  signal: AbortSignal,
): Promise<{ documents: FlowDocument[]; narrowing: Narrowing } | undefined> => {
  const orgs = detections.filter((d) => d.kind === 'organisation' && d.values.length > 0);
  if (orgs.length === 0) return undefined;
  const yearDetection = detections.find((d) => d.kind === 'year' && d.values.length > 0);
  const years = yearDetection ? [...new Set(yearDetection.values)] : [];
  const yearFilter = yearDetection ? { [yearDetection.field]: { contains: years } } : {};
  const groups = new Map<string, { name: string; lookups: Record<string, unknown>[] }>();
  for (const org of orgs)
    for (const value of org.values) {
      const key = fold(value);
      const group = groups.get(key) ?? { name: value, lookups: [] };
      group.lookups.push({ ...filters, [org.field]: [value], ...yearFilter });
      groups.set(key, group);
    }
  const found = await Promise.all(
    [...groups.values()].map(async (group) => {
      const lists = await Promise.all(
        group.lookups.map((filters) =>
          retrieval.documents({ filters, limit: params.limit }, signal),
        ),
      );
      return { name: group.name, documents: unique(lists.flat()) };
    }),
  );
  const typeOf = (d: FlowDocument) =>
    params.typeField ? valuesOf(d.fields?.[params.typeField]) : [];
  const types = namedTypes(
    query,
    found.flatMap((g) => g.documents.flatMap(typeOf)),
  );
  const wanted = new Set(types.map(fold));
  const capped = years.length > 0 && types.length > 0;
  const order = (a: FlowDocument, b: FlowDocument) =>
    (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity);
  const picked = found.map((group) => {
    const typed =
      wanted.size > 0
        ? group.documents.filter((d) => typeOf(d).some((t) => wanted.has(fold(t))))
        : group.documents;
    const sorted = typed.toSorted(order);
    return { name: group.name, documents: capped ? sorted.slice(0, years.length) : sorted };
  });
  const documents = unique(picked.flatMap((g) => g.documents))
    .toSorted(order)
    .slice(0, params.limit);
  return {
    documents,
    narrowing: {
      organisations: picked.map((g) => g.name),
      years,
      types,
      missing: picked.filter((g) => g.documents.length === 0).map((g) => g.name),
      capped,
      fallback: documents.length === 0,
    },
  };
};

export const narrowingNote = (n: Narrowing) => {
  const named = [...n.organisations, ...n.years, ...n.types].join(', ');
  if (n.fallback)
    return `No document matched ${named}, so the table is built from the best search hits instead.`;
  if (n.missing.length > 0) return `No document matched ${n.missing.join(', ')}.`;
  return '';
};

const countBy = (documents: FlowDocument[], fields: string[], wanted: (string | number)[]) => {
  const counts: Record<string, number> = {};
  for (const value of wanted.map(String)) counts[value] = 0;
  for (const d of documents) {
    const own = new Set(fields.flatMap((f) => valuesOf(d.fields?.[f])));
    for (const value of Object.keys(counts))
      if (own.has(value)) counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
};

const scopeCounts = (
  documents: FlowDocument[],
  scoped: ScopeFilters,
  params: z.infer<typeof documentsParams>,
) => ({
  ...(scoped.types.length > 0 && params.typeField
    ? { types: countBy(documents, [params.typeField], scoped.types) }
    : {}),
  ...(scoped.years.length > 0 && params.yearField
    ? { years: countBy(documents, [params.yearField], scoped.years) }
    : {}),
  ...(scoped.orgs.length > 0
    ? { orgs: countBy(documents, scoped.organisationFields, scoped.orgs) }
    : {}),
});

const byField = (
  scoped: ScopeFilters,
  params: z.infer<typeof documentsParams>,
  documents: FlowDocument[],
) => ({
  ...(scoped.types.length > 0 && params.typeField ? { [params.typeField]: scoped.types } : {}),
  ...(scoped.years.length > 0 && params.yearField
    ? { [params.yearField]: scoped.years.map(String) }
    : {}),
  ...Object.fromEntries(
    scoped.organisationFields.flatMap((field) => {
      const own = new Set(documents.flatMap((d) => valuesOf(d.fields?.[field])));
      const values = scoped.orgs.filter((org) => own.has(org));
      return values.length > 0 ? [[field, values]] : [];
    }),
  ),
});

const documentText = (d: FlowDocument) =>
  [d.title ?? '', ...Object.values(d.fields ?? {}).flatMap(valuesOf)].join(' ');

const naming = (documents: FlowDocument[], names: string[]) =>
  names.length === 0
    ? []
    : documents.filter((d) => names.some((name) => mentions(documentText(d), name)));

const listScoped = async (
  retrieval: FlowRetrieval & Required<Pick<FlowRetrieval, 'documents'>>,
  scoped: ScopeFilters,
  base: Record<string, unknown>,
  hitIds: string[] | undefined,
  ids: string[],
  params: z.infer<typeof documentsParams>,
  signal: AbortSignal,
) => {
  const among = hitIds ?? ids;
  if (hitIds && hitIds.length === 0) return [];
  const rank = new Map(among.map((id, i) => [id, i]));
  const ranked = (found: FlowDocument[]) =>
    among.length > 0
      ? found.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
      : found;
  const list = async (lookups: Record<string, unknown>[]) =>
    ranked(
      unique(
        (
          await Promise.all(
            lookups.map((filters) =>
              retrieval.documents(
                {
                  ...(among.length > 0 ? { ids: among } : {}),
                  filters,
                  limit: among.length > 0 ? Math.min(among.length, 1000) : params.limit,
                },
                signal,
              ),
            ),
          )
        ).flat(),
      ),
    );
  const groups = scopeLookupGroups(scoped, base);
  const [primary, wider] = await Promise.all([list(groups.primary), list(groups.wider)]);
  const unknownOrgs = scoped.unmatched.orgs;
  if (scoped.orgs.length === 0) {
    const named = naming(primary, unknownOrgs);
    return named.length > 0 ? named : primary;
  }
  return unique([...primary, ...(unknownOrgs.length > 0 ? naming(wider, unknownOrgs) : wider)]);
};

const onePerOrganisation = (documents: FlowDocument[], scoped: ScopeFilters) => {
  if (scoped.orgs.length === 0) return documents;
  const own = (d: FlowDocument) =>
    new Set(scoped.organisationFields.flatMap((f) => valuesOf(d.fields?.[f])));
  const first = new Set(
    scoped.orgs.flatMap((org) => {
      const found = documents.find((d) => own(d).has(org));
      return found ? [found] : [];
    }),
  );
  return [...documents.filter((d) => first.has(d)), ...documents.filter((d) => !first.has(d))];
};

const listed = (documents: FlowDocument[]) =>
  documents.map((d) => ({
    id: d.id,
    ...(d.title ? { title: d.title } : {}),
    ...(d.url ? { url: d.url } : {}),
  }));

export const documentsBlock: Block<
  z.infer<typeof documentsInput>,
  z.infer<typeof documentsParams>
> = {
  name: 'documents',
  version: '1',
  seconds: () => 5,
  needsDataset: true,
  description: "List documents from the service's datasets by filters or ids, without generating",
  input: documentsInput,
  params: documentsParams,
  output: z.strictObject({
    documents: z.array(documentSchema),
    narrowing: z.looseObject({}).optional(),
    scope: z.looseObject({}).optional(),
    note: z.string().optional(),
  }),
  run: async function* (ctx, input, params) {
    const retrieval = await supporting(ctx, 'documents');
    const filters = { ...params.filters, ...input.filters };
    const hitIds = [
      ...new Set((input.chunks ?? []).flatMap((c) => (c.document ? [c.document] : []))),
    ];
    const recognised = input.detections?.some(
      (d) => d.kind === 'organisation' && d.values.length > 0,
    );
    const scoped =
      input.scope?.from === 'question' && recognised
        ? undefined
        : scopeFilters(input.scope, params, ctx.services.now());
    if (scoped) {
      const listedScoped = await listScoped(
        retrieval,
        scoped,
        filters,
        input.chunks ? hitIds : undefined,
        input.ids,
        params,
        ctx.invocation.signal,
      );
      const matched = mergeVersions(listedScoped, params.mergeVersionsBy).documents;
      const documents = (
        params.onePerOrganisation ? onePerOrganisation(matched, scoped) : matched
      ).slice(0, params.limit);
      const unmatched = unmatchedValues(scoped);
      const scope = {
        filters: scopeSummary(scoped),
        matched: matched.length,
        counts: scopeCounts(matched, scoped, params),
        ...(unmatched.length > 0 ? { unmatched } : {}),
      };
      const note = [
        documents.length === 0 ? `No document matched ${scopeLabel(scoped)}.` : '',
        unmatchedNote(scoped),
      ]
        .filter(Boolean)
        .join(' ');
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'documents',
          step: ctx.step,
          count: documents.length,
          documents: listed(documents),
          scope,
          selection: byField(scoped, params, matched),
          ...(unmatched.length > 0 ? { unmatched } : {}),
        },
      };
      return { documents, scope, note };
    }
    const narrow = input.detections?.length
      ? await narrowed(
          retrieval,
          input.detections,
          input.query ?? '',
          filters,
          new Map(hitIds.map((id, i) => [id, i])),
          params,
          ctx.invocation.signal,
        ).catch((error: unknown) => {
          if (ctx.invocation.signal.aborted) throw error;
          return undefined;
        })
      : undefined;
    if (narrow && !narrow.narrowing.fallback) {
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'documents',
          step: ctx.step,
          count: narrow.documents.length,
          documents: listed(narrow.documents),
          narrowing: narrow.narrowing,
        },
      };
      return { ...narrow, note: narrowingNote(narrow.narrowing) };
    }
    const extra = narrow
      ? { narrowing: narrow.narrowing, note: narrowingNote(narrow.narrowing) }
      : {};
    const ids = input.chunks ? hitIds.slice(0, params.limit) : input.ids;
    if (input.chunks && ids.length === 0) return { documents: [], ...extra };
    const found = await retrieval.documents(
      {
        ...(ids.length > 0 ? { ids } : {}),
        ...(Object.keys(filters).length > 0 ? { filters } : {}),
        limit: params.limit,
      },
      ctx.invocation.signal,
    );
    const rank = new Map(ids.map((id, i) => [id, i]));
    const documents = input.chunks
      ? found.toSorted((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity))
      : found;
    yield {
      type: 'kernel.notice',
      data: {
        kind: 'documents',
        step: ctx.step,
        count: documents.length,
        documents: listed(documents),
        ...extra,
      },
    };
    return { documents, ...extra };
  },
};

const readInput = z.looseObject({
  document: z.union([
    z.string().min(1),
    z.looseObject({ id: z.string().min(1) }).transform((d) => d.id),
  ]),
  query: z.string().optional(),
  about: documentSchema.nullish(),
});
const readParams = z.strictObject({
  maxChunks: z.number().int().positive().max(2000).default(200),
  topK: z.number().int().positive().optional(),
  typeField: z.string().min(1).optional(),
});

const describedBy =
  (about: FlowDocument | null | undefined, typeField: string | undefined) =>
  (chunk: FlowChunk): FlowChunk => {
    const type = typeField ? valuesOf(about?.fields?.[typeField])[0]?.trim() : undefined;
    return {
      ...chunk,
      ...(chunk.documentType === undefined && type ? { documentType: type } : {}),
      ...(chunk.publishedAt === undefined && about?.publishedAt
        ? { publishedAt: about.publishedAt }
        : {}),
    };
  };

const inReadingOrder = (chunks: FlowChunk[]) =>
  chunks
    .map((chunk, index) => ({ chunk, index }))
    .sort(
      (a, b) =>
        (a.chunk.position ?? Number.MAX_SAFE_INTEGER) -
          (b.chunk.position ?? Number.MAX_SAFE_INTEGER) || a.index - b.index,
    )
    .map(({ chunk }) => chunk);

const hitsOf = (chunks: FlowChunk[]) =>
  chunks.map((c) => ({
    id: c.chunkId,
    ...(c.document === undefined ? {} : { document: c.document }),
    ...(c.position === undefined ? {} : { position: c.position }),
    ...(c.page === undefined ? {} : { page: c.page }),
    ...(c.pageEnd === undefined ? {} : { pageEnd: c.pageEnd }),
  }));

export const readDocumentBlock: Block<z.infer<typeof readInput>, z.infer<typeof readParams>> = {
  name: 'read-document',
  version: '1',
  seconds: () => 9,
  needsDataset: true,
  description: "Read one document's chunks, optionally reranked by a question and cut to the best",
  input: readInput,
  params: readParams,
  output: z.looseObject({ document: z.string(), chunks: z.array(chunkSchema) }),
  run: async function* (ctx, input, params) {
    const retrieval = await supporting(ctx, 'readDocument');
    const signal = ctx.invocation.signal;
    let chunks = await retrieval.readDocument(input.document, params.maxChunks, signal);
    if (chunks.length === 0) throw new Error(`the document ${input.document} has no text`);
    if (input.query?.trim() && params.topK !== undefined) {
      let failed = false;
      try {
        chunks = await retrieval.rerank(input.query, chunks, signal, () => {
          failed = true;
        });
      } catch (error) {
        if (signal.aborted) throw error;
        failed = true;
      }
      if (failed)
        yield {
          type: 'kernel.notice',
          data: { kind: 'step', step: ctx.step, stage: 'rerank-failed' },
        };
      chunks = chunks.slice(0, params.topK);
    }
    chunks = inReadingOrder(chunks).map(describedBy(input.about, params.typeField));
    yield { type: 'kernel.notice', data: { kind: 'retrieval', hits: hitsOf(chunks) } };
    return { document: input.document, chunks };
  },
};
