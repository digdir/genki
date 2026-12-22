import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { fieldFills } from '@genai/jobs';
import { priceUnits, sourceLinkRules, unitNamePattern } from '@genai/contracts';
import {
  documentSortKeys,
  filterKinds,
  filterValueTypes,
  maxDocumentParts,
  maxDocumentPartsCharacters,
  partKinds,
  partLayers,
  partsSources,
  maxDocumentQueryLength,
} from '@genai/port-knowledge';
import {
  apiIdPattern,
  capabilities,
  operationKindPattern,
  parameterRules,
  residencies,
} from '@genai/port-model';
import { catalogKinds, datasetSearchScopes } from '../catalog-registry.js';
import { datasetFields } from '../config-routes.js';
import { datasetInUseType, datasetRunOpenType } from '../dataset-delete.js';
import { originalNotKeptType, uploadPeopleOnlyType } from '../dataset-uploads.js';
import { endpointNotAllowedType, endpointSource } from '../endpoint-source.js';
import { chunksPerSection, pdfRefusals } from '../document-parts.js';
import {
  datasetDocumentFileType,
  datasetDocumentNotFoundType,
  datasetDocumentsFailedType,
  datasetDocumentsPeopleOnlyType,
  datasetPartsNotReadyType,
  datasetDocumentsUnsupportedType,
  datasetSearchBody,
  documentExcerptLength,
  maxDocumentsLimit,
} from '../dataset-search.js';
import { applyBody, proposeBody, revertBody, verifyBody } from '../dataset-enrichment.js';
import { switchStates } from '../engine-switches.js';
import { changeReason, Problem, problemContent } from '../http.js';
import { previewRowsDefault, previewRowsMax, sourcePreviewSpec } from '@genai/ingest';
import { pipelineSpec } from '../ingestion.js';
import { engineCapabilities } from '../knowledge-endpoints.js';
import { withContentReasons } from './content-reason.js';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const audited = <T extends z.ZodType>(schema: T, description: string) => ({
  ...json(schema, description),
  headers: z.object({
    'genai-task': z.string().openapi({ description: 'The audited task that recorded the change' }),
  }),
});
const problem = (description: string) => ({ description, content: problemContent });
const either = (description: string) => ({
  description,
  content: problemContent,
});
const empty = (description: string) => ({ description });

const param = (example: string) => z.string().openapi({ example });
const tenant = param('991825827');
const reasonHeader = changeReason;
const ifMatch = z.object({
  'change-reason': changeReason.shape['change-reason'],
  'if-match': z
    .string()
    .optional()
    .openapi({ description: 'The version you read; 409 if it moved' }),
});
const body = <T extends z.ZodType>(schema: T, contentType = 'application/json') => ({
  required: true,
  content: { [contentType]: { schema } },
});

const Residency = z.enum(residencies);
const ApiBindings = z
  .record(z.string().regex(operationKindPattern), z.string().regex(apiIdPattern))
  .openapi({ example: { chat: 'openai/responses@1', decide: 'openai/decide@1' } });
const Embedding = z.object({ model: z.string(), dimensions: z.number().int() });

const CatalogItem = z
  .object({
    kind: z.enum(catalogKinds),
    id: z.string(),
    scope: z.string(),
    origin: z.enum(['seed', 'api']),
    version: z.number().int(),
    spec: z.record(z.string(), z.unknown()),
    by: z.string().optional(),
    at: z.string().optional(),
    reason: z.string().optional(),
  })
  .openapi('CatalogItem');

const CatalogVersion = z
  .object({
    kind: z.string(),
    scope: z.string(),
    id: z.string(),
    version: z.number().int(),
    spec: z.unknown(),
    deleted: z.boolean(),
    by: z.string(),
    at: z.string(),
    reason: z.string(),
  })
  .openapi('CatalogVersion');

const CatalogSpec = z
  .record(z.string(), z.unknown())
  .openapi('CatalogSpec', { description: 'The entry spec; its shape depends on the kind' });

const DatasetIndex = z.object({
  endpoint: z.string(),
  collections: z.record(z.string(), z.string()).optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});

const DatasetLicenceView = z
  .object({
    status: z
      .enum(['licensed', 'terms', 'unknown'])
      .describe(
        'licensed: a named licence at url; terms: terms without a named licence at url, with a note; unknown: a note',
      ),
    url: z.string().optional(),
    note: z.string().optional(),
    credit: z
      .object({
        text: z.object({ nb: z.string(), en: z.string().optional() }),
        licence: z.string().optional(),
        url: z.string().optional(),
      })
      .optional()
      .describe('The credit the source asks for'),
    label: z
      .string()
      .optional()
      .describe("The licence's display name when genki knows its address, such as NLOD 2.0"),
  })
  .openapi('DatasetLicence');

const Dataset = z
  .object({
    id: z.string(),
    fullId: z.string(),
    scope: z.string(),
    origin: z.enum(['seed', 'api']),
    version: z.number().int(),
    name: z.string(),
    description: z.string().optional(),
    aliases: z.array(z.string()),
    residency: Residency,
    index: DatasetIndex,
    collection: DatasetIndex.openapi({ description: 'The same as index, kept for older clients' }),
    embedding: Embedding.optional(),
    facets: z.array(z.string()),
    filters: z.record(z.string(), z.union([z.enum(filterKinds), z.array(z.enum(filterKinds))])),
    valueTypes: z.record(z.string(), z.enum(filterValueTypes)).optional(),
    maxFacetValues: z.number().int().optional(),
    links: z.enum(sourceLinkRules).optional(),
    licence: DatasetLicenceView.optional(),
    sourceOwner: z
      .object({ name: z.string(), orgNumber: z.string().optional() })
      .optional()
      .describe("Whose content the dataset holds, with a Norwegian organisation's number"),
    searchScope: z
      .enum(datasetSearchScopes)
      .optional()
      .describe(
        "Who may search an organisation's own dataset: tenant (default) only the organisation, all every organisation on the platform, which sees it read only (editable false, source none, lastExecution and nextRunAt null, and no change history; its pipelines, files and skipped documents stay with the owner). Platform datasets leave it out and are shared by the operator",
      ),
  })
  .openapi('Dataset');

const DatasetInput = datasetFields
  .extend({
    endpointSource: endpointSource
      .optional()
      .describe(
        "An organisation's own search address, searched live and never copied into genki, in place of index. genki makes the connection endpoint-{id} with the http-search engine and, for api-key, keeps the key in the vault bound to the address's host (setting it needs manage-services or register-building-blocks as well). Every search goes over https to that host and port only, through the egress guard: never to a private or reserved address, and a redirect is refused, so the key is never sent twice. The key is never returned or logged.",
      ),
  })
  .openapi('DatasetInput', {
    description:
      'Give the search engine as index, collection (older name) or endpoint, or, for a new dataset of an organisation, endpointSource',
  });
const DatasetChange = datasetFields
  .partial()
  .openapi('DatasetChange', { description: 'Only the fields to change; the rest are kept' });

const executionStatuses = [
  'queued',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
] as const;
const engineFields = {
  engine: z
    .string()
    .optional()
    .describe("The endpoint's search engine, when the endpoint is known"),
  engineTitle: z.string().optional().describe("That engine's name"),
};
const LastExecution = z.object({
  status: z.enum(executionStatuses),
  startedBy: z
    .string()
    .optional()
    .describe("Who started the run; only on the organisation's own datasets"),
  startedByName: z
    .string()
    .optional()
    .describe('The name of the person who started the run, when genki knows it'),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  stored: z.number().int().nullable(),
  skipped: z.number().int().nullable(),
  failed: z
    .number()
    .int()
    .nullable()
    .describe(
      'Documents the run could not read plus those sent to dead letters; null before the run has a report',
    ),
});
const SkippedDocument = z.object({
  document: z.string(),
  reason: z.enum([
    'no_text',
    'no_chunks',
    'unsupported_type',
    'outside_access',
    'conversion_failed',
    'unreachable',
    'too_large',
    'not_consolidated',
  ]),
});

const DatasetWithStatus = Dataset.extend({
  ...engineFields,
  effectiveResidency: Residency,
  embeddingResidency: Residency.nullable().optional(),
  editable: z.boolean(),
  state: z.enum([
    'needs-pipeline',
    'configured',
    'running',
    'ready',
    'degraded',
    'paused',
    'external',
  ]),
  source: z.enum([
    'website',
    'upload',
    'kudos',
    'folder',
    'database',
    'parquet',
    'jsonl',
    'episerver',
    'cellar',
    'stortinget',
    'endpoint',
    'none',
  ]),
  documents: z.number().int().nullable(),
  chunks: z.number().int().nullable(),
  lastExecution: LastExecution.nullable(),
  nextRunAt: z.string().nullable(),
  updatedAt: z
    .string()
    .nullable()
    .describe(
      "When an ingestion run last succeeded; null for a dataset filled outside genki's pipelines, one never read in, and another organisation's dataset",
    ),
  owner: z
    .object({
      tenant: z
        .string()
        .describe(
          'The organisation that owns the dataset; the platform tenant for platform datasets',
        ),
      name: z
        .string()
        .nullable()
        .describe("The organisation's name; null when genki does not know it"),
    })
    .describe('Who owns the dataset, for datasets the caller may see'),
}).openapi('DatasetWithStatus');

const DatasetReader = z
  .object({
    kind: z.enum(['service', 'adoption']),
    tenant: z.string(),
    id: z.string(),
    name: z.string(),
    addedAt: z
      .string()
      .optional()
      .describe(
        'When the reader started reading the dataset: the first version of the newest unbroken run of published versions that name it, or of the adoption',
      ),
    addedBy: z.string().optional().describe('Who published that version or adopted the block'),
    addedByName: z.string().optional().describe("That person's name, when known"),
  })
  .openapi('DatasetReader');

const DatasetListItem = DatasetWithStatus.extend({
  usedByCount: z
    .number()
    .int()
    .optional()
    .describe('How many published services and adopted building blocks of the tenant read it'),
}).openapi('DatasetListItem');

const DatasetEffective = z
  .object({
    endpoint: z.string(),
    ...engineFields,
    generation: z.string().optional().describe('The generation read on the knowledge database'),
    version: z.number().int().describe('The catalog version in use; 0 for the seed'),
    fromSeed: z.boolean().describe("True while the dataset runs on the platform's seed"),
    expected: z
      .object({
        endpoint: z.string(),
        ...engineFields,
        generation: z.string().optional(),
        version: z.number().int(),
        at: z.string(),
      })
      .optional()
      .describe(
        'The newest stored version, when the last catalog rebuild left it out; the dataset then runs on its seed, or is missing when it has no seed',
      ),
  })
  .openapi('DatasetEffective');

const DatasetDetail = DatasetWithStatus.extend({
  effective: DatasetEffective.optional().describe(
    "Where searches go now; only for the owner's members",
  ),
  skipped: z.array(SkippedDocument),
  usedBy: z
    .array(DatasetReader)
    .describe('The published services and adopted building blocks of the tenant that read it'),
}).openapi('DatasetDetail');

const DatasetDeleteResult = z
  .object({
    deleted: z.string(),
    removed: z.object({
      catalogEntry: z.literal(true),
      pipelines: z.array(z.string()),
      uploads: z.array(z.string()),
      generations: z.array(z.string()),
      endpoint: z
        .string()
        .optional()
        .describe("The connection made for the dataset's endpoint source"),
      secret: z.string().optional().describe('The API key kept for that connection'),
      knowledgeRecords: z
        .boolean()
        .describe(
          'True for a dataset on the knowledge database: a knowledge.drop job removes its records and partitions shortly after, and its id can be used again once it has',
        ),
    }),
    kept: z.object({
      knowledgeRecords: z
        .boolean()
        .describe(
          'Deprecated: the same as removed.knowledgeRecords, removed in a later release. True for a dataset on the knowledge database, whose records and partitions a knowledge.drop job removes',
        ),
      generations: z.array(z.string()).describe('Generations the engine refused to drop'),
    }),
  })
  .openapi('DatasetDeleteResult');

