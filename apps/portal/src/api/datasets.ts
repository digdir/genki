import type { DocumentPartsData, PartsPlace } from '@genai/ui-blocks/document-parts';
import type { ApiContext } from '../api';
import { ApiError } from './error';
import type { Problem, Residency } from '../types';

export type DatasetSourceKind =
  | 'website'
  | 'upload'
  | 'kudos'
  | 'folder'
  | 'database'
  | 'parquet'
  | 'jsonl'
  | 'cellar'
  | 'stortinget'
  | 'endpoint'
  | 'none';
export type SearchScope = 'tenant' | 'all';
export type Schedule = 'none' | 'daily' | 'weekly';
export type SkipReason =
  | 'unsupported_type'
  | 'no_text'
  | 'no_chunks'
  | 'conversion_failed'
  | 'outside_access'
  | 'too_large'
  | 'unreachable'
  | 'not_consolidated'
  | (string & {});

export interface SkippedDocument {
  document: string;
  reason: SkipReason;
}

export type ExecutionStatus =
  'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export const openStatuses: readonly ExecutionStatus[] = ['queued', 'running', 'waiting'];

export const isOpen = (run: { status: ExecutionStatus } | null | undefined) =>
  !!run && openStatuses.includes(run.status);

export interface LastExecution {
  status: ExecutionStatus;
  startedAt: string;
  endedAt: string | null;
  stored: number | null;
  skipped: number | null;
}

export type LicenceStatus = 'licensed' | 'terms' | 'unknown';

/** A dataset's licence (#1440); the API adds label for a licence address it knows. */
export interface DatasetLicence {
  status: LicenceStatus;
  url?: string;
  note?: string;
  credit?: { text: { nb: string; en?: string }; licence?: string; url?: string };
  label?: string;
}

export interface DatasetSourceOwner {
  name: string;
  orgNumber?: string;
}

export interface DatasetView {
  id: string;
  fullId: string;
  name: string;
  aliases?: string[];
  description?: string;
  scope?: string;
  editable?: boolean;
  residency?: Residency;
  effectiveResidency?: Residency;
  index?: { endpoint?: string; collections?: Record<string, string> };
  facets?: string[];
  filters?: Record<string, unknown>;
  source: DatasetSourceKind;
  state?:
    'needs-pipeline' | 'configured' | 'running' | 'ready' | 'degraded' | 'paused' | 'external';
  documents: number | null;
  chunks: number | null;
  lastExecution: LastExecution | null;
  nextRunAt: string | null;
  updatedAt?: string | null;
  owner?: { tenant: string; name: string | null };
  usedByCount?: number;
  searchScope?: SearchScope;
  valueTypes?: Record<string, 'string' | 'integer'>;
  licence?: DatasetLicence;
  sourceOwner?: DatasetSourceOwner;
}

export interface DatasetReader {
  kind: 'service' | 'adoption';
  tenant: string;
  id: string;
  name: string;
  addedAt?: string;
  addedBy?: string;
  addedByName?: string;
}

export interface EndpointEngine {
  engine?: string;
  engineTitle?: string;
}

export interface DatasetEffective extends EndpointEngine {
  endpoint: string;
  generation?: string;
  version: number;
  fromSeed: boolean;
  expected?: EndpointEngine & {
    endpoint: string;
    generation?: string;
    version: number;
    at: string;
  };
}

export interface DatasetDetailView extends DatasetView {
  effective?: DatasetEffective;
  skipped?: SkippedDocument[];
  usedBy?: DatasetReader[];
}

export interface DatasetDeleteResult {
  deleted: string;
  removed: {
    catalogEntry: true;
    pipelines: string[];
    uploads: string[];
    generations: string[];
    endpoint?: string;
    secret?: string;
    /** A dataset on the knowledge database, whose records a drop job removes; absent from an older API. */
    knowledgeRecords?: boolean;
  };
  kept: { knowledgeRecords: boolean; generations: string[] };
}

/** A slice of KUDOS; `profile` and `startingPage` are set in JSON only and kept as stored. */
export interface KudosSource {
  kind: 'kudos';
  types: string[];
  since?: string;
  until?: string;
  orgs?: string[];
  documents?: string[];
  profile?: 'prod' | 'preprod';
  startingPage?: number;
}

