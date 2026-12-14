import type { ApiClient } from '../../api';
import { newDraftId } from '../services/Builder';
import { firstReadyRecipe } from './recommended';
import { recommendedDraft } from './recommended-draft';

export { recommendedDraft };

const nameParts = {
  nb: {
    first: [
      'Rolig',
      'Kvikk',
      'Lun',
      'Klok',
      'Modig',
      'Flittig',
      'Vennlig',
      'Nysgjerrig',
      'Stødig',
      'Lys',
    ],
    last: ['Rev', 'Ugle', 'Oter', 'Bever', 'Elg', 'Lunde', 'Ekorn', 'Hare', 'Gaupe', 'Måke'],
  },
  en: {
    first: [
      'Calm',
      'Quick',
      'Cosy',
      'Wise',
      'Brave',
      'Busy',
      'Friendly',
      'Curious',
      'Steady',
      'Bright',
    ],
    last: ['Fox', 'Owl', 'Otter', 'Beaver', 'Moose', 'Puffin', 'Squirrel', 'Hare', 'Lynx', 'Gull'],
  },
};

export const friendlyName = (
  locale: string,
  taken: ReadonlySet<string>,
  random: () => number = Math.random,
) => {
  const parts = locale === 'en' ? nameParts.en : nameParts.nb;
  const pick = (list: string[]) => list[Math.floor(random() * list.length)] ?? list[0];
  const free = (name: string) => !taken.has(name.toLocaleLowerCase('nb'));
  for (let i = 0; i < 20; i++) {
    const name = `${pick(parts.first)} ${pick(parts.last)}`;
    if (free(name)) return name;
  }
  for (const first of parts.first)
    for (const last of parts.last) if (free(`${first} ${last}`)) return `${first} ${last}`;
  let n = 2;
  while (!free(`${parts.first[0]} ${parts.last[0]} ${n}`)) n++;
  return `${parts.first[0]} ${parts.last[0]} ${n}`;
};

/** Saves a draft with the recommended setup and a free friendly name, and returns its id. */
export const saveRecommendedDraft = async ({
  api,
  tenant,
  start,
  locale,
  reason,
  techniques = true,
  stillOpen = () => true,
  random = Math.random,
}: {
  api: ApiClient;
  tenant: string;
  start: string | undefined;
  locale: string;
  reason: string;
  techniques?: boolean;
  stillOpen?: () => boolean;
  random?: () => number;
}) => {
  const [recipes, template, services, drafts] = await Promise.all([
    api.recipes.list(tenant),
    api.definitionTemplate(tenant, 'Service'),
    api.services(tenant),
    api.quality.drafts(tenant).catch(() => []),
  ]);
  const recipe =
    recipes.find((r) => r.ref === start) ?? (techniques ? firstReadyRecipe(recipes) : undefined);
  const takenIds = new Set([...services.data.map((s) => s.id), ...drafts.map((d) => d.id)]);
  const takenNames = new Set(
    [...services.data.map((s) => s.name), ...drafts.map((d) => d.name ?? '')].map((n) =>
      n.toLocaleLowerCase('nb'),
    ),
  );
  let id = newDraftId();
  while (takenIds.has(id)) id = newDraftId();
  const definition = recommendedDraft({
    tenant,
    template,
    recipe,
    name: friendlyName(locale, takenNames, random),
  });
  if (!stillOpen()) throw new Error('left Ny tjeneste');
  await api.quality.saveDraft(
    tenant,
    id,
    { definition: definition as unknown as Record<string, unknown>, files: {}, revision: 0 },
    reason,
  );
  return id;
};
