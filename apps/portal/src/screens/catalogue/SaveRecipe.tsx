import {
  Alert,
  Button,
  Field,
  Heading,
  Label,
  Paragraph,
  Radio,
  Select,
  Textfield,
} from '@digdir/designsystemet-react';
import { useId, useState } from 'react';
import type { ApiClient } from '../../api';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { needsRight, useRights } from '../../Shell';
import { refusalOf } from '../../states';
import { Loading } from '../../states';
import type { Entry } from './entries';
import { TypeTile } from './TypeTile';
import {
  pickableServices,
  recipeDefinition,
  recipeIdFor,
  recipeSourceOf,
  testEditionSpec,
  type RecipeSource,
} from './test-edition';

export interface SavedRecipe {
  id: string;
  name: string;
  askedAll: boolean;
}

export const SaveRecipeForm = ({
  api,
  tenant,
  source,
  defaultName,
  takenIds,
  onSaved,
  onCancel,
}: {
  api: ApiClient;
  tenant: string;
  source: RecipeSource;
  defaultName: string;
  takenIds: readonly string[];
  onSaved: (saved: SavedRecipe) => void;
  onCancel: () => void;
}) => {
  const t = useT();
  const audience = useId();
  const canWrite = useRights().has('manage-services');
  const [name, setName] = useState(defaultName);
  const [fits, setFits] = useState('');
  const [all, setAll] = useState(false);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const save = async () => {
    setTried(true);
    if (!name.trim() || busy || !canWrite) return;
    setBusy(true);
    setFailure('');
    try {
      const existing = await api.listDefinitions(tenant);
      const id = recipeIdFor(name.trim(), [
        ...takenIds,
        ...existing.filter((d) => d.kind === 'StepFlow').map((d) => d.id),
      ]);
      await api.publishDefinition(
        recipeDefinition({ tenant, id, name: name.trim(), fits: fits.trim(), source }),
        {},
        t('catalogue.saveRecipeReason', { name: name.trim() }),
        undefined,
        false,
        0,
      );
      onSaved({ id, name: name.trim(), askedAll: all });
    } catch (error) {
      setFailure(refusalOf(error, t) ?? t('catalogue.saveRecipeFailed'));
      setBusy(false);
    }
  };
  return (
    <div className="cat-panel">
      <div className="cat-panel-title">
        <TypeTile group="recipe" />
        <Heading level={2} data-size="xs">
          {t('catalogue.saveAsRecipe')}
        </Heading>
      </div>
      <Textfield
        label={t('catalogue.recipeName')}
        value={name}
        onChange={(e) => setName(e.target.value)}
        {...(tried && !name.trim() ? { error: t('catalogue.recipeNameMissing') } : {})}
      />
      <Textfield
        label={t('catalogue.fitsWhen')}
        value={fits}
        onChange={(e) => setFits(e.target.value)}
      />
      <fieldset className="plain-fieldset stack-xs" aria-labelledby={audience}>
        <legend id={audience} className="ds-label">
          {t('catalogue.whoCanUse')}
        </legend>
        <Radio
          name="cat-audience"
          label={t('catalogue.onlyUs')}
          description={t('catalogue.onlyUsDesc')}
          checked={!all}
          onChange={() => setAll(false)}
        />
        <Radio
          name="cat-audience"
          label={t('catalogue.everyone')}
          description={t('catalogue.everyoneDesc')}
          checked={all}
          onChange={() => setAll(true)}
        />
      </fieldset>
      <Paragraph data-size="sm" className="cat-meta">
        {t('catalogue.recipeTakes', { count: source.steps.length })}
      </Paragraph>
      {canWrite ? null : <p className="cat-meta">{needsRight('manage-services', t)}</p>}
      {failure ? (
        <Alert data-color="danger" data-size="sm">
          {failure}
        </Alert>
      ) : null}
      <div className="actions">
        <Button
          aria-disabled={busy || !canWrite || undefined}
          aria-busy={busy || undefined}
          onClick={() => void save()}
        >
          {t('catalogue.saveRecipe')}
        </Button>
        <Button variant="tertiary" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </div>
  );
};

export const SaveRecipePage = ({
  api,
  tenant,
  route,
  entries,
  onSaved,
}: ScreenProps & { entries: Entry[]; onSaved: (saved: SavedRecipe) => void }) => {
  const t = useT();
  const pickId = useId();
  const [service, setService] = useState(route.query.get('service') ?? '');
  const [services] = useAsync((signal) => pickableServices(api, tenant, signal), [api, tenant]);
  const [source] = useAsync(
    async (signal) => {
      if (!service) return undefined;
      const spec = await testEditionSpec(api, tenant, service, signal);
      const found = spec ? await recipeSourceOf(api, tenant, spec, signal) : undefined;
      return { stepBased: spec?.strategy.id === 'step-flow', source: found };
    },
    [api, tenant, service],
  );
  const list = services.status === 'ready' ? services.data : [];
  const chosen = list.find((s) => s.id === service);
  return (
    <div className="cat-save">
      <nav aria-label={t('components.breadcrumbs')} className="cat-crumbs">
        <a href="#/building-blocks">{t('catalogue.title')}</a> ›{' '}
        <a href="#/building-blocks?type=technique">{t('catalogue.groupRecipe')}</a>
      </nav>
      <Heading level={1} data-size="md">
        {t('catalogue.saveAsRecipe')}
      </Heading>
      <Paragraph className="cat-lead">{t('catalogue.saveLead')}</Paragraph>
      {services.status === 'loading' ? (
        <Loading label={t('catalogue.loading')} shape="form" />
      ) : (
        <Field>
          <Label htmlFor={pickId}>{t('catalogue.fromService')}</Label>
          <Select id={pickId} value={service} onChange={(e) => setService(e.target.value)}>
            <Select.Option value="">{t('catalogue.pickService')}</Select.Option>
            {list.map((s) => (
              <Select.Option key={s.id} value={s.id}>
                {s.name}
              </Select.Option>
            ))}
          </Select>
        </Field>
      )}
      {service && source.status === 'loading' ? (
        <Loading label={t('catalogue.loading')} shape="form" />
      ) : null}
      {service && source.status === 'error' ? (
        <Alert data-color="danger" data-size="sm">
          {t('catalogue.serviceFailed')}
        </Alert>
      ) : null}
      {source.status === 'ready' && source.data && !source.data.source ? (
        <Alert data-color="info" data-size="sm">
          {source.data.stepBased
            ? t('catalogue.stepsMissing', { service: chosen?.name ?? service })
            : t('catalogue.notStepBased', { service: chosen?.name ?? service })}
        </Alert>
      ) : null}
      {source.status === 'ready' && source.data?.source ? (
        <SaveRecipeForm
          key={service}
          api={api}
          tenant={tenant}
          source={source.data.source}
          defaultName={chosen?.name ?? ''}
          takenIds={entries.filter((e) => e.kind === 'recipe').map((e) => e.id)}
          onSaved={onSaved}
          onCancel={() => window.history.back()}
        />
      ) : null}
    </div>
  );
};
