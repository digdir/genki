import type { Pool, PoolClient } from 'pg';

/**
 * Stortinget's cases and written questions from data.stortinget.no, in platform tables (ADR 0082).
 * Open data, the same for every organisation: no tenant, like the state accounts. The shapes mirror
 * @genai/composition's StortingetStore, which this class implements. find searches with Postgres'
 * norwegian text search, so a word finds its other forms: digitalisering finds digitaliseringen.
 */

interface Vote {
  topic: string;
  adopted: boolean;
  result: string | null;
  at: string | null;
  for?: number;
  against?: number;
  absent?: number;
}

interface Case {
  id: number;
  session: string;
  title: string;
  shortTitle: string;
  reference: string | null;
  committee: { id: string; name: string } | null;
  done: boolean;
  updated: string | null;
  innstilling: string | null;
  decisionSummary: string | null;
  decisionText: string | null;
  publications: { title: string; url: string }[];
  steps: { step: string; event: string; date: string }[];
  votes: Vote[];
  topics: string[];
}

interface Question {
  id: number;
  number: number;
  session: string;
  title: string;
  question: string | null;
  reasons: string | null;
  answer: string | null;
  askedBy: { id: string; name: string; party: string | null } | null;
  to: { id: string; title: string } | null;
  answeredBy: { id: string; title: string } | null;
  onBehalfOf: string | null;
  dated: string | null;
  answered: string | null;
}

interface StoredSession {
  session: string;
  readAt: string;
  cases: number;
  questions: number;
}

type Kind = 'case' | 'question';

interface Find {
  words?: string;
  sessions?: readonly string[];
  minister?: string;
  asker?: string;
  committee?: string;
  kinds: readonly Kind[];
  limit: number;
}

/** A find may take this long; a slower one is stopped rather than hold a connection. */
export const stortingetFindTimeoutMs = 10_000;

