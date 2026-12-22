import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import type { BlobInfo, BlobStore } from '@genai/port-blob';
import { z } from 'zod';
import { isSupportedSelector } from './html-fields.js';
import { isReservedFieldName } from './html-meta.js';
import { isPartsStrategy, type ChunkDocumentConfig, type ChunkStrategy } from './chunk-document.js';
import type { MetadataStyle } from './chunking.js';
import { convertingStep, IndexFault } from './failure-step.js';
import { cellarListing, cellarSourceSpec, type CellarAccess } from './cellar.js';
import { stortingetListing, stortingetSourceSpec, type StortingetAccess } from './stortinget.js';
import type { ListingProgress } from './listing-progress.js';
import { previewOfPage } from './source-preview.js';
import { SourceRefused } from './source-refused.js';
import { hostBlockedOf, processHostPacer, webPace, type HostPacer } from './host-pacer.js';
import type { DocumentConverter, DocumentFile } from './converter.js';
import {
  databaseConnection,
  databaseSource,
  rowMapping,
  tableQuery,
  type RowReader,
} from './database.js';
import {
  convertibleExtensions,
  readableTextExtensions,
  websiteSkipReasonFor,
} from './documents.js';
import { episerverPages, episerverSource, filterEpiserverPages } from './episerver.js';
import { findFolderFiles, type FolderEntry, type FolderScope } from './folder.js';
import {
  displayNames,
  fetchKudosFile,
  fillInKudosFields,
  KudosNotFound,
  kudosClient,
  kudosProfiles,
  type KudosDocument,
  type KudosProfile,
  type KudosSearch,
} from './kudos.js';
import { kudosEarlierIds } from './kudos-earlier-ids.js';
import {
  kudosDownloads,
  kudosDownloadsAtOnce,
  processKudosDownloads,
  type KudosDownloads,
} from './kudos-downloads.js';
import { type KudosRateLimiter } from './kudos-rate.js';
import type { DeclaredPhraseArchive } from './phrases.js';
import {
  huggingFaceSource,
  parquetDocument,
  parquetMapping,
  parquetTableName,
  parquetUpload,
  type ParquetDocumentRecord,
  type ParquetIngestSource,
} from './parquet.js';
import {
  isTableUpload,
  jsonlPreviewOf,
  jsonlSourceOf,
  jsonlUpload,
  type JsonlAccess,
} from './jsonl.js';
import {
  metadataHash,
  PageGone,
  type ListedDocument,
  type ListedFile,
  type Listing,
} from './document-records.js';
import type { IngestSource, SkippedDocument } from './pipeline.js';
import {
  folderDocumentId,
  folderSource,
  kudosSource,
  uploadDocumentId,
  uploadSource,
  websiteSource,
} from './sources.js';
import {
  crawlSitemap,
  defaultFetchPolicy,
  type FetchPolicy,
  guardedFetchBytes,
  HttpStatusError,
  urlToDoc,
  websiteFetchPolicy,
  type SitemapEntry,
  type GuardedFetchOptions,
} from './website.js';

const glob = z.string().min(1).max(500);

const chunkStrategy = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('header-based'),
    splitMaxLength: z.number().int().positive().optional(),
    overlap: z.number().int().min(0).optional(),
  }),
  z.strictObject({
    kind: z.literal('fixed-width'),
    width: z.number().int().positive(),
    overlap: z.number().int().min(0),
  }),
  /** Each page on its own, split at paragraphs, lines, sentences and words when longer than the limit. */
  z.strictObject({
    kind: z.literal('page'),
    splitMaxLength: z.number().int().positive().optional(),
  }),
  /**
   * A unit a chunk, a page of a PDF, from the file's stored conversion parts with no furniture,
   * split on part boundaries when longer than the limit (ADR 0055, "Chunks and reads").
   */
  z.strictObject({
    kind: z.literal('parts-unit'),
    splitMaxLength: z.number().int().positive(),
  }),
  /**
   * A chunk from each heading of level 1 to 3, from the file's stored conversion parts, split on
   * part boundaries and between table rows when longer than the limit, and embedded and searched
   * with the line "document title > heading path" (ADR 0055, "Chunks and reads", issue 636).
   */
  z.strictObject({
    kind: z.literal('parts-section'),
    splitMaxLength: z.number().int().positive(),
  }),
]);

/**
 * The meta tags an upload or website source keeps as each HTML file's fields (issue 1283). A name
 * the source or search sets itself is refused, so a file can never replace its own id, url, type or
 * the place and file link a hit carries.
 */
const metaNames = z
  .array(
    z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/, 'a meta tag name such as celex or dc.date')
      .refine((name) => !isReservedFieldName(name), {
        message: 'is a field the source or search sets itself',
      }),
  )
  .min(1, 'names 1 to 32 fields')
  .max(32, 'names 1 to 32 fields')
  .optional()
  .describe('Meta tags kept as fields of each HTML file');

/** A field an upload or website source takes from each HTML file's content (issue 1307). */
const pageFieldPattern = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;

const pageFieldName = z
  .string()
  .regex(pageFieldPattern, 'a field name such as celex or eea_stage')
  .refine((name) => !isReservedFieldName(name), {
    message: 'is a field the source or search sets itself',
  });

// The names are checked here rather than as the record's key schema, whose refusal says only
// "Invalid key in record", so a refused name says which rule it breaks.
const pageFieldMap = (value: z.ZodType<string>, description: string) =>
  z
    // The pattern stays in the API schema, though the check itself is below.
    .record(z.string().meta({ pattern: pageFieldPattern.source }), value)
    .superRefine((map, ctx) => {
      const names = Object.keys(map);
      if (names.length < 1 || names.length > 32)
        ctx.addIssue({ code: 'custom', message: 'names 1 to 32 fields' });
      for (const name of names) {
        const checked = pageFieldName.safeParse(name);
        if (!checked.success)
          ctx.addIssue({
            code: 'custom',
            path: [name],
            message: `${name}: ${checked.error.issues.map((i) => i.message).join('; ')}`,
          });
      }
    })
    .optional()
    .describe(description);

const labelLength = 'a label is 1 to 200 characters';

/** Field names for the labels each HTML file prints next to its values, such as Celexnr. */
const labelNames = pageFieldMap(
  z.string().trim().min(1, labelLength).max(200, labelLength),
  'Fields from the label a page prints next to each value: a table row, dt/dd or a strong label',
);

/** Field names for CSS selectors; only tag, .class, #id and descendant are read. */
const selectNames = pageFieldMap(
  z.string().max(200, 'a selector is at most 200 characters').refine(isSupportedSelector, {
    message: 'only tag, .class, #id and descendant selectors are read',
  }),
  "Fields from the text of a CSS selector's first match, such as .eos-sakstrinn li.selected",
);

interface PageFieldSource {
  meta?: string[] | undefined;
  labels?: Record<string, string> | undefined;
  select?: Record<string, string> | undefined;
}

/**
 * A field named twice across meta, labels and select, whatever its case. A repeat within `meta`
 * alone is not refused: `meta` took repeats before labels and select, and a stored pipeline must
 * keep parsing (expand, then contract).
 */
const twiceNamedField = (source: PageFieldSource) => {
  const seen = new Set((source.meta ?? []).map((name) => name.toLowerCase()));
  for (const list of ['labels', 'select'] as const)
    for (const name of Object.keys(source[list] ?? {})) {
      const key = name.toLowerCase();
      if (seen.has(key)) return { list, name };
      seen.add(key);
    }
  return undefined;
};

const refuseTwiceNamed = (source: PageFieldSource, ctx: z.RefinementCtx) => {
  const twice = twiceNamedField(source);
  if (twice)
    ctx.addIssue({
      code: 'custom',
      path: [twice.list, twice.name],
      message: `${twice.name}: is named more than once across meta, labels and select`,
    });
};

/** The rules an upload or website source reads each HTML file's fields by. */
const pageFieldRules = (source: PageFieldSource) => ({
  ...(source.meta ? { meta: source.meta } : {}),
  ...(source.labels ? { labels: source.labels } : {}),
  ...(source.select ? { select: source.select } : {}),
});

const websiteSourceFields = {
  kind: z.literal('website'),
  sitemap: z.url({ protocol: /^https$/ }),
  include: z.array(glob).default([]),
  exclude: z.array(glob).default([]),
  baseUrl: z.url().optional(),
  meta: metaNames,
  labels: labelNames,
  select: selectNames,
  pace: z
    .number()
    .min(1)
    .max(60)
    .optional()
    .describe('Seconds between requests to the site, 1 to 60; left out, one a second'),
};
const uploadSourceFields = {
  kind: z.literal('upload'),
  meta: metaNames,
  labels: labelNames,
  select: selectNames,
};

