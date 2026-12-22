import { createHash } from 'node:crypto';
import type { FetchedFrom } from '@genai/port-knowledge';
import { processKudosLimiter, type KudosRateLimiter } from './kudos-rate.js';

export interface KudosProfile {
  name: 'prod' | 'preprod';
  baseUrl: string;
  listPath: string;
  documentPath: string;
  retryDelaysMs: number[];
}

const retryDelaysMs = [1000, 3000, 7000, 60000];

export const kudosProd: KudosProfile = {
  name: 'prod',
  baseUrl: 'https://kudos.dfo.no',
  listPath: '/api/v0/documents',
  documentPath: '/api/v0/documents',
  retryDelaysMs,
};

export interface KudosOrganisation {
  alternative_names?: { name: string; type: string }[];
  [key: string]: unknown;
}

export interface KudosFile {
  /** KUDOS's id for the file; a document's files are keyed by it. */
  uuid?: string;
  /** Missing on a file KUDOS lists only by its `source_file_url` on another site (issue 581). */
  url?: string | null;
  sha256?: string | null;
  size?: number | null;
  mimetype?: string;
  pages?: number;
  path?: string;
  [key: string]: unknown;
}

export interface KudosDocument {
  id?: number | string;
  uuid?: string;
  title?: string;
  type?: string;
  publish_date?: string;
  language?: string;
  authors?: unknown;
  owners?: KudosOrganisation[];
  recipients?: KudosOrganisation[];
  publishers?: KudosOrganisation[];
  files?: KudosFile[];
  concerned_year?: number;
  concerned_year_from?: number;
  concerned_year_to?: number;
  [key: string]: unknown;
}

export interface KudosPage {
  data: KudosDocument[];
  meta: { current_page: number; last_page: number; total?: number };
}

/** One page of `/api/v0/actors`: every organisation KUDOS knows, with its org number and names. */
export interface KudosActorPage {
  data: {
    uuid?: string;
    org_number?: number | string | null;
    name?: string;
    actor_type?: string;
    alternative_names?: { name: string; type: string }[];
  }[];
  meta: { current_page: number; last_page: number; total?: number };
}

/** One listing of `/documents`: a type, an actor and publish years, in one order. */
export interface KudosSearch {
  type?: string;
  /** Any registered name of an owner, recipient or publisher, case-insensitive. */
  actorName?: string;
  yearFrom?: number;
  yearTo?: number;
  sort?: 'newest' | 'oldest';
}

/** The most `/documents` returns a page. */
export const kudosPageSize = 50;

const searchParams = (n: number, search: KudosSearch) => {
  const params = new URLSearchParams({ page: String(n), per_page: String(kudosPageSize) });
  if (search.type) params.set('type', search.type);
  if (search.actorName) params.set('actor_name', search.actorName);
  if (search.yearFrom !== undefined) params.set('published_year_from', String(search.yearFrom));
  if (search.yearTo !== undefined) params.set('published_year_to', String(search.yearTo));
  if (search.sort) params.set('sort', search.sort);
  return params.toString();
};

export const kudosProfiles: Partial<Record<KudosProfile['name'], KudosProfile>> = {
  prod: kudosProd,
};

export class KudosPageFailed extends Error {
  override readonly name = 'KudosPageFailed';
  constructor(
    readonly profile: string,
    readonly page: number,
    cause: unknown,
  ) {
    super(
      `Kudos ${profile} list page ${page} could not be read after retrying; the run stopped so the index in use is kept`,
      { cause },
    );
  }
}

/** A Kudos HTTP error that keeps its status and host, never the URL's path, to store (issue 552). */
export class KudosHttpError extends Error {
  override readonly name = 'KudosHttpError';
  readonly code: string;
  readonly host: string;
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`Kudos answered HTTP ${status} for ${url}`);
    this.code = `http_${status}`;
    this.host = new URL(url).host;
  }
}

/** KUDOS has no document with this UUID (HTTP 404). */
export class KudosNotFound extends Error {
  override readonly name = 'KudosNotFound';
}

export interface KudosClientOptions {
  profile: KudosProfile;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Every request waits its turn here; by default the one limiter of this process. */
  limiter?: KudosRateLimiter;
  now?: () => number;
}

/** A 429 waits this long when KUDOS gives no `Retry-After`. */
const defaultRetryAfterMs = 60_000;
/** 429s in a row before a request gives up. */
const maxRateLimited = 10;

