/**
 * The stortinget source (issue 1322): every innstilling Stortinget has published since 2011-2012,
 * read from data.stortinget.no, and every answered written question, written from the copy
 * stortinget@1 keeps (ADR 0082), kept in step by its pipeline's daily runs.
 *
 * The listing reads Stortinget's list of innstillinger for each session, one call each, and the
 * copy's cases and answered questions. It counts as complete only when every session's list came
 * back in its layout, held every innstilling the copy's cases link from that session (at least
 * 90 %), and was not empty for a closed session; otherwise it fails, and the run changes and
 * deletes nothing. When the copy does not hold a session yet, the listing is incomplete and deletes
 * nothing. A document that leaves the listing is deleted after two complete runs (ADR 0042,
 * "Ingestion runs"). An innstilling is read again only when its listing changes, so older sessions
 * cost one call a run.
 *
 * Innstillinger from 2016-2017 are read as HTML, earlier ones as XML, the only format Stortinget
 * has for them. Every call waits its turn in the host pacer stortinget@1's sync uses too.
 */
import { z } from 'zod';
import type { Chunk } from './chunk-document.js';
import type { DocumentConverter } from './converter.js';
import type { ListedDocument, Listing } from './document-records.js';
import { readDocument } from './documents.js';
import { processHostPacer, type HostPacer } from './host-pacer.js';
import { documentId } from './ids.js';
import type { SkipReason, SourceDocument } from './pipeline.js';
import {
  firstStortingetSession,
  guardedStortingetRequest,
  stortingetClient,
  type StortingetClient,
  type StortingetRequest,
} from './stortinget-client.js';
import {
  innstillingHtml,
  innstillingXmlHtml,
  questionHtml,
  StortingetTextRefused,
  stortingetLicence,
  type QuestionText,
} from './stortinget-text.js';
import { HttpStatusError } from './website.js';

export const stortingetSourceSpec = z.strictObject({
  kind: z.literal('stortinget'),
});
export type StortingetSourceSpec = z.infer<typeof stortingetSourceSpec>;

/** The first session Stortinget publishes innstillinger as HTML; earlier ones are read as XML. */
export const firstHtmlSession = '2016-2017';

/** A list holding fewer of the innstillinger the copy's cases link than this share is short. */
const shortShare = 0.9;

/** A case in stortinget@1's copy, with the addresses of its publications. */
export interface StortingetCaseLink {
  caseId: number;
  committee: string | null;
  urls: string[];
}

/** An answered question in the copy, without its texts. */
export interface StortingetAnsweredQuestion {
  id: number;
  number: number;
  session: string;
  title: string;
  minister: string | null;
  dated: string | null;
  answered: string;
}

/** What the source reads of stortinget@1's copy; the worker passes it in (ADR 0082). */
export interface StortingetCopy {
  /** The sessions the copy has read at least once. */
  sessions(): Promise<string[]>;
  caseLinks(): Promise<StortingetCaseLink[]>;
  answeredQuestions(): Promise<StortingetAnsweredQuestion[]>;
  question(id: number): Promise<QuestionText | undefined>;
}

export interface StortingetAccess {
  /** By default through ingest's egress guard, to data.stortinget.no only. */
  request?: StortingetRequest;
  /** The pacer stortinget@1's sync waits in too; by default the one of this process. */
  pacer?: HostPacer;
  copy?: StortingetCopy;
}

