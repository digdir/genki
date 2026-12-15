import { defineCatalogue, defineNamespace, type Translation } from '@genai/i18n';
import { defineTranslations } from '@genai/i18n/react';

export const nbScreened = defineNamespace({
  title: 'Valgt bort ({count})',
  addBack: 'Ta med',
  added: 'Tas med',
  addBackLabel: 'Ta med {title} neste gang',
});

export const enScreened = {
  title: 'Set aside ({count})',
  addBack: 'Add back',
  added: 'Added',
  addBackLabel: 'Add {title} back next time',
} satisfies Translation<typeof nbScreened>;

export const nb = defineCatalogue({ screened: nbScreened });
export const en = { screened: enScreened } satisfies Translation<typeof nb>;

export const { useT, translator } = defineTranslations({ nb, en });
