// The board's templates («Maler»). Notater, not built, is left out, so no structure shows a block
// as «kommer».
import { blockSpec, type BlockId, type Zone } from './catalogue.js';
import {
  normalised,
  withProfile,
  type AssistantLayout,
  type BlockSettings,
  type BuilderState,
} from './layout.js';
import type { BuilderKey } from './i18n.js';

export const templateIds = [
  'knowledge-assistant',
  'knowledge-assistant-next',
  'sources-only',
  'approach-only',
  'without-filter',
  'with-projects',
  'without-secondary',
  'without-primary',
  'chat-only',
] as const;
export type TemplateId = (typeof templateIds)[number];

/** The ones the builder lists: one Kunnskapsassistenten. Stored layouts may name any id. */
export const listedTemplateIds: readonly TemplateId[] = templateIds.filter(
  (id) => id !== 'knowledge-assistant',
);

export const templates: Readonly<Record<TemplateId, Readonly<Record<Zone, readonly BlockId[]>>>> = {
  // Innstillinger too, which the canvas leaves out, and no Dokumentvisning, which the canvas has:
  // the template is kunnskapsassistenten, and its «Prøv assistenten» must be the same app as the
  // UI blocks preview, which has Innstillinger in the foot and no document view.
  'knowledge-assistant': {
    primary: ['threads', 'filter', 'settings'],
    main: ['approach', 'chat'],
    secondary: ['sources'],
  },
  // The same blocks with the dev boards' options (`templateSetups`), built here step by step, and
  // Dokumentvisning as kunnskapsassistenten's next client draws it.
  'knowledge-assistant-next': {
    primary: ['threads', 'filter', 'settings'],
    // Fremgangsmåte only as the bar over each answer: the panel's tools are about the sources.
    main: ['approach', 'chat'],
    secondary: ['sources', 'document-view'],
  },
  'sources-only': { primary: ['threads', 'filter'], main: ['chat'], secondary: ['sources'] },
  'approach-only': { primary: ['threads'], main: ['chat'], secondary: ['approach'] },
  'without-filter': {
    primary: ['threads'],
    main: ['approach', 'chat'],
    secondary: ['sources', 'document-view'],
  },
  'with-projects': {
    primary: ['projects', 'threads'],
    main: ['approach', 'chat'],
    secondary: ['sources', 'document-view'],
  },
  'without-secondary': {
    primary: ['threads', 'filter'],
    main: ['approach', 'chat'],
    secondary: [],
  },
  'without-primary': {
    primary: [],
    main: ['approach', 'chat'],
    secondary: ['sources', 'document-view'],
  },
  'chat-only': { primary: [], main: ['approach', 'chat'], secondary: [] },
};

/** What a template sets beyond its blocks: options that differ from the defaults. */
export interface TemplateSetup {
  settings?: Partial<Record<BlockId, BlockSettings>> | undefined;
}

/**
 * `knowledge-assistant-next` is kunnskapsassistenten's next client as it runs, with feedback under
 * each answer. Follow-ups stay off, as the catalogue's default.
 */
export const templateSetups: Readonly<Partial<Record<TemplateId, TemplateSetup>>> = {
  'knowledge-assistant-next': {
    settings: { chat: { feedback: true } },
  },
};

/** The catalogue key of a template's name. */
export const templateKey = (id: TemplateId) =>
  `builder.template${id
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')}` as BuilderKey;

/**
 * The template as a builder state: the blocks that are built, in its zones, with its options
 * (`templateSetups`). `offered` leaves out the blocks the service cannot back, as the builder
 * does. Choosing a template replaces the layout, «Å bytte mal erstatter oppsettet du har nå»;
 * `changeTemplate` keeps the profile.
 */
export const fromTemplate = (
  id: TemplateId,
  offered: (block: BlockId) => boolean = () => true,
): BuilderState => {
  const template = templates[id];
  const setup = templateSetups[id];
  const take = (zone: Zone) =>
    template[zone]
      .filter((block) => blockSpec(block).status === 'built' && offered(block))
      .map((block) => {
        const settings = setup?.settings?.[block];
        return settings ? { block, settings } : { block };
      });
  const layout: AssistantLayout = normalised({
    version: 1,
    template: id,
    zones: { primary: take('primary'), main: take('main'), secondary: take('secondary') },
  });
  return { layout, chosen: {} };
};

/**
 * Another template chosen in the builder: its blocks and options replace the layout's, and the
 * profile stays: it is the service's words, not the template's. A look the layout stored is not
 * carried over; there is one look.
 */
export const changeTemplate = (
  state: BuilderState,
  id: TemplateId,
  offered?: (block: BlockId) => boolean,
): BuilderState => withProfile(fromTemplate(id, offered), state.layout.profile);