const PipelineSpec = pipelineSpec.extend({}).openapi('IngestionPipelineSpec', {
  description:
    "Parquet sources accept url (one file), urls with a stable table name, huggingface with dataset and file, or dataset, table and files (a glob or list), or upload with the name of a .parquet file uploaded to the pipeline's own dataset (document ids from upload://{tenant}/{dataset}/{name}, so a file uploaded again under the same name updates its documents; a missing file fails the run). An upload pipeline leaves .parquet files out. On a dataset on the knowledge database, a run lists each row as a document whose record keeps the mapped row, indexes only new and changed rows, and deletes a row after two complete listings without it; a row over 1 MiB is skipped as too_large and a listing over 256 MiB fails. Such a run reports document counts only, not report.source.uploads or report.source.lookups. Shards are sorted and downloaded sequentially. mapping.maxRows caps rows across the table before filtering; maxBytes caps each file on disk (default 1 GiB, maximum 20 GiB), never above the platform ceiling. Pages and row groups have decompression limits. Duplicate row ids in sharded tables or any shard failure fail the run without promotion. Single-file document ids stay unchanged. mapping.lookups (at most 3) join fields from another Parquet file on a key: file (same Hugging Face dataset and revision), url or upload (a .parquet file uploaded to the same dataset), key (lookup column), on (source column) and fields (columns, optionally renamed with as). Each lookup file is read once per run, before the first shard; a row without a matching key gets no joined fields, the run report counts matches and misses, and a key repeated with different values, more than maxRows rows or more than maxMemoryBytes fails the run; the lookups of one mapping may set at most 256 MiB of maxMemoryBytes together. Document ids do not change. JSONL sources take exactly one of url (https) and upload (a .jsonl file uploaded to the pipeline's own dataset) and the same mapping without lookups, each line one object mapped by its top-level keys; one bad line or a mapped key no line has fails the whole file before any line is stored. An upload pipeline leaves .jsonl files out too.",
});
const Pipeline = z
  .object({
    dataset: z.string(),
    id: z.string(),
    version: z.number().int(),
    spec: PipelineSpec,
    by: z.string(),
    at: z.string(),
    reason: z.string(),
  })
  .openapi('IngestionPipelineVersion');
const PipelineVersion = Pipeline.extend({
  deleted: z.boolean().describe('True on the version that removed the pipeline'),
}).openapi('IngestionPipelineHistoryEntry');
/**
 * A pipeline body's chunking: a strategy left out is filled in when the pipeline is saved (issue
 * 1275), by its engine or its last version, so the body promises no default of its own.
 */
const savedChunking = pipelineSpec.shape.chunking.unwrap();
const ChunkingInput = savedChunking
  .extend({
    strategy: savedChunking.shape.strategy
      .unwrap()
      .optional()
      .describe(
        'When left out, the strategy the pipeline was last saved with; for a new pipeline {kind: parts-section, splitMaxLength: 4000} on a dataset on the knowledge database, and header-based on any other engine',
      ),
  })
  .prefault({});
const PipelineInput = pipelineSpec
  .extend({ id: z.string(), chunking: ChunkingInput })
  .openapi('IngestionPipelineInput');
const PipelineChange = pipelineSpec
  .extend({ id: z.string().optional(), chunking: ChunkingInput })
  .openapi('IngestionPipelineChange', { description: 'The whole spec; id is ignored' });
/** What the pipeline form shows of a dataset's chunking (issue 1276). */
const PipelineChunking = z
  .object({
    default: savedChunking.shape.strategy
      .unwrap()
      .describe('The strategy a new pipeline that names none is saved with'),
    parts: z
      .object({
        available: z.boolean(),
        reason: z.string().optional(),
        kinds: z.array(z.string()).describe('The strategy kinds that chunk from conversion parts'),
      })
      .describe(
        'Whether a parts strategy can be used on this dataset, and why not, in the language Accept-Language names',
      ),
    locked: z
      .record(z.string(), z.string())
      .describe(
        'The pipelines whose chunking cannot change, each with the reason, in the language Accept-Language names: a pipeline on the knowledge database keeps the chunking its generation was filled with, and a deleted one keeps it for a save under its id',
      ),
  })
  .openapi('IngestionPipelineChunking');
const ScheduledPipeline = Pipeline.extend({ nextRunAt: z.string().nullable() }).openapi(
  'IngestionPipeline',
);
const ListedPipeline = ScheduledPipeline.extend({
  availability: z
    .object({ available: z.boolean(), reason: z.string().optional() })
    .describe(
      'Whether a run of this pipeline would start: a pipeline that is off says why, in the language Accept-Language names (issue 1436)',
    ),
  settings: z
    .object({
      maxDocumentFailures: z.object({ available: z.boolean() }),
      phrases: z.object({ available: z.boolean(), reason: z.string().optional() }),
    })
    .optional()
    .describe(
      "Whether a run on the dataset's engine reads each run setting, and why not, in the language Accept-Language names (issue 1439)",
    ),
}).openapi('IngestionListedPipeline');
const BackendStatus = z
  .object({ name: z.string(), available: z.boolean(), reason: z.string().optional() })
  .openapi('IngestionBackendStatus');
const Execution = z
  .object({
    id: z.string(),
    dataset: z.string(),
    pipeline: z.string(),
    pipelineVersion: z.number().int(),
    backend: z.string(),
    status: z.enum(executionStatuses),
    startedBy: z.string(),
    startedByName: z
      .string()
      .optional()
      .describe('The name of the person who started the run, when genki knows it'),
    startedAt: z.string(),
    endedAt: z.string().optional(),
    report: z
      .object({
        stored: z.number().int(),
        skipped: z.number().int(),
        skippedDocuments: z.array(SkippedDocument).optional(),
        failed: z.array(z.string()),
        failedDocuments: z
          .number()
          .int()
          .optional()
          .describe('A run that runs as jobs: documents whose jobs ended as dead letters'),
        new: z
          .number()
          .int()
          .optional()
          .describe(
            "A run on the knowledge database: documents its listing found that the pipeline's records lack, set once the listing ends; a push run adds them one document at a time",
          ),
        changed: z
          .number()
          .int()
          .optional()
          .describe(
            'Documents the listing found changed since the last run; a push run adds them one document at a time',
          ),
        deleted: z
          .number()
          .int()
          .optional()
          .describe(
            "Documents the run deletes: those the source no longer holds by its delete rule, after enough complete listings without them, or a push run's deleted files",
          ),
        unchanged: z
          .number()
          .int()
          .optional()
          .describe('Documents the listing found unchanged, which the run leaves as they are'),
        sent: z
          .number()
          .int()
          .optional()
          .describe(
            'A run on the knowledge database: documents it sent index jobs for, set once the listing ends',
          ),
        checked: z
          .number()
          .int()
          .optional()
          .describe('Crawled pages an index job re-checked and found unchanged'),
        removed: z
          .number()
          .int()
          .optional()
          .describe('Deleted documents an index job removed from the generation'),
        chunks: z
          .number()
          .int()
          .optional()
          .describe('Chunks written so far, added as each document is stored'),
        generation: z.string().optional(),
        promoted: z.boolean().optional(),
        previous: z.string().optional(),
        joined: z
          .string()
          .optional()
          .describe(
            'A push run that ended at once: every file of it already waited in this earlier push run, which writes it',
          ),
        usage: z
          .record(z.string(), z.record(z.string(), z.unknown()))
          .optional()
          .describe('Only for callers with view-usage'),
        source: z
          .record(z.string(), z.unknown())
          .optional()
          .describe(
            'Source-specific facts. A Parquet source with lookups reports, per lookup, the file, its rows and keys, and how many documents matched or missed a key.',
          ),
      })
      .optional(),
    error: z.string().optional(),
    cancelledBy: z.string().optional(),
    runsAsJobs: z
      .boolean()
      .optional()
      .describe('Runs as knowledge jobs in the worker and ends when its jobs have ended'),
    admittedAt: z.string().optional().describe('When the API last admitted the run'),
    admissionRunsOutAt: z
      .string()
      .optional()
      .describe(
        'In lockdown, on a queued or running run that is not being cancelled: when its admission runs out and its jobs stop, 24 hours after it was admitted',
      ),
    cancelRequestedAt: z.string().optional(),
    generation: z
      .string()
      .optional()
      .describe("The generation an engine switch's run writes into, on the knowledge database"),
    engineSwitch: z.string().optional().describe('The engine switch that started the run'),
    replaces: z
      .string()
      .optional()
      .describe(
        'A replacement run: the run whose end started it, to convert its text-layer or short files again',
      ),
    approvedAt: z
      .string()
      .optional()
      .describe('When a run that waited because it would change many documents was approved'),
    approvedBy: z.string().optional().describe('Who approved it'),
    removes: z
      .literal(true)
      .optional()
      .describe("The run that deletes a deleted pipeline's documents; it lists no source"),
    push: z
      .literal(true)
      .optional()
      .describe(
        "A push run: the files of one upload or one file delete in a dataset on the knowledge database, written beside the pipeline's other runs. It is never the dataset's latest run.",
      ),
  })
  .openapi('IngestionExecution');
const PipelineEstimate = z
  .object({
    pipeline: z.string(),
    source: z.string(),
    estimate: z.literal(true),
    documents: z.number().int(),
    exact: z.boolean(),
    basis: z.object({
      listed: z.number().int(),
      sampled: z.number().int(),
      matching: z.number().int(),
    }),
  })
  .openapi('IngestionPipelineEstimate');

const SourcePreviewInput = z
  .object({
    source: sourcePreviewSpec,
    rows: z
      .number()
      .int()
      .min(1)
      .max(previewRowsMax)
      .default(previewRowsDefault)
      .describe('How many of the first rows to read'),
  })
  .openapi('SourcePreviewInput', {
    description:
      'A file source as a pipeline names it, with the mapping left out or given to try. Lookups, filter and constants are kept as given; the preview reads no lookup file. A website or upload source is tried on one HTML page, with the meta, labels and select to read from it.',
  });
const SourcePreview = z
  .object({
    file: z.string().describe("The first file's origin, as a document's id is made from it"),
    files: z.number().int().describe('How many files the source reads; the rest are not read'),
    columns: z
      .array(z.object({ name: z.string(), type: z.string() }))
      .describe("The first file's top-level columns, with the types its footer gives"),
    rowCount: z.number().int().optional().describe('The rows the first file declares'),
    rows: z
      .array(z.record(z.string(), z.unknown()))
      .describe('The first rows, every column, with long text cut short'),
    missing: z
      .array(z.string())
      .describe(
        'The columns the mapping names that the file lacks, or the fields a website or upload source names that the page lacks',
      ),
    documents: z
      .array(
        z.object({
          sourceId: z.string(),
          title: z.string(),
          markdown: z.string(),
          url: z.string().optional(),
          fields: z.record(z.string(), z.unknown()),
          skip: z.enum(['no_text', 'too_large']).optional(),
        }),
      )
      .describe(
        'The first rows as the documents they become, after the filter; empty without a mapping or with a missing column',
      ),
    refused: z
      .array(z.object({ line: z.number().int(), reason: z.string() }))
      .optional()
      .describe(
        "A JSONL file's lines a run would refuse, among the first 1000, by number and why; never the line itself",
      ),
    sampled: z
      .boolean()
      .optional()
      .describe(
        'A JSONL preview stopped at line 1000 before the end of the file, so missing may name a key a later line has; a run checks every line',
      ),
    pages: z
      .array(z.string())
      .optional()
      .describe(
        'For a website or upload source: up to 20 pages the source reads, the first of them tried, or only the page the request named',
      ),
  })
  .openapi('SourcePreview');

const CapabilitySummary = z.object({
  supported: z.array(z.enum(engineCapabilities)),
  missing: z.array(z.enum(engineCapabilities)),
});

const EngineDescription = z
  .object({
    engine: z.string(),
    title: z.string(),
    tech: z.string().optional(),
    builtin: z.boolean(),
    runsAt: z.string().optional(),
    dataLocation: Residency.optional(),
    writeKeyRequired: z.boolean(),
    probe: z.boolean(),
    requiresBaseURL: z.boolean(),
    endpoint: z.record(z.string(), z.unknown()).optional(),
    endpointOptions: z.record(z.string(), z.unknown()).optional(),
    datasetOptions: z.record(z.string(), z.unknown()).optional(),
    capabilities: z.array(z.string()),
    writer: z.object({ needsVectors: z.boolean() }).optional(),
  })
  .openapi('KnowledgeEngine', {
    description: 'endpoint, endpointOptions and datasetOptions are JSON Schemas for the forms',
  });

const KnowledgeEndpoint = z
  .object({
    id: z.string(),
    name: z.string(),
    scope: z.string(),
    engine: z.string(),
    title: z.string(),
    tech: z.string().optional(),
    builtin: z.boolean(),
    runsAt: z.string(),
    dataLocation: Residency.optional(),
    embeddingModel: z.string().optional(),
    writeKeyRequired: z.boolean(),
    capabilities: CapabilitySummary,
    datasetCount: z.number().int(),
    datasets: z
      .array(
        z.object({
          id: z.string(),
          scope: z.string(),
          name: z.string(),
          pipelines: z.number().int(),
        }),
      )
      .optional()
      .openapi({ description: 'The datasets on the endpoint; only in the operator listing' }),
    status: z.enum(['ok', 'unused', 'skipped']),
    shared: z.boolean(),
    version: z.number().int(),
  })
  .openapi('KnowledgeEndpoint');

