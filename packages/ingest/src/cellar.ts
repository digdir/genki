/**
 * The cellar source (issue 1376): every EU act in force with an English text, and the Commission's
 * communications (COM) and staff working documents (SWD) from a start date, listed from CELLAR's
 * SPARQL endpoint and read from its XHTML, kept in step by its pipeline's runs like the Kudos fill.
 *
 * The listing is a set of paged SPARQL queries per resource type, never a list: one for the works
 * and their dates, one each for their EuroVoc subjects, directory codes, authors, consolidated
 * versions and amending acts, and the two vocabularies' labels and broader concepts. It counts as
 * complete only when every query's rows equal a COUNT of the same query, and the works listed equal a
 * COUNT of the slice's works. CELLAR's counts move between asks, so a differing count is asked again
 * up to three times; when no answer matches, a gap of at most 0.1% of the nearest is written but not
 * complete, so it deletes nothing, and a larger gap fails the run, which changes and deletes nothing
 * (issue 1630). An act that leaves the listing is deleted after two complete runs (ADR 0042, "Ingestion runs").
 *
 * The act is the document: a new consolidated version is a change to it, read again in place. An
 * amended act is two documents, its articles and annexes from its latest consolidated version in
 * force and its recitals from the act as adopted (issue 1283, Q19). One whose amendments CELLAR has
 * not consolidated at all is skipped as `not_consolidated`; one whose latest consolidation is older
 * than an amendment in force keeps that consolidation, dated in its title and so in every chunk's
 * context line. Every request goes through one pacer, one a second.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Chunk } from './chunk-document.js';
import { SourceRefused } from './source-refused.js';
import {
  adoptedActXhtml,
  CellarTextRefused,
  commissionXhtml,
  consolidatedActXhtml,
  latestConsolidation,
  recitalsXhtml,
  type CellarWorkText,
} from './cellar-xhtml.js';
import { processHostPacer, type HostPacer } from './host-pacer.js';
import { HttpStatusError } from './website.js';
import type { DocumentConverter } from './converter.js';
import type { ListedDocument, Listing } from './document-records.js';
import type { ListingProgress } from './listing-progress.js';
import { readDocument } from './documents.js';
import { documentId } from './ids.js';
import type { SkipReason, SourceDocument } from './pipeline.js';
import { ResponseTooLarge } from './website.js';

/** The act types a cellar source lists, by CELLAR's resource-type code, with the name a field gives them. */
export const cellarActTypes = {
  REG: 'regulation',
  REG_IMPL: 'implementing regulation',
  REG_DEL: 'delegated regulation',
  DIR: 'directive',
  DIR_IMPL: 'implementing directive',
  DIR_DEL: 'delegated directive',
  DEC: 'decision',
  DEC_IMPL: 'implementing decision',
  DEC_DEL: 'delegated decision',
} as const;
export type CellarActType = keyof typeof cellarActTypes;
const actTypeCodes = Object.keys(cellarActTypes) as [CellarActType, ...CellarActType[]];

const commissionKinds = {
  COM: { code: 'DC', name: 'communication' },
  SWD: { code: 'SC', name: 'staff working document' },
} as const;
type CommissionKind = keyof typeof commissionKinds;

/** A EuroVoc concept id, as in http://eurovoc.europa.eu/3030 or …/c_3dfe52ca. */
const eurovocId = z.string().regex(/^(?:\d{1,6}|c_[0-9a-f]{8})$/, 'a EuroVoc id such as 3030');

export const cellarSourceSpec = z.strictObject({
  kind: z.literal('cellar'),
  types: z
    .array(z.enum(actTypeCodes))
    .min(1)
    .default([...actTypeCodes])
    .describe('The act types listed, by CELLAR resource-type code; every one by default'),
  subjects: z
    .array(eurovocId)
    .min(1)
    .max(500)
    .optional()
    .describe('EuroVoc ids: only works about one of them, or a narrower concept, are listed'),
  commissionSince: z.iso
    .date()
    .optional()
    .describe('COM and SWD documents dated from this day are listed too; none without it'),
});
export type CellarSourceSpec = z.infer<typeof cellarSourceSpec>;

/** Why a change to a cellar pipeline narrows what it lists, or undefined when it only widens. */
export const cellarNarrowing = (
  before: CellarSourceSpec,
  after: CellarSourceSpec,
): { path: string; message: string } | undefined => {
  const refuse = (field: string, change: string) => ({
    path: `spec.source.${field}`,
    message: `Et utvalg fra CELLAR kan bare utvides: ${change}. Det som faller utenfor, ville blitt slettet etter to fullstendige innlesinger. Lag en ny innlesing for et smalere utvalg.`,
  });
  const lostTypes = before.types.filter((t) => !after.types.includes(t));
  if (lostTypes.length > 0) return refuse('types', `typene mister ${lostTypes.join(', ')}`);
  if (after.subjects) {
    if (!before.subjects) return refuse('subjects', 'et utvalg av emner settes');
    const lostSubjects = before.subjects.filter((s) => !after.subjects?.includes(s));
    if (lostSubjects.length > 0)
      return refuse('subjects', `emnene mister ${lostSubjects.join(', ')}`);
  }
  if (before.commissionSince) {
    if (!after.commissionSince) return refuse('commissionSince', 'Kommisjonens dokumenter tas ut');
    if (after.commissionSince > before.commissionSince)
      return refuse(
        'commissionSince',
        `startdatoen flyttes fra ${before.commissionSince} til ${after.commissionSince}`,
      );
  }
  return undefined;
};

/** A response as a cellar source reads it: the parts of the Fetch API's it uses. */
export interface CellarResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  body: AsyncIterable<Uint8Array> | null;
}

export type CellarFetch = (
  url: string,
  init: {
    method?: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    redirect: 'manual';
    signal: AbortSignal;
  },
) => Promise<CellarResponse>;