/** The fields a source reads from each HTML page: meta tags, printed labels and CSS selectors (issue 1438). */
export interface PageFieldSource {
  meta?: string[];
  labels?: Record<string, string>;
  select?: Record<string, string>;
}

export type PipelineSource =
  | ({
      kind: 'website';
      sitemap: string;
      include: string[];
      exclude: string[];
      baseUrl?: string;
      /** Seconds between requests to the site, 1 to 60; left out, one a second. */
      pace?: number;
    } & PageFieldSource)
  | ({ kind: 'upload' } & PageFieldSource)
  | KudosSource
  | ParquetSource
  | JsonlSource;

/** A stored metadata column: its name, or the column stored under another name. */
export type ParquetMetadataField = string | { column: string; as: string };

/** The mapping of a Parquet source; the form shows the fields and keeps the rest as stored. */
export interface ParquetMapping {
  fields: {
    id: string;
    title: string;
    text: string[];
    url?: string;
    date?: string;
    year?: string;
    metadata?: ParquetMetadataField[];
    constants?: Record<string, string>;
  };
  filter?: unknown[];
  maxRows?: number;
  lookups?: unknown[];
}

/** Where a Parquet table is read from: Hugging Face, an https URL or a file uploaded to the dataset. */
export interface ParquetLocation {
  kind: 'parquet';
  huggingface?:
    | { dataset: string; file: string; revision?: string }
    | { dataset: string; table: string; files: string | string[]; revision?: string };
  url?: string;
  urls?: string[];
  table?: string;
  upload?: { name: string };
  maxBytes?: number;
}

export interface ParquetSource extends ParquetLocation {
  mapping: ParquetMapping;
}

/** Where a JSONL file is read from: an https URL or a .jsonl file uploaded to the dataset. */
export interface JsonlLocation {
  kind: 'jsonl';
  url?: string;
  upload?: { name: string };
  maxBytes?: number;
}

/** A JSONL source maps each line's keys as a Parquet source maps columns, without lookups. */
export interface JsonlSource extends JsonlLocation {
  mapping: ParquetMapping;
}

/** A file the column form reads: a Parquet table or a JSONL file. */
export type TableLocation = ParquetLocation | JsonlLocation;
export type TableSource = ParquetSource | JsonlSource;

/** A file source's columns and first rows, read by the API as a run would (issue 1441). */
export interface SourcePreview {
  file: string;
  files: number;
  columns: { name: string; type: string }[];
  rowCount?: number;
  rows: Record<string, unknown>[];
  missing: string[];
  documents: {
    sourceId: string;
    title: string;
    markdown: string;
    url?: string;
    fields: Record<string, unknown>;
    skip?: 'no_text' | 'too_large';
  }[];
  /** A JSONL file's lines a run would refuse, by number and why (issue 1742). */
  refused?: { line: number; reason: string }[];
  /** A JSONL preview stopped before the file's end, so a key in `missing` may be on a later line. */
  sampled?: boolean;
  /** The first pages a website source reads, or only the page tried (issue 1438). */
  pages?: string[];
}

/** A website or upload source with the page to try its fields on; a website may leave it out. */
export type PagePreviewSource = Extract<PipelineSource, { kind: 'website' | 'upload' }> & {
  page?: string;
};

export interface PipelineInput {
  name: string;
  source: PipelineSource;
  schedule: Schedule;
  /** Off: no scheduled or manual run starts, and the documents stay (issue 1436). */
  enabled?: boolean;
}

export interface PipelineView {
  id: string;
  version: number;
  spec: PipelineInput & Record<string, unknown>;
  /** Whether a run would start, and the API's reason when not, in the person's language. */
  availability?: { available: boolean; reason?: string };
  /** The run settings the dataset's engine reads; absent from an older API (issue 1439). */
  settings?: {
    maxDocumentFailures: { available: boolean };
    phrases: { available: boolean; reason?: string };
  };
}