const EndpointTest = z
  .object({
    ok: z.boolean(),
    engine: z.string().optional(),
    code: z
      .enum([
        'rate_limited',
        'unavailable',
        'bad_request',
        'unauthorized',
        'cancelled',
        'residency',
        'forbidden',
        'unsupported',
      ])
      .optional(),
    message: z.string(),
    ms: z.number(),
  })
  .openapi('KnowledgeEndpointTest');

const EndpointInUse = Problem.extend({
  datasets: z.array(
    z.object({ dataset: z.string(), name: z.string(), tenant: z.string(), tenantName: z.string() }),
  ),
}).openapi('KnowledgeEndpointInUse');

const DatasetInUse = Problem.extend({ type: z.literal(datasetInUseType) }).openapi('DatasetInUse');
const DatasetRunOpen = Problem.extend({ type: z.literal(datasetRunOpenType) }).openapi(
  'DatasetRunOpen',
);

const Range = z.object({ min: z.number(), max: z.number() });
const Side = z.object({ first: z.string().optional(), rank: z.number().nullable() });
const Verdict = z.enum(['same', 'better', 'worse']);
const SwitchDecision = z.object({
  action: z.enum(['activate', 'rollback', 'cancel']),
  by: z.string(),
  at: z.string(),
  reason: z.string(),
});
const SwitchMethod = z.enum(['copy', 'reingest']);
const EngineSwitch = z
  .object({
    id: z.string(),
    sid: z.string(),
    version: z.number().int(),
    dataset: z.string(),
    from: z.string(),
    to: z.string(),
    method: SwitchMethod,
    state: z.enum(switchStates),
    reason: z.string().optional(),
    embedding: Embedding.optional(),
    chunking: z.record(z.string(), z.unknown()).optional().openapi({
      description:
        "A rebuild on the dataset's own endpoint on the knowledge database: the chunking its new generation is filled with",
    }),
    estimate: z.object({ costNok: Range, durationMinutes: Range }),
    progress: z.object({
      percent: z.number(),
      documents: z.number().int(),
      total: z.number().int().optional(),
      already: z
        .number()
        .int()
        .optional()
        .describe('Listed documents the generation already held, so its runs sent them no job'),
    }),
    attempt: z.number().int(),
    startedAt: z.string(),
    startedBy: z.string(),
    updatedAt: z.string(),
    error: z.object({ message: z.string(), percent: z.number() }).optional(),
    comparison: z
      .object({
        testSets: z.array(z.string()),
        cases: z.number().int(),
        k: z.number().int(),
        hitAt5: z.tuple([z.number(), z.number()]),
        meanRank: z.tuple([z.number().nullable(), z.number().nullable()]),
        latencyMs: z.tuple([z.number(), z.number()]),
        errors: z.tuple([z.number(), z.number()]),
        verdict: Verdict,
        examples: z.array(
          z.object({
            case: z.string(),
            question: z.string(),
            old: Side,
            new: Side,
            verdict: Verdict,
          }),
        ),
      })
      .optional(),
    comparisonNote: z.string().optional(),
    admissionRunsOutAt: z
      .string()
      .optional()
      .describe(
        'In lockdown, while the switch has open runs: the earliest time one of their admissions runs out',
      ),
    generation: z
      .string()
      .describe('The generation the switch fills; on the knowledge database, g-<yyyymmdd>-<6 hex>'),
    failedDocuments: z
      .number()
      .int()
      .optional()
      .describe('Into the knowledge database: documents of the fill that could not be read in'),
    copy: z
      .object({
        copied: z.number().int(),
        skipped: z.record(z.string(), z.number().int()),
        failed: z.number().int(),
      })
      .optional()
      .describe(
        'A copy into the knowledge database, once filled: documents copied, skipped by reason (no_uuid, same_uuid, no_text) and failed',
      ),
    subset: z
      .number()
      .int()
      .optional()
      .describe('A copy of named documents: how many it names; it compares but is never activated'),
    minimumReasonLength: z.number().int(),
    previousKeptUntil: z.string().optional(),
    canRollback: z.boolean(),
    decision: SwitchDecision.optional(),
  })
  .openapi('EngineSwitch');

const MethodEstimate = z.object({
  available: z.boolean(),
  reason: z.string().optional(),
  costNok: Range,
  durationMinutes: Range,
});
const SwitchEstimate = z
  .object({
    dataset: z.string(),
    from: z.string(),
    to: z.string(),
    estimate: z.literal(true),
    basis: z.object({
      documents: z.number().int(),
      counted: z.boolean(),
      chunks: z
        .number()
        .int()
        .optional()
        .describe(
          'A copy into the knowledge database: chunks, scaled from the first 100 documents',
        ),
      tokens: z.number().int().optional().describe('The same, in tokens to embed'),
    }),
    method: SwitchMethod.optional(),
    copy: MethodEstimate,
    reingest: MethodEstimate,
    embeddings: z
      .array(Embedding)
      .optional()
      .describe('The embedding models the platform serves, for a dataset that has none'),
  })
  .openapi('EngineSwitchEstimate');

const DatasetEngine = z
  .object({
    dataset: z.string(),
    endpoint: z.string(),
    engine: z.string(),
    title: z.string(),
    tech: z.string().optional(),
    builtin: z.boolean(),
    runsAt: z.string(),
    dataLocation: Residency.optional(),
    embedding: Embedding.nullable(),
    capabilities: CapabilitySummary,
    latencyMs: z.number().optional(),
    usedBy: z.array(z.object({ tenant: z.string(), id: z.string(), name: z.string() })),
    canSwitch: z.boolean(),
    retentionDays: z.number().int(),
    activeSwitch: EngineSwitch.optional(),
    previous: z
      .object({
        endpoint: z.string(),
        title: z.string(),
        keptUntil: z.string(),
        switch: z.string(),
      })
      .optional(),
  })
  .openapi('DatasetEngine');

const StartSwitch = z
  .object({
    to: z.string().openapi({ description: 'The knowledge endpoint to move to' }),
    method: SwitchMethod,
    embedding: Embedding.optional(),
    options: z.record(z.string(), z.unknown()).optional(),
    chunking: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "A pipeline's chunking: rebuilds the dataset in a new generation on its own endpoint on the knowledge database, by reingest. Activating saves it on the dataset's pipelines; rolling back saves the earlier one again",
      ),
    documents: z
      .array(z.string())
      .min(1)
      .max(1000)
      .optional()
      .describe(
        'A copy into the knowledge database of these source ids only, to try it out: it deletes nothing and is never activated',
      ),
  })
  .openapi('EngineSwitchStart');

const Upload = z.object({ name: z.string(), size: z.number().int(), type: z.string() });
const UploadResult = z
  .object({
    uploaded: z.array(Upload),
    skipped: z.array(
      z.object({
        name: z.string(),
        reason: z.enum(['unsupported_type', 'too_large', 'empty', 'bad_name']),
      }),
    ),
    run: z
      .string()
      .optional()
      .describe(
        "For a dataset on the knowledge database whose upload pipeline has had a full run that succeeded: the push run that writes the stored files, watched in the pipeline's executions. When the same file already waits in a push, the run is that earlier one. Without it, the files are only stored, and a run of the pipeline reads them.",
      ),
  })
  .openapi('DatasetUploadResult');
const UploadedFile = Upload.extend({ uploadedAt: z.string() }).openapi('DatasetUpload');

const QuestionProposal = z
  .object({
    chunkId: z.string(),
    docNum: z.string().optional(),
    questions: z.array(z.string()),
    provenance: z
      .object({
        model: z.string().optional(),
        promptHash: z.string().optional(),
        generatedAtMs: z.number().int().optional(),
        questionCount: z.number().int().optional(),
      })
      .optional(),
  })
  .openapi('QuestionProposal');
const EnrichmentRow = z.object({
  id: z.string(),
  chunk_id: z.string(),
  doc_num: z.string(),
  question: z.string(),
  model: z.string(),
  generated_at: z.number(),
  prompt_hash: z.string().optional(),
});
const VerifyResult = z
  .object({
    baselineFound: z.boolean().nullable(),
    baselineRank: z.number().nullable(),
    baselineIndex: z.number().int().nullable(),
    enrichedFound: z.boolean(),
    enrichedRank: z.number().nullable(),
    enrichedIndex: z.number().int().nullable(),
    rankDelta: z.number().nullable(),
    positionDelta: z.number().int().nullable(),
    newlyFindable: z.boolean().nullable(),
    matchedQuestion: z.string().nullable(),
    improved: z.boolean().nullable(),
    evalGatePass: z.boolean().nullable(),
    keep: z.boolean(),
    skipped: z.string().optional(),
  })
  .openapi('EnrichmentVerification');

const DiscoveryRule = z
  .object({
    source: z
      .string()
      .openapi({ example: 'azure-deployments' })
      .describe(
        'azure-deployments for an Azure resource, openai-models for GET {openai family base}/models',
      ),
    from: z.string().optional().describe('Another connection to list deployments through'),
    idPrefix: z
      .string()
      .optional()
      .describe(
        'Discovered models get ids <idPrefix>/<deployment>; the connection id when left out',
      ),
    include: z.array(z.string()).optional(),
    exclude: z.array(z.string()).optional(),
    capabilities: z.array(z.enum(capabilities)).optional(),
    apis: ApiBindings.optional().describe(
      'The APIs a discovered deployment binds; a model of another kind than chat binds the API named here for its kind, or the one API of that kind the connection offers',
    ),
    residency: z
      .enum(['norway', 'eu', 'global'])
      .optional()
      .describe(
        'Where the models this rule finds process data; global when left out. An operator can still set one model apart.',
      ),
    models: z
      .record(
        z.string(),
        z.object({
          kind: z.string().optional().describe('The kind of the model, over what the listing says'),
          embed: z
            .object({ dimensions: z.number().int(), maxBatch: z.number().int().optional() })
            .optional()
            .describe(
              'An embedding model is served on the embedding port once its dimensions are set',
            ),
          rerank: z.object({ onFailure: z.enum(['degrade', 'fail']).optional() }).optional(),
        }),
      )
      .optional()
      .describe('Settings for one discovered deployment, by its name'),
  })
  .openapi('DiscoveryRule');
const ModelEndpointFields = {
  baseURL: z
    .string()
    .openapi({ description: 'The provider resource root, HTTPS, without credentials' }),
  auth: z.object({
    kind: z.enum(['api-key', 'bearer']),
    secret: z.string().openapi({ example: 'secret://platform/sigma2-key' }),
    header: z.string().optional(),
  }),
  families: z.record(z.string(), z.string()).openapi({
    description:
      'Each API family the connection offers and its base: a path under baseURL or a full HTTPS URL on the same resource',
    example: { openai: '/openai/v1', anthropic: '/anthropic' },
  }),
  discovery: z.array(DiscoveryRule).optional(),
  allowedHosts: z
    .array(z.string())
    .max(20)
    .optional()
    .openapi({
      description:
        "Hosts besides the connection's own that an answer link of a descriptor may lead to, each with an optional port; only the operator sets them, and a change is audited",
      example: ['files.provider.example'],
    }),
  settings: z
    .record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/), z.string().max(256))
    .optional()
    .openapi({
      description:
        'Non-secret values a descriptor reads as $connection.<name> in headers, the query and module input, never in the host, the path or the body; at most 20, only the operator sets them, and a change is audited',
      example: { keyId: 'AKID-7', region: 'eu-north-1' },
    }),
  keys: z
    .record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,31}$/), z.string())
    .optional()
    .openapi({
      description:
        'Named extra keys, each a platform secret reference; only a descriptor module reaches them, as connection.<name>, and no request carries them; at most 4, only the operator sets them, and a change is audited',
      example: { signing: 'secret://platform/provider-signing-key' },
    }),
  gateway: z.boolean().optional().openapi({
    description:
      'The connection is the AI gateway: every model call sends genki-tenant with the tenant organisation number; only the operator sets it',
  }),
};
const ModelEndpointInput = z
  .object({ id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,62}$/), ...ModelEndpointFields })
  .openapi('ModelEndpointInput');
const ModelEndpointUpdate = z.object(ModelEndpointFields).openapi('ModelEndpointUpdate');
const ApiView = z
  .object({
    id: z.string().openapi({ example: 'openai/responses@1' }),
    kind: z.string(),
    family: z.string(),
    source: z.enum(['built-in', 'bundled', 'uploaded']),
    status: z.enum(['review', 'described', 'typed']),
    units: z
      .array(z.string().regex(unitNamePattern))
      .describe(
        'The units its usage reports, which prices name: the built-in units and any unit its descriptor names',
      ),
    summary: z.string().optional(),
    models: z.array(z.string()).describe('The models that bind it'),
  })
  .openapi('Api');