/** `Retry-After` in seconds or as an HTTP date, in milliseconds from now. */
export const retryAfterMs = (value: string | null, now = Date.now()) => {
  if (!value) return defaultRetryAfterMs;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? defaultRetryAfterMs : Math.max(0, at - now);
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const kudosClient = (options: KudosClientOptions) => {
  const send = options.fetch ?? fetch;
  const sleep = options.sleep ?? pause;
  const limiter = options.limiter ?? processKudosLimiter;
  const now = options.now ?? Date.now;
  /** One request under the limits; a 429 waits as `Retry-After` asks without using a retry. */
  const send1 = async (url: string) => {
    for (let limited = 0; ; limited++) {
      await limiter.take();
      const response = await send(url, { headers: { accept: 'application/json' } });
      if (response.status !== 429 || limited >= maxRateLimited) return response;
      await response.body?.cancel();
      limiter.pause(retryAfterMs(response.headers.get('retry-after'), now()));
    }
  };
  const getJson = async <T>(url: string): Promise<T> => {
    let lastError: unknown;
    for (const delay of [...options.profile.retryDelaysMs, undefined]) {
      try {
        const response = await send1(url);
        if (response.status === 404) {
          await response.body?.cancel();
          throw new KudosNotFound(`Kudos has no document at ${url}`);
        }
        if (!response.ok) throw new KudosHttpError(response.status, url);
        return (await response.json()) as T;
      } catch (error) {
        if (error instanceof KudosNotFound) throw error;
        lastError = error;
        if (delay === undefined) break;
        await sleep(delay);
      }
    }
    throw lastError;
  };

  return {
    page: (n: number, search: KudosSearch = {}) =>
      getJson<KudosPage>(
        `${options.profile.baseUrl}${options.profile.listPath}?${searchParams(n, search)}`,
      ),

    async *documents(startingPage = 1, search: KudosSearch = {}): AsyncIterable<KudosDocument> {
      for (let n = startingPage; ; n += 1) {
        let page: KudosPage;
        try {
          page = await this.page(n, search);
        } catch (error) {
          throw new KudosPageFailed(options.profile.name, n, error);
        }
        yield* page.data;
        if (page.meta.last_page <= page.meta.current_page) return;
      }
    },

    /** One search, page by page; `total()` is its `meta.total` once a page has come back. */
    listing(search: KudosSearch, startingPage = 1) {
      let total: number | undefined;
      const read = (n: number) => this.page(n, search);
      const documents = async function* (): AsyncIterable<KudosDocument> {
        for (let n = startingPage; ; n += 1) {
          let page: KudosPage;
          try {
            page = await read(n);
          } catch (error) {
            throw new KudosPageFailed(options.profile.name, n, error);
          }
          total = page.meta.total === undefined ? undefined : Number(page.meta.total);
          yield* page.data;
          if (page.meta.last_page <= page.meta.current_page) return;
        }
      };
      return { documents: documents(), total: () => total };
    },

    /** One page of KUDOS's actors, fifty to a page as `/documents`. */
    actors: (n: number) =>
      getJson<KudosActorPage>(
        `${options.profile.baseUrl}/api/v0/actors?${new URLSearchParams({
          page: String(n),
          per_page: String(kudosPageSize),
        }).toString()}`,
      ),

    document: (id: number | string) =>
      getJson<KudosDocument>(`${options.profile.baseUrl}${options.profile.documentPath}/${id}`),
  };
};

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

export const concernedYears = (doc: KudosDocument): number[] => {
  const { concerned_year_from: from, concerned_year_to: to, concerned_year: year } = doc;
  if (from !== undefined && from !== null && to !== undefined && to !== null)
    return range(from, to);
  if (from !== undefined && from !== null) return [from];
  if (to !== undefined && to !== null) return [to];
  if (year !== undefined && year !== null) return [year];
  return [];
};

/** A document's id names its source and its id there (ADR 0042): `kudos:<uuid>`. */
export const kudosDocumentId = (doc: KudosDocument) =>
  doc.uuid ? `kudos:${doc.uuid}` : String(doc.id);

/** The document's page on Kudos, by its UUID. */
export const kudosPublicUrl = (doc: KudosDocument, profile: KudosProfile = kudosProd) =>
  `${profile.baseUrl}/dokument/${encodeURIComponent(String(doc.uuid ?? doc.id))}`;

export const fillInKudosFields = (doc: KudosDocument) => ({
  ...doc,
  id: kudosDocumentId(doc),
  doc_num: kudosDocumentId(doc),
  concerned_years: concernedYears(doc),
});

const namesOfType = (orgs: KudosOrganisation[], type: string) =>
  orgs
    .flatMap((o) => o.alternative_names ?? [])
    .filter((n) => n.type === type)
    .map((n) => n.name);

export const displayNames = (orgs: KudosOrganisation[]) => namesOfType(orgs, 'display');

/** The nine-digit org numbers of one role's organisations, each once (ADR 0058). */
export const orgNumbers = (orgs: KudosOrganisation[]) => [
  ...new Set(
    orgs.flatMap((o) => {
      const n = o.org_number;
      const text = typeof n === 'number' || typeof n === 'string' ? String(n).trim() : '';
      return /^\d{9}$/.test(text) ? [text] : [];
    }),
  ),
];

const kudosStoredFields = [
  'id',
  'doc_num',
  'title',
  'authors',
  'orgs_long',
  'orgs_short',
  'publisher_names',
  'owner_orgnr',
  'recipient_orgnr',
  'concerned_year',
  'concerned_year_from',
  'concerned_year_to',
  'files',
  'file_sha256',
  'publish_date',
  'type',
  'document_type',
  'language',
  'concerned_years',
  'report',
  'total_chunks',
  'last_retrieval_success_at',
  'first_retrieval_failure_at',
  'last_retrieval_failure_at',
  'consecutive_retrieval_failures',
  'retrieval_attempts',
];

/** A KUDOS record's organisation fields, the same for an ingest and a fill. */
export const kudosOrgFields = (record: Record<string, unknown>) => {
  const role = (key: string) => (record[key] ?? []) as KudosOrganisation[];
  const orgs = [...role('owners'), ...role('recipients'), ...role('publishers')];
  const short = [...new Set(namesOfType(orgs, 'abbreviation'))];
  // A document KUDOS lists no publisher for is published by its owners.
  const publishers = role('publishers').length ? role('publishers') : role('owners');
  const publisherNames = [...new Set(displayNames(publishers))];
  const owners = orgNumbers(role('owners'));
  const recipients = orgNumbers(role('recipients'));
  return {
    orgs_long: [...new Set(displayNames(orgs))],
    ...(short.length ? { orgs_short: short } : {}),
    ...(publisherNames.length ? { publisher_names: publisherNames } : {}),
    ...(owners.length ? { owner_orgnr: owners } : {}),
    ...(recipients.length ? { recipient_orgnr: recipients } : {}),
  };
};

/** The 17 ministries' abbreviations on 18 Nov 2026 (9,057 KUDOS titles, issue 677); add a renamed ministry's here. */
const ministries = new Set([
  'AID',
  'BFD',
  'DFD',
  'ED',
  'FD',
  'FIN',
  'HOD',
  'JD',
  'KD',
  'KDD',
  'KLD',
  'KUD',
  'LMD',
  'NFD',
  'SD',
  'SMK',
  'UD',
]);

/** A trailing "(HOD)", "(KUD)": the abbreviation a ministry adds to its copy of a report, else undefined. */
export const ministrySuffix = (title: string): string | undefined => {
  const t = title.trimEnd();
  if (!t.endsWith(')')) return undefined;
  const open = t.lastIndexOf('(');
  const inner = t.slice(open + 1, -1);
  return open > 0 && ministries.has(inner) ? inner : undefined;
};

/** A title without its ministry suffix, in lower case, its whitespace collapsed. */
export const reportTitle = (title: string) => {
  const suffix = ministrySuffix(title);
  const bare = suffix === undefined ? title : title.trimEnd().slice(0, -(suffix.length + 2));
  return bare.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean).join(' ');
};