export interface CellarAccess {
  fetch?: CellarFetch;
  /** Every request to CELLAR, the listing's and the index jobs'; by default the one of this process. */
  pacer?: HostPacer;
  /** How a retry waits; by default a timer. */
  sleep?: (ms: number) => Promise<void>;
  /** The run's day in Oslo, as yyyy-mm-dd: what is consolidated and in force is read as of it. */
  today?: () => string;
  /** Rows per SPARQL page. */
  pageSize?: number;
}

const sparqlEndpoint = 'https://publications.europa.eu/webapi/rdf/sparql';
const cellarHost = 'publications.europa.eu';
/** A CELEX as one path segment, ( ) and / encoded: CELLAR answers 404 to 32012D0281(01). */
const celexSegment = (celex: string) =>
  encodeURIComponent(celex).replace(
    /[()]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const celexResource = (celex: string) =>
  `https://${cellarHost}/resource/celex/${celexSegment(celex)}`;
const userAgent = 'genki-cellar-source';

/** Attempts per request before it fails: CELLAR's SPARQL endpoint answers 502 for minutes at a time. */
export const cellarAttempts = 6;
/** The first retry's wait; each later one waits twice as long (5, 10, 20, 40 and 80 s). */
export const cellarBackoffMs = 5000;
/** How often a count is asked in all when it differs from the rows read (issue 1630). */
export const cellarCountAsks = 4;
/** The gap a listing may have to the nearest count when no count matches, as a share of it, rounded up. */
export const cellarCountGap = 0.001;
/** One trivial query took 179 s on 5 Dec 2026; a query that takes ten minutes has failed. */
const sparqlTimeoutMs = 600_000;
const textTimeoutMs = 300_000;
const defaultPageSize = 5000;
/** The most a text may hold once its inline images are left out (ADR 0039's file cap). */
export const cellarMaxTextBytes = 50 * 1024 * 1024;

/** A listing that ended early or whose rows are over the cap from every count CELLAR gave: the run changes nothing. */
export class CellarListingIncomplete extends Error {
  override readonly name = 'CellarListingIncomplete';
}

/** A request CELLAR answered with an error on every attempt. */
export class CellarUnavailable extends Error {
  override readonly name = 'CellarUnavailable';
}

/** A query Virtuoso refuses as a query, not an outage: asking again gets the same answer (issue 1404). */
export class CellarQueryRefused extends SourceRefused {
  override readonly name = 'CellarQueryRefused';
  /** Virtuoso's error code, such as SR353, or the HTTP status when CELLAR's text names none. */
  readonly code: string;
  /** The query part, its offset and CELLAR's public message: safe for the failed-job log to print. */
  readonly detail: string;
  constructor(query: string, offset: number, status: number, message: string) {
    const detail = `${query} at offset ${offset}, HTTP ${status}: ${message}`;
    super(`CELLAR refused the query ${detail}`);
    this.detail = detail;
    this.code = /\bError ([A-Z]{2}\d{3})\b/.exec(message)?.[1] ?? `HTTP ${status}`;
  }
}

/** The most of CELLAR's message a refusal quotes. */
const refusalChars = 400;

/** CELLAR's message when it refuses the query itself: a 400, or a 500 naming Virtuoso class 22023 or 37000. */
const queryRefusal = async (response: CellarResponse) => {
  if (response.status !== 400 && response.status !== 500) return undefined;
  const text = await response.text();
  if (response.status === 500 && !/\bVirtuoso (?:22023|37000)\b/.test(text)) return undefined;
  // CELLAR echoes the whole query after its message; the query is named in the error already.
  const message = (text.split(/\n\s*SPARQL query:/)[0] ?? '').replace(/\s+/g, ' ').trim();
  return message.length > refusalChars ? `${message.slice(0, refusalChars)} …` : message;
};

/** A text CELLAR does not have: an act or version listed with English XHTML that answers 404. */
class CellarNotFound extends Error {
  override readonly name = 'CellarNotFound';
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const osloToday = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });

/** Whether a status or error is worth another attempt: a server error, a rate limit or a timeout. */
const retryable = (status: number) => status >= 500 || status === 429 || status === 408;

const isAbort = (error: unknown) =>
  error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');