/** A website source to try on one of its pages, to see what its named fields give (issue 1438). */
const websitePreviewSpec = z
  .strictObject({
    ...websiteSourceFields,
    page: z
      .url({ protocol: /^https?$/ })
      .optional()
      .describe('A page of the site; left out, the first page of the sitemap the source reads'),
  })
  .superRefine(refuseTwiceNamed);
type WebsitePreviewSpec = z.infer<typeof websitePreviewSpec>;

const uploadPreviewSpec = z
  .strictObject({
    ...uploadSourceFields,
    page: z.string().min(1).max(500).describe('An HTML file uploaded to this dataset'),
  })
  .superRefine(refuseTwiceNamed);
type UploadPreviewSpec = z.infer<typeof uploadPreviewSpec>;

// Where a Parquet table is read from; a pipeline adds its mapping, a preview may leave it out.
const parquetLocationFields = {
  kind: z.literal('parquet'),
  url: z.url({ protocol: /^https$/ }).optional(),
  huggingface: huggingFaceSource.optional(),
  urls: z
    .array(z.url({ protocol: /^https$/ }))
    .min(1)
    .max(1000)
    .optional(),
  upload: parquetUpload.optional(),
  table: parquetTableName.optional(),
  maxBytes: z
    .number()
    .int()
    .min(1024)
    .max(20 * 1024 * 1024 * 1024)
    .default(1024 * 1024 * 1024)
    .describe('Disk byte cap per shard, up to the platform ceiling; shards download sequentially'),
};

type ParquetLocationShape = {
  url?: string | undefined;
  urls?: string[] | undefined;
  huggingface?: unknown;
  upload?: unknown;
  table?: string | undefined;
};
const oneParquetLocation = (s: ParquetLocationShape) =>
  [s.url, s.urls, s.huggingface, s.upload].filter((v) => v !== undefined).length === 1;
const oneParquetLocationIssue = {
  message: 'a Parquet source needs exactly one of url, urls, huggingface and upload',
  path: ['url'],
};
const parquetTableIssue = {
  message: 'table is required exactly when urls is set',
  path: ['table'],
};
const tableWithUrls = (s: ParquetLocationShape) =>
  s.urls ? s.table !== undefined : s.table === undefined;

const parquetSourceSpec = z
  .strictObject({ ...parquetLocationFields, mapping: parquetMapping })
  .refine(oneParquetLocation, oneParquetLocationIssue)
  .refine(tableWithUrls, parquetTableIssue)
  .refine((s) => s.huggingface !== undefined || s.mapping.lookups.every((l) => !l.file), {
    message: 'a lookup file needs a huggingface source; use url otherwise',
    path: ['mapping', 'lookups'],
  });

/** A Parquet source to preview: where it is read from, and the mapping to try when there is one. */
export const parquetPreviewSpec = z
  .strictObject({ ...parquetLocationFields, mapping: parquetMapping.optional() })
  .refine(oneParquetLocation, oneParquetLocationIssue)
  .refine(tableWithUrls, parquetTableIssue);
export type ParquetPreviewSpec = z.infer<typeof parquetPreviewSpec>;

// Where a JSONL file is read from; a pipeline adds its mapping, a preview may leave it out.
const jsonlLocationFields = {
  kind: z.literal('jsonl'),
  url: z
    .url({ protocol: /^https$/ })
    .optional()
    .describe('An https URL of the .jsonl file, read through the egress guard'),
  upload: jsonlUpload.optional(),
  maxBytes: z
    .number()
    .int()
    .min(1024)
    .max(20 * 1024 * 1024 * 1024)
    .default(1024 * 1024 * 1024)
    .describe('Disk byte cap for the downloaded file, up to the platform ceiling'),
};
const jsonlMapping = parquetMapping.describe(
  'JSON keys mapped to document fields, as a Parquet mapping maps columns',
);
const oneJsonlLocation = (s: { url?: string | undefined; upload?: unknown }) =>
  [s.url, s.upload].filter((v) => v !== undefined).length === 1;
const oneJsonlLocationIssue = {
  message: 'a JSONL source needs exactly one of url and upload',
  path: ['url'],
};

/** A JSONL source to preview: where it is read from, and the mapping to try when there is one. */
export const jsonlPreviewSpec = z
  .strictObject({ ...jsonlLocationFields, mapping: jsonlMapping.optional() })
  .refine(oneJsonlLocation, oneJsonlLocationIssue);
export type JsonlPreviewSpec = z.infer<typeof jsonlPreviewSpec>;

/** The sources the portal can preview before saving; another file kind adds its own here. */
export const sourcePreviewSpec = z.discriminatedUnion('kind', [
  parquetPreviewSpec,
  jsonlPreviewSpec,
  websitePreviewSpec,
  uploadPreviewSpec,
]);
export type SourcePreviewSpec = z.infer<typeof sourcePreviewSpec>;

/** The most documents a Kudos slice names one by one. */
export const kudosDocumentsMax = 1000;

/** The slice of KUDOS a pipeline reads; the portal draws its form from it (ADR 0030, issue 1437). */
export const kudosSourceSpec = z.strictObject({
  kind: z.literal('kudos'),
  profile: z.enum(['prod', 'preprod']).default('prod'),
  startingPage: z.number().int().positive().default(1),
  types: z.array(z.string().min(1)).default([]),
  since: z.iso.date().optional().describe('The first publish date listed'),
  until: z.iso.date().optional().describe('The last publish date listed'),
  orgs: z.array(z.string().min(1)).optional(),
  documents: z
    .array(z.guid('a KUDOS document is named by its UUID'))
    .min(1)
    .max(kudosDocumentsMax, `a Kudos slice names at most ${kudosDocumentsMax} documents`)
    .optional()
    .describe('KUDOS UUIDs: the pipeline lists only these documents'),
});

export const pipelineSpec = z.strictObject({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  source: z.discriminatedUnion('kind', [
    z.strictObject(websiteSourceFields).superRefine(refuseTwiceNamed),
    z.strictObject({
      kind: z.literal('folder'),
      path: z.string().min(1),
      include: z.array(glob).default(['**/*.md']),
      exclude: z.array(glob).optional(),
      baseUrl: z.url().optional(),
      keepExtension: z.boolean().optional(),
      titleFrom: z
        .enum(['file-name', 'heading'])
        .optional()
        .describe('heading: the first # heading, or the top-level name: of a YAML file'),
      extensions: z
        .array(z.enum(readableTextExtensions))
        .min(1)
        .optional()
        .describe('File types read as text; default .md, .txt, .html, .htm'),
    }),
    z.strictObject(uploadSourceFields).superRefine(refuseTwiceNamed),
    kudosSourceSpec,
    z.strictObject({
      kind: z.literal('episerver'),
      path: z.string().min(1),
      language: z.string().min(1).default('no'),
      pageTypes: z.array(z.string().min(1)).default([]),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().positive().optional(),
      baseUrl: z.url().optional(),
    }),
    parquetSourceSpec,
    z
      .strictObject({ ...jsonlLocationFields, mapping: jsonlMapping })
      .refine(oneJsonlLocation, oneJsonlLocationIssue)
      .refine((s) => s.mapping.lookups.length === 0, {
        message: 'a JSONL source takes no lookups',
        path: ['mapping', 'lookups'],
      }),
    z.strictObject({
      kind: z.literal('database'),
      connection: databaseConnection,
      mapping: rowMapping,
    }),
    cellarSourceSpec,
    stortingetSourceSpec,
  ]),
  chunking: z
    .strictObject({
      strategy: chunkStrategy.default({ kind: 'header-based' }),
      minimumLength: z.number().int().min(0).default(200),
      maximumLength: z.number().int().positive().default(4000),
      metadataStyle: z.enum(['edn', 'json', 'none']).default('json'),
    })
    .prefault({}),
  phrases: z
    .strictObject({
      model: z.string().min(1),
      fallbackModel: z.string().min(1).optional(),
      perChunk: z.number().int().min(1).max(20).default(5),
    })
    .optional(),
  parallelism: z.number().int().min(1).max(16).default(2),
  maxDocumentFailures: z.number().int().positive().max(100_000).default(10),
  enabled: z.boolean().default(true),
  schedule: z.enum(['none', 'daily', 'weekly']).default('none'),
});

export type PipelineSpec = z.infer<typeof pipelineSpec>;

