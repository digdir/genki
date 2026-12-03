import type { DatasetView } from '../../api/datasets';
import type { CatalogModel } from '../../api/models';
import type { PlaygroundModelOption, PlaygroundPrice } from '../../api/playground';
import type { Recipe } from '../../api/recipes';
import type { T } from '../../i18n';
import { modelLabel, usable } from '../../models';
import type { Residency } from '../../types';
import { estimatePerAnswer } from '../../model-cost';
import { catalogModelName, modelKey } from './setup-models';
import { recommendedRecipe } from './recommended';
import { citesSources } from './step-flow';

export const fillSelfHref = '#/services/new?fill=self';

export interface SetChoice {
  id: string;
  name: string;
  description?: string | undefined;
  documents?: number | null | undefined;
}

export const setChoices = (datasets: DatasetView[]): SetChoice[] =>
  datasets.map((d) => ({
    id: d.fullId,
    name: d.name || d.id,
    description: d.description,
    documents: d.documents ?? d.lastExecution?.stored ?? null,
  }));

export interface ModelChoice {
  id: string;
  name: string;
  residency: Residency | undefined;
  price: PlaygroundPrice | undefined;
}

export const costPerAnswer = (price: PlaygroundPrice) => estimatePerAnswer(price);

export const modelChoices = (
  primary: string,
  catalog: CatalogModel[],
  options: PlaygroundModelOption[] | undefined,
): ModelChoice[] => {
  const nameOf = (id: string) => catalogModelName(id, catalog) ?? modelLabel(id);
  const priceOf = (id: string) =>
    catalog.find((m) => modelKey(m.id) === modelKey(id) && m.price)?.price ?? undefined;
  const offered = options
    ? options
        .filter((m) => m.status === 'allowed' || modelKey(m.id) === modelKey(primary))
        .map((m) => ({
          id: m.id,
          name: nameOf(m.id),
          residency: m.dataLocation,
          price: m.price ?? priceOf(m.id),
        }))
    : catalog
        .filter((m) => usable(m) || modelKey(m.id) === modelKey(primary))
        .map((m) => ({
          id: m.id,
          name: nameOf(m.id),
          residency: m.residency,
          price: priceOf(m.id),
        }));
  const seen = new Set<string>();
  const unique = offered.filter((m) => !seen.has(modelKey(m.id)) && seen.add(modelKey(m.id)));
  if (!primary) return unique;
  const own = unique.find((m) => modelKey(m.id) === modelKey(primary));
  return own
    ? [own, ...unique.filter((m) => m !== own)]
    : [
        { id: primary, name: nameOf(primary), residency: undefined, price: priceOf(primary) },
        ...unique,
      ];
};

export interface NewProposal {
  name: string;
  purpose: string;
  model?: string | undefined;
  recipe: string;
  sets: string[];
  instructions: string;
  requireSources: boolean;
  questions: string[];
}

const clean = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?:;,]+$/, '');

const capital = (text: string) => text.charAt(0).toLocaleUpperCase('nb') + text.slice(1);

const shorten = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return space > 0 ? cut.slice(0, space) : cut;
};

const aboutPattern = /(?:^|\s)(?:om|about|on)\s+(.+)$/i;
const withPattern = /(?:^|\s)(?:med|with)\s+(.+)$/i;

const qualifier = /,|\s(?:med|with|uten|without)\s/i;

const topicPhrase = (plain: string) => {
  const phrase = (aboutPattern.exec(plain) ?? withPattern.exec(plain))?.[1];
  return phrase?.split(qualifier)[0]?.trim() || undefined;
};

export const topicOf = (text: string) => {
  const plain = clean(text);
  return shorten(topicPhrase(plain) ?? plain, 60);
};

const people = new Set([
  'ansatte',
  'saksbehandlere',
  'innbyggere',
  'ledere',
  'brukere',
  'brukerne',
  'studenter',
  'elever',
  'kunder',
  'publikum',
  'staff',
  'employees',
  'citizens',
  'caseworkers',
  'users',
  'customers',
]);

const helped = (plain: string, t: T) =>
  plain
    .toLowerCase()
    .split(/[^a-zæøå]+/)
    .find((word) => people.has(word)) ?? t('v3New.whoDefault');

const definitePlural = (topic: string) => {
  if (/\s/.test(topic)) return undefined;
  if (/ene$/i.test(topic)) return topic;
  if (/er$/i.test(topic)) return topic.replace(/er$/i, 'ene');
  return undefined;
};

export const draftFor = (text: string, t: T) => {
  const plain = clean(text);
  const found = topicPhrase(plain);
  const topic = topicOf(plain);
  const who = helped(plain, t);
  const definite = found ? (t.locale === 'en' ? topic : definitePlural(topic)) : undefined;
  return {
    found: !!found,
    topic,
    who,
    instructions: found
      ? t('v3New.draftInstructions', { topic, who })
      : t('v3New.draftInstructionsTask', { task: plain, who }),
    questions: definite
      ? [
          t('v3New.questionSummary', { topic: definite }),
          t('v3New.questionFindings', { topic: definite }),
          t('v3New.questionAdvice', { topic: definite }),
        ]
      : [
          t('v3New.questionSay', { topic }),
          t('v3New.questionMain', { topic }),
          t('v3New.questionMore', { topic }),
        ],
  };
};

export const matchingSets = (text: string, sets: SetChoice[]) => {
  const wanted = text.toLowerCase();
  const stems = (words: string) =>
    words
      .toLowerCase()
      .split(/[^a-zæøå]+/)
      .map((word) => word.replace(/(ene|er|en|et|e)$/, ''))
      .filter((stem) => stem.length >= 5);
  return sets
    .filter((set) =>
      stems(`${set.name} ${set.description ?? ''}`).some((stem) => wanted.includes(stem)),
    )
    .map((s) => s.id);
};

export const suggestedSets = (text: string, sets: SetChoice[]) => {
  const matched = clean(text) ? matchingSets(text, sets) : [];
  return matched.length === 1 ? matched : [];
};

export interface NewServiceStart {
  purpose: string;
  sets: string[] | undefined;
}

let started: NewServiceStart = { purpose: '', sets: undefined };

export const newServiceStart = {
  read: () => started,
  set: (patch: Partial<NewServiceStart>) => {
    started = { ...started, ...patch };
  },
  clear: () => {
    started = { purpose: '', sets: undefined };
  },
};

export const proposeService = ({
  text,
  recipes,
  sets,
  chosen,
  t,
}: {
  text: string;
  recipes: Recipe[];
  sets: SetChoice[];
  chosen: string[];
  t: T;
}): NewProposal | undefined => {
  const recipe = recommendedRecipe(recipes);
  const plain = clean(text);
  if (!recipe || !plain) return undefined;
  const draft = draftFor(plain, t);
  const picked = chosen.length ? chosen : suggestedSets(plain, sets);
  return {
    name: draft.found
      ? t('v3New.nameFor', { topic: shorten(draft.topic, 40) })
      : capital(shorten(draft.topic, 40)),
    purpose: `${capital(plain)}.`,
    recipe: recipe.ref,
    sets: picked,
    instructions: draft.instructions,
    requireSources: citesSources(recipe.steps),
    questions: draft.questions,
  };
};