const ModelEndpointInUse = Problem.extend({
  services: z.array(z.object({ service: z.string(), tenant: z.string(), tenantName: z.string() })),
  models: z.array(z.object({ id: z.string(), tenant: z.string() })),
}).openapi('ModelEndpointInUse');
const PlatformModelInput = z
  .object({
    endpoint: z.string(),
    deployment: z.string(),
    family: z.string().optional(),
    residency: Residency,
    capabilities: z.array(z.enum(capabilities)).optional(),
    apis: ApiBindings.optional().describe(
      'One API per operation kind; kept as it is when left out, and the default chat API of a single-family connection when none is set',
    ),
    options: z.record(z.string(), z.unknown()).optional(),
    enabled: z.boolean().optional(),
  })
  .openapi('PlatformModelInput');
const Price = z.object({ inputPerThousand: z.number(), outputPerThousand: z.number() });
const UnitPrices = z
  .object(Object.fromEntries(priceUnits.map((u) => [u, z.number().min(0).optional()])))
  .catchall(z.number().min(0))
  .describe(
    'Kroner per unit: the built-in units, and any other unit a descriptor names, such as page',
  )
  .openapi('UnitPrices');
const ModelPrices = z
  .record(z.string().regex(operationKindPattern), UnitPrices)
  .describe('Kroner per unit, per operation kind the model binds')
  .openapi('ModelPrices', {
    example: { chat: { 'input-token': 0.0000119, 'output-token': 0.0000952 } },
  });
const PriceInput = z
  .union([ModelPrices, Price])
  .describe(
    'Prices per kind and unit, or a price per 1,000 input and output tokens from before ADR 0048, which is set for every kind the model binds',
  );
const PublicModel = z
  .object({
    id: z.string(),
    name: z.string().describe('A readable name, such as GPT-6 Luna for gpt-6-luna'),
    family: z.string().optional(),
    maker: z
      .string()
      .optional()
      .describe('Who made the model, such as OpenAI: from the catalogue, or from the model name'),
    operator: z
      .object({ name: z.string(), region: z.string().optional() })
      .optional()
      .describe(
        'Who runs the model for genki and where, such as Microsoft Azure in Sweden: the host a gateway deployment names before its colon, else the operator of the connection, else one read from the connection address',
      ),
    gateway: z
      .literal(true)
      .optional()
      .describe('The connection is marked as the AI gateway (ADR 0038)'),
    residency: Residency,
    capabilities: z.array(z.enum(capabilities)),
    operations: z.array(z.string().regex(operationKindPattern)),
    parameters: parameterRules,
    price: Price.nullable(),
    contextWindow: z.number().int().optional().describe('Tokens the model reads at most'),
    releaseDate: z.iso.date().optional().describe('The day the model was released'),
    recommended: z
      .boolean()
      .describe(
        'Listed in the setting models.recommended, or, when that is empty, the model new services start with (services.defaultModel)',
      ),
    candidate: z
      .literal(true)
      .optional()
      .describe('Not released yet: listed only to operators until the quality matrix releases it'),
    available: z
      .boolean()
      .describe(
        "False only with all=true, for a model the tenant's building block policy holds back",
      ),
    reason: z
      .enum(['not_allowed', 'requires_approval'])
      .optional()
      .describe('Why a model is not available: refused by the policy, or waiting for an approval'),
  })
  .openapi('AvailableModel');

const ConversionState = z
  .object({
    conversions: z.array(
      z.object({
        converter: z.string(),
        version: z.string(),
        settings: z.record(z.string(), z.unknown()),
        settingsHash: z.string(),
        derivation: z.object({ name: z.string(), version: z.number().int() }),
        files: z.number().int().describe('Files of the dataset with a conversion of this kind'),
        refused: z.number().int().describe('Of those, files the converter refused'),
      }),
    ),
    textLayerOnly: z
      .number()
      .int()
      .describe(
        'Files with only a text-layer conversion, which a replacement run sends to Docling',
      ),
    short: z
      .number()
      .int()
      .describe("Files whose one kept Docling conversion is cut short, and not this release's"),
    unmeasured: z
      .number()
      .int()
      .describe('Files with a conversion whose page count is not measured yet'),
    failed: z
      .number()
      .int()
      .nullable()
      .describe('Files with an open convert dead letter, each once; null without a job queue'),
  })
  .openapi('ConversionState');

const list = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });

const tenantBase = { path: '/tenants/{tenant}', params: { tenant } };
const operatorBase = { path: '/operator', params: {} };
type Base = typeof tenantBase | typeof operatorBase;
const isTenant = (base: Base) => base.path !== '/operator';
const who = (base: Base, right?: string) =>
  isTenant(base) ? (right ? `needs ${right}` : 'any member of the tenant') : 'operators';
type Refusal = (description: string) => {
  description: string;
  content: Record<string, { schema: z.ZodType }>;
};
const guarded = (base: Base, right?: string, as: Refusal = either) =>
  isTenant(base)
    ? {
        401: as('Not signed in'),
        ...(right ? { 403: as(`Missing the right ${right}`) } : {}),
        404: as('No such tenant for you, or not found'),
      }
    : {
        401: as('Not signed in'),
        403: as('Not an operator'),
        404: as('Not found'),
      };

const withoutNotFound = <T extends object>(base: Base, responses: T) =>
  isTenant(base)
    ? responses
    : Object.fromEntries(Object.entries(responses).filter(([status]) => status !== '404'));

