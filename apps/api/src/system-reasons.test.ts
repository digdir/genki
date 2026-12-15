import { describe, expect, it } from 'vitest';
import { shownReason } from './system-reasons.js';

describe('system reasons', () => {
  it('shows a reason the platform wrote in English, in any letter case, in bokmål to a bokmål reader', () => {
    expect(shownReason('Recording failed')).toEqual({
      reason: 'Opptaket feilet',
      systemReason: true,
    });
    expect(shownReason('recorded by the demo recorder')).toEqual({
      reason: 'Gjort av demoopptakeren',
      systemReason: true,
    });
  });
});
