/** The stored copy of Stortinget's cases and written questions from data.stortinget.no (ADR 0082). */

export interface StortingetVote {
  /** votering_tema, such as "Innstillingens tilråding". */
  topic: string;
  adopted: boolean;
  /** votering_resultat_type_tekst, such as "Enstemmig vedtatt". */
  result: string | null;
  at: string | null;
  /** Given only when Stortinget gives them: it sends -1 when a vote was not counted. */
  for?: number;
  against?: number;
  absent?: number;
}

export interface StortingetPublication {
  title: string;
  url: string;
}

export interface StortingetStep {
  /** The step of the case's progress, such as "Komitebehandling". */
  step: string;
  /** Stortinget's code for what happened, such as AVGITT or VOT. */
  event: string;
  date: string;
}

export interface StortingetCase {
  id: number;
  /** The session whose case list holds it, such as 2024-2025. A case can be in two. */
  session: string;
  title: string;
  shortTitle: string;
  /** henvisning, such as "Dokument 3:14 (2024-2025), Innst. 81 S (2025-2026)". */
  reference: string | null;
  committee: { id: string; name: string } | null;
  /** ferdigbehandlet. */
  done: boolean;
  /** sist_oppdatert_dato from the session's list, which decides whether the case is read again. */
  updated: string | null;
  /** innstillingstekst: often only the innstilling's title. */
  innstilling: string | null;
  /** kortvedtak. */
  decisionSummary: string | null;
  /** vedtakstekst. */
  decisionText: string | null;
  publications: StortingetPublication[];
  steps: StortingetStep[];
  votes: StortingetVote[];
  topics: string[];
}

export interface StortingetQuestion {
  /** The id in the session's list, which enkeltsporsmal takes as NSporsmalId. */
  id: number;
  number: number;
  session: string;
  title: string;
  question: string | null;
  /** begrunnelse. */
  reasons: string | null;
  answer: string | null;
  askedBy: { id: string; name: string; party: string | null } | null;
  /** The minister it was put to, by id and title, such as DFD. */
  to: { id: string; title: string } | null;
  answeredBy: { id: string; title: string } | null;
  onBehalfOf: string | null;
  dated: string | null;
  answered: string | null;
}

export interface StoredSession {
  session: string;
  readAt: string;
  cases: number;
  questions: number;
}

/** One session's read: every id its lists give, and the cases and questions read again. */
export interface SessionRead {
  record: StoredSession;
  caseIds: readonly number[];
  questionIds: readonly number[];
  cases: readonly StortingetCase[];
  questions: readonly StortingetQuestion[];
}

export type StortingetKind = 'case' | 'question';

export interface StortingetFind {
  /** Words as websearch_to_tsquery reads them: all of them, or alternatives joined by OR. */
  words?: string;
  sessions?: readonly string[];
  /** A minister's id, such as DFD, or a part of the title, such as digitalisering. */
  minister?: string;
  /** A representative's id, or a part of the name. */
  asker?: string;
  /** A committee's id, such as KONTROLL, or a part of the name. */
  committee?: string;
  kinds: readonly StortingetKind[];
  limit: number;
}

export type CaseHit = Pick<
  StortingetCase,
  'id' | 'session' | 'title' | 'reference' | 'committee' | 'done' | 'updated'
>;
export type QuestionHit = Pick<
  StortingetQuestion,
  'id' | 'number' | 'session' | 'title' | 'askedBy' | 'to' | 'dated' | 'answered'
>;

export interface StortingetFound {
  cases?: { total: number; hits: CaseHit[] };
  questions?: { total: number; hits: QuestionHit[] };
  /** The words hold nothing to search for, such as only stopwords: nothing was searched. */
  noWords?: true;
}

/** Where the platform keeps the copy. A session's read is applied in one transaction. */
export interface StortingetStore {
  sessions(): Promise<StoredSession[]>;
  /** What decides whether a case or question is read again: its stored updated or answered date. */
  stamps(session: string): Promise<{
    cases: Map<number, string | null>;
    questions: Map<number, string | null>;
  }>;
  /** In one transaction: drops ids no longer listed, stores those read, records the read. */
  applySession(read: SessionRead): Promise<void>;
  find(query: StortingetFind): Promise<StortingetFound>;
  /** The case in the newest session that lists it. */
  caseById(id: number): Promise<StortingetCase | undefined>;
  question(
    by: { id: number } | { session: string; number: number },
  ): Promise<StortingetQuestion | undefined>;
  /** Every stored case's committee and publication links, for the stortinget source (issue 1322). */
  caseLinks(): Promise<CaseLinks[]>;
  /** Every answered question without its texts, for the stortinget source (issue 1322). */
  answeredQuestions(): Promise<AnsweredQuestion[]>;
}

export type CaseLinks = Pick<StortingetCase, 'id' | 'session' | 'committee' | 'publications'>;
export type AnsweredQuestion = Pick<
  StortingetQuestion,
  'id' | 'number' | 'session' | 'title' | 'to' | 'dated'
> & { answered: string };

/** Lower case, and letters only, for the memory store's matching. */
const fold = (text: string) => text.toLowerCase().normalize('NFC');
const wordsOf = (text: string) => fold(text).match(/[\p{L}\p{N}]+/gu) ?? [];
/** A rough Norwegian stem for the memory store: Postgres' norwegian dictionary does it properly. */
const stem = (word: string) => word.replace(/(ene|ane|er|en|et|a|e)$/u, '') || word;