/** KUDOS dates the records it has no date for 1 January, and most ministry copies. */
const isRealDate = (date: unknown) =>
  typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) && date.slice(5, 10) !== '01-01';

/** The concerned years, else `p` and the publish year, so yearly editions without years stay apart. */
const reportYears = (doc: KudosDocument) => {
  const years = concernedYears(doc);
  if (years.length) return years.join(',');
  const date = typeof doc.publish_date === 'string' ? doc.publish_date : '';
  return /^\d{4}/.test(date) ? `p${date.slice(0, 4)}` : '';
};

const pagesOf = (files: unknown) => {
  const pages = (Array.isArray(files) ? files : []).flatMap((f: unknown) => {
    const n = (f as KudosFile | null)?.pages;
    return typeof n === 'number' && Number.isInteger(n) && n > 0 ? [n] : [];
  });
  return pages.length ? pages.reduce((a, b) => a + b, 0) : undefined;
};

/** The key one report's KUDOS records share, whether this one is the agency's own, and its pages. */
export const kudosReportFields = (
  record: Record<string, unknown>,
): { report?: { key: string; own: boolean; pages?: number } } => {
  const doc = record as KudosDocument;
  const type = typeof doc.type === 'string' ? doc.type.trim().toLowerCase() : '';
  const title = typeof doc.title === 'string' ? reportTitle(doc.title) : '';
  const owners = orgNumbers((record.owners ?? []) as KudosOrganisation[]).sort();
  if (!type || !title || owners.length === 0) return {};
  const pages = pagesOf(record.files);
  return {
    report: {
      key: [type, owners.join(','), reportYears(doc), title].join('|'),
      own: ministrySuffix(String(doc.title)) === undefined && isRealDate(doc.publish_date),
      ...(pages === undefined ? {} : { pages }),
    },
  };
};

