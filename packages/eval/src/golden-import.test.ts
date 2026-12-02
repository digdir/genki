import { describe, expect, it } from 'vitest';
import { goldenTestSet, type GoldenImportOptions } from './golden-import.js';

const options: GoldenImportOptions = {
  tenant: '991825827',
  id: 'gullsett',
  name: 'Gullsett',
  service: 'kunnskapsassistenten',
  corpus: 'digdir/kudos',
  dataset: 'golden-set/kudos-kunnskap-v1-til-2026',
  documentOf: (url) => /\/dokument\/([0-9a-f-]+)\//.exec(url)?.[1],
  evaluators: [{ id: 'claim-support', model: 'azure/gpt-small' }, { id: 'trajectory' }],
};

const item = {
  id: 'kudos-v1-til2026-029',
  datasetName: 'golden-set/kudos-kunnskap-v1-til-2026',
  input: { question: "How large was DSB's total allocation on the expenditure side in 2019?" },
  expectedOutput: {
    requirements: ['States NOK 1.7 billion', 'Names the 2019 annual report as the source'],
    must_not_say: ['Gives the revenue side as the answer'],
    expected_sources: [
      { url: 'https://kudos.dfo.no/dokument/e7684a0c/filer/x.pdf', pages: '96', year: 2020 },
      { url: 'https://kudos.dfo.no/dokument/e7684a0c/filer/x.pdf', pages: '96' },
      { url: 'https://example.org/other.pdf', pages: '1' },
    ],
    reference_answer: 'NOK 1.7 billion on the expenditure side.',
    expected_behavior: 'answer',
    supporting_quotes: [],
  },
  metadata: {
    language: 'en',
    question_type: 'språkvariasjon',
    difficulty: 'easy',
    status: 'draft',
  },
};

describe('importing a golden set kept as dataset items', () => {
  it('turns an item into a criteria case with its requirements, what it must not say and its reference answer', () => {
    const [c] = goldenTestSet([item], options).spec.cases;

    expect(c).toMatchObject({
      id: 'kudos-v1-til2026-029',
      split: 'validation',
      type: 'criteria',
      grounding: 'sources-and-answer',
      language: 'en',
      tags: ['question_type:språkvariasjon', 'difficulty:easy'],
      origin: { dataset: 'golden-set/kudos-kunnskap-v1-til-2026', item: 'kudos-v1-til2026-029' },
      expected: {
        referenceAnswer: 'NOK 1.7 billion on the expenditure side.',
        criteria: {
          criteria:
            'Svaret skal:\n- States NOK 1.7 billion\n- Names the 2019 annual report as the source\n\nSvaret skal ikke:\n- Gives the revenue side as the answer',
        },
      },
    });
  });

  it('keeps each expected source once, as the document its url names with its first page, and drops urls it cannot map', () => {
    expect(goldenTestSet([item], options).spec.cases[0]?.expected.sources).toEqual([
      { document: 'e7684a0c', page: 96 },
    ]);
  });

  it('makes a refusal case of an item that expects a refusal', () => {
    const refusal = {
      ...item,
      expectedOutput: { ...item.expectedOutput, expected_behavior: 'refuse' },
    };

    expect(goldenTestSet([refusal], options).spec.cases[0]).toMatchObject({
      type: 'must_reject',
      grounding: 'refusal-expected',
      expected: { sources: [] },
    });
  });

  it('marks an item that is not verified as needing review', () => {
    const verified = { ...item, metadata: { ...item.metadata, status: 'verified' } };

    expect(
      goldenTestSet([item, { ...verified, id: 'b' }], options).spec.cases.map((c) => c.needsReview),
    ).toEqual([true, false]);
  });

  it('turns on the evaluators and judge model the import names for the test set', () => {
    expect(goldenTestSet([item], options).spec.evaluators).toEqual([
      { id: 'claim-support', model: 'azure/gpt-small' },
      { id: 'trajectory' },
    ]);
  });

  it('refuses an item without a question', () => {
    expect(() => goldenTestSet([{ ...item, input: {} }], options)).toThrow();
  });
});
