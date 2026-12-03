import {
  Button,
  Card,
  Checkbox,
  Field,
  Fieldset,
  Heading,
  Label,
  Paragraph,
  Select,
  Tag,
  Textarea,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { BooksIcon, CheckmarkIcon } from '@navikt/aksel-icons';
import { useState, type FormEvent, type ReactNode } from 'react';
import type { ApiClient } from '../../api';
import type { CatalogModel } from '../../api/models';
import type { Recipe } from '../../api/recipes';
import { Icon } from '../../components/Icon';
import { useModelText } from '../../components/model-text';
import { withGuard, withModel } from '../../data/service-form';
import { applySpec, forTenant, type ServiceDefinition } from '../../data/service-definition';
import { withLanguageInstruction } from '../../data/service-languages';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import { servicePath } from '../service/sections';
import { newDraftId } from '../services/draft-id';
import { newServiceInit } from '../services/Builder';
import { builderHandoff, handoffScope } from './builder-handoff';
import {
  costPerAnswer,
  draftFor,
  modelChoices,
  newServiceStart,
  setChoices,
  suggestedSets,
  type ModelChoice,
  type NewProposal,
  type SetChoice,
} from './new-proposal';
import { recipeStart, recommendedRecipe, searchesDocuments } from './recommended';
import { useKr } from './money';
import { modelKey } from './setup-models';
import { citesSources } from './step-flow';
import './new-service.css';
import './v3.css';

export { recipeStart } from './recommended';

export const recommendedDraft = ({
  tenant,
  template,
  recipe,
  name,
  purpose,
  datasets,
}: {
  tenant: string;
  template: Record<string, unknown>;
  recipe: Recipe;
  name: string;
  purpose: string;
  datasets: string[];
}): ServiceDefinition => {
  const { definition: plain } = newServiceInit('answers', '', name, true, template);
  const started = applySpec(applySpec(plain, recipeStart(recipe)), (d) => ({
    purpose,
    knowledge: { ...d.spec.knowledge, datasets: datasets.map((dataset) => ({ dataset })) },
  }));
  const stamped = forTenant(started, { tenant, id: 'ny-tjeneste', version: 1 });
  return { ...stamped, metadata: { ...stamped.metadata, name } };
};

export const proposalDraft = ({
  tenant,
  template,
  recipe,
  proposal,
  language,
}: {
  tenant: string;
  template: Record<string, unknown>;
  recipe: Recipe;
  proposal: NewProposal;
  language: 'nb' | 'en';
}): ServiceDefinition => {
  const base = recommendedDraft({
    tenant,
    template,
    recipe,
    name: proposal.name.trim(),
    purpose: proposal.purpose.trim(),
    datasets: proposal.sets,
  });
  const instructions = proposal.instructions.trim();
  const model = proposal.model;
  return applySpec(base, (d) => ({
    ...(model && modelKey(model) !== modelKey(d.spec.model.primary)
      ? withModel(d.spec, model, d.spec.model.residency)
      : {}),
    ...(instructions ? withLanguageInstruction(d.spec, language, instructions) : {}),
    ...(proposal.requireSources === citesSources(recipe.steps)
      ? {}
      : withGuard(d.spec, 'require-sources', proposal.requireSources)),
  }));
};

export const useNewServiceData = (api: ApiClient, tenant: string) =>
  useAsync(
    async (signal) => {
      const [recipes, datasets, template, catalog, options] = await Promise.all([
        api.recipes.list(tenant, signal),
        api.datasets.list(tenant, signal).catch(() => []),
        api.definitionTemplate(tenant, 'Service', signal),
        api.models.catalog(signal).catch((): CatalogModel[] => []),
        api.playground.options(tenant, signal).catch(() => undefined),
      ]);
      const primary = String(
        (template.spec as { model?: { primary?: string } } | undefined)?.model?.primary ?? '',
      );
      return {
        recipes,
        sets: setChoices(datasets),
        template,
        primary,
        models: modelChoices(primary, catalog, options?.models),
      };
    },
    [api, tenant],
  );

const useCostText = () => {
  const t = useT();
  const kr = useKr();
  return (model: ModelChoice | undefined) =>
    model?.price
      ? t('v3New.costPerAnswer', { cost: kr(costPerAnswer(model.price)) })
      : t('v3Setup.notMeasured');
};

export const useModelLine = () => {
  const text = useModelText();
  const cost = useCostText();
  return (model: ModelChoice | undefined) =>
    model
      ? [model.name, model.residency ? text.where(model.residency) : '', cost(model)]
          .filter(Boolean)
          .join(' · ')
      : '';
};

export const servicesHref = '#/services';

export const CancelButton = () => {
  const t = useT();
  return (
    <Button asChild variant="tertiary">
      <a href={servicesHref}>{t('v3New.cancel')}</a>
    </Button>
  );
};

export const runsAgent = (recipe: Recipe) =>
  recipe.steps.some((step) => String(step.block ?? '').startsWith('agent@'));

export const Row = ({
  label,
  editing,
  onEdit,
  view,
  edit,
  error,
}: {
  label: string;
  editing: boolean;
  onEdit: (() => void) | undefined;
  view: ReactNode;
  edit?: ReactNode;
  error?: string | undefined;
}) => {
  const t = useT();
  return (
    <div className="v3-new-row" data-editing={editing || undefined}>
      <dt className="v3-new-row-label">{label}</dt>
      <dd className="v3-new-row-value">
        {editing ? edit : view}
        {error ? <ValidationMessage>{error}</ValidationMessage> : null}
      </dd>
      {onEdit ? (
        <Button
          type="button"
          variant="tertiary"
          data-size="sm"
          className="v3-new-row-edit"
          aria-label={t(editing ? 'v3New.doneNamed' : 'v3New.editNamed', { what: label })}
          onClick={onEdit}
        >
          {editing ? t('v3New.done') : t('v3New.edit')}
        </Button>
      ) : null}
    </div>
  );
};

export const ModelSelect = ({
  models,
  value,
  onChange,
}: {
  models: ModelChoice[];
  value: string;
  onChange: (id: string) => void;
}) => {
  const t = useT();
  const line = useModelLine();
  return (
    <Select
      data-size="sm"
      aria-label={t('v3New.model')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {models.map((m) => (
        <option key={m.id} value={m.id}>
          {line(m)}
        </option>
      ))}
    </Select>
  );
};

export const SetBoxes = ({
  sets,
  chosen,
  onChange,
  error,
  required,
}: {
  sets: SetChoice[];
  chosen: string[];
  onChange: (next: string[]) => void;
  error?: string | undefined;
  required?: boolean | undefined;
}) => {
  const t = useT();
  return (
    <Fieldset data-size="sm">
      <Fieldset.Legend>{t('v3New.sets')}</Fieldset.Legend>
      {required ? <Fieldset.Description>{t('v3New.setsHint')}</Fieldset.Description> : null}
      {sets.map((set) => {
        const about = [
          set.description,
          set.documents != null ? t('v3New.setDocuments', { count: set.documents }) : '',
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <Checkbox
            key={set.id}
            label={set.name}
            description={about || undefined}
            value={set.id}
            checked={chosen.includes(set.id)}
            onChange={() =>
              onChange(
                chosen.includes(set.id) ? chosen.filter((s) => s !== set.id) : [...chosen, set.id],
              )
            }
          />
        );
      })}
      {error ? <ValidationMessage>{error}</ValidationMessage> : null}
    </Fieldset>
  );
};

export const cardLine = (summary: string) => {
  const plain = summary
    .replace(/^(?:velg denne når|choose this when|use this when)\s+/i, '')
    .split(/,\s(?:for eksempel|for example|e\.g\.)\s/i)[0]
    ?.trim()
    .replace(/[.]?$/, '.');
  return plain ? plain.charAt(0).toLocaleUpperCase('nb') + plain.slice(1) : summary;
};

const RecipeCards = ({
  recipes,
  chosen,
  recommended,
  onPick,
}: {
  recipes: Recipe[];
  chosen: string;
  recommended: string | undefined;
  onPick: (ref: string) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  return (
    <ul className="v3-new-cards">
      {recipes.map((recipe) => {
        const title = recipe.title[locale] || recipe.title.nb;
        const picked = recipe.ref === chosen;
        return (
          <li key={recipe.ref}>
            <Card
              data-color={picked ? 'accent' : 'neutral'}
              variant={picked ? 'tinted' : 'default'}
              className="v3-new-card"
              data-size="sm"
              data-picked={picked || undefined}
            >
              <span className="v3-new-card-top">
                <span className="v3-tile" aria-hidden="true">
                  <Icon icon={BooksIcon} />
                </span>
                <Heading level={3} data-size="2xs">
                  {title}
                </Heading>
                <Button
                  type="button"
                  variant={picked ? 'tertiary' : 'secondary'}
                  data-color={picked ? 'success' : 'accent'}
                  data-size="sm"
                  className="v3-new-pick"
                  aria-pressed={picked}
                  aria-label={t(picked ? 'v3New.pickedNamed' : 'v3New.pickNamed', { name: title })}
                  onClick={() => onPick(recipe.ref)}
                >
                  {picked ? <Icon icon={CheckmarkIcon} /> : null}
                  {picked ? t('v3New.picked') : t('v3New.pick')}
                </Button>
              </span>
              <Paragraph data-size="sm">
                {cardLine(recipe.summary[locale] || recipe.summary.nb)}
              </Paragraph>
              <Paragraph data-size="xs" className="meta v3-new-card-foot">
                {recipe.origin === 'own' ? t('v3New.fromUs') : t('v3New.fromDigdir')}
                {runsAgent(recipe) ? ` · ${t('v3New.wayAgent')}` : ''}
                {recipe.ref === recommended ? (
                  <Tag data-color="info" data-size="sm">
                    {t('v3New.recommended')}
                  </Tag>
                ) : null}
              </Paragraph>
            </Card>
          </li>
        );
      })}
    </ul>
  );
};

export const NewServiceV3 = ({
  api,
  tenant,
  start,
}: {
  api: ApiClient;
  tenant: string;
  start?: string | undefined;
}) => {
  const t = useT();
  const [state, retry] = useNewServiceData(api, tenant);
  const modelLine = useModelLine();
  const [name, setName] = useState('');
  const [purpose, setPurposeText] = useState(() => newServiceStart.read().purpose);
  const [chosenSets, setSets] = useState(() => newServiceStart.read().sets);
  const [model, setModel] = useState<string>();
  const [ownInstructions, setOwnInstructions] = useState<string>();
  const [editing, setEditing] = useState<'model' | 'instructions'>();
  const [picked, setPicked] = useState(start);
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<unknown>();

  if (state.status === 'loading') return <Loading label={t('v3New.loading')} shape="form" />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;

  const { recipes, sets: datasets, template, models } = state.data;
  const recommended = recommendedRecipe(recipes);
  const recipe = recipes.find((r) => r.ref === picked) ?? recommended;
  const sets = chosenSets ?? suggestedSets(purpose, datasets);
  const setPurpose = (next: string) => {
    setPurposeText(next);
    newServiceStart.set({ purpose: next });
  };
  const setChosenSets = (next: string[]) => {
    setSets(next);
    newServiceStart.set({ sets: next });
  };
  const draft = draftFor(purpose, t);
  const instructions = ownInstructions ?? (purpose.trim() ? draft.instructions : '');
  const chosenModel = models.find((m) => m.id === model) ?? models[0];
  const toggle = (line: 'model' | 'instructions') => () =>
    setEditing((now) => (now === line ? undefined : line));
  const needsSets = !!recipe && searchesDocuments(recipe) && datasets.length > 0;
  const problems = {
    name: !name.trim() ? t('v3New.nameRequired') : undefined,
    purpose: !purpose.trim() ? t('v3New.purposeRequired') : undefined,
    sets: needsSets && sets.length === 0 ? t('v3New.setsRequired') : undefined,
  };
  const shown = (problem: string | undefined) => (tried ? problem : undefined);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!recipe || problems.name || problems.purpose || problems.sets) return;
    setSaving(true);
    setFailed(undefined);
    try {
      const definition = proposalDraft({
        tenant,
        template,
        recipe,
        proposal: {
          name,
          purpose,
          model: chosenModel?.id,
          recipe: recipe.ref,
          sets,
          instructions,
          requireSources: citesSources(recipe.steps),
          questions: draft.questions,
        },
        language: t.locale === 'en' ? 'en' : 'nb',
      });
      const id = newDraftId();
      await api.quality.saveDraft(
        tenant,
        id,
        { definition: definition as unknown as Record<string, unknown>, files: {}, revision: 0 },
        t('services.draftSavedReason'),
      );
      builderHandoff.set(handoffScope(tenant, id), { talk: [], questions: draft.questions });
      window.location.replace(`#${servicePath(id, 'setup')}`);
    } catch (error) {
      setFailed(error);
      setSaving(false);
    }
  };

  return (
    <form className="v3-new stack" onSubmit={(e) => void submit(e)} noValidate>
      <div className="stack-sm">
        <Heading level={1} data-size="md">
          {t('v3New.title')}
        </Heading>
      </div>
      <div className="v3-new-body">
        <div className="v3-new-fields stack">
          <Textfield
            label={t('v3New.name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={shown(problems.name)}
          />
          <Field>
            <Label htmlFor="v3-new-purpose">{t('v3New.purpose')}</Label>
            <Field.Description>{t('v3New.describe')}</Field.Description>
            <Textarea
              id="v3-new-purpose"
              rows={2}
              value={purpose}
              onChange={(e) => setPurpose(e.target.value)}
              placeholder={t('v3New.describeExample')}
              aria-invalid={!!shown(problems.purpose) || undefined}
            />
            {shown(problems.purpose) ? (
              <ValidationMessage>{problems.purpose}</ValidationMessage>
            ) : null}
          </Field>
          {datasets.length ? (
            <SetBoxes
              sets={datasets}
              chosen={sets}
              onChange={setChosenSets}
              error={shown(problems.sets)}
              required={needsSets}
            />
          ) : (
            <Paragraph data-size="sm">{t('v3New.noSets')}</Paragraph>
          )}
        </div>
        <section aria-labelledby="v3-new-way" className="stack-sm">
          <Heading level={2} data-size="xs" id="v3-new-way">
            {t('v3New.fromRecipe')}
          </Heading>
          {recipes.length ? (
            <RecipeCards
              recipes={
                recommended ? [recommended, ...recipes.filter((r) => r !== recommended)] : recipes
              }
              chosen={recipe?.ref ?? ''}
              recommended={recommended?.ref}
              onPick={setPicked}
            />
          ) : (
            <Paragraph data-size="sm">{t('v3New.none')}</Paragraph>
          )}
          <dl className="v3-new-rows">
            <Row
              label={t('v3New.model')}
              editing={editing === 'model'}
              onEdit={models.length > 1 ? toggle('model') : undefined}
              view={modelLine(chosenModel)}
              edit={
                <ModelSelect models={models} value={chosenModel?.id ?? ''} onChange={setModel} />
              }
            />
            <Row
              label={t('v3New.instructions')}
              editing={editing === 'instructions'}
              onEdit={toggle('instructions')}
              view={
                <span className="v3-new-instructions" data-preview>
                  {instructions || t('v3New.instructionsFromPurpose')}
                </span>
              }
              edit={
                <Textarea
                  data-size="sm"
                  rows={4}
                  aria-label={t('v3New.instructions')}
                  value={instructions}
                  onChange={(e) => setOwnInstructions(e.target.value)}
                />
              }
            />
          </dl>
        </section>
      </div>
      {failed ? <ErrorState error={failed} /> : null}
      <div className="v3-new-actions">
        <Button type="submit" disabled={saving || !recipe}>
          {saving ? t('v3New.creating') : t('v3New.createDraft')}
        </Button>
        <CancelButton />
        <p className="v3-new-hint">{t('v3New.draftHint')}</p>
      </div>
    </form>
  );
};
