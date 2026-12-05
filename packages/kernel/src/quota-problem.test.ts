import { describe, expect, it } from 'vitest';
import { costCapReachedPrefix, KernelError, quotaExhaustedProblem } from './spi.js';

const now = new Date('2026-12-06T10:00:00Z');

describe('the problem a refused run answers with', () => {
  it('a service past its cost cap answers with its own problem type and the cap in the detail', () => {
    const message = `${costCapReachedPrefix} of 50 kr this month`;

    expect(quotaExhaustedProblem(new KernelError('quota_exhausted', message), now)).toMatchObject({
      type: 'urn:genai:problem:service-cost-cap-reached',
      status: 429,
      detail: message,
    });
  });

  it('an organisation past its monthly quota answers as before', () => {
    expect(
      quotaExhaustedProblem(new KernelError('quota_exhausted', 'quota used'), now),
    ).toMatchObject({ type: 'urn:genai:problem:quota-exhausted', status: 429 });
  });
});
