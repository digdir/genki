import { describe, expect, it } from 'vitest';
import { endsAsCut } from './truncation.js';

describe('endsAsCut', () => {
  it('matches an answer that ends where the cut call stopped, whatever markers were added', () => {
    expect(
      endsAsCut('Juss er hindringen [1]. Mange er usik', 'Juss er hindringen [1:1]. Mange er usik'),
    ).toBe(true);
  });

  it('does not match an answer that goes on past where the cut call stopped', () => {
    expect(
      endsAsCut(
        'Juss er hindringen [1]. Mange er usikre på hjemmel.',
        'Juss er hindringen. Mange er usik',
      ),
    ).toBe(false);
  });

  it('does not match an answer that ends with other words than the cut call', () => {
    expect(endsAsCut('Turnover var 8 prosent [2].', 'Juss er hindringen. Mange er usik')).toBe(
      false,
    );
  });

  it('matches nothing for a cut call that wrote no words', () => {
    expect(endsAsCut('Juss er hindringen.', '[1]')).toBe(false);
  });
});
