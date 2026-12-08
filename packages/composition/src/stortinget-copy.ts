import { writtenQuestionUrl, type StortingetCopy } from '@genai/ingest';
import type { StortingetStore } from './stortinget-store.js';

/**
 * stortinget@1's stored copy as the stortinget source reads it (issue 1322): the cases' committees
 * and innstilling links, and the answered written questions, so the source asks Stortinget for none
 * of them again.
 */
export const stortingetCopy = (store: StortingetStore): StortingetCopy => ({
  sessions: async () => (await store.sessions()).map((s) => s.session),
  caseLinks: async () =>
    (await store.caseLinks()).map((c) => ({
      caseId: c.id,
      committee: c.committee?.name ?? null,
      urls: c.publications.map((p) => p.url),
    })),
  answeredQuestions: async () =>
    (await store.answeredQuestions()).map((q) => ({
      id: q.id,
      number: q.number,
      session: q.session,
      title: q.title,
      minister: q.to?.title ?? null,
      dated: q.dated,
      answered: q.answered,
    })),
  question: async (id) => {
    const q = await store.question({ id });
    if (!q) return undefined;
    return {
      id: q.id,
      number: q.number,
      session: q.session,
      title: q.title,
      question: q.question,
      reasons: q.reasons,
      answer: q.answer,
      // A representative's name and party only, as the tool shows them.
      askedBy: q.askedBy ? { name: q.askedBy.name, party: q.askedBy.party } : null,
      to: q.to ? { title: q.to.title } : null,
      answeredBy: q.answeredBy ? { title: q.answeredBy.title } : null,
      onBehalfOf: q.onBehalfOf,
      dated: q.dated,
      answered: q.answered,
      url: writtenQuestionUrl(q.id),
    };
  },
});