export type ParquetSourceSpec = Extract<PipelineSpec['source'], { kind: 'parquet' }>;

export type JsonlSourceSpec = Extract<PipelineSpec['source'], { kind: 'jsonl' }>;

type DatabaseSpec = Extract<PipelineSpec['source'], { kind: 'database' }>;

export const unboundedKudos = (spec: { source?: unknown }) => {
  const source = (spec.source ?? {}) as {
    kind?: unknown;
    types?: unknown;
    since?: unknown;
    documents?: unknown;
  };
  return (
    source.kind === 'kudos' &&
    !(Array.isArray(source.types) && source.types.length > 0) &&
    !source.since &&
    !(Array.isArray(source.documents) && source.documents.length > 0)
  );
};

export const unboundedKudosMessage =
  'En innlesing fra Kudos må avgrenses med dokumenttyper, en startdato eller navngitte dokumenter, ellers leses hele arkivet inn.';

type KudosSourceSpec = Extract<PipelineSpec['source'], { kind: 'kudos' }>;

const lost = (before: string[] | undefined, after: string[] | undefined) => {
  if (!before || before.length === 0) return after && after.length > 0 ? [] : undefined;
  if (!after || after.length === 0) return undefined;
  const kept = new Set(after.map((v) => v.toLowerCase()));
  const gone = before.filter((v) => !kept.has(v.toLowerCase()));
  return gone.length > 0 ? gone : undefined;
};

const losing = (what: string, gone: string[]) =>
  gone.length > 0 ? `${what} mister ${gone.join(', ')}` : `${what} avgrenses`;

/**
 * Why a change to a Kudos pipeline narrows its slice, or undefined when every document the
 * previous version listed is still listed. A slice only grows: the next two complete listings
 * would delete what fell out (ADR 0042, "Ingestion runs"), so a narrower slice is its own pipeline.
 */
export const kudosNarrowing = (
  before: KudosSourceSpec,
  after: KudosSourceSpec,
): { path: string; message: string } | undefined => {
  const refuse = (field: string, change: string) => ({
    path: `spec.source.${field}`,
    message: `Et utvalg fra Kudos kan bare utvides: ${change}. Det som faller utenfor, ville blitt slettet etter to fullstendige innlesinger. Lag en ny innlesing for et smalere utvalg.`,
  });
  // Another KUDOS instance lists other documents: everything listed so far would be deleted.
  if (after.profile !== before.profile)
    return refuse('profile', `kilden flyttes fra ${before.profile} til ${after.profile}`);
  if (after.since && (!before.since || after.since > before.since))
    return refuse(
      'since',
      before.since
        ? `startdatoen flyttes fra ${before.since} til ${after.since}`
        : `en startdato settes (${after.since})`,
    );
  if (after.until && (!before.until || after.until < before.until))
    return refuse(
      'until',
      before.until
        ? `sluttdatoen flyttes fra ${before.until} til ${after.until}`
        : `en sluttdato settes (${after.until})`,
    );
  const fields: [keyof KudosSourceSpec & ('documents' | 'types' | 'orgs'), string][] = [
    ['documents', 'dokumentene'],
    ['types', 'dokumenttypene'],
    ['orgs', 'virksomhetene'],
  ];
  for (const [field, what] of fields) {
    const gone = lost(before[field], after[field]);
    if (gone) return refuse(field, losing(what, gone));
  }
  return undefined;
};

export interface SourceEstimate {
  documents: number;
  exact: boolean;
  basis: { listed: number; sampled: number; matching: number };
}

export interface KudosAccess {
  profiles?: Partial<Record<KudosProfile['name'], KudosProfile>>;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Every KUDOS request, file downloads included; by default the one limiter of this process. */
  limiter?: KudosRateLimiter;
  /** The earlier ids each document's record keeps, by `kudos:` id. */
  earlierIds?: ReadonlyMap<string, string[]>;
  /** Paces file downloads; by default the one of this process. */
  downloads?: KudosDownloads;
}

export interface DatabaseAccess {
  reader: RowReader;
  secrets: {
    resolve(ref: string): Promise<string | undefined>;
    hostsFor?(ref: string): Promise<readonly string[] | undefined>;
  };
  privateNetworks?: (tenant: string) => Promise<string[]>;
  network?: (
    host: string,
    privateNetworks: string[],
  ) => Promise<{ network: 'public' | 'private' | 'blocked' | 'unknown'; allowed: boolean }>;
}

export interface PhraseStorage {
  blobs?: Pick<BlobStore, 'get' | 'put'>;
  archive?: DeclaredPhraseArchive;
}

/** Whose files a source reads: the run's tenant and the pipeline's own dataset. */
export interface SourceScope {
  tenant: string;
  dataset: string;
}

/** One column of a previewed file, with the type its own schema gives. */
export interface PreviewColumn {
  name: string;
  type: string;
}

/** A row as the document it becomes, cut short for a preview. */
export interface PreviewDocument {
  sourceId: string;
  title: string;
  markdown: string;
  url?: string;
  fields: Record<string, unknown>;
  skip?: 'no_text' | 'too_large';
}

/** What a file source holds, read before a pipeline is saved: its columns, first rows and documents. */
export interface SourcePreview {
  /** The file the columns and rows come from, as a document's origin names it. */
  file: string;
  /** How many files the source reads; the columns and rows are from the first. */
  files: number;
  columns: PreviewColumn[];
  /** The rows the first file declares, when its format says. */
  rowCount?: number;
  rows: Record<string, unknown>[];
  /** The columns the mapping names that the file lacks. */
  missing: string[];
  /** The first rows as documents, when a mapping was given and the file has all its columns. */
  documents: PreviewDocument[];
  /** A JSONL file's lines a run would refuse, among those read, by number and why. */
  refused?: { line: number; reason: string }[];
  /** A JSONL preview stopped before the file's end, so `missing` may name a key later lines have. */
  sampled?: boolean;
  /** The first pages a website source reads, to choose another from; only the page tried when one was named. */
  pages?: string[];
}

export const previewRowsDefault = 5;
export const previewRowsMax = 20;

/** Builds the source of a Parquet pipeline; the platform passes its reader and download limits in. */
export interface ParquetSources {
  source(
    spec: ParquetSourceSpec,
    web: GuardedFetchOptions,
    scope: SourceScope,
  ): ParquetIngestSource | Promise<ParquetIngestSource>;
  /** Reads a source's columns and first rows, through the same guard and limits as a run. */
  preview?(
    spec: ParquetPreviewSpec,
    web: GuardedFetchOptions,
    scope: SourceScope,
    rows: number,
  ): Promise<SourcePreview>;
}

/** A JSONL source reads its upload from the run's own dataset, and downloads through the guard. */
const jsonlOf = (
  source: JsonlSourceSpec,
  options: IngestSourceOptions,
  scope: SourceScope,
  signal: AbortSignal,
) =>
  jsonlSourceOf(source, {
    web: { ...options.web, signal },
    ...(options.jsonl ? { access: options.jsonl } : {}),
    uploads: {
      tenant: scope.tenant,
      dataset: scope.dataset,
      prefix: uploadPrefix(scope.dataset, scope.tenant),
      ...(options.uploads ? { blobs: options.uploads } : {}),
    },
  });

/** Whether a Parquet source reads an upload; a pipeline stored before lookups has no `lookups`. */
export const readsParquetUpload = (source: ParquetSourceSpec) =>
  source.upload !== undefined || (source.mapping.lookups ?? []).some((l) => l.upload !== undefined);

export interface IngestSourceOptions {
  folderRoot?: string;
  phrases?: PhraseStorage;
  web?: GuardedFetchOptions;
  converter?: DocumentConverter;
  uploads?: Pick<BlobStore, 'list' | 'get'>;
  kudos?: KudosAccess;
  database?: DatabaseAccess;
  parquet?: ParquetSources;
  /** Where a JSONL download is kept while it is read, and the platform's byte ceiling. */
  jsonl?: JsonlAccess;
  /** CELLAR's pacer and clock; by default the process's pacer and the day in Oslo (issue 1376). */
  cellar?: CellarAccess;
  /** stortinget@1's copy, and Stortinget's request and pacer (issue 1322). */
  stortinget?: StortingetAccess;
  /** The run's kept listing pages: a long listing's next attempt reads on from them (issue 1416). */
  listingProgress?: ListingProgress;
  /** Every website and CELLAR request waits its host's turn here; by default the process's. */
  hosts?: HostPacer;
}

