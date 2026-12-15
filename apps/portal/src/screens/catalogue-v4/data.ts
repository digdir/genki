import { useLocale } from '@genai/i18n/react';
import { useFlag, useTechniquesPrototype } from '../../flags';
import { useAsync } from '../../hooks';
import { useCatalogueV4State } from '../../mock/catalogue-v4';
import { useTechniqueState } from '../techniques/store';
import type { ScreenProps } from '../../screen';
import { settled } from '../buildingblocks/common';
import { toEntries } from '../catalogue/entries';
import { buildItems } from './items';

export const useCatalogueItems = ({
  api,
  tenant,
  tenantName,
}: Pick<ScreenProps, 'api' | 'tenant' | 'tenantName'>) => {
  const { locale } = useLocale();
  useCatalogueV4State();
  const techniques = useFlag('techniques');
  const proto = useTechniquesPrototype();
  const store = useTechniqueState(
    techniques ? { api, tenant, locale: locale === 'en' ? 'en' : 'nb' } : undefined,
  );
  const [state, retry] = useAsync(
    async (signal) => {
      const [list, recipes, steps, datasets] = await Promise.all([
        api.buildingBlocks.list(tenant, {}, signal),
        settled(api.recipes.list(tenant, signal)),
        settled(api.listStepBlocks(tenant, signal)),
        settled(
          api.datasets
            .list(tenant, signal)
            .then((l) =>
              Promise.all(l.map((d) => api.datasets.get(tenant, d.id, signal).catch(() => d))),
            ),
        ),
      ]);
      return {
        entries: toEntries({
          items: list.data,
          recipes: recipes.ok ? recipes.data : [],
          steps: steps.ok ? steps.data : [],
          locale,
          tenantName,
        }),
        datasets: datasets.ok ? datasets.data : undefined,
      };
    },
    [api, tenant, locale],
  );
  const items =
    state.status === 'ready'
      ? buildItems(state.data.entries, store, tenantName, state.data.datasets, proto, techniques)
      : undefined;
  return { items, retry };
};