/** One request, paced and retried on an outage; never on the run's abort or what `refused` turns into an error. */
const paced = async (
  access: Required<Pick<CellarAccess, 'fetch' | 'pacer' | 'sleep'>>,
  url: string,
  init: Omit<Parameters<CellarFetch>[1], 'signal' | 'redirect'>,
  timeoutMs: number,
  signal: AbortSignal,
  refused?: (response: CellarResponse) => Promise<CellarQueryRefused | undefined>,
): Promise<CellarResponse> => {
  let last = '';
  let heldMs = 0;
  let attempts = 0;
  for (let attempt = 0; attempt < cellarAttempts; attempt++) {
    attempts = attempt + 1;
    if (attempt > 0) await access.sleep(cellarBackoffMs * 2 ** (attempt - 1));
    signal.throwIfAborted();
    await access.pacer.take(url, { signal });
    try {
      const response = await access.fetch(url, {
        ...init,
        redirect: 'manual',
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      const queryRefusal = await refused?.(response);
      if (queryRefusal || !retryable(response.status)) access.pacer.served(url);
      if (queryRefusal) throw queryRefusal;
      if (!retryable(response.status)) return response;
      last = `HTTP ${response.status}`;
      if (response.status === 429 || response.status === 503) {
        const refusal = new HttpStatusError(
          response.status,
          `CELLAR answered ${last}`,
          response.headers.get('retry-after') ?? undefined,
        );
        // The hold keeps every job off CELLAR; the next attempt's turn waits it out.
        try {
          heldMs = access.pacer.refused(url, refusal, heldMs);
        } catch {
          break;
        }
      }
    } catch (error) {
      if (signal.aborted || error instanceof CellarQueryRefused) throw error;
      last = isAbort(error) ? 'a timeout' : (error as Error).message;
    }
  }
  throw new CellarUnavailable(`CELLAR answered ${last} on ${attempts} attempts`);
};

const sparqlResult = z.object({
  results: z.object({
    bindings: z.array(
      z.record(
        z.string(),
        z.object({
          type: z.string().optional(),
          value: z.string(),
          datatype: z.string().optional(),
          'xml:lang': z.string().optional(),
        }),
      ),
    ),
  }),
});

type Row = Record<string, string>;

const prefixes = `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>
PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
PREFIX rt: <http://publications.europa.eu/resource/authority/resource-type/>`;

const english = (variable: string) =>
  `?e cdm:expression_belongs_to_work ${variable} ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> . ?m cdm:manifestation_manifests_expression ?e ; cdm:manifestation_type "xhtml"^^xsd:string`;

/** One slice of the listing: the acts of one type in force, or one Commission kind from its date. */
interface Slice {
  name: string;
  /** The graph pattern that binds ?w and ?celex for every work of the slice. */
  pattern: string;
  act: boolean;
  documentType: string;
  resourceType: string;
}

const slicesOf = (spec: CellarSourceSpec): Slice[] => [
  ...spec.types.map((type) => ({
    name: type,
    pattern: `?w cdm:resource_legal_in-force true ; cdm:work_has_resource-type rt:${type} ; cdm:resource_legal_id_celex ?celex .
 FILTER EXISTS { ${english('?w')} }`,
    act: true,
    documentType: cellarActTypes[type],
    resourceType: type,
  })),
  ...(spec.commissionSince
    ? (Object.keys(commissionKinds) as CommissionKind[]).map((kind) => ({
        name: kind,
        pattern: `?w cdm:resource_legal_id_celex ?celex ; cdm:work_date_document ?since .
 FILTER(REGEX(STR(?celex), "^5[0-9]{4}${commissionKinds[kind].code}"))
 FILTER(?since >= "${spec.commissionSince}"^^xsd:date)
 FILTER EXISTS { ${english('?w')} }`,
        act: false,
        documentType: commissionKinds[kind].name,
        resourceType: kind,
      }))
    : []),
];

/** The listing's queries for one slice. Each starts with a `# cellar:` line naming it in logs and tests. */
const sliceQueries = (slice: Slice) => {
  const named = (what: string, select: string, where: string) =>
    `# cellar:${what}:${slice.name}\n${prefixes}\nSELECT ${what === 'count' ? '' : 'DISTINCT '}${select} WHERE {\n ${slice.pattern}\n ${where}\n}`;
  return {
    count: named('count', '(COUNT(DISTINCT ?celex) AS ?n)', ''),
    works: named(
      'works',
      '?celex ?eli ?date ?eif ?eov ?title',
      `OPTIONAL { ?w cdm:resource_legal_eli ?eli }
 OPTIONAL { ?w cdm:work_date_document ?date }
 OPTIONAL { ?w cdm:resource_legal_date_entry-into-force ?eif }
 OPTIONAL { ?w cdm:resource_legal_date_end-of-validity ?eov }
 OPTIONAL { ?t cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title }`,
    ),
    subjects: named('subjects', '?celex ?s', '?w cdm:work_is_about_concept_eurovoc ?s .'),
    directory: named(
      'directory',
      '?celex ?d',
      '?w cdm:resource_legal_is_about_concept_directory-code ?d .',
    ),
    // Each author's English label in the same query: the corporate-body scheme as a whole is too slow to list.
    authors: named(
      'authors',
      '?celex ?a ?al',
      '?w cdm:work_created_by_agent ?a . OPTIONAL { ?a skos:prefLabel ?al FILTER(LANG(?al) = "en") }',
    ),
    ...(slice.act
      ? {
          consolidations: named(
            'consolidations',
            '?celex ?cons ?engx',
            `?c cdm:act_consolidated_consolidates_resource_legal ?w ; cdm:resource_legal_id_celex ?cons .
 BIND(EXISTS { ${english('?c')} } AS ?engx)`,
          ),
          amendments: named(
            'amendments',
            '?celex ?by ?byeif',
            `?a cdm:resource_legal_amends_resource_legal ?w ; cdm:resource_legal_id_celex ?by .
 OPTIONAL { ?a cdm:resource_legal_date_entry-into-force ?byeif }`,
          ),
        }
      : {}),
  };
};

const vocabularyQuery = (name: string, scheme: string, broader: boolean) =>
  `# cellar:vocabulary:${name}\n${prefixes}\nSELECT DISTINCT ?s ?l${broader ? ' ?b' : ''} WHERE {\n ?s skos:inScheme <${scheme}> ; skos:prefLabel ?l FILTER(LANG(?l) = "en")${broader ? '\n OPTIONAL { ?s skos:broader ?b }' : ''}\n}`;

const vocabularies = {
  eurovoc: vocabularyQuery('eurovoc', 'http://eurovoc.europa.eu/100141', true),
  directory: vocabularyQuery(
    'directory',
    'http://publications.europa.eu/resource/authority/dir-eu-legal-act',
    true,
  ),
};

/** The last segment of a CELLAR or EuroVoc URI: 3030, c_3dfe52ca, 131030, CONSIL. */
const idOf = (uri: string) => uri.slice(uri.lastIndexOf('/') + 1);

const day = (value: string | undefined) => value?.slice(0, 10);

interface Vocabulary {
  labels: Map<string, string>;
  broader: Map<string, string[]>;
}

const vocabularyOf = (rows: Row[]): Vocabulary => {
  const labels = new Map<string, string>();
  const broader = new Map<string, string[]>();
  for (const row of rows) {
    const id = idOf(row.s ?? '');
    if (!id) continue;
    if (row.l && !labels.has(id)) labels.set(id, row.l);
    if (row.b) broader.set(id, [...new Set([...(broader.get(id) ?? []), idOf(row.b)])]);
  }
  return { labels, broader };
};

/** A concept and every concept above it, nearest first, each once. */
const withBroader = (ids: Iterable<string>, vocabulary: Vocabulary) => {
  const out: string[] = [];
  const seen = new Set<string>();
  const queue = [...ids];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    queue.push(...(vocabulary.broader.get(id) ?? []));
  }
  return out;
};

/** One work as the listing gathers it from its queries. */
interface Work {
  celex: string;
  slice: Slice;
  eli?: string;
  date?: string;
  inForceFrom?: string;
  endOfValidity?: string;
  title?: string;
  subjects: Set<string>;
  directory: Set<string>;
  authors: Set<string>;
  consolidations: Set<string>;
  /** Each amending act, with its latest entry into force up to today, or '' when CELLAR gives none. */
  amendments: Map<string, string>;
}

/** The part of a work a document holds. */
type CellarPart = 'whole' | 'articles' | 'recitals';

/** What an index job reads a document from: the listing's facts, so nothing is asked of SPARQL again. */
export interface CellarRecord {
  celex: string;
  part: CellarPart;
  act: boolean;
  title: string;
  date?: string;
  url: string;
  /** The consolidated version the articles are read from. */
  consolidated?: { celex: string; date: string };
  /** Amending acts in force that the consolidated version is older than. */
  lateBy?: string[];
  /** Why the document is skipped rather than read. */
  refused?: SkipReason;
  fields: Record<string, string | string[]>;
}

const eurLexCelex = (celex: string) =>
  `https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:${celex}`;

/** The act's page as adopted: its ELI on EUR-Lex, or its CELEX page when it has none. */
const adoptedPage = (celex: string, eli: string | undefined) =>
  eli?.startsWith('http://data.europa.eu/eli/')
    ? `https://eur-lex.europa.eu/eli/${eli.slice('http://data.europa.eu/eli/'.length)}`
    : eurLexCelex(celex);

/** A title short enough for every chunk's context line, cut at a word. */
const shortTitle = (title: string, max = 200) => {
  const flat = title.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 40))} …`;
};

/** The text reader's version, in every record's metadata: raising it reads every act once more. */
export const cellarReaderVersion = 2;

export const cellarDocumentId = (celex: string, part: CellarPart) =>
  documentId(part === 'recitals' ? `cellar:${celex}:recitals` : `cellar:${celex}`);

const definedFields = (fields: Record<string, string | string[] | undefined>) =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0),
    ),
  ) as Record<string, string | string[]>;

/** A work's documents as the listing yields them: one, or two for an amended act. */
const documentsOf = (
  work: Work,
  vocabularies: { eurovoc: Vocabulary; directory: Vocabulary },
  today: string,
): ListedDocument[] => {
  const subjects = withBroader(work.subjects, vocabularies.eurovoc);
  const directory = withBroader(work.directory, vocabularies.directory);
  const name = shortTitle(work.title ?? work.celex);
  const base = {
    celex: work.celex,
    eli: work.eli,
    document_type: work.slice.documentType,
    resource_type: work.slice.resourceType,
    date: work.date,
    in_force_from: work.inForceFrom,
    end_of_validity: work.endOfValidity,
    eurovoc: subjects,
    eurovoc_labels: subjects.flatMap((s) => vocabularies.eurovoc.labels.get(s) ?? []),
    directory_codes: directory,
    directory_labels: directory.flatMap((d) => vocabularies.directory.labels.get(d) ?? []),
    author: [...work.authors].sort(),
  };
  const listed = (record: CellarRecord): ListedDocument => ({
    id: cellarDocumentId(record.celex, record.part),
    record: { ...record },
    // The whole record and the reader: a new version, amendment, field or reader is read again.
    metadata: { ...record, reader: cellarReaderVersion },
    files: [],
  });
  const whole = (title: string): CellarRecord => ({
    celex: work.celex,
    part: 'whole',
    act: work.slice.act,
    title,
    ...(work.date ? { date: work.date } : {}),
    url: work.slice.act ? adoptedPage(work.celex, work.eli) : eurLexCelex(work.celex),
    fields: definedFields({ ...base, title }),
  });
  if (!work.slice.act) return [listed(whole(`${work.celex} ${name}`))];
  // An amending act is in force once one of its dates of entry into force has passed, or when CELLAR gives none.
  const inForce = [...work.amendments].filter(([, date]) => date === '' || date <= today);
  if (inForce.length === 0) return [listed(whole(`${work.celex} ${name}`))];
  const recitalsTitle = `${work.celex} ${name}, recitals`;
  const recitals: CellarRecord = {
    celex: work.celex,
    part: 'recitals',
    act: true,
    title: recitalsTitle,
    ...(work.date ? { date: work.date } : {}),
    url: adoptedPage(work.celex, work.eli),
    fields: definedFields({ ...base, title: recitalsTitle, part: 'recitals' }),
  };
  const version = latestConsolidation(work.celex, [...work.consolidations], today);
  if (!version) {
    const title = `${work.celex} ${name}`;
    return [
      listed({
        celex: work.celex,
        part: 'articles',
        act: true,
        title,
        url: adoptedPage(work.celex, work.eli),
        refused: 'not_consolidated',
        fields: definedFields({ ...base, title, part: 'articles' }),
      }),
      listed(recitals),
    ];
  }
  const lateBy = inForce
    .filter(([, date]) => date !== '' && date > version.date)
    .map(([act]) => act)
    .sort();
  const title = `${work.celex} ${name}, consolidated to ${version.date}`;
  return [
    listed({
      celex: work.celex,
      part: 'articles',
      act: true,
      title,
      ...(work.date ? { date: work.date } : {}),
      url: eurLexCelex(version.celex),
      consolidated: version,
      ...(lateBy.length > 0 ? { lateBy } : {}),
      fields: definedFields({
        ...base,
        title,
        part: 'articles',
        consolidated_to: version.date,
        consolidated_celex: version.celex,
      }),
    }),
    listed(recitals),
  ];
};

const accessOf = (access: CellarAccess) => ({
  fetch: access.fetch ?? (globalThis.fetch as unknown as CellarFetch),
  pacer: access.pacer ?? processHostPacer,
  sleep: access.sleep ?? wait,
});

const sparqlBindings = sparqlResult.shape.results.shape.bindings;
type Binding = z.infer<typeof sparqlBindings>[number];

/** A query's kept-page key: its name and a hash of its text and page size (issue 1416). */
const partOf = (query: string, pageSize: number) =>
  `${query.slice(0, query.indexOf('\n')).replace(/^# /, '')}:${createHash('sha256')
    .update(`${pageSize}\n${query}`)
    .digest('hex')
    .slice(0, 16)}`;

/** One query's distinct rows, sorted in a subquery and paged outside it (SR353); kept pages read on. */
const sparqlRows = async (
  access: ReturnType<typeof accessOf>,
  query: string,
  signal: AbortSignal,
  pageSize?: number,
  progress?: ListingProgress,
): Promise<Row[]> => {
  const size = pageSize ?? defaultPageSize;
  const name = query.slice(0, query.indexOf('\n')).replace(/^# /, '');
  const at = query.indexOf('SELECT ');
  const select = /SELECT (.*?) WHERE/.exec(query)?.[1] ?? '';
  const variables = [...select.matchAll(/\?(\w+)/g)].map((m) => `?${m[1]}`);
  const aggregate = select.includes('COUNT(');
  // A count is one short query, asked again on every attempt; only a paged query is kept.
  const kept = aggregate ? undefined : progress;
  const part = partOf(query, size);
  const rows: Row[] = [];
  const seen = new Set<string>();
  // A whole term, as DISTINCT compares it: "T"@en and "T"^^xsd:string are two rows.
  const rowKey = (binding: Binding) =>
    JSON.stringify(
      variables.map((v) => {
        const term = binding[v.slice(1)];
        return term ? [term.type, term.datatype, term['xml:lang'], term.value] : null;
      }),
    );
  // Adds a page's rows; true when it is the query's last page.
  const take = (bindings: Binding[], offset: number) => {
    // SPARQL does not promise the order across pages: a repeated row means another was left out.
    if (!aggregate)
      for (const binding of bindings) {
        const key = rowKey(binding);
        if (seen.has(key))
          throw new CellarListingIncomplete(
            `the cellar query ${name} gave a row twice at offset ${offset}: its pages were not in one order`,
          );
        seen.add(key);
      }
    rows.push(
      ...bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value]))),
    );
    return aggregate || bindings.length < size;
  };
  // A page as CELLAR answers it now.
  const read = async (page: number) => {
    const offset = page * size;
    const paged = aggregate
      ? query
      : `${query.slice(0, at)}SELECT ${variables.join(' ')} WHERE {\n {\n ${query.slice(at)}\n ORDER BY ${variables.join(' ')}\n }\n}\nLIMIT ${size} OFFSET ${offset}`;
    const response = await paced(
      access,
      sparqlEndpoint,
      {
        method: 'POST',
        headers: {
          Accept: 'application/sparql-results+json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': userAgent,
        },
        body: new URLSearchParams({ query: paged }).toString(),
      },
      sparqlTimeoutMs,
      signal,
      async (answer) => {
        const message = await queryRefusal(answer);
        return message === undefined
          ? undefined
          : new CellarQueryRefused(name, offset, answer.status, message);
      },
    );
    if (response.status !== 200)
      throw new CellarUnavailable(`CELLAR's SPARQL endpoint answered HTTP ${response.status}`);
    return sparqlResult.parse(JSON.parse(await response.text())).results.bindings;
  };
  // The page store is a help, not a source: when it fails, the listing goes on without it.
  const stored = async <T>(work: () => Promise<T>, otherwise: T) => {
    try {
      return await work();
    } catch (error) {
      kept?.failed?.(part, error);
      return otherwise;
    }
  };
  try {
    let first = 0;
    if (kept) {
      const pages = await stored(() => kept.pages(part), new Map<number, unknown[]>());
      let last: Binding[] = [];
      for (; pages.has(first); first++) {
        const parsed = sparqlBindings.safeParse(pages.get(first));
        // A page the store holds in another shape is read again, with every page after it.
        if (!parsed.success) break;
        last = parsed.data;
        if (take(parsed.data, first * size)) {
          kept.resumed?.(part, first + 1, (first + 1) * size);
          return rows;
        }
      }
      // Pages kept past a gap or a bad page are an earlier attempt's, and first writes win: start over.
      const stale = [...pages.keys()].some((page) => page >= first);
      // A row CELLAR added or dropped on a kept page moves the last one: the part starts over too.
      if (
        stale ||
        (first > 0 && (await read(first - 1)).map(rowKey).join() !== last.map(rowKey).join())
      ) {
        await stored(() => kept.drop(part), undefined);
        rows.length = 0;
        seen.clear();
        first = 0;
      }
      if (first > 0) kept.resumed?.(part, first, first * size);
    }
    for (let page = first; ; page++) {
      const bindings = await read(page);
      const last = take(bindings, page * size);
      // Kept once it passed the repeated-row check, so a kept page never holds a row twice.
      if (kept) await stored(() => kept.keep(part, page, bindings), undefined);
      if (last) return rows;
    }
  } catch (error) {
    if (error instanceof CellarListingIncomplete && kept)
      await stored(() => kept.drop(part), undefined);
    throw error;
  }
};