const pipelineRoutes = (base: Base): RouteConfig[] => {
  const scope = isTenant(base) ? "the tenant's own dataset" : 'a platform dataset';
  const root = `${base.path}/datasets/{dataset}/pipelines`;
  const dataset = param('sider');
  const params = (extra: Record<string, z.ZodString> = {}) =>
    z.object({ ...base.params, dataset, ...extra });
  const id = param('nettsider');
  return [
    createRoute({
      method: 'get',
      path: root,
      summary: `Ingestion pipelines of ${scope}, with next scheduled run and backend status (${who(base)})`,
      request: { params: params() },
      responses: {
        200: json(
          z.object({
            data: z.array(ListedPipeline),
            backend: BackendStatus,
            chunking: PipelineChunking,
          }),
          'Pipelines',
        ),
        ...guarded(base),
      },
    }),
    createRoute({
      method: 'get',
      path: `${base.path}/datasets/{dataset}/conversions`,
      summary: `Conversion counts of ${scope} on the knowledge server, per file (${who(base)})`,
      request: { params: params() },
      responses: {
        200: json(ConversionState, 'Counts'),
        ...guarded(base),
        ...(isTenant(base)
          ? { 403: either('The API key does not reach this dataset') }
          : { 404: either('Not found, or not on the knowledge server') }),
        502: either('The knowledge server did not answer'),
        503: either('The knowledge server cannot count conversions yet'),
        504: either('Counting took too long'),
      },
    }),
    createRoute({
      method: 'post',
      path: root,
      summary: `Create an ingestion pipeline on ${scope} (${who(base, 'manage-datasets')}, audited)`,
      request: {
        params: params(),
        headers: ifMatch,
        body: body(PipelineInput),
      },
      responses: {
        201: audited(ScheduledPipeline, 'Created'),
        400: either('Invalid pipeline or missing reason'),
        ...guarded(base, 'manage-datasets'),
        409: either('A pipeline with that id exists, or the version moved'),
        422: either('A Kudos source without document types or start date'),
      },
    }),
    createRoute({
      method: 'get',
      path: `${root}/{id}`,
      summary: `One ingestion pipeline with its next scheduled run (${who(base)})`,
      request: { params: params({ id }) },
      responses: { 200: json(ScheduledPipeline, 'Pipeline'), ...guarded(base) },
    }),
    createRoute({
      method: 'put',
      path: `${root}/{id}`,
      summary: `Change an ingestion pipeline (${who(base, 'manage-datasets')}, audited)`,
      request: {
        params: params({ id }),
        headers: ifMatch,
        body: body(PipelineChange),
      },
      responses: {
        200: audited(ScheduledPipeline, 'Saved'),
        400: either('Invalid pipeline or missing reason'),
        ...guarded(base, 'manage-datasets'),
        409: either('The version moved'),
        422: either('A Kudos source without document types or start date'),
      },
    }),
    createRoute({
      method: 'delete',
      path: `${root}/{id}`,
      summary: `Remove an ingestion pipeline and, on the knowledge database, start the run that deletes the documents only it owns (${who(base, 'manage-datasets')}, audited)`,
      request: { params: params({ id }), headers: reasonHeader },
      responses: {
        200: audited(
          z.object({
            deleted: z.string(),
            execution: z
              .string()
              .optional()
              .describe(
                "The run that deletes the pipeline's documents; it waits for approval when they are more than 50. Left out when the pipeline never ran on the knowledge database",
              ),
          }),
          'Removed',
        ),
        400: either('Missing reason'),
        ...guarded(base, 'manage-datasets'),
        404: either('No such dataset or pipeline'),
        409: either(
          'A run of the pipeline is queued, files pushed to it are being stored, or an engine switch or a delete holds the dataset',
        ),
      },
    }),
    createRoute({
      method: 'get',
      path: `${root}/{id}/estimate`,
      summary: `Estimate how many documents the pipeline source holds (${who(base, 'manage-datasets')})`,
      request: { params: params({ id }) },
      responses: {
        200: json(PipelineEstimate, 'Estimate'),
        ...guarded(base, 'manage-datasets'),
        409: either('This source cannot be estimated'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${base.path}/datasets/{dataset}/source-preview`,
      summary: `Read a file source's columns and first rows, or the fields one page of a website or upload source gives, before saving it, through the same egress guard and byte caps as a run; an upload is read only from this dataset (${who(base, 'manage-datasets')})`,
      request: { params: params(), body: body(SourcePreviewInput) },
      responses: {
        200: json(SourcePreview, 'Columns, first rows and documents, or one page with its fields'),
        ...guarded(base, 'manage-datasets'),
        409: either('This platform cannot read file sources'),
        422: either('Invalid source, or the source could not be read, and why'),
      },
    }),
    createRoute({
      method: 'get',
      path: `${root}/{id}/versions`,
      summary: `Every saved version of a pipeline, oldest first; a removal is the last version and has deleted: true (${who(base)})`,
      request: { params: params({ id }) },
      responses: { 200: json(list(PipelineVersion), 'Versions'), ...guarded(base) },
    }),
    createRoute({
      method: 'post',
      path: `${root}/{id}/execute`,
      summary: `Start an ingestion run now; it continues in the background (${who(base, 'manage-datasets')}, audited)`,
      request: { params: params({ id }), headers: reasonHeader },
      responses: {
        202: audited(Execution, 'Started'),
        400: either('Missing reason'),
        ...guarded(base, 'manage-datasets'),
        404: either('No such dataset or pipeline'),
        409: either('Ingestion is not available for this dataset, or a run is already going'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/{id}/executions/{execution}/cancel`,
      summary: `Stop a running ingestion run (${who(base, 'manage-datasets')}, audited)`,
      request: {
        params: params({ id, execution: param('a1b2c3') }),
        headers: reasonHeader,
      },
      responses: {
        200: audited(Execution, 'The run as it was when cancelled'),
        400: either('Missing reason'),
        ...guarded(base, 'manage-datasets'),
        409: either('No such running run'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/{id}/executions/{execution}/approve`,
      summary: `Approve a run that waits because it would change more than 5 % and more than 50 of its pipeline's documents; it lists the source again and goes on, admitted from now (${who(base, 'manage-datasets')}, audited, locked in lockdown for others than trusted logins)`,
      request: {
        params: params({ id, execution: param('a1b2c3') }),
        headers: reasonHeader,
      },
      responses: {
        200: audited(Execution, 'The run, running, or queued behind an open run of its pipeline'),
        400: either('Missing reason'),
        ...guarded(base, 'manage-datasets'),
        404: either('No such dataset'),
        409: either(
          'The run does not wait for approval, another run of the pipeline is queued, its pipeline is deleted or reads another source, or an engine switch or a delete holds the dataset',
        ),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/{id}/executions/{execution}/redrive`,
      summary: `Send the dead letters of a run that runs as knowledge jobs back, and reopen the run, admitted from now; the worker sends them back within a minute (${who(base, 'manage-datasets')}, audited, locked in lockdown for others than trusted logins)`,
      request: {
        params: params({ id, execution: param('a1b2c3') }),
        headers: reasonHeader,
      },
      responses: {
        202: audited(Execution, 'The run, reopened'),
        400: either('Missing reason, or the run does not run as jobs or has not ended'),
        ...guarded(base, 'manage-datasets'),
        404: either('No such dataset'),
        409: either(
          'The pipeline has another open run, the run is from before its pipeline was deleted, the pipeline of a removal run exists again, or the run wrote to a generation its switch discarded',
        ),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/{id}/executions/{execution}/readmit`,
      summary: `Admit a queued or running run that runs as knowledge jobs again from now; its jobs stay as they are and go on for another 24 hours in lockdown (${who(base, 'manage-datasets')}, audited, locked in lockdown for others than trusted logins)`,
      request: {
        params: params({ id, execution: param('a1b2c3') }),
        headers: reasonHeader,
      },
      responses: {
        200: audited(Execution, 'The run, admitted again'),
        400: either('Missing reason'),
        ...guarded(base, 'manage-datasets'),
        404: either('No such dataset'),
        409: either('The run is not queued or running, or does not run as jobs'),
      },
    }),
    createRoute({
      method: 'get',
      path: `${root}/{id}/executions`,
      summary: `Runs of a pipeline, newest first, with backend status and next scheduled run (${who(base)})`,
      request: { params: params({ id }) },
      responses: {
        200: json(
          z.object({
            data: z.array(Execution),
            backend: BackendStatus,
            nextRunAt: z.string().nullable(),
          }),
          'Runs',
        ),
        ...guarded(base),
      },
    }),
  ];
};

const engineRoutes = (base: Base): RouteConfig[] => {
  const root = `${base.path}/datasets/{id}`;
  const id = param('sider');
  const sid = param('3');
  const params = z.object({ ...base.params, id });
  const switchParams = z.object({ ...base.params, id, sid });
  const failures = guarded(base, 'manage-datasets', problem);
  return [
    createRoute({
      method: 'get',
      path: `${root}/engine`,
      summary: `The search engine behind a dataset, who uses it and any switch in progress (${who(base)})`,
      request: { params },
      responses: { 200: json(DatasetEngine, 'Engine'), ...guarded(base, undefined, problem) },
    }),
    createRoute({
      method: 'get',
      path: `${root}/engine-switches`,
      summary: `Engine switches of an own dataset, newest first (${who(base)})`,
      request: { params },
      responses: {
        200: json(list(EngineSwitch), 'Switches'),
        ...guarded(base, undefined, problem),
      },
    }),
    createRoute({
      method: 'get',
      path: `${root}/engine-switches/estimate`,
      summary: `Estimate cost and time of moving a dataset to another engine (${who(base, 'manage-datasets')})`,
      request: {
        params,
        query: z.object({
          to: z.string(),
          method: SwitchMethod.optional(),
          model: z.string().optional().openapi({ description: 'The embedding model to price' }),
        }),
      },
      responses: {
        200: json(SwitchEstimate, 'Estimate'),
        400: problem('No target engine, or an unknown method'),
        ...failures,
        409: problem('The switch is not possible'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/engine-switches`,
      summary: `Start moving a dataset to another search engine (${who(base, 'manage-datasets')}, audited)`,
      request: { params, headers: reasonHeader, body: body(StartSwitch) },
      responses: {
        202: audited(EngineSwitch, 'Started'),
        400: problem('No target engine, an unknown method, a missing reason, or refused'),
        ...failures,
        409: problem('The switch is not possible, or one is already going'),
      },
    }),
    createRoute({
      method: 'get',
      path: `${root}/engine-switches/{sid}`,
      summary: `One engine switch (${who(base)})`,
      request: { params: switchParams },
      responses: { 200: json(EngineSwitch, 'Switch'), ...guarded(base, undefined, problem) },
    }),
    createRoute({
      method: 'post',
      path: `${root}/engine-switches/{sid}/retry`,
      summary: `Start a failed switch again (${who(base, 'manage-datasets')}, audited)`,
      request: { params: switchParams, headers: reasonHeader },
      responses: {
        202: audited(EngineSwitch, 'Started again'),
        400: problem('A missing reason, or refused'),
        ...failures,
        409: problem('Only a failed switch can be retried'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/engine-switches/{sid}/readmit`,
      summary: `Admit the switch's open runs again from now, so their jobs go on for another 24 hours in lockdown (${who(base, 'manage-datasets')}, audited, locked in lockdown for others than trusted logins)`,
      request: { params: switchParams, headers: reasonHeader },
      responses: {
        200: audited(EngineSwitch, 'Admitted again'),
        400: problem('A missing reason'),
        ...failures,
        409: problem('The switch has no open runs'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/engine-switches/{sid}/cancel`,
      summary: `Stop an open switch and drop what it wrote (${who(base, 'manage-datasets')}, audited)`,
      request: { params: switchParams, headers: reasonHeader },
      responses: {
        200: audited(EngineSwitch, 'Cancelled'),
        400: problem('A missing reason, or refused'),
        ...failures,
        409: problem('The switch is already over'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/engine-switches/{sid}/activate`,
      summary: `Point the dataset at the new engine; the old one is kept for rollback (${who(base, 'manage-datasets')}, audited). The reason must be at least minimumReasonLength long.`,
      request: { params: switchParams, headers: reasonHeader },
      responses: {
        200: audited(EngineSwitch, 'Active'),
        202: audited(
          EngineSwitch,
          'Into the knowledge database: activating; the platform publishes once the refresh runs have succeeded',
        ),
        400: problem('Reason too short, or the change was refused'),
        ...failures,
        409: problem(
          'Not ready, the dataset changed, the engine cannot be opened, or a run of the switch is still open',
        ),
      },
    }),
    createRoute({
      method: 'post',
      path: `${root}/engine-switches/{sid}/rollback`,
      summary: `Point the dataset back at the previous engine while it is kept (${who(base, 'manage-datasets')}, audited)`,
      request: { params: switchParams, headers: reasonHeader },
      responses: {
        200: audited(EngineSwitch, 'Rolled back'),
        400: problem('Reason too short, or the change was refused'),
        ...failures,
        409: problem('Not active, the old engine is gone, or the dataset changed'),
      },
    }),
  ];
};

const catalogRoutes = (base: Base): RouteConfig[] => {
  const kind = z.enum(catalogKinds).openapi({ example: 'knowledge-endpoint' });
  const params = z.object({ ...base.params, kind, id: param('sok') });
  const right = 'manage-datasets for dataset and knowledge-endpoint, otherwise manage-services';
  const writeFailures = {
    400: either('Invalid entry or missing reason'),
    ...guarded(base, isTenant(base) ? right : undefined),
    403: either(isTenant(base) ? `Missing the right ${right}` : 'Not an operator'),
    404: either('Unknown kind, or no such tenant for you'),
    409: either('The version moved, or the entry is in use'),
  };
  const routes: RouteConfig[] = [
    createRoute({
      method: 'get',
      path: `${base.path}/catalog/{kind}/{id}/versions`,
      summary: `Every version of a catalog entry, oldest first (${who(base)})`,
      request: { params },
      responses: { 200: json(list(CatalogVersion), 'Versions'), ...guarded(base) },
    }),
    createRoute({
      method: 'put',
      path: `${base.path}/catalog/{kind}/{id}`,
      summary: `Create or change a catalog entry (${isTenant(base) ? `needs ${right}` : 'operators'}, audited)`,
      request: { params, headers: ifMatch, body: body(CatalogSpec) },
      responses: { 200: audited(CatalogItem, 'Saved'), ...writeFailures },
    }),
    createRoute({
      method: 'delete',
      path: `${base.path}/catalog/{kind}/{id}`,
      summary: `Remove a catalog entry (${isTenant(base) ? `needs ${right}` : 'operators'}, audited)`,
      request: { params, headers: ifMatch },
      responses: {
        200: audited(z.object({ deleted: z.string() }), 'Removed'),
        ...writeFailures,
      },
    }),
  ];
  return isTenant(base)
    ? [
        createRoute({
          method: 'get',
          path: '/tenants/{tenant}/catalog',
          summary:
            'Catalog entries the tenant sees: its own and the shared platform ones (any member of the tenant)',
          request: { params: z.object({ tenant }), query: z.object({ kind: kind.optional() }) },
          responses: {
            200: json(
              z.object({ data: z.array(CatalogItem), tenantKinds: z.array(z.enum(catalogKinds)) }),
              'Entries',
            ),
            ...guarded(base),
          },
        }),
        ...routes,
      ]
    : [
        createRoute({
          method: 'get',
          path: '/operator/catalog/entries',
          summary:
            'Every catalog entry, with the kinds tenants may own and the stored entries left out of the catalog with their reasons (operators)',
          request: {
            query: z.object({ kind: kind.optional(), scope: z.string().optional() }),
          },
          responses: {
            200: json(
              z.object({
                data: z.array(CatalogItem),
                kinds: z.array(z.enum(catalogKinds)),
                tenantKinds: z.array(z.enum(catalogKinds)),
                skipped: z.array(
                  z.object({
                    kind: z.enum(catalogKinds),
                    id: z.string(),
                    problems: z.array(z.object({ path: z.string(), message: z.string() })),
                  }),
                ),
              }),
              'Entries',
            ),
            401: either('Not signed in'),
            403: either('Not an operator'),
          },
        }),
        createRoute({
          method: 'get',
          path: '/operator/catalog/{kind}/{id}',
          summary: 'One catalog entry (operators)',
          request: { params },
          responses: { 200: json(CatalogItem, 'Entry'), ...guarded(base) },
        }),
        ...routes,
      ];
};

const datasetRoutes = (base: Base): RouteConfig[] => {
  const id = param('sider');
  const tenantSide = isTenant(base);
  const item = tenantSide ? DatasetDetail : Dataset;
  return [
    createRoute({
      method: 'get',
      path: `${base.path}/datasets`,
      summary: tenantSide
        ? 'Datasets the tenant sees, with ingestion status and where data is stored (any member of the tenant)'
        : 'Every dataset on the platform, platform datasets with their ingestion status as on a tenant list (operators)',
      request: { params: z.object(base.params) },
      responses: {
        200: json(
          list(
            tenantSide
              ? DatasetListItem
              : z.union([DatasetWithStatus, Dataset.extend(engineFields)]),
          ),
          'Datasets',
        ),
        ...withoutNotFound(base, guarded(base)),
      },
    }),
    createRoute({
      method: 'post',
      path: `${base.path}/datasets`,
      summary: `Create a dataset; without an id one is made from the name (${who(base, 'manage-datasets')}, audited)`,
      request: { params: z.object(base.params), headers: ifMatch, body: body(DatasetInput) },
      responses: {
        201: audited(Dataset, 'Created'),
        400: either('Invalid dataset or missing reason'),
        ...withoutNotFound(base, guarded(base, 'manage-datasets')),
        409: either('A dataset with that id exists, or the connection endpoint-{id} does'),
        422: {
          description: `${endpointNotAllowedType}: the endpoint source's address is not a public https host name (an IP address, a reserved name, user name or password in it, or a host that resolves to a private address)`,
          content: problemContent,
        },
      },
    }),
    createRoute({
      method: 'get',
      path: `${base.path}/datasets/{id}`,
      summary: tenantSide
        ? 'One dataset with ingestion status and the documents the last run skipped (any member of the tenant)'
        : 'One dataset; the id is the full id (operators)',
      request: { params: z.object({ ...base.params, id }) },
      responses: { 200: json(item, 'Dataset'), ...guarded(base) },
    }),
    createRoute({
      method: 'put',
      path: `${base.path}/datasets/{id}`,
      summary: `Change an own dataset; fields left out keep their value (${who(base, 'manage-datasets')}, audited)`,
      request: {
        params: z.object({ ...base.params, id }),
        headers: ifMatch,
        body: body(DatasetChange),
      },
      responses: {
        200: audited(Dataset, 'Saved'),
        400: either('Invalid dataset or missing reason'),
        ...guarded(base, 'manage-datasets'),
        409: either('The version moved'),
      },
    }),
  ];
};

const knowledgeEngineRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/knowledge/engines',
    summary: 'Every search engine kind the platform can talk to, with form schemas (operators)',
    responses: {
      200: json(list(EngineDescription), 'Engines'),
      401: either('Not signed in'),
      403: either('Not an operator'),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/knowledge/engines',
    summary:
      'Search engine kinds the tenant can use: all when it may add its own endpoints, else those of shared endpoints (any member of the tenant)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(list(EngineDescription), 'Engines'),
      401: either('Not signed in'),
      404: either('No such tenant for you'),
    },
  }),
];

const operatorOnly = { 401: problem('Not signed in'), 403: problem('Not an operator') };

const fieldRoutes: RouteConfig[] = [
  createRoute({
    method: 'post',
    path: '/operator/datasets/{dataset}/fields',
    summary:
      "Sends a job that writes new fields on a platform dataset's stored documents, without re-chunking or embedding (operators, with a change reason)",
    request: {
      params: z.object({ dataset: z.string() }),
      headers: reasonHeader,
      body: {
        content: {
          'application/json': { schema: z.object({ fill: z.enum(fieldFills) }) },
        },
      },
    },
    responses: {
      202: json(
        z.object({ dataset: z.string(), fill: z.enum(fieldFills), status: z.literal('sent') }),
        'The job is sent',
      ),
      400: problem('No change reason, or an unknown fill'),
      ...operatorOnly,
      404: problem('No such platform dataset'),
      409: problem('A run of the dataset is open'),
    },
  }),
];

const ComparisonKind = z.enum(['mismatch', 'budget-booking', 'not-in-register']);

const stateRegisterRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/state-register',
    summary:
      "The state's organisation from Enhetsregisteret: when it was last read, and each agency the state accounts book to another ministry (operators)",
    responses: {
      200: json(
        z.object({
          syncedAt: z.string().nullable(),
          lastGood: z.string().nullable(),
          failedNights: z.number().int(),
          units: z.number().int(),
          accountsPeriod: z.string().nullable(),
          same: z.number().int(),
          differences: z.array(
            z.object({
              orgnr: z.string(),
              name: z.string(),
              kind: ComparisonKind,
              registerMinistry: z.string().optional(),
              registerMinistryName: z.string().optional(),
              accountsMinistry: z.string().optional(),
              accountsMinistryName: z.string().optional(),
            }),
          ),
        }),
        'The register and its differences with the state accounts',
      ),
      ...operatorOnly,
    },
  }),
];

const knowledgeEndpointRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/knowledge/endpoints',
    summary: 'Every knowledge endpoint (search engine) with capabilities and use (operators)',
    responses: { 200: json(list(KnowledgeEndpoint), 'Endpoints'), ...operatorOnly },
  }),
  createRoute({
    method: 'get',
    path: '/operator/knowledge/orphans',
    summary:
      'Data on the knowledge server for datasets the catalog has never known, as the nightly check found it; nothing deletes it (operators)',
    responses: {
      200: json(
        list(
          z.object({
            dataset: z.string(),
            generations: z.array(z.string()),
            documents: z.number().int(),
            chunks: z.number().int(),
            lastChange: z.string().optional(),
            checkedAt: z.string(),
          }),
        ),
        'Knowledge data without a catalog entry',
      ),
      ...operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/knowledge/secrets',
    summary: 'Platform secret references endpoints may use; never the values (operators)',
    responses: {
      200: json(
        list(z.object({ ref: z.string(), name: z.string(), updatedAt: z.string().optional() })),
        'Secret references',
      ),
      ...operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/knowledge/endpoints',
    summary:
      'Knowledge endpoints the tenant sees, and the default embedding model (any member of the tenant)',
    request: { params: z.object({ tenant }) },
    responses: {
      200: json(
        z.object({
          data: z.array(KnowledgeEndpoint),
          defaultEmbedding: z
            .object({ model: z.string(), dimensions: z.number().int(), residency: Residency })
            .nullable(),
        }),
        'Endpoints',
      ),
      401: problem('Not signed in'),
      404: problem('No such tenant for you'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/operator/knowledge/endpoints/{id}',
    summary: 'Remove a platform knowledge endpoint no dataset uses (operators, audited)',
    request: { params: z.object({ id: param('search') }), headers: reasonHeader },
    responses: {
      204: empty('Removed'),
      400: problem('Missing reason, or refused'),
      ...operatorOnly,
      404: problem('No such platform endpoint'),
      409: {
        description: 'Datasets still use the endpoint',
        content: { 'application/problem+json': { schema: EndpointInUse } },
      },
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/knowledge/endpoints/test',
    summary: 'Try to reach a knowledge endpoint before saving it; nothing is stored (operators)',
    request: { body: body(CatalogSpec) },
    responses: {
      200: json(EndpointTest, 'Result, also when the endpoint could not be reached'),
      400: problem('The body is not a JSON object'),
      ...operatorOnly,
    },
  }),
];

const uploadRoutes: RouteConfig[] = (() => {
  const params = z.object({ tenant, id: param('opplastet') });
  const failures = {
    401: problem('Not signed in'),
    403: problem('Missing the right manage-datasets'),
    404: problem('No such tenant for you, or no such own dataset'),
  };
  return [
    createRoute({
      method: 'post',
      path: '/tenants/{tenant}/datasets/{id}/uploads',
      summary:
        'Upload files (PDF, Word, text, Markdown, HTML, and Parquet or JSONL for a parquet or jsonl pipeline) to a dataset (needs manage-datasets, audited when a file is stored)',
      request: {
        params,
        headers: reasonHeader,
        body: body(
          z.object({ files: z.array(z.string().openapi({ format: 'binary' })) }),
          'multipart/form-data',
        ),
      },
      description:
        'In a dataset on the knowledge database, the stored files are pushed at once: one push run writes them beside any open run of the pipeline, and the answer names it under run. The upload is refused, and nothing stored, where a run start would be: 403 in lockdown, 409 while the dataset is being deleted or switched to another search engine.',
      responses: {
        201: json(UploadResult, 'What was stored and what was skipped'),
        400: problem('Not multipart/form-data, no files, or a missing reason'),
        ...failures,
        403: problem('Missing the right manage-datasets, or the environment is locked'),
        409: problem('The dataset is being deleted, or switched to another search engine'),
        413: problem('Too many files, or the request is too large'),
      },
    }),
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/datasets/{id}/uploads',
      summary: 'Files uploaded to a dataset (manage-datasets or manage-services)',
      request: { params },
      responses: {
        200: json(list(UploadedFile), 'Files'),
        401: failures[401],
        403: problem('Missing the right manage-datasets or manage-services'),
        404: failures[404],
      },
    }),
    createRoute({
      method: 'get',
      path: '/tenants/{tenant}/datasets/{id}/uploads/{name}',
      summary:
        'Download an uploaded file as it was sent (a person with manage-datasets or manage-services, own datasets only; not audited)',
      description:
        "The bytes as stored, with the file type from its extension, content-disposition attachment, x-content-type-options nosniff and a sandbox content security policy, so the browser saves it and never runs it. A shared dataset's files stay with the organisation that owns it.",
      request: { params: params.extend({ name: param('veileder.pdf') }) },
      responses: {
        200: {
          description: 'The file',
          content: Object.fromEntries(
            [
              'application/pdf',
              'text/plain',
              'text/markdown',
              'text/html',
              'application/vnd.apache.parquet',
              'application/jsonl',
              'application/octet-stream',
            ].map((type) => [type, { schema: z.string().openapi({ format: 'binary' }) }]),
          ),
        },
        401: failures[401],
        403: {
          description: `${uploadPeopleOnlyType}: an API key or system caller; or a person without manage-datasets or manage-services`,
          content: problemContent,
        },
        404: {
          description: `No such tenant for you or no such own dataset; or ${originalNotKeptType}: no file by that name is kept`,
          content: problemContent,
        },
      },
    }),
    createRoute({
      method: 'delete',
      path: '/tenants/{tenant}/datasets/{id}/uploads/{name}',
      summary: 'Remove an uploaded file (needs manage-datasets, audited)',
      description:
        "In a dataset on the knowledge database, the file's document is removed at once by a push run of one, listed in the pipeline's executions; refused as an upload is.",
      request: {
        params: params.extend({ name: param('veileder.pdf') }),
        headers: reasonHeader,
      },
      responses: {
        204: empty('Removed'),
        400: problem('A missing reason'),
        ...failures,
        403: problem('Missing the right manage-datasets, or the environment is locked'),
        409: problem('The dataset is being deleted, or switched to another search engine'),
      },
    }),
  ];
})();

const enrichmentRoutes: RouteConfig[] = (() => {
  const base = '/tenants/{tenant}/datasets/{id}/enrichment/hypothetical-questions';
  const params = z.object({ tenant, id: param('kudos') });
  const failures = {
    401: problem('Not signed in'),
    403: problem('Missing the right manage-datasets'),
    404: problem('No such tenant for you, or no such own dataset'),
    422: problem('Invalid body'),
  };
  return [
    createRoute({
      method: 'post',
      path: `${base}/proposals`,
      summary:
        'Ask a model for questions each chunk answers; nothing is stored (needs manage-datasets)',
      request: { params, body: body(proposeBody) },
      responses: {
        200: json(z.object({ proposals: z.array(QuestionProposal) }), 'Proposals'),
        ...failures,
        502: problem('The model could not propose questions'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${base}/apply`,
      summary:
        'Store proposed questions on their chunks, replacing earlier ones; dryRun shows the rows (needs manage-datasets, audited unless dryRun)',
      request: { params, headers: reasonHeader, body: body(applyBody) },
      responses: {
        200: json(
          z.object({
            applied: z.number().int(),
            chunkIds: z.array(z.string()),
            rows: z.array(EnrichmentRow).optional(),
          }),
          'Applied; rows only on dryRun',
        ),
        400: problem('Refused'),
        ...failures,
        409: problem('The search engine of the dataset has no store for enrichment'),
        502: problem('The questions could not be stored'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${base}/verify`,
      summary:
        'Search with and without the questions and tell whether the chunk got easier to find (needs manage-datasets)',
      request: { params, body: body(verifyBody) },
      responses: {
        200: json(VerifyResult, 'Verdict'),
        ...failures,
        409: problem('The dataset has no such search profile'),
      },
    }),
    createRoute({
      method: 'post',
      path: `${base}/revert`,
      summary:
        'Remove stored questions from a chunk, optionally only one prompt version (needs manage-datasets, audited)',
      request: { params, headers: reasonHeader, body: body(revertBody) },
      responses: {
        200: json(z.object({ reverted: z.number().int(), chunkId: z.string() }), 'Reverted'),
        400: problem('Refused'),
        ...failures,
        409: problem('The search engine of the dataset has no store for enrichment'),
        502: problem('The questions could not be stored'),
      },
    }),
  ];
})();

const ProcessorRecordBody = z
  .object({
    agreement: z.string().describe('Reference to the data processing agreement'),
    subProcessors: z
      .array(z.object({ name: z.string(), location: z.string() }))
      .describe('Sub-processors and where they process data'),
    retention: z
      .object({ days: z.number().int().min(0), note: z.string().optional() })
      .describe('How long the provider keeps what it is sent'),
    providerState: z
      .object({
        allowed: z.boolean(),
        retention: z.object({ days: z.number().int().min(0), note: z.string() }),
      })
      .optional()
      .describe(
        'Whether descriptors may leave objects at the provider, and how long it keeps them',
      ),
  })
  .openapi('ProcessorRecordInput');
const ProcessorRecordView = z
  .object({
    endpoint: z.string(),
    record: ProcessorRecordBody.nullable(),
    by: z.string().optional(),
    at: z.string().optional(),
  })
  .openapi('ProcessorRecord');

const operatorModelRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/apis',
    summary:
      'Every API a model can bind, built-in or described, with its kind, family and the models bound to it (operators)',
    responses: {
      200: json(z.object({ data: z.array(ApiView) }), 'The APIs'),
      ...operatorOnly,
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/model-endpoints/{id}',
    summary:
      'Change a platform connection: its root, credential, API families and discovery rules (operators, audited)',
    request: {
      params: z.object({ id: param('sigma2') }),
      headers: reasonHeader,
      body: body(ModelEndpointUpdate),
    },
    responses: {
      200: audited(CatalogItem, 'Saved'),
      400: problem('Invalid connection, a model would lose its API, or missing reason'),
      ...operatorOnly,
      404: problem('No such platform connection'),
    },
  }),
  createRoute({
    method: 'post',
    path: '/operator/model-endpoints',
    summary: 'Add a platform connection using a platform secret (operators, audited)',
    request: { headers: reasonHeader, body: body(ModelEndpointInput) },
    responses: {
      201: audited(CatalogItem, 'Created'),
      400: problem('Invalid endpoint or missing reason'),
      ...operatorOnly,
      409: problem('The endpoint exists'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/operator/model-endpoints/{id}',
    summary:
      'Remove a platform model endpoint and its catalog models when no service or tenant uses them (operators, audited)',
    request: { params: z.object({ id: param('sigma2') }), headers: reasonHeader },
    responses: {
      204: empty('Removed'),
      400: problem('Missing reason, or refused'),
      ...operatorOnly,
      404: problem('No such platform endpoint'),
      409: {
        description: 'Services or tenants use models from the endpoint',
        content: { 'application/problem+json': { schema: ModelEndpointInUse } },
      },
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/processor-records',
    summary:
      'Every model endpoint with its processor record, or null where it has none (operators)',
    responses: {
      200: json(
        z.object({
          data: z.array(ProcessorRecordView),
          typedCalls: z
            .enum(['warn', 'enforce'])
            .describe(
              'What a chat or decide call with real data does on an endpoint without a record: warn and go on, or be refused (GENAI_PROCESSOR_RECORDS)',
            ),
        }),
        'The endpoints',
      ),
      ...operatorOnly,
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/model-endpoints/{id}/processor-record',
    summary: 'The processor record of a model endpoint (operators)',
    request: { params: z.object({ id: param('sigma2') }) },
    responses: {
      200: json(ProcessorRecordView, 'The record'),
      ...operatorOnly,
      404: problem('The endpoint has no processor record'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/model-endpoints/{id}/processor-record',
    summary:
      'Record the data processing agreement, sub-processors and provider-side retention of a model endpoint (operators, audited). Without one, the endpoint cannot serve a service with real data.',
    request: {
      params: z.object({ id: param('sigma2') }),
      headers: reasonHeader,
      body: body(ProcessorRecordBody),
    },
    responses: {
      200: audited(ProcessorRecordView, 'Recorded'),
      400: problem('Invalid record or missing reason'),
      ...operatorOnly,
      404: problem('No such model endpoint'),
    },
  }),
  createRoute({
    method: 'delete',
    path: '/operator/model-endpoints/{id}/processor-record',
    summary:
      'Remove the processor record of a model endpoint, so it stops serving services with real data (operators, audited)',
    request: { params: z.object({ id: param('sigma2') }), headers: reasonHeader },
    responses: {
      204: empty('Removed'),
      400: problem('Missing reason'),
      ...operatorOnly,
      404: problem('The endpoint has no processor record'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/models/{id}/price',
    summary:
      'Set the prices of a model per operation kind and unit, in kroner per unit (operators, audited). The id may contain slashes.',
    request: {
      params: z.object({ id: param('fake/gpt') }),
      headers: reasonHeader,
      body: body(PriceInput),
    },
    responses: {
      200: audited(
        Price.extend({ id: z.string(), prices: ModelPrices, currency: z.literal('NOK') }),
        'Saved',
      ),
      400: problem('Invalid price or missing reason'),
      ...operatorOnly,
      404: problem('No such model'),
    },
  }),
  createRoute({
    method: 'put',
    path: '/operator/models/{id}',
    summary:
      'Add or change a catalog model on a platform connection; a new one starts as a release candidate (operators, audited). A new id starts with the connection id, or a discovery rule id prefix, and a slash.',
    request: {
      params: z.object({ id: param('sigma2/norallm-7b') }),
      headers: reasonHeader,
      body: body(PlatformModelInput),
    },
    responses: {
      200: audited(
        CatalogItem.extend({ enabled: z.boolean().optional() }),
        'Saved; enabled only when it was sent',
      ),
      400: problem('Invalid model, unknown endpoint or missing reason'),
      ...operatorOnly,
    },
  }),
];

const publicModelRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/models',
    summary:
      'Enabled models the caller may use, with price, filtered by residency, capabilities or the needs of a strategy (any signed-in caller or API key)',
    description:
      "A model the tenant's building block policy refuses or holds for approval is left out, unless all=true, which lists it with available false and a reason. Models another tenant owns are never listed. A model that is not released yet is listed only to operators, marked candidate.",
    request: {
      query: z.object({
        all: z
          .enum(['true', 'false'])
          .optional()
          .openapi({ description: 'true also lists models the tenant may not use yet' }),
        residency: Residency.optional(),
        strategy: z.string().optional(),
        capability: z
          .array(z.enum(capabilities))
          .optional()
          .openapi({ description: 'Repeat for several' }),
      }),
    },
    responses: {
      200: json(list(PublicModel), 'Models'),
      400: problem('Unknown residency (`errors` names `residency`)'),
      401: problem('Invalid or missing API key'),
    },
  }),
];

const operatorCatalogRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/operator/catalog',
    summary:
      'Seed catalog entries that were skipped at start because they were invalid (operators)',
    responses: {
      200: json(z.object({ skipped: z.array(z.string()) }), 'Skipped'),
      ...operatorOnly,
    },
  }),
];

const deleteRoutes: RouteConfig[] = [tenantBase, operatorBase].map((base) =>
  createRoute({
    method: 'delete',
    path: `${base.path}/datasets/{id}`,
    summary: `Delete a dataset: its catalog entry, pipelines, uploads and generations; on the knowledge database the records and partitions stay until the drop job exists (${who(base, 'manage-datasets')}, audited)`,
    request: {
      params: z.object({ ...base.params, id: param('sider') }),
      headers: reasonHeader,
    },
    responses: {
      200: audited(DatasetDeleteResult, 'What was removed and what stays'),
      400: either('A missing reason'),
      ...guarded(base, 'manage-datasets'),
      409: {
        description: `${datasetInUseType}: a published service or an adopted building block reads the dataset, a delete of it is already going, or the catalog refused to remove it; ${datasetRunOpenType}: a run of the dataset is open`,
        content: {
          'application/problem+json': { schema: z.union([DatasetInUse, DatasetRunOpen]) },
        },
      },
    },
  }),
);

const SearchHit = z
  .object({
    id: z.string().describe('The chunk id'),
    document: z.string().optional(),
    title: z.string().optional(),
    url: z.string().optional(),
    position: z.number().int().optional().describe("The chunk's place in its document, from 0"),
    page: z
      .number()
      .int()
      .optional()
      .describe('The first page the chunk is on, when the engine keeps pages'),
    pageEnd: z.number().int().optional().describe('The last page, when it differs from page'),
    score: z.number(),
    text: z.string().describe("The chunk's text"),
    fields: z.record(z.string(), z.unknown()).describe("The document's and chunk's fields"),
  })
  .openapi('DatasetSearchHit');

const DatasetSearchAnswer = z
  .object({
    dataset: z.string().describe('The dataset searched, aliases resolved'),
    profile: z.string().describe('The search profile used'),
    filters: z.record(z.string(), z.unknown()).describe('The filters applied, as sent'),
    limit: z.number().int(),
    found: z.number().int().optional().describe('How many matched, when the engine counts'),
    warning: z.string().optional(),
    tookMs: z.number().int().describe('How long the search took'),
    hits: z.array(SearchHit).describe('In rank order; empty when a filter matches nothing'),
  })
  .openapi('DatasetSearchAnswer');

const searchRoutes: RouteConfig[] = [tenantBase, operatorBase].map((base) =>
  createRoute({
    method: 'post',
    path: `${base.path}/datasets/{id}/search`,
    summary: isTenant(base)
      ? "Search a dataset in the tenant's catalogue as a service run searches it, without a chat model call (needs manage-services or manage-datasets; not audited)"
      : 'Search a platform dataset as a service run searches it, without a chat model call (operators; not audited)',
    description:
      "One query through the dataset's knowledge port: the same filter checks, limit cap and timeout as a service's search. A filter that matches nothing answers no hits and is never retried without the filter. The query embeds for a vector search, so the route is closed in lockdown. The query is not logged.",
    request: {
      params: z.object({ ...base.params, id: param('digdir/kudos') }),
      body: body(datasetSearchBody),
    },
    responses: {
      200: json(DatasetSearchAnswer, 'The hits and what was searched'),
      ...guarded(base),
      ...(isTenant(base)
        ? {
            403: either(
              "An API key, missing both manage-services and manage-datasets, the tenant's block policy does not allow the dataset, or the kernel refused the search",
            ),
          }
        : {}),
      422: either(
        'A filter on a field the dataset does not declare or of the wrong type, an unknown profile, or a bad body',
      ),
      429: either("The organisation's monthly token quota is used up"),
      502: either('The search engine failed'),
      504: either(
        'A search on the knowledge database took longer than the timeout; other engines answer 502',
      ),
    },
  }),
);

const typedProblem = (type: string, description: string) => ({
  description,
  content: {
    'application/problem+json': { schema: Problem.extend({ type: z.literal(type) }) },
  },
});

const OriginalFile = z
  .object({
    name: z.string().describe('The file name; download it from .../uploads/{name}'),
    size: z.number().int(),
    type: z.string(),
  })
  .openapi('DatasetOriginalFile');

const DatasetDocument = z
  .object({
    id: z.string().describe('The document id'),
    title: z.string().optional(),
    url: z.string().optional().describe("The public source link, by the dataset's link rule"),
    fields: z.record(z.string(), z.unknown()).describe("The document's fields"),
    original: OriginalFile.optional().describe(
      "The uploaded file the document was read from, for the organisation's own datasets while the file is kept",
    ),
    status: z
      .enum(['indexed', 'failed', 'pending'])
      .describe(
        "indexed: in the search engine; failed: skipped or failed in the dataset's latest run; pending: an uploaded file not indexed yet",
      ),
    chunkCount: z
      .number()
      .int()
      .optional()
      .describe("The document's chunks, when the engine keeps the count (total_chunks)"),
    reason: z
      .string()
      .optional()
      .describe('A failed document: the skip reason, such as no_text, or failed'),
  })
  .openapi('DatasetDocument');

const DocumentChunk = z
  .object({
    id: z.string(),
    position: z.number().int().optional(),
    page: z.number().int().optional(),
    pageEnd: z.number().int().optional(),
    heading: z
      .string()
      .optional()
      .describe(
        'The innermost heading of the section the chunk is cut from. A chunk of a file read by section, such as a Word file or a web page, has a heading and no page',
      ),
    text: z.string(),
  })
  .openapi('DatasetDocumentChunk');

const DatasetDocumentDetail = DatasetDocument.extend({
  excerpt: z
    .string()
    .optional()
    .describe(
      `The start of the document, at most ${documentExcerptLength} characters, when the engine reads passages in order`,
    ),
  chunks: z
    .array(DocumentChunk)
    .optional()
    .describe('The chunks at the positions asked for with chunks=from-to, in order'),
}).openapi('DatasetDocumentDetail');

const documentFileProblem = (description: string) => ({
  description,
  content: {
    'application/problem+json': {
      schema: Problem.extend({
        type: z.literal(datasetDocumentFileType),
        reason: z.enum([...pdfRefusals, 'unavailable']),
      }),
    },
  },
});

const partKind = z.enum(partKinds);
const maybeInt = z.number().int().nullable();
const partSpan = {
  start: maybeInt.describe("Where it starts in the conversion's text, in characters"),
  end: maybeInt,
};

const DatasetDocumentParts = z
  .object({
    dataset: z.string().describe('The dataset, aliases resolved'),
    document: z.string(),
    title: z.string().optional(),
    chunking: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('How the active index was cut, as its pipeline said then'),
    file: z.number().int().describe('The file the page is of'),
    files: z.array(
      z.object({
        number: z.number().int(),
        name: z.string().optional().describe('The PDF’s file name, when genki can give the PDF'),
        sha256: z.string().nullable().describe('The bytes genki read; null when not stored'),
        source: z.enum(partsSources),
        conversion: z
          .object({
            converter: z.string(),
            version: z.string(),
            derivation: z.string(),
            derivationVersion: z.number().int(),
          })
          .optional()
          .describe('The reader that read the file, and what made parts of it'),
        units: z.number().int().optional().describe('Pages or sections'),
        unitKind: z.enum(['page', 'section']).optional(),
        parts: z.number().int().optional(),
        chunks: z.number().int().describe('The file’s chunks in the active index'),
        positions: z.array(z.number().int()).describe('The first and last chunk’s position'),
        pdf: z
          .object({ available: z.boolean(), reason: z.enum(pdfRefusals).optional() })
          .optional()
          .describe('Whether .../file gives its PDF, or why not'),
      }),
    ),
    unit: z
      .object({
        unit: z.number().int(),
        kind: z.enum(['page', 'section']),
        label: z.string().nullable().describe('The number printed on the page'),
        width: z.number().nullable().describe('In points; a region’s box is within it'),
        height: z.number().nullable(),
        chunksCut: z.boolean().optional().describe('The page has more chunks than one read gives'),
        next: z.number().int().optional().describe('More parts: ask again with from set to this'),
        parts: z.array(
          z.object({
            key: z.string().describe('Names the part within the document'),
            seq: z.number().int().optional().describe('Its number in reading order'),
            kind: partKind,
            level: maybeInt.describe('A heading’s level'),
            layer: z.enum(partLayers).describe('furniture is a page header or footer'),
            headingPath: z.array(z.string()),
            text: z.string(),
            html: z.string().optional().describe('A table with merged cells, as a sanitised table'),
            ...partSpan,
            regions: z
              .array(z.record(z.string(), z.unknown()))
              .describe('Where it stands: unit, box from the top left, and its text there'),
            searched: z
              .boolean()
              .optional()
              .describe('Whether a chunk holds it; left out when the index does not tell'),
            chunks: z
              .array(
                z.object({
                  id: z.string(),
                  position: z.number().int(),
                  start: z.number().int().optional(),
                  end: z.number().int().optional(),
                }),
              )
              .describe('Every chunk it was cut into, with the span of text each took'),
          }),
        ),
        chunks: z
          .array(
            z.object({
              id: z.string(),
              position: z.number().int(),
              text: z.string(),
              contextLine: z.string().nullable().describe('The line search reads before the text'),
              headingPath: z.array(z.string()),
              pageFrom: maybeInt,
              pageTo: maybeInt,
              metadata: z.record(z.string(), z.unknown()),
              seqFrom: maybeInt,
              seqTo: maybeInt,
              textStart: maybeInt,
              textEnd: maybeInt,
              parts: z
                .array(
                  z.object({
                    key: z.string(),
                    kind: partKind,
                    level: maybeInt,
                    unit: z.number().int(),
                    text: z.string().describe('The start of its text'),
                  }),
                )
                .describe('The parts in it, also those on other pages'),
            }),
          )
          .describe('The chunks the page’s parts are in'),
      })
      .optional(),
  })
  .openapi('DatasetDocumentParts');

const documentsOrder =
  "Documents come in a fixed order, the same for every page: by document id on the knowledge database, and in the engine's own order on another engine.";

const documentRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/datasets/{id}/documents',
    summary:
      "One page of the documents in a dataset in the tenant's catalogue (a person with manage-datasets or manage-services; not audited)",
    description: `The tenant's own datasets, the platform datasets shared with it and the datasets other organisations opened to all (searchScope all), by id or alias, read through the dataset's knowledge port. No model is called. ${documentsOrder}`,
    request: {
      params: z.object({ tenant, id: param('digdir/kudos') }),
      query: z.object({
        limit: z
          .string()
          .optional()
          .describe(`1 to ${maxDocumentsLimit}, default 50; more is refused, not cut`),
        offset: z
          .string()
          .optional()
          .describe(
            'Documents to skip, default 0; a multiple of limit, since some engines read in whole pages',
          ),
        filters: z
          .string()
          .optional()
          .describe(
            'A JSON object in the shape a search takes, on the fields the dataset declares as filters, such as {"type":"veileder","year":{"gte":2020}}; found counts the matching documents',
          ),
        query: z
          .string()
          .optional()
          .describe(
            `Searches the documents, at most ${maxDocumentQueryLength} characters, when listing.query is true: on the knowledge database their titles and the values of the dataset's declared filter fields other than the document id; for failed and pending documents it matches the id or file name`,
          ),
        sort: z
          .enum(documentSortKeys)
          .optional()
          .describe('Sorts indexed documents by a key listing.sort names; others answer 422'),
        order: z.enum(['asc', 'desc']).optional().describe('The sort order, asc by default'),
        status: z
          .enum(['indexed', 'failed', 'pending', 'all'])
          .optional()
          .describe(
            'Which documents to list, indexed by default; failed and pending take only query, limit and offset; all lists failed, then pending, then indexed documents, and filters and sort apply to the indexed ones only, so filters leave out the failed and pending',
          ),
      }),
    },
    responses: {
      200: json(
        z
          .object({
            dataset: z.string().describe('The dataset, aliases resolved'),
            limit: z.number().int(),
            offset: z.number().int(),
            found: z
              .number()
              .int()
              .optional()
              .describe('All documents that match the filters, when the engine counts'),
            total: z
              .number()
              .int()
              .describe(
                "All documents that match: found, else the dataset's document count when nothing narrows the list, else an estimate from the pages read",
              ),
            totalExact: z.boolean().describe('False when total is an estimate'),
            status: z.enum(['indexed', 'failed', 'pending', 'all']),
            statusCounts: z
              .object({
                indexed: z.number().int().nullable(),
                failed: z.number().int(),
                pending: z.number().int(),
              })
              .describe(
                "Documents per status in the whole dataset; failed and pending count only in the organisation's own datasets",
              ),
            listing: z
              .object({
                query: z.boolean(),
                sort: z.array(z.enum(documentSortKeys)),
              })
              .describe(
                'What the engine can do with the list: search it, and the sort keys; no built-in engine sorts yet',
              ),
            query: z.string().optional(),
            sort: z
              .object({ key: z.enum(documentSortKeys), order: z.enum(['asc', 'desc']) })
              .optional(),
            filters: z
              .record(z.string(), z.unknown())
              .optional()
              .describe('The filters applied, as sent'),
            documents: z.array(DatasetDocument),
          })
          .openapi('DatasetDocumentsPage'),
        'One page of documents',
      ),
      401: either('Not signed in'),
      403: {
        description: `${datasetDocumentsPeopleOnlyType}: an API key or system caller; or a person without manage-datasets or manage-services`,
        content: problemContent,
      },
      404: either("No such tenant for you, or no such dataset in the tenant's catalogue"),
      422: {
        description:
          'A limit or offset out of range, filters that are not a JSON object or name a field the dataset does not declare, a query or sort the engine cannot do, or an engine that cannot list documents',
        content: {
          'application/problem+json': {
            schema: z.union([
              Problem,
              Problem.extend({ type: z.literal(datasetDocumentsUnsupportedType) }),
            ]),
          },
        },
      },
      502: typedProblem(
        datasetDocumentsFailedType,
        'The search engine failed; its error text is never passed on',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/datasets/{id}/documents/{doc}',
    summary:
      "One document in a dataset in the tenant's catalogue, with the start of its text (a person with manage-datasets or manage-services; not audited)",
    description:
      "The same datasets as the list: the tenant's own, the platform datasets shared with it and those other organisations opened to all. Read through the dataset's knowledge port by the document's id. No model is called.",
    request: {
      params: z.object({ tenant, id: param('digdir/kudos'), doc: param('dok-2') }),
      query: z.object({
        chunks: z
          .string()
          .optional()
          .describe('Positions to read as from-to, such as 0-9, at most 50; adds chunks'),
      }),
    },
    responses: {
      200: json(DatasetDocumentDetail, 'The document'),
      401: either('Not signed in'),
      403: {
        description: `${datasetDocumentsPeopleOnlyType}: an API key or system caller; or a person without manage-datasets or manage-services`,
        content: problemContent,
      },
      404: {
        description: `No such tenant for you or no such dataset in the tenant's catalogue; or ${datasetDocumentNotFoundType}: the dataset has no document with that id`,
        content: problemContent,
      },
      422: {
        description: `A chunks range that is not from-to with at most 50 positions, or ${datasetDocumentsUnsupportedType}: the engine cannot list documents or read passages in order`,
        content: problemContent,
      },
      502: typedProblem(
        datasetDocumentsFailedType,
        'The search engine failed; its error text is never passed on',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/datasets/{id}/documents/{doc}/parts',
    summary:
      'One page or section of the parts genki split a document into, and the chunks they were cut into (a person with manage-datasets or manage-services)',
    description: `The same datasets as the list. The parts and the reader's name come from what the active index stored; source says how: index, the parts the chunks were cut from; newest, the newest stored parts of the same file, where the index was cut page by page; pages, the file's plain text, one part a page; chunks, parts made from the chunks themselves, ${chunksPerSection} chunks to a section. One read gives at most ${maxDocumentParts} parts or ${maxDocumentPartsCharacters} characters of them, and next says where to go on; a single longer part is given whole. Chunks have the same limits, and chunksCut says when some are left out. No model is called. A folder file's path is never in the answer.`,
    request: {
      params: z.object({ tenant, id: param('digdir/kudos'), doc: param('dok-2') }),
      query: z.object({
        file: z.string().optional().describe("The file's number in files, 1 by default"),
        unit: z
          .string()
          .optional()
          .describe('The page or section, counted from 1 whatever number is printed on it'),
        from: z.string().optional().describe("The part to go on from: the last answer's next"),
      }),
    },
    responses: {
      200: json(DatasetDocumentParts, 'The page or section, without unit when the file has none'),
      401: either('Not signed in'),
      403: {
        description: `${datasetDocumentsPeopleOnlyType}: an API key or system caller; or a person without manage-datasets or manage-services`,
        content: problemContent,
      },
      404: {
        description: `No such tenant for you or no such dataset in the tenant's catalogue; or ${datasetDocumentNotFoundType}: the dataset has no document with that id`,
        content: problemContent,
      },
      422: {
        description: `A file, unit or from that is not a whole number in range, or ${datasetDocumentsUnsupportedType}: the engine cannot give out documents`,
        content: problemContent,
      },
      502: typedProblem(
        datasetDocumentsFailedType,
        'The search engine failed; its error text is never passed on',
      ),
      503: typedProblem(
        datasetPartsNotReadyType,
        'The knowledge database cannot read parts until the worker has updated it; try again in a little while',
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/datasets/{id}/documents/{doc}/file',
    summary:
      "A document file's PDF, to draw its parts on (a person with manage-datasets or manage-services)",
    description:
      "The organisation's own uploaded PDF, or a PDF the document's record lists on an address genki may fetch from (GENAI_DOCUMENT_FILE_ORIGINS). Files of at most 50 MiB. The bytes can be newer than the ones genki read: compare their SHA-256 with the file's sha256 in the parts answer before drawing on them.",
    request: {
      params: z.object({ tenant, id: param('digdir/kudos'), doc: param('dok-2') }),
      query: z.object({
        file: z
          .string()
          .optional()
          .describe("The file's number in the parts answer's files, 1 by default"),
      }),
    },
    responses: {
      200: {
        description: 'The PDF',
        content: { 'application/pdf': { schema: z.string().openapi({ format: 'binary' }) } },
      },
      401: either('Not signed in'),
      403: {
        description: `${datasetDocumentsPeopleOnlyType}: an API key or system caller; or a person without manage-datasets or manage-services`,
        content: problemContent,
      },
      404: {
        description: `No such tenant for you or no such dataset in the tenant's catalogue; ${datasetDocumentNotFoundType}: the dataset has no document with that id; or ${datasetDocumentFileType}: no PDF for it, with why in reason`,
        content: problemContent,
      },
      413: documentFileProblem('The file is over 50 MiB'),
      422: {
        description: `A file that is not a whole number in range, or ${datasetDocumentsUnsupportedType}: the engine cannot give out documents`,
        content: problemContent,
      },
      502: {
        description: `${datasetDocumentFileType}: the source did not give a PDF of at most 50 MiB; or ${datasetDocumentsFailedType}: the search engine failed`,
        content: problemContent,
      },
      503: typedProblem(
        datasetPartsNotReadyType,
        'The knowledge database cannot read parts until the worker has updated it; try again in a little while',
      ),
    },
  }),
];

const operatorDocumentRoutes: RouteConfig[] = documentRoutes.map((route) => ({
  ...route,
  path: route.path.replace('/tenants/{tenant}/', '/operator/'),
  summary: (route.summary ?? '')
    .replace("in the tenant's catalogue", 'that belongs to the platform')
    .replace(/\(a person with[^)]*\)$/, '(operators; not audited)'),
  description: `Platform datasets only, without a content reason: an organisation's dataset answers 404 here and is read through its own route. One shared with listed organisations is read as the first of them. Otherwise as ${route.path}.`,
  request: {
    ...route.request,
    params: route.path.includes('{doc}')
      ? z.object({ id: param('digdir/kudos'), doc: param('dok-2') })
      : z.object({ id: param('digdir/kudos') }),
  },
  responses: {
    ...route.responses,
    403: either('Not an operator'),
    404: route.path.includes('{doc}')
      ? {
          description: `No such platform dataset; ${datasetDocumentNotFoundType}: it has no document with that id${route.path.endsWith('/file') ? `; or ${datasetDocumentFileType}: no PDF for it, with why in reason` : ''}`,
          content: problemContent,
        }
      : either('No such platform dataset'),
  },
}));

const routeGroups: Record<string, RouteConfig[]> = {
  config: [
    ...catalogRoutes(operatorBase),
    ...catalogRoutes(tenantBase),
    ...knowledgeEngineRoutes,
    ...datasetRoutes(operatorBase),
    ...datasetRoutes(tenantBase),
    ...pipelineRoutes(operatorBase),
    ...fieldRoutes,
    ...pipelineRoutes(tenantBase),
  ],
  'knowledge-endpoints': knowledgeEndpointRoutes,
  'state-register': stateRegisterRoutes,
  'engine-switches': [...engineRoutes(tenantBase), ...engineRoutes(operatorBase)],
  'dataset-uploads': uploadRoutes,
  'dataset-delete': deleteRoutes,
  'dataset-search': [...searchRoutes, ...documentRoutes, ...operatorDocumentRoutes],
  'dataset-enrichment': enrichmentRoutes,
  'operator-models': operatorModelRoutes,
  'operator-catalog': operatorCatalogRoutes,
  models: publicModelRoutes,
};

export const datasetRouteGroups: Record<string, RouteConfig[]> = Object.fromEntries(
  Object.entries(routeGroups).map(([group, routes]) => [group, withContentReasons(routes)]),
);

export const datasetDocRoutes: RouteConfig[] = Object.values(datasetRouteGroups).flat();

interface DocumentedApp {
  openAPIRegistry?: { registerPath(route: RouteConfig): void };
}

export const documentDatasetRoutes = (app: unknown, mounted: readonly string[]) => {
  const registry = (app as DocumentedApp).openAPIRegistry;
  if (!registry) return;
  for (const group of mounted)
    for (const route of datasetRouteGroups[group] ?? []) registry.registerPath(route);
};
