import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InLocale } from '@genai/i18n/react';
import {
  Approach,
  Conversation,
  DocumentView,
  Filter,
  Settings,
  Sources,
  Threads,
  uiBlocksEn,
  uiBlocksNb,
  type SourceDocument,
} from '@genai/ui-blocks';
import {
  exampleWidths,
  t,
  type ElementEntry,
  type Language,
  type Localised,
} from './element-docs-shared.js';

interface LookVariable {
  type: string;
  default: string;
}

export interface LookManifest {
  variables: Record<string, LookVariable>;
  texts: Record<string, readonly string[]>;
}

export interface BuiltInElement {
  id: string;
  manifest: LookManifest;
}

const names: Record<string, Localised> = {
  sources: { nb: 'Kilder', en: 'Sources' },
  threads: { nb: 'Tråder', en: 'Threads' },
  settings: { nb: 'Innstillinger', en: 'Settings' },
  chat: { nb: 'Samtale', en: 'Conversation' },
  filter: { nb: 'Filter', en: 'Filter' },
  approach: { nb: 'Fremgangsmåte', en: 'Approach' },
  'document-view': { nb: 'Dokumentvisning', en: 'Document view' },
  projects: { nb: 'Prosjekter', en: 'Projects' },
  notes: { nb: 'Notater', en: 'Notes' },
};

const manifestModule = '@genai/contracts/block-look-manifests';

export type ModuleLoader = (specifier: string) => Promise<unknown>;

const importModule: ModuleLoader = (specifier) => import(specifier);

const notFoundCodes = ['ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'];

const isNotFound = (error: unknown, specifier: string): boolean => {
  if (!(error instanceof Error)) return false;
  const { code } = error as { code?: string };
  const missing =
    (code !== undefined && notFoundCodes.includes(code)) ||
    /is not exported under the conditions|Cannot find (package|module)/.test(error.message);
  return missing && error.message.includes(specifier.split('/').pop() ?? specifier);
};

const loadOptional = async <T>(load: ModuleLoader, specifier: string): Promise<T | undefined> => {
  try {
    return (await load(specifier)) as T;
  } catch (error) {
    if (isNotFound(error, specifier)) return undefined;
    throw error;
  }
};

export const readBuiltIns = async (
  load: ModuleLoader = importModule,
): Promise<BuiltInElement[]> => {
  const loaded = await loadOptional<{ builtInLooks?: Record<string, LookManifest> }>(
    load,
    manifestModule,
  );
  if (!loaded) return [];
  return Object.entries(loaded.builtInLooks ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, manifest]) => ({ id, manifest }));
};

export const builtInEntry = ({ id }: BuiltInElement): ElementEntry => {
  const name = names[id] ?? { nb: id, en: id };
  return {
    id,
    kind: 'built-in',
    name,
    summary: {
      nb: `Innebygd designelement. Utseendet kan endres med utgaver.`,
      en: `Built-in design element. Its look can be changed with editions.`,
    },
  };
};

const sources: SourceDocument[] = [
  {
    index: 1,
    title: 'Klarspråk i staten',
    url: 'https://www.digdir.no/klarsprak/klarsprak-i-staten',
    documentType: 'Veileder',
    publisher: 'Digitaliseringsdirektoratet',
    publishedAt: '2025-03-14',
    excerpts: [{ chunkId: 'a-1', text: 'Klarspråk er korrekt, klar og brukertilpasset.', page: 4 }],
  },
  {
    index: 2,
    title: 'Språkloven',
    url: 'https://lovdata.no/dokument/NL/lov/2021-05-21-42',
    documentType: 'Lov',
    publisher: 'Kultur- og likestillingsdepartementet',
    publishedAt: '2021-05-21',
    excerpts: [{ chunkId: 'b-1', text: 'Offentlige organ skal bruke klart språk.' }],
  },
];

const noop = () => undefined;

const exampleOf = (id: string): ReactElement | undefined => {
  switch (id) {
    case 'sources':
      return createElement(Sources, { sources, answerStatus: 'complete' });
    case 'threads':
      return createElement(Threads, {
        threads: [
          { id: '1', title: 'Klarspråk i offentlig sektor', updatedAt: '2024-11-21T09:00:00Z' },
          { id: '2', title: 'Universell utforming', updatedAt: '2024-11-20T14:30:00Z' },
        ],
        currentId: '1',
        threadHref: () => '#',
        newThreadHref: '#',
      });
    case 'settings':
      return createElement(Settings, { onColorSchemeChange: noop, onDisplayLevelChange: noop });
    case 'filter':
      return createElement(Filter, {
        fields: [
          {
            id: 'type',
            label: 'Dokumenttyper',
            options: [
              { value: 'veileder', label: 'Veileder', count: 12 },
              { value: 'lov', label: 'Lov', count: 3 },
            ],
          },
        ],
        selection: {},
        onChange: noop,
      });
    case 'approach':
      return createElement(Approach, {
        steps: [
          { id: 's1', title: 'Søkte i kildene', status: 'done' },
          { id: 's2', title: 'Leste dokumentene', status: 'done' },
        ],
        working: false,
        startedAt: 0,
        finishedAt: 5000,
        read: 3,
        used: 2,
      });
    case 'chat':
      return createElement(Conversation, {
        turns: [
          { kind: 'question', id: 'q1', text: 'Hva er klarspråk?' },
          {
            kind: 'answer',
            id: 'a1',
            text: 'Klarspråk betyr at mottakeren forstår teksten [1].',
            status: 'complete',
            sources: sources.slice(0, 1),
          },
        ],
      });
    case 'document-view':
      return createElement(DocumentView, { sources, target: { index: 1 } });
    default:
      return undefined;
  }
};

const catalogues: Record<Language, Record<string, unknown>> = {
  nb: uiBlocksNb as Record<string, unknown>,
  en: uiBlocksEn as Record<string, unknown>,
};

const textOf = (language: Language, key: string): string => {
  const value = catalogues[language][key];
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null)
    return Object.values(value as Record<string, string>).join(' | ');
  return '';
};

export const builtInExamples = (id: string, language: Language): string => {
  const element = exampleOf(id);
  if (!element) return '';
  const html = renderToStaticMarkup(createElement(InLocale, { locale: language }, element));
  return exampleWidths
    .map(
      (width) =>
        `<figure class="example"><figcaption>${t('at', language)} ${width.px}px</figcaption><div class="frame" style="width:${width.px}px">${html}</div></figure>`,
    )
    .join('');
};

export const builtInVariables = (
  manifest: LookManifest,
): { name: string; type: string; value: string }[] =>
  Object.entries(manifest.variables).map(([name, variable]) => ({
    name,
    type: variable.type,
    value: variable.default,
  }));

export const builtInTexts = (
  manifest: LookManifest,
): { key: string; nb: string; en: string; slots: readonly string[] }[] =>
  Object.entries(manifest.texts).map(([key, slots]) => ({
    key,
    nb: textOf('nb', key),
    en: textOf('en', key),
    slots,
  }));

const exportModule = '@genai/block-export';

export interface ReactSource {
  fileName: string;
  source: string;
}

export const readExporter = async (
  load: ModuleLoader = importModule,
): Promise<((block: unknown) => ReactSource | undefined) | undefined> => {
  const loaded = await loadOptional<{
    exportReact?: (block: unknown) => ReactSource | undefined;
  }>(load, exportModule);
  return loaded?.exportReact;
};
