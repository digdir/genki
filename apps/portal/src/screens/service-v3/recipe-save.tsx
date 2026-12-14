import {
  Alert,
  Button,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Textfield,
} from '@digdir/designsystemet-react';
import { LayersIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { flowOf, slug } from '../../data/service-form';
import { useT } from '../../i18n';
import { toDefinition } from '../stepflows/model';
import { withPromptFiles } from '../services/SetupTab';
import { useServiceV3 } from './context';
import { entryHref } from '../catalogue/entries';
import { useFlow } from './step-composer';
import { agentStepFor, citesSources, freeId, recipeDefinition, shownElsewhere } from './step-flow';

type Raw = Record<string, unknown>;

export interface RecipeSource {
  steps: Raw[];
  settings?: unknown;
}

type Outcome = { name: string; id: string } | { error: string };

const openEvent = 'genki:save-recipe';

export const openRecipeSave = () => window.dispatchEvent(new Event(openEvent));

export const agentRecipeStep = (config: Raw) => {
  const step = agentStepFor(config);
  const own = Object.fromEntries(Object.entries(config).filter(([key]) => shownElsewhere.has(key)));
  return { ...step, params: { ...step.params, agent: { ...step.params.agent, ...own } } };
};

const useRecipeSource = (): RecipeSource | undefined => {
  const { definition, files } = useServiceV3();
  const stepBased = definition.spec.strategy.id === 'step-flow';
  const [state] = useFlow(stepBased ? flowOf(definition.spec) : undefined);
  if (!stepBased)
    return { steps: [agentRecipeStep(withPromptFiles(definition, files).spec.strategy.config)] };
  const loaded = state.status === 'ready' ? state.data : undefined;
  return loaded
    ? {
        steps: toDefinition(loaded.flow, '', {}).spec.steps,
        ...(loaded.flow.settings ? { settings: loaded.flow.settings } : {}),
      }
    : undefined;
};

const RecipeSaveForm = ({ onClose }: { onClose: () => void }) => {
  const t = useT();
  const { api, tenant, routeId, definition, readOnly } = useServiceV3();
  const source = useRecipeSource();
  const [name, setName] = useState('');
  const [fits, setFits] = useState('');
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();
  const nameError = tried && !name.trim() ? t('v3Advanced.recipeNameRequired') : undefined;
  const fitsError = tried && !fits.trim() ? t('v3Advanced.recipeFitsRequired') : undefined;
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    for (const menu of document.querySelectorAll<HTMLElement>('[popover]'))
      if (menu.matches(':popover-open')) menu.hidePopover();
    first.current?.focus({ preventScroll: true });
  }, []);

  const save = async () => {
    setTried(true);
    if (saving || readOnly || !source || !name.trim() || !fits.trim()) return;
    setSaving(true);
    try {
      const [own, recipes] = await Promise.all([
        api.listDefinitions(tenant),
        api.recipes.list(tenant),
      ]);
      const taken = new Set([...own.map((d) => d.id), ...recipes.map((r) => r.id)]);
      const id = freeId(slug(name) || 'technique', taken);
      const recipe = recipeDefinition({
        tenant,
        id,
        name: name.trim(),
        fits: fits.trim(),
        steps: source.steps,
        settings: source.settings,
        values: definition.spec.strategy.config.settings,
      });
      const check = await api.validate(recipe);
      if (!check.valid) {
        setOutcome({ error: check.errors.map((e) => `${e.path}: ${e.message}`).join('; ') });
        return;
      }
      await api.publishDefinition(
        recipe,
        {},
        t('v3Advanced.recipeReason', { service: definition.metadata.name || routeId }),
        undefined,
        false,
        0,
      );
      setOutcome({ name: name.trim(), id });
    } catch (error) {
      setOutcome({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  };

  const done = outcome && 'name' in outcome ? outcome : undefined;
  return (
    <Dialog
      open
      modal
      closeButton={t('v3Advanced.recipeClose')}
      onClose={onClose}
      aria-labelledby="v3-adv-recipe-h"
      className="v3-adv-recipe"
    >
      <Heading level={2} data-size="xs" id="v3-adv-recipe-h" className="v3-adv-recipe-h">
        <span className="v3-tile" aria-hidden="true">
          <Icon icon={LayersIcon} />
        </span>
        {t('v3Advanced.saveRecipe')}
      </Heading>
      {done ? (
        <>
          <Alert data-color="success" data-size="sm">
            {t('v3Advanced.recipeSaved', { name: done.name })}{' '}
            <Link href={entryHref({ kind: 'recipe', id: done.id })}>
              {t('v3Advanced.recipeFind')}
            </Link>
          </Alert>
          <Button variant="secondary" className="align-start" onClick={onClose}>
            {t('v3Advanced.recipeClose')}
          </Button>
        </>
      ) : (
        <>
          <Textfield
            ref={first}
            label={t('v3Advanced.recipeName')}
            value={name}
            readOnly={readOnly}
            {...(nameError ? { error: nameError } : {})}
            onChange={(e) => setName(e.target.value)}
          />
          <Textfield
            label={t('v3Advanced.recipeFits')}
            placeholder={t('v3Advanced.recipeFitsExample')}
            value={fits}
            readOnly={readOnly}
            {...(fitsError ? { error: fitsError } : {})}
            onChange={(e) => setFits(e.target.value)}
          />
          <Paragraph data-size="sm" className="v3-adv-meta">
            {!source
              ? t('v3Advanced.recipeNoSteps')
              : [
                  t('v3Advanced.recipeTakes'),
                  citesSources(source.steps) ? t('v3Advanced.recipeTakesSources') : '',
                  t('v3Advanced.recipeLeaves'),
                ]
                  .filter(Boolean)
                  .join(' ')}
          </Paragraph>
          {outcome && 'error' in outcome ? (
            <Alert data-color="danger" data-size="sm">
              {t('v3Advanced.recipeFailed', { error: outcome.error })}
            </Alert>
          ) : null}
          <div className="v3-adv-actions">
            <Button
              aria-disabled={saving || readOnly || !source || undefined}
              onClick={() => void save()}
            >
              {saving ? t('v3Advanced.recipeSaving') : t('v3Advanced.recipeSave')}
            </Button>
            <Button variant="tertiary" onClick={onClose}>
              {t('v3Advanced.recipeCancel')}
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
};

export const RecipeSaveDialog = () => {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(openEvent, show);
    return () => window.removeEventListener(openEvent, show);
  }, []);
  return open ? <RecipeSaveForm onClose={() => setOpen(false)} /> : null;
};
