import { planOf, type Input, type ResearchPlan } from '@genai/contracts';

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
  const names = namesOf(question);
  if (names.length) return names.every(has);
  const wanted = [...termsOf(question)];
  if (wanted.length === 0) return true;
  return (
    wanted.filter(has).length >= Math.min(wanted.length, Math.max(2, Math.ceil(wanted.length / 2)))
  );
};

export const uncoveredQuestions = (questions: readonly string[], texts: readonly string[]) =>
  questions.filter((q) => !texts.some((text) => covers(q, text)));

export const planOfInput = (input: Input): ResearchPlan | undefined => {
  const data = input.data as Record<string, unknown> | undefined;
  return data && typeof data === 'object' ? planOf(data.plan) : undefined;
};

const scopeLines = (plan: ResearchPlan) => [
  ...(plan.scope.types?.length ? [`Document types: ${plan.scope.types.join(', ')}`] : []),
  ...(plan.scope.bodies?.length ? [`Public bodies: ${plan.scope.bodies.join(', ')}`] : []),
  ...(plan.scope.years?.length ? [`Years: ${plan.scope.years.join(', ')}`] : []),
];

const formats = {
  answer: 'Write a short answer in prose.',
  bullets: 'Write the answer as a bulleted list.',
  table: 'Write the answer as a Markdown table.',
};

export const planBrief = (plan: ResearchPlan) =>
  [
    'The user approved this plan. Search and read for each sub-question, and answer them all from the sources:',
    ...plan.questions.map((q, i) => `${i + 1}. ${q}`),
    ...(scopeLines(plan).length ? ['Stay within this scope:', ...scopeLines(plan)] : []),
    formats[plan.format],
  ].join('\n');

export const planNudge = (open: readonly string[]) =>
  [
    'These sub-questions of the plan have no excerpt read yet. Search and read for them before you answer:',
    ...open.map((q) => `- ${q}`),
  ].join('\n');

const notes = {
  nb: 'Kildene dekket ikke disse delspørsmålene i planen:',
  en: 'The sources did not cover these sub-questions of the plan:',
};

export const uncoveredNote = (open: readonly string[], language: 'nb' | 'en') =>
  [notes[language], ...open.map((q) => `- ${q}`)].join('\n');
