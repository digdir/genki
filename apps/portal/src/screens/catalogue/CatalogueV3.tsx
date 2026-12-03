import { useLocale } from '@genai/i18n/react';
import { useState } from 'react';
import { settled } from '../buildingblocks/common';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { ErrorState, Loading } from '../../states';
import { BuildingBlocks } from '../BuildingBlocks';
import { EntryDetail } from './EntryDetail';
import { toEntries, type Entry } from './entries';
import { CatalogueOverview } from './CatalogueOverview';
import { SaveRecipePage } from './SaveRecipe';
import { Rail, type RailState } from './Rail';
import './catalogue.css';

const useCatalogue = (
  api: ScreenProps['api'],
  tenant: string,
  tenantName: string,
  version: number,
) => {
  const { locale } = useLocale();
  return useAsync(
    async (signal) => {
      const [list, recipes, steps] = await Promise.all([
        api.buildingBlocks.list(tenant, {}, signal),
        settled(api.recipes.list(tenant, signal)),
        settled(api.listStepBlocks(tenant, signal)),
      ]);
      const entries = toEntries({
        items: list.data,
        recipes: recipes.ok ? recipes.data : [],
        steps: steps.ok ? steps.data : [],
        locale,
        tenantName,
      });
      return {
        entries,
        steps: steps.ok ? steps.data : [],
        partial: !recipes.ok || !steps.ok,
      };
    },
    [api, tenant, locale, version],
    { keepPreviousFor: tenant },
  );
};

export type CatalogueData = {
  entries: Entry[];
  steps: Awaited<ReturnType<ScreenProps['api']['listStepBlocks']>>;
  partial: boolean;
};

const ownRoutes = new Set([
  'recipe',
  'step',
  'model',
  'tool',
  'dataset',
  'search_engine',
  'skill',
  'guardrail',
  'judge',
]);

export const CatalogueV3 = (props: ScreenProps) => {
  const [, kind, id, view] = props.route.segments;
  const mine = !kind || (ownRoutes.has(kind) && id !== undefined && view === undefined);
  return mine ? <OwnCatalogue {...props} /> : <BuildingBlocks {...props} />;
};

const OwnCatalogue = (props: ScreenProps) => {
  const t = useT();
  const { api, tenant, tenantName, route } = props;
  const [, kind, id] = route.segments;
  const [version, setVersion] = useState(0);
  const [railAt, setRailAt] = useState<{ path: string; state: RailState }>();
  const rail = railAt?.path === route.path ? railAt.state : undefined;
  const setRail = (state: RailState | undefined, path = route.path) =>
    setRailAt(state ? { path, state } : undefined);
  const service = route.query.get('service') || undefined;
  const [state, retry, pending] = useCatalogue(api, tenant, tenantName, version);

  let page;
  if (state.status === 'loading')
    page = (
      <Loading label={t('catalogue.loading')} shape={kind ? 'detail' : 'list'} onRetry={retry} />
    );
  else if (state.status === 'error') page = <ErrorState error={state.error} onRetry={retry} />;
  else if (kind === 'recipe' && id === 'new')
    page = (
      <SaveRecipePage
        {...props}
        entries={state.data.entries}
        onSaved={(saved) => {
          setVersion((v) => v + 1);
          setRail({ kind: 'saved', ...saved }, '/building-blocks');
          window.location.hash = '#/building-blocks?type=recipe';
        }}
      />
    );
  else if (kind && id) {
    const entry = state.data.entries.find((e) => e.kind === kind && e.id === id);
    page = (
      <EntryDetail
        {...props}
        entry={entry}
        data={state.data}
        advanced={route.query.get('advanced') === '1'}
        onUse={(e, existing) =>
          setRail({ kind: 'use', entry: e, mode: existing ? 'existing' : undefined, service })
        }
        onRail={(state) => setRail(state)}
      />
    );
  } else
    page = (
      <CatalogueOverview
        {...props}
        data={state.data}
        refreshing={pending}
        onUse={(e) =>
          setRail({
            kind: 'use',
            entry: e,
            ...(service && e.recipe ? { mode: 'existing' as const } : {}),
            service,
          })
        }
      />
    );

  return (
    <div className={rail ? 'cat-page cat-page-with-rail' : 'cat-page'}>
      {page}
      {rail ? (
        <Rail
          {...props}
          state={rail}
          entries={state.status === 'ready' ? state.data.entries : []}
          onClose={() => setRail(undefined)}
          onUse={(e, mode) => setRail({ kind: 'use', entry: e, mode })}
          onSaved={(saved) => {
            setVersion((v) => v + 1);
            setRail({ kind: 'saved', ...saved });
          }}
          onChanged={() => setVersion((v) => v + 1)}
        />
      ) : null}
    </div>
  );
};
