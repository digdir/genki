import {
  Button,
  Card,
  Field,
  Heading,
  Label,
  Select,
  Switch,
  Textarea,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { SparklesIcon } from '@navikt/aksel-icons';
import { useState, type FormEvent } from 'react';
import type { ApiClient } from '../../api';
import type { Recipe } from '../../api/recipes';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import { servicePath } from '../service/sections';
import { newDraftId } from '../services/draft-id';
import { builderHandoff, handoffScope, TalkLines, type TalkLine } from './builder-handoff';
import {
  fillSelfHref,
  newServiceStart,
  proposeService,
  suggestedSets,
  type ModelChoice,
  type NewProposal,
  type SetChoice,
} from './new-proposal';
import {
  CancelButton,
  ModelSelect,
  proposalDraft,
  Row,
  SetBoxes,
  useModelLine,
  useNewServiceData,
} from './NewServiceV3';
import { Rail } from './Rail';
import { recommendedRecipe, searchesDocuments } from './recommended';
import type { RailPane } from './context';
import { citesSources } from './step-flow';
import './ask.css';
import './new-service.css';
import './v3.css';

type Line = 'name' | 'purpose' | 'recipe' | 'sets' | 'model' | 'instructions';

const ProposalCard = ({
  proposal,
  recipes,
  sets,
  models,
  problems,
  onChange,
}: {
  proposal: NewProposal;
  recipes: Recipe[];
  sets: SetChoice[];
  models: ModelChoice[];
  problems: { name?: string | undefined; purpose?: string | undefined; sets?: string | undefined };
  onChange: (next: NewProposal) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const modelLine = useModelLine();
  const [editing, setEditing] = useState<Line>();
  const toggle = (line: Line) => () => setEditing((now) => (now === line ? undefined : line));
  const set = (patch: Partial<NewProposal>) => onChange({ ...proposal, ...patch });
  const recipe = recipes.find((r) => r.ref === proposal.recipe);
  const recommended = recommendedRecipe(recipes)?.ref;
  const titleOf = (r: Recipe) => r.title[locale] || r.title.nb;
  const model = models.find((m) => m.id === proposal.model) ?? models[0];
  const setNames = proposal.sets.map((id) => sets.find((s) => s.id === id)?.name ?? id);
  return (
    <Card className="v3-new-proposal" data-size="sm" aria-labelledby="v3-new-proposal-h">
      <p className="v3-new-proposal-head" id="v3-new-proposal-h">
        <Icon icon={SparklesIcon} size={16} />
        {t('v3New.proposalTitle')}
      </p>
      <dl className="v3-new-rows">
        <Row
          label={t('v3New.name')}
          editing={editing === 'name'}
          onEdit={toggle('name')}
          view={<span className="v3-new-name">{proposal.name}</span>}
          edit={
            <Textfield
              data-size="sm"
              aria-label={t('v3New.name')}
              value={proposal.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          }
          error={problems.name}
        />
        <Row
          label={t('v3New.purpose')}
          editing={editing === 'purpose'}
          onEdit={toggle('purpose')}
          view={proposal.purpose}
          edit={
            <Textarea
              data-size="sm"
              rows={2}
              aria-label={t('v3New.purpose')}
              value={proposal.purpose}
              onChange={(e) => set({ purpose: e.target.value })}
            />
          }
          error={problems.purpose}
        />
        <Row
          label={t('v3New.way')}
          editing={editing === 'recipe'}
          onEdit={recipes.length > 1 ? toggle('recipe') : undefined}
          view={
            recipe ? (
              <>
                <span className="v3-new-recipe">
                  {t('v3New.wayRecipe', { name: titleOf(recipe) })}
                </span>
                <span className="v3-new-why">
                  {recipe.ref !== recommended
                    ? t('v3New.whyOwn')
                    : searchesDocuments(recipe)
                      ? t('v3New.whyDocuments')
                      : t('v3New.whyDefault')}
                </span>
              </>
            ) : null
          }
          edit={
            <Select
              data-size="sm"
              aria-label={t('v3New.way')}
              value={proposal.recipe}
              onChange={(e) => {
                const next = recipes.find((r) => r.ref === e.target.value);
                if (next) set({ recipe: next.ref, requireSources: citesSources(next.steps) });
              }}
            >
              {recipes.map((r) => (
                <option key={r.ref} value={r.ref}>
                  {titleOf(r)}
                </option>
              ))}
            </Select>
          }
        />
        <Row
          label={t('v3New.sets')}
          editing={editing === 'sets'}
          onEdit={sets.length ? toggle('sets') : undefined}
          view={setNames.length ? setNames.join(', ') : t('v3New.noSetsChosen')}
          edit={
            <SetBoxes sets={sets} chosen={proposal.sets} onChange={(next) => set({ sets: next })} />
          }
          error={problems.sets}
        />
        <Row
          label={t('v3New.model')}
          editing={editing === 'model'}
          onEdit={models.length > 1 ? toggle('model') : undefined}
          view={modelLine(model)}
          edit={
            <ModelSelect
              models={models}
              value={model?.id ?? ''}
              onChange={(id) => set({ model: id })}
            />
          }
        />
        <Row
          label={t('v3New.instructions')}
          editing={editing === 'instructions'}
          onEdit={toggle('instructions')}
          view={<span className="v3-new-instructions">{proposal.instructions}</span>}
          edit={
            <Textarea
              data-size="sm"
              rows={4}
              aria-label={t('v3New.instructions')}
              value={proposal.instructions}
              onChange={(e) => set({ instructions: e.target.value })}
            />
          }
        />
        <Row
          label={t('v3New.sources')}
          editing={false}
          onEdit={undefined}
          view={
            <span className="v3-new-switch">
              <Switch
                data-size="sm"
                aria-label={t('v3New.sources')}
                checked={proposal.requireSources}
                onChange={() => set({ requireSources: !proposal.requireSources })}
              />
              {t(proposal.requireSources ? 'v3New.sourcesOn' : 'v3New.sourcesOff')}
            </span>
          }
        />
      </dl>
    </Card>
  );
};

export const NewServiceAssistant = ({ api, tenant }: { api: ApiClient; tenant: string }) => {
  const t = useT();
  const [state, retry] = useNewServiceData(api, tenant);
  const [text, setTextValue] = useState(() => newServiceStart.read().purpose);
  const [picked, setPicked] = useState(() => newServiceStart.read().sets);
  const [proposal, setProposal] = useState<NewProposal>();
  const [talk, setTalk] = useState<TalkLine[]>([]);
  const [railOpen, setRailOpen] = useState(true);
  const [pane, setPane] = useState<RailPane>('ask');
  const [tried, setTried] = useState(false);
  const [described, setDescribed] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<unknown>();

  if (state.status === 'loading') return <Loading label={t('v3New.loading')} shape="form" />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  const { recipes, sets, template, models } = state.data;

  const chosen = picked ?? suggestedSets(text, sets);
  const setText = (next: string) => {
    setTextValue(next);
    newServiceStart.set({ purpose: next });
  };
  const setChosen = (next: string[]) => {
    setPicked(next);
    newServiceStart.set({ sets: next });
  };
  const first = recommendedRecipe(recipes);
  const needsSets = !!first && searchesDocuments(first);

  const propose = (event: FormEvent) => {
    event.preventDefault();
    const next = proposeService({ text, recipes, sets, chosen, t });
    setDescribed(!!next);
    if (!next) return;
    setProposal(next);
    setTalk([
      { from: 'you', text: text.trim() },
      { from: 'assistant', text: t('v3New.proposalReply', { name: next.name }) },
    ]);
    setRailOpen(true);
    setPane('ask');
  };

  if (!proposal)
    return (
      <form className="v3-new v3-new-start stack" onSubmit={propose} noValidate>
        <Heading level={1} data-size="md">
          {t('v3New.title')}
        </Heading>
        <Field>
          <Label htmlFor="v3-new-describe">{t('v3New.purpose')}</Label>
          <Field.Description>{t('v3New.describe')}</Field.Description>
          <Textarea
            id="v3-new-describe"
            rows={4}
            value={text}
            placeholder={t('v3New.describeExample')}
            onChange={(e) => setText(e.target.value)}
            aria-invalid={!described || undefined}
          />
          {described ? null : <ValidationMessage>{t('v3New.describeRequired')}</ValidationMessage>}
        </Field>
        {sets.length ? (
          <SetBoxes sets={sets} chosen={chosen} onChange={setChosen} required={needsSets} />
        ) : null}
        <div className="v3-new-actions">
          <Button type="submit" disabled={!recipes.length}>
            <Icon icon={SparklesIcon} />
            {t('v3New.propose')}
          </Button>
          <Button asChild variant="tertiary">
            <a href={fillSelfHref}>{t('v3New.fillSelf')}</a>
          </Button>
          <CancelButton />
        </div>
      </form>
    );

  const recipe = recipes.find((r) => r.ref === proposal.recipe);
  const problems = {
    name: !proposal.name.trim() ? t('v3New.nameRequired') : undefined,
    purpose: !proposal.purpose.trim() ? t('v3New.purposeRequired') : undefined,
    sets:
      recipe && searchesDocuments(recipe) && sets.length && !proposal.sets.length
        ? t('v3New.setsRequired')
        : undefined,
  };
  const shown = tried ? problems : {};

  const create = async () => {
    setTried(true);
    if (!recipe || problems.name || problems.purpose || problems.sets) return;
    setSaving(true);
    setFailed(undefined);
    try {
      const definition = proposalDraft({
        tenant,
        template,
        recipe,
        proposal,
        language: t.locale === 'en' ? 'en' : 'nb',
      });
      const id = newDraftId();
      await api.quality.saveDraft(
        tenant,
        id,
        { definition: definition as unknown as Record<string, unknown>, files: {}, revision: 0 },
        t('services.draftSavedReason'),
      );
      builderHandoff.set(handoffScope(tenant, id), {
        talk: [...talk, { from: 'assistant', text: t('v3New.createdReply') }],
        questions: proposal.questions,
      });
      window.location.replace(`#${servicePath(id, 'setup')}`);
    } catch (error) {
      setFailed(error);
      setSaving(false);
    }
  };

  return (
    <div className="v3-page v3-new-page">
      <div className="v3-body">
        <div className="v3-main">
          <div className="v3-new-top">
            <Heading level={1} data-size="md">
              {t('v3New.title')}
            </Heading>
            {railOpen ? null : (
              <Button
                variant="tertiary"
                data-size="sm"
                onClick={() => {
                  setPane('ask');
                  setRailOpen(true);
                }}
              >
                {t('v3Frame.paneAsk')}
              </Button>
            )}
          </div>
          <ProposalCard
            proposal={proposal}
            recipes={recipes}
            sets={sets}
            models={models}
            problems={shown}
            onChange={setProposal}
          />
          {failed ? <ErrorState error={failed} /> : null}
          <div className="v3-new-actions">
            <Button
              aria-disabled={saving || undefined}
              onClick={() => (saving ? undefined : void create())}
            >
              {saving ? t('v3New.creating') : t('v3New.createDraft')}
            </Button>
            <Button variant="tertiary" onClick={() => setProposal(undefined)}>
              {t('v3New.startOver')}
            </Button>
            <CancelButton />
            <p className="v3-new-hint">{t('v3New.draftHint')}</p>
          </div>
        </div>
        <Rail
          id="new"
          open={railOpen}
          pane={pane}
          onPane={setPane}
          onClose={() => setRailOpen(false)}
          askPane={
            <div className="v3-ask" data-size="sm">
              <div className="v3-ask-log">
                <TalkLines talk={talk} />
              </div>
            </div>
          }
          drawer={null}
        />
      </div>
    </div>
  );
};
