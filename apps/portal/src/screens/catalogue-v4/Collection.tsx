import { useFormat } from '@genai/i18n/react';
import { useEffect } from 'react';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { CatItem } from '../../mock/catalogue-v4';
import { useRights } from '../../Shell';
import { ErrorState, Loading } from '../../states';
import { DeleteDatasetDialog, SourceSettings, Technical } from '../datasets/DatasetSettings';
import { LicenceFacts } from '../datasets/LicenceCard';
import { countText } from '../datasets/live-model';
import { SearchEngine } from '../datasets/SearchEngine';
import { useCatalogueEnv } from './env';

export const useEditsCollection = (item: CatItem) => {
  const { proto } = useCatalogueEnv();
  const rights = useRights();
  return (
    !proto &&
    item.kind === 'knowledge' &&
    item.owner === 'own' &&
    !item.ref &&
    rights.has('manage-datasets')
  );
};

const useCollection = (id: string, withPipeline: boolean) => {
  const { api, tenant } = useCatalogueEnv();
  return useAsync(
    (signal) =>
      Promise.all([
        api.datasets.get(tenant, id, signal),
        withPipeline ? api.datasets.pipelines(tenant, id, signal) : Promise.resolve([]),
      ]),
    [api, tenant, id, withPipeline],
  );
};

export const CollectionEditor = ({
  item,
  onDone,
  onDirty,
}: {
  item: CatItem;
  onDone: () => void;
  onDirty: (dirty: boolean) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const env = useCatalogueEnv();
  const [state, retry] = useCollection(item.id, true);
  useEffect(() => () => onDirty(false), [onDirty]);
  if (state.status === 'loading')
    return (
      <Loading label={t('datasets.loadingOne')} shape="form" headingLevel={3} onRetry={retry} />
    );
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  const [view, pipelines] = state.data;
  return (
    <div className="c4-collection">
      <SourceSettings
        api={env.api}
        tenant={env.tenant}
        tenantName={env.tenantName}
        view={view}
        pipeline={pipelines[0]}
        onlyPipeline={pipelines.length === 1}
        onDirty={onDirty}
        onSaved={() => {
          env.reload();
          onDone();
        }}
      />
      <Technical view={view}>
        {(open) =>
          open ? (
            <SearchEngine
              api={env.api}
              tenant={env.tenant}
              tenantName={env.tenantName}
              datasetId={view.fullId}
              datasetName={view.name}
              docs={countText(t, f, view.documents)}
              chunks={countText(t, f, view.chunks)}
              canEdit
            />
          ) : null
        }
      </Technical>
    </div>
  );
};

export const DeleteCollection = ({ item, onClose }: { item: CatItem; onClose: () => void }) => {
  const env = useCatalogueEnv();
  const [state] = useCollection(item.id, false);
  if (state.status !== 'ready') return null;
  return (
    <DeleteDatasetDialog
      api={env.api}
      tenant={env.tenant}
      view={state.data[0]}
      onClose={onClose}
      onDeleted={() => {
        env.reload();
        window.location.hash = '#/building-blocks?goal=knowledge';
      }}
    />
  );
};

/** The collection's licence and source owner on its Katalog page, read only (#1440). */
export const CollectionLicence = ({ item }: { item: CatItem }) => {
  const [state] = useCollection(item.id, false);
  return state.status === 'ready' ? <LicenceFacts view={state.data[0]} catalogue /> : null;
};