/** A listing whose session list failed or came back short: the run changes nothing. */
export class StortingetListingIncomplete extends Error {
  override readonly name = 'StortingetListingIncomplete';
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null;
const sessionPattern = /^\d{4}-\d{4}$/;
const startYear = (session: string) => Number(session.slice(0, 4));

/** The session's code in an innstilling's id: 2025-2026 is 202526, as in inns-202526-081s. */
const codeOf = (session: string) => `${session.slice(0, 4)}${session.slice(7, 9)}`;
const innstillingId = /\b(inns-(\d{6})-[0-9a-z-]+)\/?$/i;
/** An innstilling's own id, as the listing keeps it and its index job reads it. */
const innstillingIdPattern = /^inns-\d{6}-[0-9a-z-]+$/i;

const osloDay = (ms: number) =>
  new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Oslo' });

/** Stortinget's "/Date(1759847944000+0200)/" as its day in Oslo. */
const listedDay = (v: unknown) => {
  const match = typeof v === 'string' ? /\/Date\((-?\d+)/.exec(v) : null;
  return match ? osloDay(Number(match[1])) : undefined;
};

export const innstillingUrl = (session: string, id: string) =>
  `https://www.stortinget.no/no/Saker-og-publikasjoner/Publikasjoner/Innstillinger/Stortinget/${session}/${id}/`;

/** qnid takes the list's id; the older qid redirects to another question. */
export const writtenQuestionUrl = (id: number) =>
  `https://www.stortinget.no/no/Saker-og-publikasjoner/Sporsmal/Skriftlige-sporsmal-og-svar/Skriftlig-sporsmal/?qnid=${id}`;

export const stortingetDocumentId = (kind: 'innstilling' | 'question', id: string | number) =>
  documentId(kind === 'innstilling' ? `stortinget:${id}` : `stortinget:question:${id}`);

/** What an index job reads a document from: the listing's facts. */
export interface StortingetRecord {
  kind: 'innstilling' | 'question';
  id: string | number;
  session: string;
  title: string;
  url: string;
  /** How an innstilling is read. */
  format?: 'html' | 'xml';
  /** The day Stortinget made it available, or the question was answered. */
  date?: string;
  fields: Record<string, string | string[]>;
}

/** The sessions from 2011-2012 to the current one, newest first, as Stortinget lists them. */
const sessionsOf = async (client: StortingetClient) => {
  const answer = await client.json('sesjoner', {});
  const current =
    isObject(answer) && isObject(answer.innevaerende_sesjon) ? answer.innevaerende_sesjon.id : null;
  const list = isObject(answer) ? answer.sesjoner_liste : undefined;
  if (typeof current !== 'string' || !sessionPattern.test(current) || !Array.isArray(list))
    throw new StortingetListingIncomplete(
      'the session list names no current session: its layout changed',
    );
  const sessions = list
    .map((s: unknown) => (isObject(s) && typeof s.id === 'string' ? s.id : ''))
    .filter(
      (s) =>
        sessionPattern.test(s) &&
        startYear(s) >= startYear(firstStortingetSession) &&
        startYear(s) <= startYear(current),
    );
  for (let y = startYear(firstStortingetSession); y <= startYear(current); y++)
    if (!sessions.includes(`${y}-${y + 1}`))
      throw new StortingetListingIncomplete(`the session list leaves out ${y}-${y + 1}`);
  return { current, sessions: [...new Set(sessions)].sort((a, b) => b.localeCompare(a)) };
};

interface Listed {
  id: string;
  title: string;
  formats: string[];
  date?: string;
}

/** One session's innstillinger, or a failure when the list is not in its layout. */
const innstillingerOf = async (client: StortingetClient, session: string): Promise<Listed[]> => {
  const answer = await client.json('publikasjoner', {
    publikasjontype: 'innstilling',
    sesjonid: session,
  });
  const list = isObject(answer) ? answer.publikasjoner_liste : undefined;
  if (
    !Array.isArray(list) ||
    !list.every((x) => isObject(x) && typeof x.id === 'string' && /^inns-/.test(x.id))
  )
    throw new StortingetListingIncomplete(
      `the ${session} list of innstillinger has no publikasjoner_liste with ids: its layout changed`,
    );
  // An id the index job could not read is left out: Stortinget has none such today.
  return (list as Json[])
    .filter((x) => innstillingIdPattern.test(String(x.id)))
    .map((x) => {
      const date = listedDay(x.tilgjengelig_dato);
      return {
        id: String(x.id),
        title: typeof x.tittel === 'string' ? x.tittel : String(x.id),
        formats: Array.isArray(x.publikasjonformat_liste)
          ? x.publikasjonformat_liste.map((f) => String(f).toUpperCase())
          : [],
        ...(date ? { date } : {}),
      };
    });
};

const definedFields = (fields: Record<string, string | string[] | null | undefined>) =>
  Object.fromEntries(
    Object.entries(fields).filter(
      ([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0),
    ),
  ) as Record<string, string | string[]>;

const listedDocument = (record: StortingetRecord): ListedDocument => ({
  id: stortingetDocumentId(record.kind, record.id),
  record: { ...record },
  // The whole record: a new date, format, case or committee reads the document again.
  metadata: { ...record },
  files: [],
});

/** Each innstilling the copy's cases link, with the cases and their committee. */
const linksOf = (links: StortingetCaseLink[]) => {
  const byId = new Map<string, { cases: Set<number>; committee: string | null }>();
  for (const link of links)
    for (const url of link.urls) {
      const id = innstillingId.exec(url)?.[1]?.toLowerCase();
      if (!id) continue;
      const entry = byId.get(id) ?? { cases: new Set<number>(), committee: null };
      entry.cases.add(link.caseId);
      entry.committee ??= link.committee;
      byId.set(id, entry);
    }
  return byId;
};

const caseIds = (cases: Set<number>) => {
  const ids = [...cases].sort((a, b) => a - b).map(String);
  return ids.length === 1 ? ids[0] : ids;
};

const clientOf = (access: StortingetAccess, signal: AbortSignal) =>
  stortingetClient({
    request: access.request ?? guardedStortingetRequest(),
    pacer: access.pacer ?? processHostPacer,
    signal,
  });

const copyOf = (access: StortingetAccess) => {
  if (!access.copy) throw new Error("a stortinget source needs stortinget@1's stored copy");
  return access.copy;
};

/** Every innstilling and answered question, or a failure that changes nothing. */
const listDocuments = async (
  access: StortingetAccess,
  signal: AbortSignal,
): Promise<{ listed: ListedDocument[]; complete: boolean }> => {
  const client = clientOf(access, signal);
  const copy = copyOf(access);
  const { current, sessions } = await sessionsOf(client);
  const links = linksOf(await copy.caseLinks());
  const listed: ListedDocument[] = [];
  for (const session of sessions) {
    const own = await innstillingerOf(client, session);
    const ids = new Set(own.map((i) => i.id.toLowerCase()));
    const linked = [...links.keys()].filter((id) => id.startsWith(`inns-${codeOf(session)}-`));
    const found = linked.filter((id) => ids.has(id)).length;
    if (found < Math.ceil(linked.length * shortShare))
      throw new StortingetListingIncomplete(
        `${session} lists ${found} of the ${linked.length} innstillinger the cases link: a short list changes nothing`,
      );
    if (own.length === 0 && session !== current)
      throw new StortingetListingIncomplete(
        `${session} lists no innstillinger: a short list changes nothing`,
      );
    for (const inns of own) {
      const link = links.get(inns.id.toLowerCase());
      const format =
        startYear(session) >= startYear(firstHtmlSession) && inns.formats.includes('HTML')
          ? 'html'
          : 'xml';
      listed.push(
        listedDocument({
          kind: 'innstilling',
          id: inns.id,
          session,
          title: inns.title,
          url: innstillingUrl(session, inns.id),
          format,
          ...(inns.date ? { date: inns.date } : {}),
          fields: definedFields({
            type: 'innstilling',
            session,
            committee: link?.committee,
            // One case's id, or each case's when several link the innstilling.
            case_id: link ? caseIds(link.cases) : undefined,
            publication: inns.id,
            date: inns.date,
            title: inns.title,
            source: 'Stortinget',
            licence: stortingetLicence,
          }),
        }),
      );
    }
  }
  const held = new Set(await copy.sessions());
  const inRange = new Set(sessions);
  for (const q of await copy.answeredQuestions()) {
    if (!inRange.has(q.session)) continue;
    const title = `Skriftlig spørsmål nr. ${q.number} (${q.session}): ${q.title.replace(/\s+/g, ' ').trim()}`;
    const date = osloDay(Date.parse(q.answered));
    listed.push(
      listedDocument({
        kind: 'question',
        id: q.id,
        session: q.session,
        title,
        url: writtenQuestionUrl(q.id),
        date,
        fields: definedFields({
          type: 'question',
          session: q.session,
          minister: q.minister,
          date,
          title,
          source: 'Stortinget',
          licence: stortingetLicence,
        }),
      }),
    );
  }
  // A session the copy has not read yet would look as if its questions had left the listing.
  return { listed, complete: sessions.every((s) => held.has(s)) };
};

/** A record as the listing wrote it, refused when it is not one. */
const recordOf = (raw: Record<string, unknown>): StortingetRecord => {
  const { kind, id, session, title, url, fields } = raw;
  if (
    !(kind === 'innstilling' || kind === 'question') ||
    (kind === 'innstilling'
      ? typeof id !== 'string' || !innstillingIdPattern.test(id)
      : !Number.isInteger(id)) ||
    typeof session !== 'string' ||
    !sessionPattern.test(session) ||
    typeof title !== 'string' ||
    typeof url !== 'string' ||
    !url.startsWith('https://www.stortinget.no/') ||
    !isObject(fields)
  )
    throw new Error('the record is not a stortinget document');
  return raw as unknown as StortingetRecord;
};

const titleOf = (html: string, otherwise: string) => {
  const match = /<title>([^<]*)<\/title>/.exec(html)?.[1];
  return match
    ? match
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&')
    : otherwise;
};

/** One innstilling read from Stortinget, or one question from the copy, or skipped with its reason. */
export const loadStortingetDocument = async (
  raw: Record<string, unknown>,
  options: { access?: StortingetAccess; converter?: DocumentConverter; signal: AbortSignal },
): Promise<SourceDocument> => {
  const record = recordOf(raw);
  const access = options.access ?? {};
  const id = stortingetDocumentId(record.kind, record.id);
  const name = record.kind === 'innstilling' ? `${record.id}.html` : `sporsmal-${record.id}.html`;
  const document = (
    read: { skip: SkipReason } | { text: string; title: string; file?: SourceDocument['files'] },
  ) => {
    const stored = {
      // The source's own fields last, so nothing in a text can replace them.
      ...record.fields,
      id,
      doc_num: id,
      title: 'title' in read ? read.title : record.title,
      url: record.url,
    };
    return {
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
    };
  };
  let html: string;
  try {
    if (record.kind === 'question') {
      const question = await copyOf(access).question(Number(record.id));
      if (!question?.answer) return document({ skip: 'unreachable' });
      html = questionHtml({ ...question, url: record.url });
    } else {
      const facts = { id: String(record.id), session: record.session, url: record.url };
      const text = await clientOf(access, options.signal).text('publikasjon', {
        publikasjonid: String(record.id),
        format: record.format ?? 'xml',
      });
      html =
        record.format === 'html' ? innstillingHtml(facts, text) : innstillingXmlHtml(facts, text);
    }
  } catch (error) {
    // Stortinget answers a publication it no longer has with HTTP 404 and its <feil> document.
    if (error instanceof HttpStatusError && error.status === 404)
      return document({ skip: 'unreachable' });
    if (error instanceof StortingetTextRefused)
      return document({ skip: /no text for/.test(error.message) ? 'unreachable' : 'no_text' });
    throw error;
  }
  const read = await readDocument(
    { name, bytes: new TextEncoder().encode(html), mimetype: 'text/html' },
    options.converter ? { converter: options.converter } : {},
  );
  if ('skip' in read) return document({ skip: read.skip });
  return document({
    text: read.text,
    title: titleOf(html, record.title),
    ...(read.file ? { file: [read.file] } : {}),
  });
};

/**
 * A stortinget source's listing for a run on the knowledge database (ADR 0042): every innstilling
 * and answered question, or a failure that changes nothing, and each document loaded from its record.
 */
export const stortingetListing = (
  _spec: StortingetSourceSpec,
  options: { access?: StortingetAccess; converter?: DocumentConverter; signal: AbortSignal },
): Listing => {
  const access = options.access ?? {};
  let complete = false;
  return {
    deletes: 'listed',
    documents: async function* () {
      complete = false;
      const listing = await listDocuments(access, options.signal);
      complete = listing.complete;
      yield* listing.listed;
    },
    complete: () => complete,
    load: (record) => loadStortingetDocument(record, options),
  };
};