/** A website source's fetches, paced by host at the pipeline's own pace if slower (issue 1399). */
const websiteWeb = (
  options: IngestSourceOptions,
  pace: number | undefined,
  pipeline: string,
  signal: AbortSignal,
): GuardedFetchOptions => ({
  ...options.web,
  signal,
  pace: webPace(options.hosts ?? processHostPacer, pace, pipeline),
});

/** Which pipeline a pace belongs to: one dataset's pipeline, by its name. */
const paceKey = (scope: { tenant: string; dataset: string }, spec: PipelineSpec) =>
  `${scope.tenant}/${scope.dataset}/${spec.name}`;

export const tenantSecretPrefix = (tenant: string) => `secret://tenant/${tenant}/`;

const hostOf = (bound: string) =>
  bound.includes('://') && URL.canParse(bound) ? new URL(bound).hostname : bound;
const boundTo = (bound: string, host: string) => hostOf(bound).toLowerCase() === host.toLowerCase();

export const resolvedConnection = async (
  access: DatabaseAccess,
  source: DatabaseSpec,
  tenant: string,
) => {
  const { password, ...connection } = source.connection;
  if (!password.startsWith(tenantSecretPrefix(tenant)))
    throw new Error('the database password must be a secret of the tenant that owns the dataset');
  const hosts = (await access.secrets.hostsFor?.(password)) ?? [];
  if (hosts.length > 0 && !hosts.some((bound) => boundTo(bound, connection.host)))
    throw new Error(`the database password is not set for ${connection.host}`);
  const value = await access.secrets.resolve(password);
  if (!value) throw new Error('the database password is not in the vault');
  const privateNetworks = (await access.privateNetworks?.(tenant)) ?? [];
  return { ...connection, password: value, privateNetworks };
};

export const maxDocumentBytes = 50 * 1024 * 1024;

export const kudosFileReadTimeoutMs = 120_000;

/** KUDOS sometimes takes more than the default 5 s to accept a connection (issue 906). */
export const kudosFileConnectTimeoutMs = 15_000;

/** How a KUDOS file is downloaded: its own timeouts, any host, kept connections (issue 931). */
export const kudosFilePolicy = (): FetchPolicy => ({
  ...defaultFetchPolicy,
  connectTimeoutMs: kudosFileConnectTimeoutMs,
  readTimeoutMs: kudosFileReadTimeoutMs,
  allowedHosts: new Set<string>(),
  keptConnections: kudosDownloadsAtOnce,
});

/** How a KUDOS file's bytes are fetched: paced, guarded, under its policy (issue 931). */
export const kudosFileDownloader = (
  kudos: KudosAccess,
  web: GuardedFetchOptions = {},
  signal?: AbortSignal,
) => {
  const downloads = kudosDownloadsOf(kudos);
  return (url: string): Promise<Uint8Array> =>
    downloads.run(
      url,
      async () =>
        (
          await guardedFetchBytes(url, kudosFilePolicy(), maxDocumentBytes, {
            ...web,
            ...(signal ? { signal } : {}),
            ...(kudos.fetch ? { fetch: kudos.fetch } : {}),
          })
        ).bytes,
      signal,
    );
};

/** The pacing a source's downloads go through: its own, one with its limiter and clock, or the process's. */
const kudosDownloadsOf = (kudos: KudosAccess) =>
  kudos.downloads ??
  (kudos.limiter || kudos.sleep
    ? kudosDownloads({
        ...(kudos.limiter ? { limiter: kudos.limiter } : {}),
        ...(kudos.sleep ? { sleep: kudos.sleep } : {}),
      })
    : processKudosDownloads);

export const uploadPrefix = (dataset: string, tenant: string) =>
  `datasets/${dataset.startsWith(`${tenant}/`) ? dataset.slice(tenant.length + 1) : dataset}/uploads/`;

const metadataStyles: Record<PipelineSpec['chunking']['metadataStyle'], MetadataStyle> = {
  edn: 'pr',
  json: 'pr',
  none: 'pr',
};

const strategyOf = (spec: PipelineSpec['chunking']['strategy']): ChunkStrategy =>
  spec.kind === 'parts-unit' || spec.kind === 'parts-section'
    ? { kind: spec.kind, splitMaxLength: spec.splitMaxLength }
    : spec.kind === 'page'
      ? {
          kind: 'page',
          ...(spec.splitMaxLength === undefined ? {} : { splitMaxLength: spec.splitMaxLength }),
        }
      : spec.kind === 'fixed-width'
        ? { kind: 'fixed-width', width: spec.width, overlap: spec.overlap }
        : {
            kind: 'header-based',
            ...(spec.splitMaxLength === undefined ? {} : { splitMaxLength: spec.splitMaxLength }),
            ...(spec.overlap === undefined ? {} : { overlap: spec.overlap }),
          };

/**
 * Why a pipeline cannot use its parts chunking: parts are stored only on the knowledge database
 * (ADR 0055). Any source may use one there: a file without parts is chunked with the heading split
 * (issue 1275).
 */
export const partsChunkingRefusal = (
  spec: Pick<PipelineSpec, 'chunking'>,
  onKnowledge: boolean,
): { path: string; message: string } | undefined =>
  isPartsStrategy(spec.chunking.strategy) && !onKnowledge
    ? {
        path: 'spec.chunking.strategy.kind',
        message:
          'a parts chunking needs a dataset on the knowledge database, where conversion parts are stored',
      }
    : undefined;

/**
 * The strategy of a pipeline saved naming none (issue 1275): section chunks from conversion parts
 * on the knowledge database, where parts are stored, and the heading split on any other engine.
 */
export const defaultStrategy = (onKnowledge: boolean): PipelineSpec['chunking']['strategy'] =>
  onKnowledge ? { kind: 'parts-section', splitMaxLength: 4000 } : { kind: 'header-based' };

/**
 * A pipeline's chunking. A parts chunking chunks a file without parts with the heading split
 * (issue 1275); a generation keeps the chunking of its first run, so one filled before keeps none.
 */
export const chunkingOf = (spec: PipelineSpec['chunking']): ChunkDocumentConfig => ({
  strategy: strategyOf(spec.strategy),
  minimumLength: spec.minimumLength,
  maximumLength: spec.maximumLength,
  metadataStyle: metadataStyles[spec.metadataStyle],
  ...(isPartsStrategy(spec.strategy) ? { fallback: 'header-based' as const } : {}),
});

const patterns = new Map<string, RegExp>();

const globPattern = (glob: string) => {
  const known = patterns.get(glob);
  if (known) return known;
  const made = compiledGlob(glob);
  patterns.set(glob, made);
  return made;
};