/** A query's name from its `# cellar:` line, such as `cellar:works:REG`: never its text. */
const nameOf = (query: string) => query.slice(0, query.indexOf('\n')).replace(/^# /, '');

/** The query counting a query's rows, named as it with `:rows` after its `# cellar:` line. */
const rowCountQuery = (query: string) => {
  const newline = query.indexOf('\n');
  const head = query.slice(0, newline);
  const rest = query.slice(newline + 1);
  const select = rest.indexOf('SELECT ');
  return `${head}:rows\n${rest.slice(0, select)}SELECT (COUNT(*) AS ?n) WHERE {\n { ${rest.slice(select)} }\n}`;
};

/** Every work of the source's selection, read whole or not at all. */
const listWorks = async (
  spec: CellarSourceSpec,
  access: CellarAccess,
  signal: AbortSignal,
  today: string,
  progress?: ListingProgress,
) => {
  const http = accessOf(access);
  // Forgets a part that failed its count; a store that fails then is told, and the error stays the count's.
  const dropPart = async (query: string) => {
    const part = partOf(query, access.pageSize ?? defaultPageSize);
    await progress?.drop(part).catch((error: unknown) => progress.failed?.(part, error));
  };
  // Cleared by a check that passed only within the cap: such a listing is written, but not complete.
  let exact = true;
  /**
   * Checks rows read against CELLAR's count, which can differ from one ask to the next (issue 1630):
   * a differing count is asked again up to three times, and the rows pass when any answer matches.
   * When none does, a gap of at most 0.1% of the nearest answer, rounded up, passes as not exact.
   */
  const checked = async (query: string, read: number, ask: () => Promise<number>) => {
    const counts = [await ask()];
    for (let again = 0; again < cellarCountAsks - 1 && !counts.includes(read); again++) {
      await http.sleep(cellarBackoffMs * 2 ** again);
      counts.push(await ask());
    }
    const nearest = counts
      .filter(Number.isFinite)
      .sort((a, b) => Math.abs(a - read) - Math.abs(b - read))[0];
    const outcome = counts.includes(read)
      ? 'matched'
      : nearest !== undefined && Math.abs(nearest - read) <= Math.ceil(nearest * cellarCountGap)
        ? 'in_cap'
        : 'failed';
    progress?.counted?.({ query: nameOf(query), rows: read, counts, outcome });
    if (outcome === 'in_cap') exact = false;
    return { passed: outcome !== 'failed', counts };
  };
  // A page that comes back short ends a query, so each query's rows are checked against its count.
  const rows = async (query: string) => {
    const read = await sparqlRows(http, query, signal, access.pageSize, progress);
    if (query.includes('COUNT(')) return read;
    const check = await checked(query, read.length, async () =>
      Number((await sparqlRows(http, rowCountQuery(query), signal))[0]?.n ?? Number.NaN),
    );
    if (!check.passed) {
      // Its kept pages disagree with CELLAR now, or were short: the next attempt reads it whole.
      await dropPart(query);
      throw new CellarListingIncomplete(
        `the cellar query ${nameOf(query)} gave ${read.length} rows, and CELLAR counts ${check.counts.join(', ')}`,
      );
    }
    return read;
  };
  const vocabulary = {
    eurovoc: vocabularyOf(await rows(vocabularies.eurovoc)),
    directory: vocabularyOf(await rows(vocabularies.directory)),
  };
  const works = new Map<string, Work>();
  for (const slice of slicesOf(spec)) {
    const queries = sliceQueries(slice);
    const countWorks = async () => Number((await rows(queries.count))[0]?.n ?? Number.NaN);
    const own = new Map<string, Work>();
    for (const row of await rows(queries.works)) {
      const celex = row.celex;
      if (!celex) continue;
      const work = own.get(celex) ?? {
        celex,
        slice,
        subjects: new Set<string>(),
        directory: new Set<string>(),
        authors: new Set<string>(),
        consolidations: new Set<string>(),
        amendments: new Map<string, string>(),
      };
      own.set(celex, work);
      if (row.eli && !work.eli) work.eli = row.eli;
      if (row.date && !work.date) work.date = row.date.slice(0, 10);
      if (row.title && !work.title) work.title = row.title;
      const eif = day(row.eif);
      if (eif && (!work.inForceFrom || eif < work.inForceFrom)) work.inForceFrom = eif;
      const eov = day(row.eov);
      if (eov && (!work.endOfValidity || eov > work.endOfValidity)) work.endOfValidity = eov;
    }
    // Every page came back, and the works listed are the works CELLAR counts, or within the cap of them.
    const tally = await checked(queries.count, own.size, countWorks);
    if (!tally.passed) {
      await dropPart(queries.works);
      throw new CellarListingIncomplete(
        `the cellar listing of ${slice.name} gave ${own.size} works, and CELLAR counts ${tally.counts.join(', ')}`,
      );
    }
    const each = async (query: string | undefined, take: (work: Work, row: Row) => void) => {
      if (!query) return;
      for (const row of await rows(query)) {
        const work = own.get(row.celex ?? '');
        if (work) take(work, row);
      }
    };
    await each(queries.subjects, (w, r) => r.s && w.subjects.add(idOf(r.s)));
    await each(queries.directory, (w, r) => r.d && w.directory.add(idOf(r.d)));
    await each(queries.authors, (w, r) => r.a && w.authors.add(r.al ?? idOf(r.a)));
    await each(queries.consolidations, (w, r) => {
      // A consolidated version without an English text cannot be read, so it is not a version here.
      if (r.cons && (r.engx === '1' || r.engx === 'true')) w.consolidations.add(r.cons);
    });
    const amendmentDates = new Map<Work, Map<string, string[]>>();
    await each(queries.amendments, (w, r) => {
      if (!r.by) return;
      const dates = amendmentDates.get(w) ?? new Map<string, string[]>();
      amendmentDates.set(w, dates);
      dates.set(r.by, [...(dates.get(r.by) ?? []), day(r.byeif) ?? '']);
    });
    // Decided once every date is in, so the order CELLAR gives them in does not matter.
    for (const [work, dates] of amendmentDates)
      for (const [act, all] of dates) {
        const inForce = amendmentInForce(all, today);
        if (inForce !== undefined) work.amendments.set(act, inForce);
      }
    for (const [celex, work] of own) if (!works.has(celex)) works.set(celex, work);
  }
  return { works, vocabulary, exact };
};

/**
 * An amending act's date in force from its dates of entry into force: the latest up to today (parts of
 * an act may apply later), '' when CELLAR gives none for it, and undefined when every date lies ahead.
 */
const amendmentInForce = (dates: string[], today: string) => {
  const passed = dates.filter((d) => d !== '' && d <= today).sort();
  if (passed.length > 0) return passed.at(-1);
  return dates.includes('') ? '' : undefined;
};

const keptBySubjects = (work: Work, subjects: Set<string> | undefined, eurovoc: Vocabulary) =>
  !subjects || withBroader(work.subjects, eurovoc).some((s) => subjects.has(s));

/** Strips each inline image's data from a text as it streams in, so the cap counts what is kept. */
export const withoutInlineImages = async (
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  maxBytes: number,
): Promise<string> => {
  const decoder = new TextDecoder();
  const markers = ['src="data:', "src='data:"];
  const keep = Math.max(...markers.map((m) => m.length));
  let out = '';
  let bytes = 0;
  let pending = '';
  let quote: string | undefined;
  const emit = (text: string) => {
    out += text;
    bytes += Buffer.byteLength(text);
    if (bytes > maxBytes)
      throw new ResponseTooLarge(`the text holds more than ${maxBytes} bytes without its images`);
  };
  const drain = (final: boolean) => {
    for (;;) {
      if (quote) {
        const end = pending.indexOf(quote);
        if (end < 0) {
          pending = '';
          return;
        }
        emit(quote);
        pending = pending.slice(end + 1);
        quote = undefined;
        continue;
      }
      const found = markers
        .map((m) => ({ m, at: pending.indexOf(m) }))
        .filter((f) => f.at >= 0)
        .sort((a, b) => a.at - b.at)[0];
      if (found) {
        quote = found.m.charAt(4);
        emit(`${pending.slice(0, found.at)}src=${quote}`);
        pending = pending.slice(found.at + found.m.length);
        continue;
      }
      const cut = final ? pending.length : Math.max(0, pending.length - keep);
      emit(pending.slice(0, cut));
      pending = pending.slice(cut);
      return;
    }
  };
  for await (const chunk of chunks) {
    pending += decoder.decode(chunk, { stream: true });
    drain(false);
  }
  pending += decoder.decode();
  drain(true);
  return out;
};

/** A CELLAR address over https: CELLAR links and redirects to its own http addresses. */
const overHttps = (url: string) => {
  const parsed = new URL(url);
  if (parsed.hostname !== cellarHost) return undefined;
  parsed.protocol = 'https:';
  return parsed.href;
};

/** A text's files: one when CELLAR answers 200, each listed item in order when it answers 300. */
const fetchTexts = async (
  access: ReturnType<typeof accessOf>,
  celex: string,
  signal: AbortSignal,
): Promise<string[]> => {
  const get = async (url: string) => {
    let at = url;
    for (let hops = 0; ; hops++) {
      const response = await paced(
        access,
        at,
        {
          headers: {
            Accept: 'application/xhtml+xml',
            'Accept-Language': 'eng',
            'User-Agent': userAgent,
          },
        },
        textTimeoutMs,
        signal,
      );
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      const location = response.headers.get('location') ?? '';
      const next = hops < 5 ? overHttps(new URL(location, at).href) : undefined;
      if (!next) throw new Error(`CELLAR redirects ${celex} to ${location}, which is not read`);
      at = next;
    }
  };
  const body = async (response: CellarResponse) => {
    if (response.status === 404 || response.status === 410)
      throw new CellarNotFound(`CELLAR has no English XHTML of ${celex}`);
    if (response.status !== 200)
      throw new Error(`CELLAR answered HTTP ${response.status} for the XHTML of ${celex}`);
    return response.body
      ? withoutInlineImages(response.body, cellarMaxTextBytes)
      : withoutInlineImages([new TextEncoder().encode(await response.text())], cellarMaxTextBytes);
  };
  const first = await get(celexResource(celex));
  if (first.status !== 300) return [await body(first)];
  const items = [
    ...(await first.text()).matchAll(
      /<li title="item"><a href="([^"]+)">[\s\S]*?<li title="stream_order"[^>]*>(\d+)<\/li>/g,
    ),
  ]
    .map((m) => ({ url: overHttps(m[1] as string), order: Number(m[2]) }))
    .sort((a, b) => a.order - b.order);
  if (items.length === 0) throw new Error(`CELLAR listed no XHTML files for ${celex}`);
  const files: string[] = [];
  for (const item of items) {
    if (!item.url) throw new Error(`CELLAR lists a file of ${celex} outside ${cellarHost}`);
    files.push(await body(await get(item.url)));
  }
  return files;
};

