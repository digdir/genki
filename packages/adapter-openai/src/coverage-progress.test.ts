import { describe, expect, it } from 'vitest';
import { FlowProgress, maxCoverageListed } from './app.js';

const coverage = [
  { question: 'Hvilke tiltak er evaluert?', status: 'covered', documents: 3 },
  { question: 'Hva var effekten?', status: 'thin', documents: 1 },
  { question: 'Hvilke anbefalinger gis?', status: 'missing', documents: 0 },
];

describe('sub-question coverage in the step frames', () => {
  it('says how many sub-questions are covered, thin and missing, and lists each one', () => {
    const frame = new FlowProgress('nb').step({ kind: 'coverage', round: 1, coverage });

    expect(frame).toEqual({
      stage: 'coverage',
      label: 'Delspørsmål: 1 dekket, 1 tynt, 1 mangler',
      coverage,
    });
  });

  it('says it in English on an English page', () => {
    const frame = new FlowProgress('en').step({ kind: 'coverage', round: 1, coverage });

    expect(frame?.label).toBe('Sub-questions: 1 covered, 1 thin, 1 missing');
  });

  it('passes on only well-formed entries, and at most the listed number', () => {
    const many = Array.from({ length: maxCoverageListed + 5 }, (_, i) => ({
      question: `Spørsmål ${i}`,
      status: 'thin',
      documents: 1,
    }));
    const frame = new FlowProgress('nb').step({
      kind: 'coverage',
      coverage: [{ question: 'x', status: 'unknown' }, 'not a record', ...many],
    });

    expect((frame?.coverage as unknown[]).length).toBe(maxCoverageListed);
  });
});