const compiledGlob = (glob: string) => {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (glob.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      out += '.*';
      i += 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
};

const matches = (globs: string[], value: string) => globs.some((g) => globPattern(g).test(value));

const selected = (value: string, include: string[], exclude: string[] = []) =>
  (include.length === 0 || matches(include, value)) && !matches(exclude, value);

const reaches = (glob: string[], directory: string[]) => {
  for (const [i, part] of directory.entries()) {
    const wanted = glob[i];
    if (wanted === undefined) return false;
    if (wanted === '**') return true;
    if (!globPattern(wanted).test(part)) return false;
  }
  return true;
};

const folderScope = (include: string[], exclude: string[] | undefined): FolderScope => ({
  enter: (directory) =>
    include.length === 0 || include.some((g) => reaches(g.split('/'), directory.split('/'))),
  take: (file) => selected(file, include, exclude),
});

const inside = (root: string, path: string) => {
  const base = resolve(root);
  const full = resolve(base, path);
  return full === base || full.startsWith(`${base}${sep}`) ? full : undefined;
};

/** Why this platform cannot read the pipeline's source, or undefined when it can. */
export const sourceProblem = (spec: PipelineSpec, options: IngestSourceOptions) => {
  if (spec.source.kind === 'kudos') {
    if (!options.converter)
      return 'KUDOS sources need a document converter, and none is configured on this platform';
    if (unboundedKudos(spec)) return unboundedKudosMessage;
  }
  if (spec.source.kind === 'upload' && !options.uploads)
    return 'uploads are turned off on this platform';
  if (spec.source.kind === 'database' && !options.database)
    return 'database sources are turned off on this platform';
  if (spec.source.kind === 'parquet' && !options.parquet)
    return 'Parquet sources are turned off on this platform';
  if (spec.source.kind === 'parquet' && readsParquetUpload(spec.source) && !options.uploads)
    return 'uploads are turned off on this platform';
  if (spec.source.kind === 'jsonl' && spec.source.upload && !options.uploads)
    return 'uploads are turned off on this platform';
  if (spec.source.kind === 'folder' || spec.source.kind === 'episerver') {
    if (!options.folderRoot) return 'folder sources are turned off on this platform';
    if (!inside(options.folderRoot, spec.source.path))
      return 'the folder lies outside the folder root of the platform';
  }
  return undefined;
};

const withSkipped = (skipped: SkippedDocument[], source: IngestSource): IngestSource =>
  skipped.length > 0 ? { ...source, skipped: [...(source.skipped ?? []), ...skipped] } : source;

const websiteSkip = (
  loc: string,
  allowedHosts: Set<string>,
  converter: DocumentConverter | undefined,
): SkippedDocument | undefined => {
  const url = new URL(loc);
  if (allowedHosts.size > 0 && !allowedHosts.has(url.hostname.toLowerCase().replace(/\.$/, '')))
    return { document: loc, reason: 'outside_access' };
  const reason = websiteSkipReasonFor(loc, converter);
  return reason ? { document: loc, reason } : undefined;
};

const lowered = (values: string[]) => new Set(values.map((v) => v.toLowerCase()));

const kudosOrgNames = (doc: KudosDocument) =>
  [...(doc.owners ?? []), ...(doc.recipients ?? []), ...(doc.publishers ?? [])].flatMap((o) => [
    ...displayNames([o]),
    ...(o.alternative_names ?? []).map((n) => n.name),
  ]);

export interface KudosFilter {
  profile?: KudosProfile['name'] | undefined;
  startingPage?: number | undefined;
  types?: string[] | undefined;
  since?: string | undefined;
  until?: string | undefined;
  orgs?: string[] | undefined;
  documents?: string[] | undefined;
}

const kudosMatcher = (filter: KudosFilter) => {
  const orgs = filter.orgs && filter.orgs.length > 0 ? lowered(filter.orgs) : undefined;
  const types = filter.types && filter.types.length > 0 ? lowered(filter.types) : undefined;
  return (doc: KudosDocument) => {
    const published = String(doc.publish_date ?? '').slice(0, 10);
    return (
      (!types || types.has(String(doc.type).toLowerCase())) &&
      (!filter.since || published >= filter.since) &&
      (!filter.until || published <= filter.until) &&
      (!orgs || kudosOrgNames(doc).some((name) => orgs.has(name.toLowerCase())))
    );
  };
};

const yearOf = (date: string | undefined) => (date ? Number(date.slice(0, 4)) : undefined);

/** One `/documents` listing per type and org, narrowed to the publish years of since and until. */
const kudosSearches = (filter: KudosFilter): KudosSearch[] => {
  const types = filter.types && filter.types.length > 0 ? filter.types : [undefined];
  const orgs = filter.orgs && filter.orgs.length > 0 ? filter.orgs : [undefined];
  const yearFrom = yearOf(filter.since);
  const yearTo = yearOf(filter.until);
  return types.flatMap((type) =>
    orgs.map((actorName) => ({
      ...(type ? { type } : {}),
      ...(actorName ? { actorName } : {}),
      ...(yearFrom === undefined ? {} : { yearFrom }),
      ...(yearTo === undefined ? {} : { yearTo }),
    })),
  );
};

/**
 * Passes over one search before its listing counts as incomplete. KUDOS orders documents that share
 * a publish date differently from one request to the next, so one pass repeats some and skips
 * others; a pass in the other order finds what the first skipped (measured 2026-11-04).
 */
export const kudosListingPasses = 3;

const passOrder = (pass: number): 'newest' | 'oldest' => (pass % 2 === 0 ? 'newest' : 'oldest');

/**
 * Lists a Kudos pipeline's documents once each. The listing is complete when every page came back
 * and each search's distinct UUIDs reach its `meta.total`, counted before the exact dates are
 * checked; a search that comes back short is walked again in the other order. Named documents are
 * read one by one, and one KUDOS no longer has is simply not listed.
 */
export const kudosListing = (client: ReturnType<typeof kudosClientFor>, filter: KudosFilter) => {
  const matches = kudosMatcher(filter);
  let complete = false;
  const documents = async function* (): AsyncIterable<KudosDocument> {
    complete = false;
    const yielded = new Set<string>();
    const fresh = (doc: KudosDocument) => {
      const key = String(doc.uuid ?? doc.id);
      if (yielded.has(key)) return false;
      yielded.add(key);
      return matches(doc);
    };
    if (filter.documents && filter.documents.length > 0) {
      for (const uuid of filter.documents) {
        let doc: KudosDocument;
        try {
          doc = await client.document(uuid);
        } catch (error) {
          if (error instanceof KudosNotFound) continue;
          throw error;
        }
        if (fresh(doc)) yield doc;
      }
      complete = true;
      return;
    }
    // A listing from a later page never sees the pages before it: one pass, never complete.
    const startingPage = filter.startingPage ?? 1;
    const passes = startingPage > 1 ? 1 : kudosListingPasses;
    let whole = startingPage <= 1;
    for (const search of kudosSearches(filter)) {
      const seen = new Set<string>();
      let reached = false;
      for (let pass = 0; pass < passes && !reached; pass++) {
        const listed = client.listing({ ...search, sort: passOrder(pass) }, startingPage);
        for await (const doc of listed.documents) {
          seen.add(String(doc.uuid ?? doc.id));
          if (fresh(doc)) yield doc;
        }
        const total = listed.total();
        // Without a total nothing says the search came back whole, and no pass can.
        if (total === undefined) break;
        reached = seen.size >= total;
      }
      if (!reached) whole = false;
    }
    complete = whole;
  };
  return { documents, complete: () => complete };
};

const kudosDocuments = (client: ReturnType<typeof kudosClientFor>, filter: KudosFilter) =>
  kudosListing(client, filter).documents();

export const estimateKudos = async (
  access: KudosAccess,
  filter: KudosFilter,
): Promise<SourceEstimate> => {
  if (filter.documents && filter.documents.length > 0) {
    const count = filter.documents.length;
    return { documents: count, exact: true, basis: { listed: count, sampled: 0, matching: 0 } };
  }
  const client = kudosClientFor(access, filter.profile);
  const matches = kudosMatcher(filter);
  let listed = 0;
  let sampled = 0;
  let matching = 0;
  let documents = 0;
  for (const search of kudosSearches(filter)) {
    const first = await client.page(1, search);
    const total =
      first.meta.total ??
      (first.meta.last_page <= first.meta.current_page
        ? first.data.length
        : first.meta.last_page * Math.max(first.data.length, 1));
    const hits = first.data.filter(matches).length;
    listed += total;
    sampled += first.data.length;
    matching += hits;
    documents += first.data.length === 0 ? 0 : Math.round((total * hits) / first.data.length);
  }
  return { documents, exact: listed === sampled, basis: { listed, sampled, matching } };
};

export const kudosProfileFor = (access: KudosAccess, name: KudosProfile['name'] = 'prod') => {
  const profile = access.profiles?.[name] ?? kudosProfiles[name];
  if (!profile) throw new Error(`the KUDOS profile ${name} is not configured on this platform`);
  return profile;
};

export const kudosClientFor = (access: KudosAccess = {}, name?: KudosProfile['name']) =>
  kudosClient({
    profile: kudosProfileFor(access, name),
    ...(access.fetch ? { fetch: access.fetch } : {}),
    ...(access.sleep ? { sleep: access.sleep } : {}),
    ...(access.limiter ? { limiter: access.limiter } : {}),
  });

/** A cellar source keeps its acts by the knowledge database's records and listing rules (issue 1376). */
export const cellarOnKnowledgeOnly =
  'a cellar source fills only a dataset on the knowledge database';

/** A stortinget source keeps its documents by the knowledge database's listing rules (issue 1322). */
export const stortingetOnKnowledgeOnly =
  'a stortinget source fills only a dataset on the knowledge database';

const pagePreviewPages = 20;
const pagePreviewMs = 30_000;

/** A failed lookup, connection or read, or a host that refuses genki: nothing the platform did wrong. */
const unreachable = (error: unknown) =>
  error instanceof Error &&
  (hostBlockedOf(error) !== undefined ||
    error.name === 'TimeoutError' ||
    (error instanceof TypeError && ['fetch failed', 'terminated'].includes(error.message)) ||
    ('syscall' in error && error.syscall === 'getaddrinfo'));

const previewWebsitePage = async (
  spec: WebsitePreviewSpec,
  options: IngestSourceOptions,
  scope: SourceScope,
  signal: AbortSignal,
): Promise<SourcePreview> => {
  const policy = websiteFetchPolicy({
    sitemapUrl: spec.sitemap,
    ...(spec.baseUrl ? { baseUrl: spec.baseUrl } : {}),
  });
  const web = websiteWeb(options, spec.pace, `${scope.tenant}/${scope.dataset}/preview`, signal);
  const reads = (loc: string) => selected(new URL(loc).pathname, spec.include, spec.exclude);
  if (spec.page && !reads(spec.page))
    throw new SourceRefused('the page is outside the paths the source reads');
  const pages = spec.page
    ? [spec.page]
    : (
        await crawlSitemap(spec.sitemap, spec.baseUrl, policy, {
          ...web,
          includeHtml: true,
          keep: (e) => reads(e.loc) && !websiteSkip(e.loc, policy.allowedHosts, undefined),
          enough: pagePreviewPages,
        })
      ).map((e) => e.loc);
  const [page] = pages;
  if (!page) throw new SourceRefused('the sitemap lists no page the source reads');
  const body = await guardedFetchBytes(page, policy, policy.maxMarkdownBytes, web);
  return previewOfPage(
    {
      name: new URL(page).pathname,
      bytes: body.bytes,
      ...(body.contentType ? { mimetype: body.contentType } : {}),
    },
    spec,
    { origin: page, url: page, fallback: '.html', pages },
  );
};

const previewUploadedPage = async (
  spec: UploadPreviewSpec,
  uploads: Pick<BlobStore, 'list' | 'get'>,
  scope: SourceScope,
): Promise<SourcePreview> => {
  const prefix = uploadPrefix(scope.dataset, scope.tenant);
  // Found by listing the dataset's own files, so a name can never lead to another dataset's.
  const info = (await uploads.list(scope.tenant, prefix)).find(
    (file) => file.path === `${prefix}${spec.page}`,
  );
  const blob = info && (await uploads.get(info));
  if (!info || !blob) throw new SourceRefused('the uploaded page is not in the dataset');
  return previewOfPage({ name: spec.page, bytes: blob.body, mimetype: info.contentType }, spec, {
    origin: spec.page,
    pages: [spec.page],
  });
};

/** One page read with the fields a website or upload source names, within a time a person waits. */
const previewPage = async (
  spec: WebsitePreviewSpec | UploadPreviewSpec,
  options: IngestSourceOptions,
  scope: SourceScope,
  signal?: AbortSignal,
): Promise<SourcePreview | undefined> => {
  if (spec.kind === 'upload')
    return options.uploads ? previewUploadedPage(spec, options.uploads, scope) : undefined;
  const late = AbortSignal.timeout(pagePreviewMs);
  try {
    return await previewWebsitePage(
      spec,
      options,
      scope,
      signal ? AbortSignal.any([signal, late]) : late,
    );
  } catch (error) {
    if (late.aborted && !signal?.aborted)
      throw new SourceRefused(
        spec.page
          ? 'the site did not answer within 30 seconds'
          : 'the site did not answer within 30 seconds; name a page to try',
      );
    if (!signal?.aborted && unreachable(error))
      throw new SourceRefused('the site could not be reached');
    // The spec's own addresses are checked, so this one is from the sitemap or a redirect.
    if (error instanceof TypeError && 'code' in error && error.code === 'ERR_INVALID_URL')
      throw new SourceRefused('the site gives an address that is not a full web address');
    throw error;
  }
};

/** Reads what a file source holds before it is saved, by the kind's own reader, or undefined when turned off. */
export const previewSource = async (
  spec: SourcePreviewSpec,
  options: IngestSourceOptions,
  scope: SourceScope,
  signal?: AbortSignal,
  rows = previewRowsDefault,
): Promise<SourcePreview | undefined> => {
  if (spec.kind === 'website' || spec.kind === 'upload')
    return previewPage(spec, options, scope, signal);
  const count = Math.max(1, Math.min(previewRowsMax, rows));
  if (spec.kind === 'jsonl') {
    if (spec.upload && !options.uploads) return undefined;
    return jsonlPreviewOf(
      spec,
      {
        web: { ...options.web, ...(signal ? { signal } : {}) },
        ...(options.jsonl ? { access: options.jsonl } : {}),
        uploads: {
          tenant: scope.tenant,
          dataset: scope.dataset,
          prefix: uploadPrefix(scope.dataset, scope.tenant),
          ...(options.uploads ? { blobs: options.uploads } : {}),
        },
      },
      count,
    );
  }
  // Undefined is "this platform cannot read it", which a caller answers as a conflict, not a bad file.
  if (!options.parquet?.preview) return undefined;
  if (spec.upload && !options.uploads) return undefined;
  return options.parquet.preview(
    spec,
    { ...options.web, ...(signal ? { signal } : {}) },
    scope,
    count,
  );
};

/** Lists the pipeline's source and returns it as an ingest source that fetches each document. */
export const sourceOf = async (
  spec: PipelineSpec,
  options: IngestSourceOptions,
  scope: { tenant: string; dataset: string },
  signal: AbortSignal,
): Promise<IngestSource> => {
  const source = spec.source;
  const converter = options.converter;
  const problem = sourceProblem(spec, options);
  if (problem) throw new Error(problem);
  if (source.kind === 'cellar') throw new Error(cellarOnKnowledgeOnly);
  if (source.kind === 'stortinget') throw new Error(stortingetOnKnowledgeOnly);
  if (source.kind === 'website') {
    const policy = websiteFetchPolicy({
      sitemapUrl: source.sitemap,
      ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
    });
    const web = websiteWeb(options, source.pace, paceKey(scope, spec), signal);
    const listed = await crawlSitemap(source.sitemap, source.baseUrl, policy, {
      ...web,
      includeHtml: true,
      keep: (e) => selected(new URL(e.loc).pathname, source.include, source.exclude),
    });
    const skipOf = (loc: string) => websiteSkip(loc, policy.allowedHosts, converter);
    const documentLimit = (loc: string) =>
      convertibleExtensions(converter).includes(extname(new URL(loc).pathname).toLowerCase())
        ? maxDocumentBytes
        : policy.maxMarkdownBytes;
    return withSkipped(
      listed.flatMap((e) => skipOf(e.loc) ?? []),
      websiteSource({
        entries: listed.filter((e) => !skipOf(e.loc)),
        ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
        ...pageFieldRules(source),
        ...(converter ? { converter } : {}),
        fetchBody: (entry) => guardedFetchBytes(entry.loc, policy, documentLimit(entry.loc), web),
      }),
    );
  }
  if (source.kind === 'folder') {
    const root = inside(options.folderRoot ?? '', source.path);
    if (!options.folderRoot || !root) throw new Error('the folder is not allowed');
    const listed = await findFolderFiles(root, 'all', folderScope(source.include, source.exclude));
    return folderSource({
      entries: listed,
      basePath: `${root}${sep}`,
      ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
      ...(source.keepExtension ? { keepExtension: true } : {}),
      ...(source.titleFrom ? { titleFrom: source.titleFrom } : {}),
      ...(source.extensions ? { extensions: source.extensions } : {}),
      ...(converter ? { converter } : {}),
    });
  }
  if (source.kind === 'upload') {
    if (!options.uploads) throw new Error('uploads are turned off on this platform');
    return uploadSource({
      blobs: options.uploads,
      tenant: scope.tenant,
      prefix: uploadPrefix(scope.dataset, scope.tenant),
      ...pageFieldRules(source),
      ...(converter ? { converter } : {}),
    });
  }
  if (source.kind === 'database') {
    if (!options.database) throw new Error('database sources are turned off on this platform');
    const connection = await resolvedConnection(options.database, source, scope.tenant);
    const { host, port, database } = source.connection;
    return databaseSource({
      rows: options.database.reader.rows(connection, tableQuery(source.mapping)),
      mapping: source.mapping,
      origin: `postgres://${host}:${port}/${database}/${source.mapping.schema}.${source.mapping.table}`,
    });
  }
  if (source.kind === 'parquet') {
    if (!options.parquet) throw new Error('Parquet sources are turned off on this platform');
    return options.parquet.source(source, { ...options.web, signal }, scope);
  }
  if (source.kind === 'jsonl') return jsonlOf(source, options, scope, signal);
  if (source.kind === 'episerver') {
    const root = inside(options.folderRoot ?? '', source.path);
    if (!options.folderRoot || !root) throw new Error('the export file is not allowed');
    const pages = filterEpiserverPages(episerverPages(await readFile(root, 'utf8')), {
      language: source.language,
      pageTypes: source.pageTypes,
      offset: source.offset,
      ...(source.limit === undefined ? {} : { limit: source.limit }),
    });
    return episerverSource({ pages, ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}) });
  }
  if (!converter) throw new Error('KUDOS sources need a document converter');
  const kudos = options.kudos ?? {};
  const download = kudosFileDownloader(kudos, options.web, signal);
  return kudosSource({
    documents: kudosDocuments(kudosClientFor(kudos, source.profile), source),
    profile: kudosProfileFor(kudos, source.profile),
    maxFileBytes: maxDocumentBytes,
    fetchFile: async (file) => (await fetchKudosFile(file, download)).bytes,
    converter,
  });
};