/** A record the loader refuses; its detail names the wrong field, never its value. */
export class CellarRecordRefused extends Error {
  override readonly name = 'CellarRecordRefused';
  constructor(readonly detail: string) {
    super(`the record is not a cellar document: ${detail}`);
  }
}

/** A CELEX number: sector 0-9 or E (EFTA), then letters, digits, brackets, dashes and slashes. */
const celexNumber = /^[0-9E][0-9A-Z()/-]{4,40}$/;

/** A record as the listing wrote it, refused when it is not one. */
const cellarRecordOf = (record: Record<string, unknown>): CellarRecord => {
  const { celex, part, title, url, fields } = record;
  if (typeof celex !== 'string' || !celexNumber.test(celex))
    throw new CellarRecordRefused('its celex is not a CELEX number');
  if (!['whole', 'articles', 'recitals'].includes(String(part)))
    throw new CellarRecordRefused('its part is not whole, articles or recitals');
  if (typeof title !== 'string') throw new CellarRecordRefused('it has no title');
  if (typeof url !== 'string') throw new CellarRecordRefused('it has no url');
  if (!fields || typeof fields !== 'object') throw new CellarRecordRefused('it has no fields');
  return record as unknown as CellarRecord;
};

/** The XHTML of one document, written from its texts. */
const xhtmlOfRecord = (record: CellarRecord, texts: string[]) => {
  const work: CellarWorkText = {
    celex: record.celex,
    title: record.title,
    ...(record.date ? { date: record.date } : {}),
  };
  if (!record.act) return commissionXhtml(work, texts);
  if (record.part === 'recitals') return recitalsXhtml(work, texts.join('\n'));
  if (record.part === 'articles' && record.consolidated)
    return consolidatedActXhtml(
      {
        ...work,
        consolidated: record.consolidated,
        ...(record.lateBy ? { lateBy: record.lateBy } : {}),
      },
      texts.join('\n'),
    );
  return adoptedActXhtml(work, texts.join('\n'));
};