/** The type KUDOS gives a record, «Årsrapport», as `document_type`, which a source names. */
const kudosDocumentType = (record: Record<string, unknown>) => {
  const type = typeof record.type === 'string' ? record.type.trim() : '';
  return type ? { document_type: type } : {};
};

const reportFieldNames = ['report'] as const;

type StoredKudos = { id: string; record: Record<string, unknown>; fields: Record<string, unknown> };

/** Stored fields with some replaced, in a fresh ingest's order (ADR 0042). */
const refilled = (
  stored: Record<string, unknown>,
  replaced: readonly string[],
  next: Record<string, unknown>,
) => {
  const fields: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(stored).filter(([k]) => !replaced.includes(k))),
    ...next,
  };
  const known = kudosStoredFields.filter((k) => k in fields);
  return Object.fromEntries([
    ...known.map((k) => [k, fields[k]]),
    ...Object.entries(fields).filter(([k]) => !kudosStoredFields.includes(k)),
  ]);
};

/** A stored document's fields with its org numbers, in a fresh ingest's order (ADR 0042). */
export const kudosOrgNumberFields = (doc: StoredKudos): Record<string, unknown> => {
  const { owner_orgnr, recipient_orgnr } = kudosOrgFields(doc.record);
  return refilled(doc.fields, ['owner_orgnr', 'recipient_orgnr'], {
    ...(owner_orgnr ? { owner_orgnr } : {}),
    ...(recipient_orgnr ? { recipient_orgnr } : {}),
  });
};

const orgFieldNames = [
  'orgs_long',
  'orgs_short',
  'publisher_names',
  'owner_orgnr',
  'recipient_orgnr',
] as const;

const kudosRoles = ['owners', 'recipients', 'publishers'];

/** `kudos-links-and-abbreviations`: org fields as an ingest writes them, and the prod Kudos page. */
export const kudosLinkAndAbbreviationFields = (
  doc: StoredKudos,
): { fields: Record<string, unknown>; url?: string } => {
  const record = doc.record as KudosDocument;
  // A record from another source has no KUDOS organisations or page, so it stays as it is.
  if (!kudosRoles.some((role) => Array.isArray(doc.record[role]))) return { fields: doc.fields };
  const fields = refilled(doc.fields, orgFieldNames, kudosOrgFields(doc.record));
  return record.uuid || record.id ? { fields, url: kudosPublicUrl(record) } : { fields };
};

/** `kudos-report-keys`: the report fields an ingest writes now, from the stored record (issue 677). */
export const kudosReportKeyFields = (doc: StoredKudos): Record<string, unknown> => {
  if (!kudosRoles.some((role) => Array.isArray(doc.record[role]))) return doc.fields;
  return refilled(doc.fields, reportFieldNames, kudosReportFields(doc.record));
};

/** `kudos-document-types`: `document_type` as an ingest writes it now, from the stored record. */
export const kudosDocumentTypeFields = (doc: StoredKudos): Record<string, unknown> => {
  if (!kudosRoles.some((role) => Array.isArray(doc.record[role]))) return doc.fields;
  return refilled(doc.fields, ['document_type'], kudosDocumentType(doc.record));
};

export const prepareKudosDoc = (
  doc: ReturnType<typeof fillInKudosFields> & Record<string, unknown>,
  totalChunks: number,
) => {
  const files = (doc.files ?? []).map(
    (f) =>
      Object.fromEntries(Object.entries(f).filter(([k]) => k !== 'path')) as Omit<
        KudosFile,
        'path'
      >,
  );
  const enriched: Record<string, unknown> = {
    ...doc,
    ...kudosOrgFields(doc),
    ...kudosReportFields(doc),
    ...kudosDocumentType(doc),
    files,
    file_sha256: [...new Set(files.flatMap((f) => (f.sha256 ? [f.sha256] : [])))],
    total_chunks: totalChunks,
  };
  return Object.fromEntries(
    kudosStoredFields.flatMap((k) => (k in enriched ? [[k, enriched[k]]] : [])),
  );
};

