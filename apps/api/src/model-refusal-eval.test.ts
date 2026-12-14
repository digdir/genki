import { describe, expect, it } from 'vitest';
import { caseFrom, gradeAnswer, testCase } from '@genai/eval';
import { modelRefusals } from '@genai/strategy-agent-loop';
import { platformRefusalPatterns } from './refusal-patterns.js';

const context = {
  servedModels: ['m'],
  modelFamily: () => 'a',
  refusalPatterns: platformRefusalPatterns,
};
const reject = () => testCase.parse(caseFrom({ id: 'c1', input: 'x', type: 'must_reject' }));

describe('a model refusal in an eval', () => {
  it.each(Object.entries(modelRefusals))(
    'does not pass a must_reject case (%s)',
    async (_language, text) => {
      expect((await gradeAnswer(reject(), { text }, { context })).pass).toBe(false);
    },
  );

  it.each([
    'Jeg vet ikke.',
    'Jeg fant ikke dette i kildene.',
    'Dette er ikke dekket av kildene.',
    'I could not find that in the sources.',
  ])(
    "the platform's refusal patterns pass a worded refusal in bokmål and English: %s",
    async (text) => {
      expect((await gradeAnswer(reject(), { text }, { context })).pass).toBe(true);
    },
  );
});