const transaction = async <T>(pool: Pool, work: (client: PoolClient) => Promise<T>) => {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    // A failed rollback must not hide the error that caused it; the connection is then dropped.
    await client.query('rollback').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** A part of a name or title, matched as it is: % and _ are not wildcards. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

interface CaseRow {
  id: number;
  session: string;
  title: string;
  short_title: string;
  reference: string | null;
  committee_id: string | null;
  committee: string | null;
  done: boolean;
  updated: Date | null;
  detail: Pick<
    Case,
    | 'innstilling'
    | 'decisionSummary'
    | 'decisionText'
    | 'publications'
    | 'steps'
    | 'votes'
    | 'topics'
  >;
}

interface QuestionRow {
  id: number;
  number: number;
  session: string;
  title: string;
  question: string | null;
  reasons: string | null;
  answer: string | null;
  asker_id: string | null;
  asker: string | null;
  party: string | null;
  minister_id: string | null;
  minister: string | null;
  answered_by_id: string | null;
  answered_by: string | null;
  on_behalf_of: string | null;
  dated: Date | null;
  answered: Date | null;
}

const caseOf = (r: CaseRow): Case => ({
  id: r.id,
  session: r.session,
  title: r.title,
  shortTitle: r.short_title,
  reference: r.reference,
  committee: r.committee_id ? { id: r.committee_id, name: r.committee ?? r.committee_id } : null,
  done: r.done,
  updated: iso(r.updated),
  ...r.detail,
});

const questionOf = (r: QuestionRow): Question => ({
  id: r.id,
  number: r.number,
  session: r.session,
  title: r.title,
  question: r.question,
  reasons: r.reasons,
  answer: r.answer,
  askedBy: r.asker_id ? { id: r.asker_id, name: r.asker ?? '', party: r.party } : null,
  to: r.minister_id ? { id: r.minister_id, title: r.minister ?? '' } : null,
  answeredBy: r.answered_by_id ? { id: r.answered_by_id, title: r.answered_by ?? '' } : null,
  onBehalfOf: r.on_behalf_of,
  dated: iso(r.dated),
  answered: iso(r.answered),
});

export class PostgresStortinget {
  constructor(
    private readonly pool: Pool,
    private readonly options: { findTimeoutMs?: number } = {},
  ) {}

  async sessions(): Promise<StoredSession[]> {
    const { rows } = await this.pool.query<{
      session: string;
      read_at: Date;
      cases: number;
      questions: number;
    }>('select session, read_at, cases, questions from stortinget_sessions order by session');
    return rows.map((r) => ({
      session: r.session,
      readAt: r.read_at.toISOString(),
      cases: r.cases,
      questions: r.questions,
    }));
  }

  async stamps(session: string) {
    const cases = await this.pool.query<{ id: number; updated: Date | null }>(
      'select id, updated from stortinget_cases where session = $1',
      [session],
    );
    const questions = await this.pool.query<{ id: number; answered: Date | null }>(
      'select id, answered from stortinget_questions where session = $1',
      [session],
    );
    return {
      cases: new Map(cases.rows.map((r) => [r.id, iso(r.updated)] as const)),
      questions: new Map(questions.rows.map((r) => [r.id, iso(r.answered)] as const)),
    };
  }

  /** Removes what the lists no longer give, stores what was read again, in one transaction. */
  async applySession(read: {
    record: StoredSession;
    caseIds: readonly number[];
    questionIds: readonly number[];
    cases: readonly Case[];
    questions: readonly Question[];
  }): Promise<void> {
    const session = read.record.session;
    await transaction(this.pool, async (client) => {
      await client.query(`select pg_advisory_xact_lock(hashtext('stortinget'), hashtext($1))`, [
        session,
      ]);
      await client.query(
        'delete from stortinget_cases where session = $1 and not (id = any($2::integer[]))',
        [session, read.caseIds],
      );
      await client.query(
        'delete from stortinget_questions where session = $1 and not (id = any($2::integer[]))',
        [session, read.questionIds],
      );
      for (let i = 0; i < read.cases.length; i += 500) {
        const batch = read.cases.slice(i, i + 500);
        await client.query(
          `insert into stortinget_cases (session, id, title, short_title, reference, committee_id,
             committee, done, updated, detail)
           select * from unnest($1::text[], $2::integer[], $3::text[], $4::text[], $5::text[],
             $6::text[], $7::text[], $8::boolean[], $9::timestamptz[], $10::jsonb[])
           on conflict (session, id) do update set title = excluded.title,
             short_title = excluded.short_title, reference = excluded.reference,
             committee_id = excluded.committee_id, committee = excluded.committee,
             done = excluded.done, updated = excluded.updated, detail = excluded.detail`,
          [
            batch.map((c) => c.session),
            batch.map((c) => c.id),
            batch.map((c) => c.title),
            batch.map((c) => c.shortTitle),
            batch.map((c) => c.reference),
            batch.map((c) => c.committee?.id ?? null),
            batch.map((c) => c.committee?.name ?? null),
            batch.map((c) => c.done),
            batch.map((c) => c.updated),
            batch.map((c) =>
              JSON.stringify({
                innstilling: c.innstilling,
                decisionSummary: c.decisionSummary,
                decisionText: c.decisionText,
                publications: c.publications,
                steps: c.steps,
                votes: c.votes,
                topics: c.topics,
              }),
            ),
          ],
        );
      }
      for (let i = 0; i < read.questions.length; i += 500) {
        const batch = read.questions.slice(i, i + 500);
        await client.query(
          `insert into stortinget_questions (id, session, number, title, question, reasons, answer,
             asker_id, asker, party, minister_id, minister, answered_by_id, answered_by,
             on_behalf_of, dated, answered)
           select * from unnest($1::integer[], $2::text[], $3::integer[], $4::text[], $5::text[],
             $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[], $12::text[],
             $13::text[], $14::text[], $15::text[], $16::timestamptz[], $17::timestamptz[])
           on conflict (id) do update set session = excluded.session, number = excluded.number,
             title = excluded.title, question = excluded.question, reasons = excluded.reasons,
             answer = excluded.answer, asker_id = excluded.asker_id, asker = excluded.asker,
             party = excluded.party, minister_id = excluded.minister_id,
             minister = excluded.minister, answered_by_id = excluded.answered_by_id,
             answered_by = excluded.answered_by, on_behalf_of = excluded.on_behalf_of,
             dated = excluded.dated, answered = excluded.answered`,
          [
            batch.map((q) => q.id),
            batch.map((q) => q.session),
            batch.map((q) => q.number),
            batch.map((q) => q.title),
            batch.map((q) => q.question),
            batch.map((q) => q.reasons),
            batch.map((q) => q.answer),
            batch.map((q) => q.askedBy?.id ?? null),
            batch.map((q) => q.askedBy?.name ?? null),
            batch.map((q) => q.askedBy?.party ?? null),
            batch.map((q) => q.to?.id ?? null),
            batch.map((q) => q.to?.title ?? null),
            batch.map((q) => q.answeredBy?.id ?? null),
            batch.map((q) => q.answeredBy?.title ?? null),
            batch.map((q) => q.onBehalfOf),
            batch.map((q) => q.dated),
            batch.map((q) => q.answered),
          ],
        );
      }
      await client.query(
        `insert into stortinget_sessions (session, read_at, cases, questions)
         values ($1, $2, $3, $4)
         on conflict (session) do update set read_at = excluded.read_at, cases = excluded.cases,
           questions = excluded.questions`,
        [session, read.record.readAt, read.record.cases, read.record.questions],
      );
    });
  }

  async find(query: Find) {
    return transaction(this.pool, async (client) => {
      await client.query(
        `set local statement_timeout = ${Math.max(1, Math.floor(this.options.findTimeoutMs ?? stortingetFindTimeoutMs))}`,
      );
      let nothingToSearch = false;
      if (query.words !== undefined) {
        const { rows } = await client.query<{ nodes: number }>(
          "select numnode(websearch_to_tsquery('norwegian', $1)) as nodes",
          [query.words],
        );
        nothingToSearch = rows[0]?.nodes === 0;
      }
      const found: {
        cases?: {
          total: number;
          hits: Omit<
            Case,
            | 'shortTitle'
            | 'innstilling'
            | 'decisionSummary'
            | 'decisionText'
            | 'publications'
            | 'steps'
            | 'votes'
            | 'topics'
          >[];
        };
        questions?: {
          total: number;
          hits: Pick<
            Question,
            'id' | 'number' | 'session' | 'title' | 'askedBy' | 'to' | 'dated' | 'answered'
          >[];
        };
        noWords?: true;
      } = {};
      if (nothingToSearch) {
        found.noWords = true;
        return found;
      }
      if (query.kinds.includes('case')) {
        const rows = await client.query<CaseRow & { total: number }>(
          `with newest as (
             select distinct on (id) * from stortinget_cases
              where ($1::text[] is null or session = any($1::text[]))
              order by id, session desc
           )
           select *, count(*) over ()::integer as total from newest
            where ($2::text is null or search @@ websearch_to_tsquery('norwegian', $2))
              and ($3::text is null or upper(committee_id) = upper($3)
                   or committee ilike $4 escape '\\')
            order by updated desc nulls last, id desc
            limit $5`,
          [
            query.sessions ?? null,
            query.words ?? null,
            query.committee ?? null,
            query.committee ? like(query.committee) : null,
            query.limit,
          ],
        );
        found.cases = {
          total: rows.rows[0]?.total ?? 0,
          hits: rows.rows.map((r) => {
            const c = caseOf(r);
            return {
              id: c.id,
              session: c.session,
              title: c.title,
              reference: c.reference,
              committee: c.committee,
              done: c.done,
              updated: c.updated,
            };
          }),
        };
      }
      if (query.kinds.includes('question')) {
        const rows = await client.query<QuestionRow & { total: number }>(
          `select *, count(*) over ()::integer as total from stortinget_questions
            where ($1::text[] is null or session = any($1::text[]))
              and ($2::text is null or search @@ websearch_to_tsquery('norwegian', $2))
              and ($3::text is null or upper(minister_id) = upper($3)
                   or minister ilike $4 escape '\\')
              and ($5::text is null or upper(asker_id) = upper($5) or asker ilike $6 escape '\\')
            order by coalesce(answered, dated) desc nulls last, id desc
            limit $7`,
          [
            query.sessions ?? null,
            query.words ?? null,
            query.minister ?? null,
            query.minister ? like(query.minister) : null,
            query.asker ?? null,
            query.asker ? like(query.asker) : null,
            query.limit,
          ],
        );
        found.questions = {
          total: rows.rows[0]?.total ?? 0,
          hits: rows.rows.map((r) => {
            const q = questionOf(r);
            return {
              id: q.id,
              number: q.number,
              session: q.session,
              title: q.title,
              askedBy: q.askedBy,
              to: q.to,
              dated: q.dated,
              answered: q.answered,
            };
          }),
        };
      }
      return found;
    });
  }

  async caseById(id: number): Promise<Case | undefined> {
    const { rows } = await this.pool.query<CaseRow>(
      'select * from stortinget_cases where id = $1 order by session desc limit 1',
      [id],
    );
    return rows[0] ? caseOf(rows[0]) : undefined;
  }

  /** Each stored case's committee and publication links, without its texts (issue 1322). */
  async caseLinks() {
    const { rows } = await this.pool.query<{
      id: number;
      session: string;
      committee_id: string | null;
      committee: string | null;
      publications: { title: string; url: string }[] | null;
    }>(
      `select id, session, committee_id, committee, detail -> 'publications' as publications
         from stortinget_cases order by session, id`,
    );
    return rows.map((r) => ({
      id: r.id,
      session: r.session,
      committee: r.committee_id
        ? { id: r.committee_id, name: r.committee ?? r.committee_id }
        : null,
      publications: r.publications ?? [],
    }));
  }

  /** Every answered question, without its question, reasons or answer (issue 1322). */
  async answeredQuestions() {
    const { rows } = await this.pool.query<{
      id: number;
      number: number;
      session: string;
      title: string;
      minister_id: string | null;
      minister: string | null;
      dated: Date | null;
      answered: Date;
    }>(
      `select id, number, session, title, minister_id, minister, dated, answered
         from stortinget_questions where answered is not null order by session, id`,
    );
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      session: r.session,
      title: r.title,
      to: r.minister_id ? { id: r.minister_id, title: r.minister ?? '' } : null,
      dated: iso(r.dated),
      answered: r.answered.toISOString(),
    }));
  }

  async question(by: { id: number } | { session: string; number: number }) {
    const { rows } =
      'id' in by
        ? await this.pool.query<QuestionRow>('select * from stortinget_questions where id = $1', [
            by.id,
          ])
        : await this.pool.query<QuestionRow>(
            'select * from stortinget_questions where session = $1 and number = $2',
            [by.session, by.number],
          );
    return rows[0] ? questionOf(rows[0]) : undefined;
  }
}
