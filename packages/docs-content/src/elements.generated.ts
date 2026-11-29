export interface ElementDoc {
  id: string;
  kind: 'declarative' | 'code' | 'built-in';
  name: { nb: string; en: string };
  summary: { nb: string; en: string };
}

export const elementDocs: ElementDoc[] = [
  {
    id: 'kildeliste-kompakt',
    kind: 'declarative',
    name: {
      nb: 'Kildeliste kompakt',
      en: 'Compact source list',
    },
    summary: {
      nb: '',
      en: '',
    },
  },
  {
    id: 'sporsmal-kort',
    kind: 'declarative',
    name: {
      nb: 'Spørsmålskort',
      en: 'Question card',
    },
    summary: {
      nb: '',
      en: '',
    },
  },
];