/** The source kinds a dataset on the knowledge database takes; the others come with their first dataset there (issue 139). */
export const knowledgeSourceKinds = [
  'folder',
  'upload',
  'website',
  'kudos',
  'parquet',
  'jsonl',
  'cellar',
  'stortinget',
] as const;

export const knowledgeSourceRefusal = (kind: PipelineSpec['source']['kind']) =>
  (knowledgeSourceKinds as readonly string[]).includes(kind)
    ? undefined
    : `a source of kind ${kind} cannot fill a dataset on the knowledge database yet`;

/**
 * Whom a knowledge listing lists for: `tenant` reads uploads and connections, `owner` (`platform`
 * or the organisation number, as the dataset's scope) names folder documents.
 */
export interface KnowledgeListingScope {
  tenant: string;
  dataset: string;
  owner: string;
}

/**
 * Lists a pipeline's source for a run on the knowledge database without fetching what it can
 * compare by its listing, and loads one document from its record for an index job (ADR 0042).
 */
const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const firstDocument = async (source: IngestSource, what: string) => {
  for await (const doc of source.documents()) return doc;
  throw new Error(`${what} is gone from its source`);
};

/** A listing that counts as complete once it has been read to its end without an error. */
const listingOf = (
  deletes: Listing['deletes'],
  list: () => AsyncIterable<ListedDocument>,
  load: Listing['load'],
  file?: Listing['file'],
): Listing => {
  let complete = false;
  return {
    deletes,
    documents: async function* () {
      complete = false;
      yield* list();
      complete = true;
    },
    complete: () => complete,
    load,
    ...(file ? { file } : {}),
  };
};