export interface ExecutionView {
  id: string;
  status: ExecutionStatus;
  startedAt: string;
  endedAt?: string;
  startedBy?: string;
  startedByName?: string;
  error?: string;
  /** In lockdown, on a queued or running run not being cancelled: when its admission runs out. */
  admissionRunsOutAt?: string;
  /** Set once someone asked to cancel the run; it ends with its jobs. */
  cancelRequestedAt?: string;
  /** A push run: the files of one upload or delete, written beside the pipeline's runs. */
  push?: boolean;
  report?: {
    stored: number;
    skipped: number | SkippedDocument[];
    skippedDocuments?: SkippedDocument[];
    failed: string[];
    failedDocuments?: number;
  };
  runsAsJobs?: boolean;
}

export interface ExecutionsView {
  data: ExecutionView[];
  nextRunAt?: string | null;
}

export interface UploadedFile {
  name: string;
  size: number;
  type: string;
}

export interface UploadResult {
  uploaded: UploadedFile[];
  skipped: { name: string; reason: SkipReason }[];
  /** The push run that writes the files, for a dataset on the knowledge database. */
  run?: string;
}

export type EndpointAuth = { kind: 'api-key'; apiKey: string; header?: string } | { kind: 'none' };

export interface EndpointSource {
  url: string;
  auth: EndpointAuth;
}

export interface NewDatasetSpec {
  name: string;
  description?: string;
  endpoint: string;
  residency: Residency;
  embedding?: { model: string; dimensions: number };
  searchScope?: SearchScope;
}

export interface NewEndpointDataset {
  name: string;
  description?: string;
  residency: Residency;
  searchScope: SearchScope;
  endpointSource: EndpointSource;
}

export interface DatasetChange {
  name?: string;
  aliases?: string[];
  description?: string;
  searchScope?: SearchScope;
  residency?: Residency;
  filters?: Record<string, string | string[]>;
  facets?: string[];
  valueTypes?: Record<string, 'string' | 'integer'>;
  licence?: Omit<DatasetLicence, 'label'> | null;
  sourceOwner?: DatasetSourceOwner | null;
}

export interface OriginalFile {
  name: string;
  size: number;
  type: string;
}

export type DocumentStatus = 'indexed' | 'failed' | 'pending';
export type DocumentListStatus = DocumentStatus | 'all';
export type DocumentSortKey = 'title' | 'year' | 'updated';
export type SortOrder = 'asc' | 'desc';

export interface DatasetDocument {
  id: string;
  title?: string;
  url?: string;
  fields: Record<string, unknown>;
  original?: OriginalFile;
  status: DocumentStatus;
  chunkCount?: number;
  reason?: SkipReason;
}

export interface DocumentListing {
  query: boolean;
  sort: DocumentSortKey[];
}

export interface DatasetDocumentsPage {
  dataset: string;
  limit: number;
  offset: number;
  found?: number;
  total: number;
  totalExact: boolean;
  status: DocumentListStatus;
  statusCounts: { indexed: number | null; failed: number; pending: number };
  listing: DocumentListing;
  query?: string;
  sort?: { key: DocumentSortKey; order: SortOrder };
  filters?: Record<string, unknown>;
  documents: DatasetDocument[];
}

export interface DocumentChunk {
  id: string;
  position?: number;
  page?: number;
  pageEnd?: number;
  /** The section's heading, for a file read by section, which has no pages. */
  heading?: string;
  text: string;
}

export interface DatasetDocumentDetail extends DatasetDocument {
  excerpt?: string;
  chunks?: DocumentChunk[];
}

export interface DocumentsRequest {
  limit: number;
  offset: number;
  filters?: Record<string, unknown>;
  query?: string;
  sort?: { key: DocumentSortKey; order: SortOrder };
  status?: DocumentListStatus;
}

const documentsQuery = (page: DocumentsRequest) => {
  const params: [string, string][] = [
    ['limit', String(page.limit)],
    ['offset', String(page.offset)],
  ];
  if (page.filters) params.push(['filters', JSON.stringify(page.filters)]);
  if (page.query) params.push(['query', page.query]);
  if (page.sort) params.push(['sort', page.sort.key], ['order', page.sort.order]);
  if (page.status && page.status !== 'indexed') params.push(['status', page.status]);
  return params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
};