/** One document read from CELLAR for its index job, or skipped with its reason. */
export const loadCellarDocument = async (
  raw: Record<string, unknown>,
  options: { access?: CellarAccess; converter?: DocumentConverter; signal: AbortSignal },
): Promise<SourceDocument> => {
  const record = cellarRecordOf(raw);
  const id = cellarDocumentId(record.celex, record.part);
  // A slash in a CELEX would read as a folder in the file's name.
  const name = `${record.celex.replaceAll('/', '_')}${record.part === 'recitals' ? '-recitals' : ''}.xhtml`;
  const stored = {
    // The source's own fields last, so nothing in a text can replace them.
    ...record.fields,
    id,
    doc_num: id,
    title: record.title,
    url: record.url,
    type: 'cellar',
  };
  const document = (
    read: { skip: SkipReason } | { text: string; file?: SourceDocument['files'] },
  ) => ({
    key: id,
    docNum: id,
    name,
    ...('skip' in read ? { skip: read.skip } : {}),
    texts: ['text' in read ? read.text : ''],
    ...('file' in read && read.file ? { files: read.file } : {}),
    url: record.url,
    location: { key: 'url' as const, value: record.url },
    stored: (chunks: Chunk[]) => ({ ...stored, total_chunks: chunks.length }),
    storedChunks: (chunks: Chunk[]) =>
      chunks.map((c) => ({
        id: c.chunk_id,
        chunk_id: c.chunk_id,
        doc_num: c.doc_num,
        chunk_index: c.chunk_index,
        content_markdown: c.content_markdown,
        content_length: c.content_length,
        metadata: c.metadata,
        url: record.url,
      })),
  });
  if (record.refused) return document({ skip: record.refused });
  const http = accessOf(options.access ?? {});
  const source =
    record.part === 'articles' && record.consolidated ? record.consolidated.celex : record.celex;
  // The bytes the first fetch kept for its parts, so the job after their wait asks CELLAR nothing (#1376).
  const kept = await options.converter?.kept?.();
  let xhtml: string;
  try {
    xhtml = kept
      ? new TextDecoder().decode(kept)
      : xhtmlOfRecord(record, await fetchTexts(http, source, options.signal));
  } catch (error) {
    if (error instanceof CellarNotFound) return document({ skip: 'unreachable' });
    if (error instanceof ResponseTooLarge) return document({ skip: 'too_large' });
    if (error instanceof CellarTextRefused) return document({ skip: 'no_text' });
    throw error;
  }
  const read = await readDocument(
    { name, bytes: new TextEncoder().encode(xhtml), mimetype: 'application/xhtml+xml' },
    options.converter ? { converter: options.converter } : {},
  );
  if ('skip' in read) return document({ skip: read.skip });
  return document({ text: read.text, ...(read.file ? { file: [read.file] } : {}) });
};

