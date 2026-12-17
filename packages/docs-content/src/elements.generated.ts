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
    id: 'kildeliste-v2',
    kind: 'declarative',
    name: {
      nb: 'Kildeliste med varianter',
      en: 'Source list with variants',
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
  {
    id: 'approach',
    kind: 'built-in',
    name: {
      nb: 'Fremgangsmåte',
      en: 'Approach',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'chat',
    kind: 'built-in',
    name: {
      nb: 'Samtale',
      en: 'Conversation',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'document-view',
    kind: 'built-in',
    name: {
      nb: 'Dokumentvisning',
      en: 'Document view',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'filter',
    kind: 'built-in',
    name: {
      nb: 'Filter',
      en: 'Filter',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'notes',
    kind: 'built-in',
    name: {
      nb: 'Notater',
      en: 'Notes',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'projects',
    kind: 'built-in',
    name: {
      nb: 'Prosjekter',
      en: 'Projects',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'settings',
    kind: 'built-in',
    name: {
      nb: 'Innstillinger',
      en: 'Settings',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'sources',
    kind: 'built-in',
    name: {
      nb: 'Kilder',
      en: 'Sources',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
  {
    id: 'threads',
    kind: 'built-in',
    name: {
      nb: 'Tråder',
      en: 'Threads',
    },
    summary: {
      nb: 'Innebygd designelement. Utseendet kan endres med utgaver.',
      en: 'Built-in design element. Its look can be changed with editions.',
    },
  },
];