/** The query's words, split into alternatives at each OR between them, in one pass. */
const alternativesOf = (query: string) => {
  const alternatives: string[][] = [[]];
  for (const token of query.replace(/"/g, ' ').split(/\s/)) {
    if (token.toLowerCase() === 'or') alternatives.push([]);
    else alternatives.at(-1)?.push(...wordsOf(token).map(stem));
  }
  return alternatives.filter((alternative) => alternative.length > 0);
};

/** Alternatives joined by OR; each alternative's words must all be there. */
export const matchesWords = (query: string, text: string): boolean => {
  const own = wordsOf(text).map(stem);
  return alternativesOf(query).some((alternative) =>
    alternative.every((w) => own.some((o) => o.startsWith(w))),
  );
};

const contains = (value: string | undefined | null, part: string) =>
  !!value && fold(value).includes(fold(part));

const matchesId = (id: string | undefined | null, given: string) =>
  !!id && id.toUpperCase() === given.toUpperCase();

const newestFirst = (a: string | null, b: string | null) => (b ?? '').localeCompare(a ?? '');

/** The store in memory: for tests and for a platform without Postgres. */
export class MemoryStortinget implements StortingetStore {
  readonly stored = new Map<string, StoredSession>();
  readonly caseRows = new Map<string, StortingetCase>();
  readonly questionRows = new Map<number, StortingetQuestion>();

  async sessions() {
    return [...this.stored.values()].sort((a, b) => a.session.localeCompare(b.session));
  }

  async stamps(session: string) {
    return {
      cases: new Map(
        [...this.caseRows.values()]
          .filter((c) => c.session === session)
          .map((c) => [c.id, c.updated] as const),
      ),
      questions: new Map(
        [...this.questionRows.values()]
          .filter((q) => q.session === session)
          .map((q) => [q.id, q.answered] as const),
      ),
    };
  }

  async applySession(read: SessionRead) {
    const session = read.record.session;
    const caseIds = new Set(read.caseIds);
    const questionIds = new Set(read.questionIds);
    for (const [key, c] of this.caseRows)
      if (c.session === session && !caseIds.has(c.id)) this.caseRows.delete(key);
    for (const [id, q] of this.questionRows)
      if (q.session === session && !questionIds.has(id)) this.questionRows.delete(id);
    for (const c of read.cases) this.caseRows.set(`${c.session}:${c.id}`, c);
    for (const q of read.questions) this.questionRows.set(q.id, q);
    this.stored.set(session, read.record);
  }

  async find(query: StortingetFind): Promise<StortingetFound> {
    if (query.words !== undefined && alternativesOf(query.words).length === 0)
      return { noWords: true };
    const inSession = (session: string) => !query.sessions || query.sessions.includes(session);
    const found: StortingetFound = {};
    if (query.kinds.includes('case')) {
      const newest = new Map<number, StortingetCase>();
      for (const c of this.caseRows.values()) {
        const kept = newest.get(c.id);
        if (inSession(c.session) && (!kept || kept.session < c.session)) newest.set(c.id, c);
      }
      const all = [...newest.values()]
        .filter(
          (c) =>
            (!query.words ||
              matchesWords(
                query.words,
                [c.title, c.shortTitle, c.reference, c.decisionSummary].join(' '),
              )) &&
            (!query.committee ||
              matchesId(c.committee?.id, query.committee) ||
              contains(c.committee?.name, query.committee)),
        )
        .sort((a, b) => newestFirst(a.updated, b.updated) || b.id - a.id);
      found.cases = {
        total: all.length,
        hits: all.slice(0, query.limit).map((c) => ({
          id: c.id,
          session: c.session,
          title: c.title,
          reference: c.reference,
          committee: c.committee,
          done: c.done,
          updated: c.updated,
        })),
      };
    }
    if (query.kinds.includes('question')) {
      const all = [...this.questionRows.values()]
        .filter(
          (q) =>
            inSession(q.session) &&
            (!query.words ||
              matchesWords(query.words, [q.title, q.question, q.answer].join(' '))) &&
            (!query.minister ||
              matchesId(q.to?.id, query.minister) ||
              contains(q.to?.title, query.minister)) &&
            (!query.asker ||
              matchesId(q.askedBy?.id, query.asker) ||
              contains(q.askedBy?.name, query.asker)),
        )
        .sort((a, b) => newestFirst(a.answered ?? a.dated, b.answered ?? b.dated) || b.id - a.id);
      found.questions = {
        total: all.length,
        hits: all.slice(0, query.limit).map((q) => ({
          id: q.id,
          number: q.number,
          session: q.session,
          title: q.title,
          askedBy: q.askedBy,
          to: q.to,
          dated: q.dated,
          answered: q.answered,
        })),
      };
    }
    return found;
  }

  async caseById(id: number) {
    return [...this.caseRows.values()]
      .filter((c) => c.id === id)
      .sort((a, b) => b.session.localeCompare(a.session))[0];
  }

  async caseLinks(): Promise<CaseLinks[]> {
    return [...this.caseRows.values()].map((c) => ({
      id: c.id,
      session: c.session,
      committee: c.committee,
      publications: c.publications,
    }));
  }

  async answeredQuestions(): Promise<AnsweredQuestion[]> {
    return [...this.questionRows.values()].flatMap((q) =>
      q.answered
        ? [
            {
              id: q.id,
              number: q.number,
              session: q.session,
              title: q.title,
              to: q.to,
              dated: q.dated,
              answered: q.answered,
            },
          ]
        : [],
    );
  }

  async question(by: { id: number } | { session: string; number: number }) {
    if ('id' in by) return this.questionRows.get(by.id);
    return [...this.questionRows.values()].find(
      (q) => q.session === by.session && q.number === by.number,
    );
  }
}