/**
 * A cellar source's listing for a run on the knowledge database (ADR 0042): every document of its
 * selection, or a failure that changes nothing, and each document loaded from its record.
 */
export const cellarListing = (
  spec: CellarSourceSpec,
  options: {
    access?: CellarAccess;
    converter?: DocumentConverter;
    signal: AbortSignal;
    /** The run's kept pages: an attempt reads on from them (issue 1416). */
    progress?: ListingProgress;
  },
): Listing => {
  const access = options.access ?? {};
  let complete = false;
  return {
    deletes: 'listed',
    documents: async function* () {
      complete = false;
      const today = (access.today ?? osloToday)();
      const { works, vocabulary, exact } = await listWorks(
        spec,
        access,
        options.signal,
        today,
        options.progress,
      );
      const subjects = spec.subjects ? new Set(spec.subjects) : undefined;
      const listed: ListedDocument[] = [];
      for (const work of [...works.values()].sort((a, b) => a.celex.localeCompare(b.celex)))
        if (keptBySubjects(work, subjects, vocabulary.eurovoc))
          listed.push(...documentsOf(work, vocabulary, today));
      // A listing that passed a count only within the cap writes what it read, and deletes nothing.
      complete = exact;
      yield* listed;
    },
    complete: () => complete,
    load: (record) => loadCellarDocument(record, options),
  };
};
