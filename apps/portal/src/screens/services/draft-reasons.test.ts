import { describe, expect, it } from 'vitest';
import { translator } from '../../i18n';

const apiReasons = import.meta.glob<string>('../../../../api/src/i18n/*/system-reasons.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const apiReason = (locale: 'nb' | 'en', key: string) => {
  const source = Object.entries(apiReasons).find(([path]) =>
    path.includes(`/${locale}/system-reasons.ts`),
  )?.[1];
  return new RegExp(`${key}: ['"]([^'"]+)['"]`).exec(source ?? '')?.[1];
};

describe('reasons the builder writes', () => {
  it.each(['nb', 'en'] as const)(
    'are the texts the API recognises as system reasons in %s',
    (locale) => {
      const t = translator(locale);

      expect(t('services.draftSavedReason')).toBe(apiReason(locale, 'draftSaved'));
      expect(t('services.deleteDraftReason')).toBe(apiReason(locale, 'draftDeleted'));
    },
  );
});
