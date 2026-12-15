import { z } from 'zod';
import {
  caseLanguages,
  parseTestSet,
  type SourceRef,
  type TestCase,
  type TestSet,
  type TestSetEvaluator,
} from './schema.js';

const text = z.string().trim().min(1);

const expectedSource = z.looseObject({
  url: z.string().optional(),
  pages: z.union([z.string(), z.number()]).optional(),
  title: z.string().optional(),
});

const supportingQuote = z.looseObject({
  url: z.string().optional(),
  quote: z.string().optional(),
  pdf_page: z.number().optional(),
  source_title: z.string().optional(),
});

export const goldenItem = z.looseObject({
  id: text,
  datasetName: z.string().optional(),
  input: z.looseObject({ question: text }),
  expectedOutput: z.looseObject({
    requirements: z.array(text).default([]),
    must_not_say: z.array(text).default([]),
    expected_sources: z.array(expectedSource).default([]),
    reference_answer: z.string().optional(),
    expected_behavior: z.string().optional(),
    supporting_quotes: z.array(supportingQuote).default([]),
  }),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type GoldenItem = z.infer<typeof goldenItem>;

export interface GoldenImportOptions {
  tenant: string;
  id: string;
  name: string;
  service: string;
  corpus?: string;
  dataset: string;
  documentOf: (url: string) => string | undefined;
  evaluators?: TestSetEvaluator[];
  provenance?: Record<string, unknown>;
}

const refusals = new Set(['refuse', 'refusal', 'decline', 'abstain', 'not-covered', 'not_covered']);

const caseId = (id: string) =>
  id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 80);

const firstPage = (pages: string | number | undefined) => {
  const page = typeof pages === 'number' ? pages : Number.parseInt(String(pages ?? ''), 10);
  return Number.isInteger(page) && page > 0 ? page : undefined;
};

const listed = (heading: string, items: string[]) =>
  items.length ? [`${heading}\n${items.map((i) => `- ${i}`).join('\n')}`] : [];

const sourcesOf = (item: GoldenItem, documentOf: GoldenImportOptions['documentOf']) => {
  const seen = new Set<string>();
  return item.expectedOutput.expected_sources.flatMap((s): SourceRef[] => {
    const document = s.url ? documentOf(s.url) : undefined;
    if (!document) return [];
    const page = firstPage(s.pages);
    const key = `${document}#${page ?? ''}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ document, ...(page ? { page } : {}) }];
  });
};

const tagsOf = (metadata: Record<string, unknown>) =>
  ['question_type', 'category', 'difficulty'].flatMap((k) =>
    typeof metadata[k] === 'string' && metadata[k] !== '' ? [`${k}:${metadata[k]}`] : [],
  );

export const goldenCase = (item: GoldenItem, options: GoldenImportOptions): TestCase => {
  const out = item.expectedOutput;
  const behavior = out.expected_behavior?.trim().toLowerCase();
  const refuses = behavior !== undefined && refusals.has(behavior);
  const criteria = [
    ...listed('Svaret skal:', out.requirements),
    ...listed('Svaret skal ikke:', out.must_not_say),
  ].join('\n\n');
  const sources = refuses ? [] : sourcesOf(item, options.documentOf);
  const language = caseLanguages.find((l) => l === item.metadata.language);
  const status = item.metadata.status;
  return {
    id: caseId(item.id),
    split: 'validation',
    input: item.input.question,
    expected: {
      sources,
      ...(out.reference_answer?.trim() ? { referenceAnswer: out.reference_answer.trim() } : {}),
      ...(criteria ? { criteria: { criteria } } : {}),
    },
    grounding: refuses
      ? 'refusal-expected'
      : sources.length > 0
        ? 'sources-and-answer'
        : 'answer-only',
    type: refuses ? 'must_reject' : 'criteria',
    ...(language ? { language } : {}),
    tags: tagsOf(item.metadata),
    origin: { dataset: item.datasetName ?? options.dataset, item: item.id },
    needsReview: typeof status === 'string' && status !== 'verified',
  };
};

export const goldenTestSet = (items: unknown[], options: GoldenImportOptions): TestSet =>
  parseTestSet({
    apiVersion: 'genai/v1',
    kind: 'TestSet',
    metadata: { tenant: options.tenant, id: options.id, name: options.name, version: 1 },
    spec: {
      service: options.service,
      ...(options.corpus ? { corpus: options.corpus } : {}),
      provenance: { dataset: options.dataset, ...options.provenance },
      ...(options.evaluators?.length ? { evaluators: options.evaluators } : {}),
      cases: items.map((raw) => goldenCase(goldenItem.parse(raw), options)),
    },
  });