export interface DatasetSearchHit {
  id: string;
  document?: string;
  title?: string;
  url?: string;
  page?: number;
  score: number;
  text: string;
  fields: Record<string, unknown>;
}

export interface DatasetSearchAnswer {
  dataset: string;
  limit: number;
  found?: number;
  hits: DatasetSearchHit[];
}

export const skippedOf = (execution: ExecutionView): SkippedDocument[] => {
  const report = execution.report;
  if (!report) return [];
  if (Array.isArray(report.skipped)) return report.skipped;
  return report.skippedDocuments ?? [];
};

export const skippedCount = (execution: ExecutionView) => {
  const report = execution.report;
  if (!report) return 0;
  return Array.isArray(report.skipped) ? report.skipped.length : report.skipped;
};

const enc = encodeURIComponent;

const failed = async (response: Response) => {
  const problem = (await response.json().catch(() => undefined)) as Problem | undefined;
  return new ApiError(response.status, problem);
};

export const datasetsApi = (ctx: ApiContext) => {
  const base = (tenant: string) => `${ctx.tenantPath(tenant)}/datasets`;
  const dataset = (tenant: string, id: string) => `${base(tenant)}/${enc(id)}`;
  const pipeline = (tenant: string, id: string, pipelineId: string) =>
    `${dataset(tenant, id)}/pipelines/${enc(pipelineId)}`;
  const reasonHeader = (reason: string) => ({ 'change-reason': reason });
  return {
    list: async (tenant: string, signal?: AbortSignal) =>
      (await ctx.get<{ data: DatasetView[] }>(base(tenant), signal)).data,
    get: (tenant: string, id: string, signal?: AbortSignal) =>
      ctx.get<DatasetDetailView>(dataset(tenant, id), signal),
    create: (tenant: string, id: string, spec: NewDatasetSpec, reason: string) =>
      ctx.request<unknown>(
        'PUT',
        `${ctx.tenantPath(tenant)}/catalog/dataset/${enc(id)}`,
        spec,
        reasonHeader(reason),
      ),
    rename: (tenant: string, id: string, change: DatasetChange, reason: string) =>
      ctx.request<DatasetView>('PUT', dataset(tenant, id), change, reasonHeader(reason)),
    remove: (tenant: string, id: string, reason: string) =>
      ctx.request<DatasetDeleteResult>('DELETE', dataset(tenant, id), {}, reasonHeader(reason)),
    pipelines: async (tenant: string, id: string, signal?: AbortSignal) =>
      (await ctx.get<{ data: PipelineView[] }>(`${dataset(tenant, id)}/pipelines`, signal)).data,
    previewSource: (
      tenant: string,
      id: string,
      source: (TableLocation & { mapping?: ParquetMapping }) | PagePreviewSource,
      rows = 5,
    ) =>
      (ctx.query ?? ctx.request)<SourcePreview>('POST', `${dataset(tenant, id)}/source-preview`, {
        source,
        rows,
      }),
    createPipeline: (
      tenant: string,
      id: string,
      input: PipelineInput & { id: string },
      reason: string,
    ) =>
      ctx.request<PipelineView>(
        'POST',
        `${dataset(tenant, id)}/pipelines`,
        input,
        reasonHeader(reason),
      ),
    savePipeline: (
      tenant: string,
      id: string,
      pipelineId: string,
      spec: PipelineView['spec'],
      reason: string,
    ) =>
      ctx.request<PipelineView>(
        'PUT',
        pipeline(tenant, id, pipelineId),
        spec,
        reasonHeader(reason),
      ),
    execute: (tenant: string, id: string, pipelineId: string, reason: string) =>
      ctx.request<ExecutionView>(
        'POST',
        `${pipeline(tenant, id, pipelineId)}/execute`,
        {},
        reasonHeader(reason),
      ),
    cancelExecution: (
      tenant: string,
      id: string,
      pipelineId: string,
      execution: string,
      reason: string,
    ) =>
      ctx.request<ExecutionView>(
        'POST',
        `${pipeline(tenant, id, pipelineId)}/executions/${enc(execution)}/cancel`,
        {},
        reasonHeader(reason),
      ),
    redriveExecution: (
      tenant: string,
      id: string,
      pipelineId: string,
      execution: string,
      reason: string,
    ) =>
      ctx.request<ExecutionView>(
        'POST',
        `${pipeline(tenant, id, pipelineId)}/executions/${enc(execution)}/redrive`,
        {},
        reasonHeader(reason),
      ),
    readmitExecution: (
      tenant: string,
      id: string,
      pipelineId: string,
      execution: string,
      reason: string,
    ) =>
      ctx.request<ExecutionView>(
        'POST',
        `${pipeline(tenant, id, pipelineId)}/executions/${enc(execution)}/readmit`,
        {},
        reasonHeader(reason),
      ),
    executions: (tenant: string, id: string, pipelineId: string, signal?: AbortSignal) =>
      ctx.get<ExecutionsView>(`${pipeline(tenant, id, pipelineId)}/executions`, signal),
    uploads: async (tenant: string, id: string, signal?: AbortSignal) =>
      (await ctx.get<{ data: UploadedFile[] }>(`${dataset(tenant, id)}/uploads`, signal)).data,
    upload: async (tenant: string, id: string, files: File[], reason: string) => {
      if (!ctx.send) throw new Error('uploads need a raw sender');
      const form = new FormData();
      for (const file of files) form.append('files', file, file.name);
      const response = await ctx.send(
        'POST',
        `${dataset(tenant, id)}/uploads`,
        form,
        reasonHeader(reason),
      );
      if (!response.ok) throw await failed(response);
      return (await response.json()) as UploadResult;
    },
    documents: (tenant: string, id: string, page: DocumentsRequest, signal?: AbortSignal) =>
      ctx.get<DatasetDocumentsPage>(
        `${dataset(tenant, id)}/documents?${documentsQuery(page)}`,
        signal,
      ),
    document: (
      tenant: string,
      id: string,
      doc: string,
      signal?: AbortSignal,
      chunks?: { from: number; to: number },
    ) =>
      ctx.get<DatasetDocumentDetail>(
        `${dataset(tenant, id)}/documents/${enc(doc)}${
          chunks ? `?chunks=${chunks.from}-${chunks.to}` : ''
        }`,
        signal,
      ),
    documentParts: (
      tenant: string,
      id: string,
      doc: string,
      { file, unit, from }: PartsPlace,
      signal?: AbortSignal,
    ) =>
      ctx.get<DocumentPartsData>(
        `${dataset(tenant, id)}/documents/${enc(doc)}/parts?file=${file}&unit=${unit}&from=${from}`,
        signal,
      ),
    documentPdf: async (
      tenant: string,
      id: string,
      doc: string,
      file: number,
      signal?: AbortSignal,
    ) => {
      if (!ctx.send) throw new Error('downloads need a raw sender');
      const response = await ctx.send(
        'GET',
        `${dataset(tenant, id)}/documents/${enc(doc)}/file?file=${file}`,
        undefined,
        undefined,
        signal,
      );
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      const error = await failed(response);
      const reason = response.status === 413 ? 'too-large' : error.problem?.reason;
      throw Object.assign(error, reason === undefined ? {} : { reason });
    },
    createEndpoint: (tenant: string, input: NewEndpointDataset, reason: string) =>
      ctx.request<DatasetView>('POST', base(tenant), input, reasonHeader(reason)),
    original: async (tenant: string, id: string, name: string) => {
      if (!ctx.send) throw new Error('downloads need a raw sender');
      const response = await ctx.send(
        'GET',
        `${dataset(tenant, id)}/uploads/${enc(name)}`,
        undefined,
      );
      if (!response.ok) throw await failed(response);
      return response.blob();
    },
    search: (
      tenant: string,
      id: string,
      body: { query: string; filters?: Record<string, unknown>; limit?: number },
    ) =>
      ctx.query
        ? ctx.query<DatasetSearchAnswer>('POST', `${dataset(tenant, id)}/search`, body)
        : ctx.request<DatasetSearchAnswer>('POST', `${dataset(tenant, id)}/search`, body),
    removeUpload: (tenant: string, id: string, name: string, reason: string) =>
      ctx.request<unknown>(
        'DELETE',
        `${dataset(tenant, id)}/uploads/${enc(name)}`,
        {},
        reasonHeader(reason),
      ),
  };
};
