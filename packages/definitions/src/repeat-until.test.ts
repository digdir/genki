import { describe, expect, it } from 'vitest';
import { flowStep, maxPresetRounds, techniquePreset } from './schema.js';

const repeat = (until: unknown) => ({
  id: 'reflect',
  repeat: { max: 2, until, steps: [{ id: 'find', block: 'retrieve@1' }] },
});

describe('repeat until', () => {
  it('takes an expression, as before', () => {
    expect(flowStep.safeParse(repeat("ask.text == 'ferdig'")).success).toBe(true);
  });

  it('takes the sub-questions to cover and where their sources are', () => {
    const parsed = flowStep.safeParse(
      repeat({ covered: 'scope.subQuestions', sources: 'find.chunks' }),
    );

    expect(parsed.success).toBe(true);
  });

  it('refuses a covered condition without sources', () => {
    expect(flowStep.safeParse(repeat({ covered: 'scope.subQuestions' })).success).toBe(false);
  });

  it('a preset caps its search rounds at the platform limit', () => {
    expect(techniquePreset.safeParse({ id: 'standard', rounds: 2 }).success).toBe(true);
    expect(techniquePreset.safeParse({ id: 'standard', rounds: maxPresetRounds + 1 }).success).toBe(
      false,
    );
    expect(techniquePreset.safeParse({ id: 'standard', rounds: 0 }).success).toBe(false);
  });
});