/** A file whose bytes are no longer the sha256 its record names; the next run lists the new one. */
export class FileChanged extends Error {
  override readonly name = 'FileChanged';
}

/** A file a record names that its source no longer has, or that lies outside the source. */
export class FileGone extends Error {
  override readonly name = 'FileGone';
}

/** A fetched file, refused when it is no longer the file its record names. */
const sameFile = (file: DocumentFile, sha256: string): DocumentFile => {
  if (sha256Of(file.bytes) !== sha256)
    throw new FileChanged(
      'the file changed since it was listed; the next run converts the new one',
    );
  return file;
};

/** This many pages in a row that time out or answer 5xx while listed are an outage: the listing fails. */
export const unansweredPagesInARow = 5;

const timeoutCodes = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'ETIMEDOUT',
]);

/** Whether a page's fetch timed out or was answered with a 5xx. */
const pageUnanswered = (error: unknown) => {
  if (error instanceof HttpStatusError) return error.status >= 500;
  if (!(error instanceof Error)) return false;
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return error.name === 'TimeoutError' || (typeof code === 'string' && timeoutCodes.has(code));
};

/** The most one Parquet row's record may hold; a larger row is skipped as too_large. */
export const parquetRecordMaxBytes = 1024 * 1024;

/** The most a Parquet listing's records may hold together; more fails the listing. */
export const parquetListingMaxBytes = 256 * 1024 * 1024;

/** A row's record as a knowledge record keeps it: the whole row, or without its text when too large. */
const parquetRecordKept = (row: ParquetDocumentRecord) => {
  const bytes = Buffer.byteLength(JSON.stringify(row));
  if (bytes <= parquetRecordMaxBytes) return { record: { ...row }, bytes };
  const record: ParquetDocumentRecord = {
    id: row.id,
    origin: row.origin.slice(0, 2000),
    sourceId: row.sourceId.slice(0, 500),
    title: row.title.slice(0, 500),
    markdown: '',
    fields: {},
    skip: 'too_large',
    ...(row.format ? { format: row.format } : {}),
  };
  return { record: { ...record }, bytes: Buffer.byteLength(JSON.stringify(record)) };
};

/** A Parquet row read back from its knowledge record for an index job. */
const parquetRecordOf = (record: Record<string, unknown>): ParquetDocumentRecord => {
  const { id, origin, sourceId, title, markdown, fields } = record;
  if (
    typeof id !== 'string' ||
    typeof origin !== 'string' ||
    typeof sourceId !== 'string' ||
    typeof title !== 'string' ||
    typeof markdown !== 'string' ||
    !fields ||
    typeof fields !== 'object' ||
    Array.isArray(fields)
  )
    throw new IndexFault('not_parquet_row', 'the record is not a Parquet row');
  return record as unknown as ParquetDocumentRecord;
};

/**
 * Lists a pipeline's source for a run on the knowledge database without fetching what it can
 * compare by its listing, and loads one document from its record for an index job (ADR 0042).
 * Every fetch goes through the same guard and policies as `sourceOf`.
 */