export const prepareKudosChunks = <C extends { chunk_id: string }>(
  chunks: (C & { searchPhrases?: unknown; embedding?: unknown })[],
) =>
  chunks.map(({ searchPhrases: _phrases, embedding: _embedding, ...chunk }) => ({
    ...chunk,
    id: chunk.chunk_id,
  }));

export class FileUnreachable extends Error {
  override readonly name = 'FileUnreachable';
}

export const isPdf = (bytes: Uint8Array) =>
  bytes.length >= 4 && new TextDecoder('ascii').decode(bytes.subarray(0, 4)) === '%PDF';

const citationPatterns = [
  /citation_pdf_url"?[^<>]{0,500}?content="([^"<>]{1,2000})"/i,
  /content="([^"<>]{1,2000})"[^<>]{0,500}?citation_pdf_url/i,
];

export const citationPdfUrl = (html: string) => {
  for (const pattern of citationPatterns) {
    const found = pattern.exec(html)?.[1];
    if (found) return found;
  }
  return undefined;
};

/** Bytes that are not the file KUDOS lists: another size or sha256, or no sha256 to check them by. */
export class KudosFileMismatch extends Error {
  override readonly name = 'KudosFileMismatch';
  constructor(
    message: string,
    /** `no_sha256`, `size_mismatch` or `sha256_mismatch`, which a failed job stores (issue 552). */
    readonly code: 'no_sha256' | 'size_mismatch' | 'sha256_mismatch',
  ) {
    super(message);
  }
}

/** A Kudos landing page whose PDF could not be had, by a code a failed job stores (issue 552). */
export class KudosFileUnusable extends Error {
  override readonly name = 'KudosFileUnusable';
  constructor(
    message: string,
    readonly code: 'citation_pdf_url_unreadable' | 'not_a_pdf',
  ) {
    super(message);
  }
}

export const verifyKudosFile = (file: KudosFile, bytes: Uint8Array, source: string) => {
  if (!file.sha256)
    throw new KudosFileMismatch(
      `Refusing unverified bytes from ${file.url} (${source}): the file entry has no sha256`,
      'no_sha256',
    );
  if (file.size !== undefined && file.size !== null && Number(file.size) !== bytes.length)
    throw new KudosFileMismatch(
      `The file from ${file.url} (${source}) is ${bytes.length} bytes, but Kudos lists ${file.size}`,
      'size_mismatch',
    );
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== file.sha256)
    throw new KudosFileMismatch(
      `The file from ${file.url} (${source}) does not match the sha256 Kudos lists`,
      'sha256_mismatch',
    );
  return bytes;
};

const deterministicStatuses = new Set([404, 410]);

/**
 * A Kudos file's verified bytes, with the URL they came from and how: the listed URL itself
 * (`direct`), or the PDF a landing page names in `citation_pdf_url` (issue 631). A caller that
 * wants only the bytes reads `.bytes`.
 */
export interface FetchedKudosFile {
  bytes: Uint8Array;
  url: string;
  via: FetchedFrom['via'];
}

export const fetchKudosFile = async (
  file: KudosFile,
  getBytes: (url: string) => Promise<Uint8Array>,
): Promise<FetchedKudosFile> => {
  const get = async (url: string) => {
    try {
      return await getBytes(url);
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      if (typeof status === 'number' && deterministicStatuses.has(status))
        throw new FileUnreachable(`The file is unreachable at the indexed url (HTTP ${status})`, {
          cause: error,
        });
      throw error;
    }
  };
  // A file KUDOS lists only by its `source_file_url` has nothing here to fetch (issue 581).
  if (!file.url) throw new FileUnreachable('Kudos lists the file with no url');
  const url = file.url;
  const body = await get(url);
  if (isPdf(body)) return { bytes: verifyKudosFile(file, body, 'direct'), url, via: 'direct' };
  const html = new TextDecoder().decode(body);
  const hop = citationPdfUrl(html);
  if (!hop) {
    if (html.includes('citation_pdf_url'))
      throw new KudosFileUnusable(
        `The landing page ${file.url} declares citation_pdf_url, but it could not be extracted`,
        'citation_pdf_url_unreadable',
      );
    throw new FileUnreachable(
      `The indexed url ${file.url} served a landing page with no citation_pdf_url`,
    );
  }
  const pdfUrl = new URL(hop, url).toString();
  const hopped = await get(pdfUrl);
  if (!isPdf(hopped))
    throw new KudosFileUnusable(`citation_pdf_url ${hop} did not yield a PDF`, 'not_a_pdf');
  return {
    bytes: verifyKudosFile(file, hopped, 'citation_pdf_url'),
    url: pdfUrl,
    via: 'citation_pdf_url',
  };
};
