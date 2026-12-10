import { planOf, type ResearchPlan } from '@genai/contracts';
import type { InvocationContext } from '@genai/kernel';

export const stopRules = ['model-answers', 'plan-covered'] as const;

export const maxPlanNudges = 2;

const stopWords = new Set([
  'hva',
  'hvilke',
  'hvordan',
  'hvorfor',
  'hvor',
  'eller',
  'som',
  'med',
  'for',
  'til',
  'fra',
  'om',
  'det',
  'den',
  'de',
  'og',
  'i',
  'på',
  'av',
  'er',
  'what',
  'which',
  'how',
  'why',
  'where',
  'with',
  'from',
  'about',
  'that',
  'this',
  'the',
  'and',
  'for',
]);

const wordsOf = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];

const lower = (word: string) => word.toLocaleLowerCase('nb');

const termsOf = (text: string) =>
  new Set(
    wordsOf(text)
      .map(lower)
      .filter((w) => w.length >= 3 && !stopWords.has(w)),
  );

const namesOf = (question: string) =>
  wordsOf(question)
    .filter((w, i) => (i > 0 && /^\p{Lu}/u.test(w)) || /^\d+$/.test(w))
    .map(lower);

/** Covered when a text holds every name and number of the question, or else half its terms. */
export const covers = (question: string, text: string) => {
  const found = termsOf(text);
  const has = (w: string) => found.has(w) || [...found].some((f) => f.startsWith(w));
  const every = new Set(wordsOf(text).map(lower));
  const hasName = (w: string) =>
    every.has(w) ||
    (w.length >= 3 && has(w)) ||
    (w.length >= 3 && w.endsWith('s') && every.has(w.slice(0, -1)));
  const names = namesOf(question);
  const needed = names.filter((w) => w.length >= 3 || /^\d+$/.test(w));
  if (needed.length) return needed.every(hasName);
  const terms = [...termsOf(question)];
  const wanted = terms.length ? terms : names;
  if (wanted.length === 0) return true;
  const hits = wanted.filter(hasName).length + (terms.length ? names.filter(hasName).length : 0);
  return hits >= Math.min(wanted.length, Math.max(2, Math.ceil(wanted.length / 2)));
};

export const uncoveredQuestions = (questions: readonly string[], texts: readonly string[]) =>
  questions.filter((q) => !texts.some((text) => covers(q, text)));

export const planOfTurn = (ctx: InvocationContext): ResearchPlan | undefined =>
  planOf(ctx.steering?.plan);

const formats = {
  answer: 'Write a short answer in prose.',
  bullets: 'Write the answer as a bulleted list.',
  table: 'Write the answer as a Markdown table.',
};

/** Fixed text only: the plan's own words reach the model in the checked question. */
export const planNote = (plan: ResearchPlan) =>
  [
    `The user's question lists the ${plan.questions.length} sub-questions of their plan and its scope. Search and read for each sub-question, stay within the scope, and answer them all from the sources.`,
    ...(plan.research
      ? [
          'A line starting with + says what the question includes, and a line starting with × what it leaves out: never search for or answer what it leaves out.',
        ]
      : []),
    formats[plan.format],
  ].join(' ');

export const planNudge = (open: readonly string[], questions: readonly string[]) =>
  `Sub-question ${open.map((q) => questions.indexOf(q) + 1).join(', ')} of the plan in the user's question has no excerpt read yet. Search and read for it before you answer.`;

const notes = {
  nb: 'Kildene dekket ikke disse delspørsmålene i planen:',
  en: 'The sources did not cover these sub-questions of the plan:',
};

export const uncoveredNote = (open: readonly string[], language: 'nb' | 'en') =>
  [notes[language], ...open.map((q) => `- ${q}`)].join('\n');