export const knowledgeListingOf = async (
  spec: PipelineSpec,
  options: IngestSourceOptions,
  scope: KnowledgeListingScope,
  signal: AbortSignal,
): Promise<Listing> => {
  const source = spec.source;
  // A converter's error names the step convert in the failed-job log, not fetch (issue 1486).
  const converter = options.converter && convertingStep(options.converter);
  const refused = knowledgeSourceRefusal(source.kind) ?? sourceProblem(spec, options);
  if (refused) throw new Error(refused);
  if (source.kind === 'website') {
    const policy = websiteFetchPolicy({
      sitemapUrl: source.sitemap,
      ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
    });
    const web = websiteWeb(options, source.pace, paceKey(scope, spec), signal);
    const crawl = async () =>
      (
        await crawlSitemap(source.sitemap, source.baseUrl, policy, {
          ...web,
          includeHtml: true,
          keep: (e) => selected(new URL(e.loc).pathname, source.include, source.exclude),
        })
      ).filter((e) => !websiteSkip(e.loc, policy.allowedHosts, converter));
    const documentLimit = (loc: string) =>
      convertibleExtensions(converter).includes(extname(new URL(loc).pathname).toLowerCase())
        ? maxDocumentBytes
        : policy.maxMarkdownBytes;
    const converts = (loc: string) =>
      convertibleExtensions(converter).includes(extname(new URL(loc).pathname).toLowerCase());
    const fetchBody = async (entry: SitemapEntry) => {
      try {
        return await guardedFetchBytes(entry.loc, policy, documentLimit(entry.loc), web);
      } catch (error) {
        if (error instanceof HttpStatusError && (error.status === 404 || error.status === 410))
          throw new PageGone(`${entry.loc} answered HTTP ${error.status}`);
        throw error;
      }
    };
    return listingOf(
      'crawled',
      async function* () {
        let answered = false;
        let unanswered: unknown[] = [];
        let dated = false;
        for (const entry of await crawl()) {
          // The meta, labels and select lists are part of what a page is read with: a new list
          // reads every page again.
          const metadata = {
            loc: entry.loc,
            ...(entry.lastmod ? { lastmod: entry.lastmod } : {}),
            ...pageFieldRules(source),
          };
          // A page without lastmod has nothing to compare by until it is downloaded.
          if (entry.lastmod) dated = true;
          const files: ListedFile[] = entry.lastmod
            ? []
            : [
                await fetchBody(entry).then(
                  (body) => {
                    answered = true;
                    unanswered = [];
                    return {
                      name: entry.loc,
                      sha256: sha256Of(body.bytes),
                      ...(converts(entry.loc) ? { converts: true } : {}),
                    };
                  },
                  (error: unknown) => {
                    if (error instanceof PageGone) {
                      answered = true;
                      unanswered = [];
                      return { name: entry.loc };
                    }
                    if (signal.aborted || !pageUnanswered(error)) throw error;
                    unanswered.push(error);
                    if (unanswered.length >= unansweredPagesInARow) throw error;
                    // Without a hash its index job fetches it again, and fails only this document.
                    return { name: entry.loc };
                  },
                ),
              ];
          const unread = files.some((file) => !file.sha256);
          yield {
            id: urlToDoc(entry).id,
            record: { ...entry },
            metadata,
            files,
            ...(unread ? { unread } : {}),
          };
        }
        // A small site can be down with fewer pages than the limit; one with a lastmod page is not judged.
        if (!dated && !answered && unanswered.length > 1) throw unanswered.at(-1);
      },
      (record) =>
        firstDocument(
          websiteSource({
            entries: [record as unknown as SitemapEntry],
            ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
            ...pageFieldRules(source),
            ...(converter ? { converter } : {}),
            fetchBody,
          }),
          'the page',
        ),
      async (record, sha256) => {
        const entry = record as unknown as SitemapEntry;
        const body = await fetchBody(entry);
        return sameFile(
          {
            name: new URL(entry.loc).pathname,
            bytes: body.bytes,
            ...(body.contentType ? { mimetype: body.contentType } : {}),
          },
          sha256,
        );
      },
    );
  }
  if (source.kind === 'folder') {
    const root = inside(options.folderRoot ?? '', source.path);
    if (!options.folderRoot || !root) throw new Error('the folder is not allowed');
    const name = (path: string) => relative(root, path).split(sep).join('/');
    const converts = (path: string) =>
      convertibleExtensions(converter).includes(extname(path).toLowerCase());
    const fromRoot = resolve(options.folderRoot);
    const idOf = (path: string) =>
      folderDocumentId(scope.owner, relative(fromRoot, path).split(sep).join('/'));
    const list = async () =>
      findFolderFiles(root, 'all', folderScope(source.include, source.exclude));
    const folder = (entry: FolderEntry) =>
      folderSource({
        entries: [entry],
        basePath: `${root}${sep}`,
        ...(source.baseUrl ? { baseUrl: source.baseUrl } : {}),
        ...(source.keepExtension ? { keepExtension: true } : {}),
        ...(source.titleFrom ? { titleFrom: source.titleFrom } : {}),
        ...(source.extensions ? { extensions: source.extensions } : {}),
        ...(converter ? { converter } : {}),
        documentId: idOf,
      });
    return listingOf(
      'listed',
      async function* () {
        for (const entry of await list())
          yield {
            id: idOf(entry.path),
            record: { path: entry.path, lastmod: entry.lastmod },
            metadata: { path: name(entry.path) },
            files: [
              {
                name: name(entry.path),
                sha256: sha256Of(await readFile(entry.path)),
                ...(converts(entry.path) ? { converts: true } : {}),
              },
            ],
          };
      },
      (record) => {
        const path = String(record.path);
        if (!inside(root, path))
          throw new IndexFault('outside_folder', 'the file lies outside the folder');
        return firstDocument(folder({ path, lastmod: String(record.lastmod) }), 'the file');
      },
      async (record, sha256) => {
        const path = String(record.path);
        if (!inside(root, path)) throw new FileGone('the file lies outside the folder');
        return sameFile({ name: name(path), bytes: await readFile(path) }, sha256);
      },
    );
  }
  if (source.kind === 'parquet' || source.kind === 'jsonl') {
    let table: ParquetIngestSource;
    if (source.kind === 'jsonl') table = jsonlOf(source, options, scope, signal);
    else {
      if (!options.parquet) throw new Error('Parquet sources are turned off on this platform');
      table = await options.parquet.source(source, { ...options.web, signal }, scope);
    }
    const what = source.kind === 'jsonl' ? 'JSONL' : 'Parquet';
    return listingOf(
      'listed',
      async function* () {
        let bytes = 0;
        for await (const row of table.records()) {
          const kept = parquetRecordKept(row);
          bytes += kept.bytes;
          if (bytes > parquetListingMaxBytes)
            throw new Error(
              `the ${what} listing holds more than ${parquetListingMaxBytes} bytes of records`,
            );
          // The hash covers the whole mapped row, so a changed text or field is indexed again.
          yield {
            id: row.id,
            record: kept.record,
            metadata: { row: metadataHash({ ...row }) },
            files: [],
          };
        }
      },
      async (record) => parquetDocument(parquetRecordOf(record)),
    );
  }
  if (source.kind === 'upload') {
    const uploads = options.uploads;
    if (!uploads) throw new Error('uploads are turned off on this platform');
    const prefix = uploadPrefix(scope.dataset, scope.tenant);
    return listingOf(
      'explicit',
      async function* () {
        for (const info of await uploads.list(scope.tenant, prefix)) {
          const name = info.path.slice(prefix.length);
          if (isTableUpload(name)) continue;
          yield {
            id: uploadDocumentId(scope.tenant, info.path),
            record: { ...info },
            metadata: {
              path: name,
              contentType: info.contentType,
              ...pageFieldRules(source),
            },
            files: [
              {
                name,
                sha256: info.sha256,
                ...(convertibleExtensions(converter).includes(extname(name).toLowerCase())
                  ? { converts: true }
                  : {}),
              },
            ],
          };
        }
      },
      (record) => {
        const info = record as unknown as BlobInfo;
        if (info.tenant !== scope.tenant || !info.path.startsWith(prefix))
          throw new IndexFault('outside_dataset', 'the upload lies outside its dataset');
        return firstDocument(
          uploadSource({
            blobs: { list: async () => [info], get: (i) => uploads.get(i) },
            tenant: scope.tenant,
            prefix,
            ...pageFieldRules(source),
            ...(converter ? { converter } : {}),
          }),
          'the upload',
        );
      },
      async (record, sha256) => {
        const info = record as unknown as BlobInfo;
        if (info.tenant !== scope.tenant || !info.path.startsWith(prefix))
          throw new FileGone('the upload lies outside its dataset');
        const blob = await uploads.get(info);
        if (!blob) throw new FileGone('the upload is gone');
        return sameFile(
          { name: info.path.slice(prefix.length), bytes: blob.body, mimetype: info.contentType },
          sha256,
        );
      },
    );
  }
  if (source.kind === 'stortinget')
    return stortingetListing(source, {
      access: { pacer: options.hosts ?? processHostPacer, ...options.stortinget },
      ...(converter ? { converter } : {}),
      signal,
    });
  if (source.kind === 'cellar')
    return cellarListing(source, {
      access: { pacer: options.hosts ?? processHostPacer, ...options.cellar },
      ...(converter ? { converter } : {}),
      ...(options.listingProgress ? { progress: options.listingProgress } : {}),
      signal,
    });
  if (source.kind !== 'kudos') throw new Error(knowledgeSourceRefusal(source.kind));
  if (!converter) throw new Error('KUDOS sources need a document converter');
  const kudos = options.kudos ?? {};
  const download = kudosFileDownloader(kudos, options.web, signal);
  const client = kudosClientFor(kudos, source.profile);
  const profile = kudosProfileFor(kudos, source.profile);
  const listing = kudosListing(client, source);
  return {
    deletes: 'listed',
    documents: async function* () {
      for await (const raw of listing.documents()) {
        const { files, ...metadata } = raw;
        const id = fillInKudosFields(raw).id;
        const earlierIds = (kudos.earlierIds ?? kudosEarlierIds()).get(id);
        yield {
          id,
          record: { ...raw },
          metadata,
          files: (files ?? []).map((f) => ({
            name: f.uuid ?? f.url ?? '',
            ...(f.sha256 ? { sha256: f.sha256 } : {}),
            // A file KUDOS lists as too large is never downloaded, so it gets no convert job.
            ...(f.sha256 && Number(f.size ?? 0) <= maxDocumentBytes ? { converts: true } : {}),
          })),
          ...(earlierIds && earlierIds.length > 0 ? { earlierIds } : {}),
        };
      }
    },
    // Every page came back and every search reached its total (a listing from a later page never does).
    complete: listing.complete,
    file: async (record, sha256) => {
      const file = ((record as KudosDocument).files ?? []).find((f) => f.sha256 === sha256);
      if (!file) throw new FileGone('the document no longer lists the file');
      const fetched = await fetchKudosFile(file, download);
      return sameFile(
        {
          name: file.url?.split('/').pop() ?? `${sha256}.pdf`,
          bytes: fetched.bytes,
          ...(file.mimetype ? { mimetype: file.mimetype } : {}),
          fetchedFrom: { url: fetched.url, via: fetched.via },
        },
        sha256,
      );
    },
    load: async (record) => {
      const doc = await firstDocument(
        kudosSource({
          documents: [record as KudosDocument],
          profile,
          maxFileBytes: maxDocumentBytes,
          fetchFile: async (file) => (await fetchKudosFile(file, download)).bytes,
          converter,
        }),
        'the document',
      );
      return doc.prepare ? doc.prepare() : doc;
    },
  };
};
