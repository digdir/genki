export const languages = ['nb', 'en'] as const;
export type Language = (typeof languages)[number];

export type Localised = Record<Language, string>;

export const exampleWidths = [
  { name: 'narrow', px: 360 },
  { name: 'wide', px: 800 },
] as const;

export type ElementKind = 'declarative' | 'code' | 'built-in';

export interface ElementEntry {
  id: string;
  kind: ElementKind;
  name: Localised;
  summary: Localised;
}

export const chrome: Record<string, Localised> = {
  all: { nb: 'Alle designelementer', en: 'All design elements' },
  otherLanguage: { nb: 'English', en: 'Norsk' },
  id: { nb: 'Id', en: 'Id' },
  tier: { nb: 'Type', en: 'Tier' },
  zones: { nb: 'Soner', en: 'Zones' },
  none: { nb: 'ingen', en: 'none' },
  examples: { nb: 'Tegnede eksempler', en: 'Rendered examples' },
  variantExamples: { nb: 'Eksempel per variant', en: 'An example per variant' },
  props: { nb: 'Egenskaper', en: 'Props' },
  variants: { nb: 'Varianter', en: 'Variants' },
  tokens: { nb: 'Tokens', en: 'Tokens' },
  states: { nb: 'Tilstander', en: 'States' },
  slots: { nb: 'Spor', en: 'Slots' },
  responsive: { nb: 'Responsivt', en: 'Responsive' },
  texts: { nb: 'Tekster', en: 'Texts' },
  events: { nb: 'Hendelser', en: 'Events' },
  lookVariables: { nb: 'Utseendevariabler', en: 'Look variables' },
  prop: { nb: 'Egenskap', en: 'Prop' },
  type: { nb: 'Type', en: 'Type' },
  default: { nb: 'Standard', en: 'Default' },
  allowed: { nb: 'Tillatt', en: 'Allowed' },
  label: { nb: 'Navn', en: 'Label' },
  required: { nb: 'Påkrevd', en: 'Required' },
  yes: { nb: 'ja', en: 'yes' },
  no: { nb: 'nei', en: 'no' },
  variant: { nb: 'Variant', en: 'Variant' },
  values: { nb: 'Verdier', en: 'Values' },
  changes: { nb: 'Endrer', en: 'Changes' },
  token: { nb: 'Token', en: 'Token' },
  value: { nb: 'Verdi', en: 'Value' },
  state: { nb: 'Tilstand', en: 'State' },
  drawnAs: { nb: 'Tegnes som', en: 'Drawn as' },
  ownTemplate: { nb: 'egen mal', en: 'its own template' },
  rootTemplate: { nb: 'rotmalen', en: 'the root template' },
  slot: { nb: 'Spor', en: 'Slot' },
  allows: { nb: 'Tillater', en: 'Allows' },
  breakpoint: { nb: 'Bruddpunkt', en: 'Breakpoint' },
  rule: { nb: 'Regel', en: 'Rule' },
  key: { nb: 'Nøkkel', en: 'Key' },
  slotsInText: { nb: 'Felt', en: 'Fields' },
  event: { nb: 'Hendelse', en: 'Event' },
  declared: { nb: 'Deklarert', en: 'Declared' },
  raisedBy: { nb: 'Utløses av', en: 'Raised by' },
  reads: { nb: 'Leser', en: 'Reads' },
  button: { nb: 'en knapp', en: 'a button' },
  lookVariable: { nb: 'Variabel', en: 'Variable' },
  property: { nb: 'CSS-egenskap', en: 'CSS property' },
  noTemplate: {
    nb: 'Ingen tegnede eksempler: dette elementet har ingen mal.',
    en: 'No rendered examples: this element has no template.',
  },
  noExample: {
    nb: 'Ingen tegnet eksempel for dette elementet ennå.',
    en: 'No rendered example for this element yet.',
  },
  at: { nb: 'ved', en: 'at' },
  source: { nb: 'React-kode', en: 'React source' },
  copy: { nb: 'Kopier', en: 'Copy' },
  copied: { nb: 'Kopiert', en: 'Copied' },
  kindDeclarative: { nb: 'Uten kode', en: 'No code' },
  kindCode: { nb: 'Kode', en: 'Code' },
  kindBuiltIn: { nb: 'Innebygd', en: 'Built in' },
  counts: {
    nb: 'designelementer, tegnet av malspråket med {count} elementer',
    en: 'design elements, drawn by a template language of {count} elements',
  },
  handwritten: {
    nb: 'Håndskrevne komponentsider',
    en: 'Hand-written component pages',
  },
};

export const t = (key: string, language: Language): string => chrome[key]?.[language] ?? key;

export const pageName = (id: string) => `${id}.html`;

export const pageDir = (language: Language) => (language === 'nb' ? '' : `${language}/`);

export const pagePath = (id: string, language: Language) => `${pageDir(language)}${pageName(id)}`;
