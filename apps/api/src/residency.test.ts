import { describe, expect, it } from 'vitest';
import { setupResidency } from './residency.js';

describe('the residency a setup without one gets', () => {
  it('a Norwegian model with an EU dataset needs EU/EEA, not Norway', () => {
    expect(setupResidency('norway', ['eu'])).toBe('eu');
  });

  it('a Norwegian model alone still gets EU/EEA, where genki stores its own data', () => {
    expect(setupResidency('norway', [])).toBe('eu');
  });

  it('a dataset processed anywhere widens it to anywhere', () => {
    expect(setupResidency('eu', [undefined, 'global'])).toBe('global');
  });

  it('a model missing from the catalogue counts as anywhere', () => {
    expect(setupResidency(undefined, [])).toBe('global');
  });
});
