import { describe, expect, it } from 'vitest';
import { exampleFetch } from '../mock';
import { flagsFromSetting } from './flags';

describe('flags named for the example portal', () => {
  it('turns on each registered flag in the comma list and ignores unknown keys', () => {
    expect(flagsFromSetting('techniques, blokkStudio,blockStudio,newPage')).toEqual({
      techniques: true,
      blockStudio: true,
    });
  });

  it('turns on nothing without a setting', () => {
    expect(flagsFromSetting(undefined)).toEqual({});
  });

  it("keeps the example portal's own flags when no flag is named", async () => {
    const res = await exampleFetch(undefined)('/api/tenants/999888777/me/flags');
    const { data } = (await res.json()) as { data: { key: string; on: boolean }[] };
    expect(data.find((f) => f.key === 'blockStudio')?.on).toBe(true);
  });
});
