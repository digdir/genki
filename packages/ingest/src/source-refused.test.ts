import { describe, expect, it } from 'vitest';
import { CellarQueryRefused } from './cellar.js';
import { SourceRefused } from './source-refused.js';

describe('a source refusal', () => {
  it('marks a CELLAR query refusal as a source refusal with an own field that survives storing it as JSON', () => {
    const refusal = new CellarQueryRefused(
      'cellar:subjects:REG',
      10_000,
      500,
      'Virtuoso 22023 Error SR353: Sorted TOP clause specifies more then 15000 rows to sort.',
    );
    expect(refusal).toBeInstanceOf(SourceRefused);
    expect(refusal.name).toBe('CellarQueryRefused');
    const stored = JSON.parse(JSON.stringify(refusal)) as Record<string, unknown>;
    expect(stored).toMatchObject({
      name: 'CellarQueryRefused',
      sourceRefusal: true,
      code: 'SR353',
    });
  });
});
