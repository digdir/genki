import { deadLetterQueue, knowledgeConvertQueue } from '@genai/jobs';
import { convertDeadLetters } from '@genai/providers-pgvector';
import { describe, expect, it } from 'vitest';

describe('conversion state', () => {
  it("counts the convert queue's own dead letters as failed files", () => {
    expect(convertDeadLetters).toBe(deadLetterQueue(knowledgeConvertQueue(60_000).name));
  });
});
