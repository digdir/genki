export type RightName =
  | 'use-services'
  | 'manage-services'
  | 'manage-datasets'
  | 'register-building-blocks'
  | 'view-usage';

export const rightLabelsByLanguage: Readonly<
  Record<'nb' | 'en', Readonly<Record<RightName, string>>>
> = {
  nb: {
    'use-services': 'Bruke tjenester',
    'manage-services': 'Administrere tjenester',
    'manage-datasets': 'Administrere dokumentsamlinger',
    'register-building-blocks': 'Legge til i katalogen',
    'view-usage': 'Se forbruk og kostnad',
  },
  en: {
    'use-services': 'Use services',
    'manage-services': 'Manage services',
    'manage-datasets': 'Manage document collections',
    'register-building-blocks': 'Add to the catalogue',
    'view-usage': 'See usage and cost',
  },
};

/** The actions as Altinn's access management names them, in Norwegian whatever the UI language. */
export const altinnActionNames: Readonly<Record<RightName, string>> = {
  'use-services': 'Bruke tjenester',
  'manage-services': 'Administrere tjenester',
  'manage-datasets': 'Administrere datasett',
  'register-building-blocks': 'Registrere byggeklosser',
  'view-usage': 'Se forbruk og kostnad',
};

export const altinnResourceTitle = 'Generativ KI-plattform';
