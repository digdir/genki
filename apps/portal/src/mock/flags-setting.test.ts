import { describe, expect, it } from 'vitest';
import { flagsFromSetting } from './flags';

describe('flags named for the example portal', () => {
  it('turns on each registered flag in the comma list and ignores unknown keys', () => {
    expect(flagsFromSetting('serviceV3, blokkStudio,blockStudio')).toEqual({
      serviceV3: true,
      blockStudio: true,
    });
  });

  it('turns on nothing without a setting', () => {
    expect(flagsFromSetting(undefined)).toEqual({});
  });
});
