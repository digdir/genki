import { describe, expect, it } from 'vitest';
import { translator } from '../../i18n';
import { personOf } from './lanes';

describe('a person without a known name', () => {
  it.each(['nb', 'en'] as const)('is a readable label in %s, never the stored id', (locale) => {
    const t = translator(locale);
    const labels = [
      'operator:https://ansattporten.no:kari.nordmann@digdir.example',
      'employee:https://ansattporten.no:ola@etat.example',
      'platform:seed',
      'worker:jobs',
    ].map((actor) => personOf(actor, t));

    expect(labels).toEqual([
      t('common.someoneAtDigdir'),
      t('common.unnamedPerson'),
      t('common.thePlatform'),
      t('common.thePlatform'),
    ]);
    expect(labels.join(' ')).not.toMatch(/ansattporten|@|seed|jobs/);
  });
});
