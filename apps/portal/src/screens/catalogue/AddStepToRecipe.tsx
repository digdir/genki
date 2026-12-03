import { Alert, Button, Paragraph, Radio, Textfield } from '@digdir/designsystemet-react';
import { useId, useState } from 'react';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import { needsRight, useRights } from '../../Shell';
import { refusalOf } from '../../states';
import { stepFlowHref } from '../buildingblocks/block-types';
import { entryHref, type Entry } from './entries';
import { recipeDefinition, recipeIdFor } from './test-edition';

type Steps = Record<string, unknown>[];

const stepIds = (steps: Steps): string[] =>
  steps.flatMap((s) => [
    ...(typeof s.id === 'string' ? [s.id] : []),
    ...['steps', 'else'].flatMap((k) => (Array.isArray(s[k]) ? stepIds(s[k] as Steps) : [])),
    ...(Array.isArray(s.cases)
      ? (s.cases as { steps?: Steps }[]).flatMap((c) => stepIds(c.steps ?? []))
      : []),
  ]);

export const withStep = (steps: Steps, ref: string): Steps => {
  const base = ref.slice(0, ref.lastIndexOf('@')) || ref;
  const id = recipeIdFor(base, stepIds(steps));
  return [...steps, { id, block: ref }];
};

export const AddStepToRecipe = ({
  api,
  tenant,
  step,
  entries,
  onChanged,
}: {
  api: ApiClient;
  tenant: string;
  step: Entry;
  entries: Entry[];
  onChanged: () => void;
}) => {
  const t = useT();
  const legend = useId();
  const canWrite = useRights().has('manage-services');
  const own = entries.filter((e) => e.kind === 'recipe' && e.origin === 'own');
  const [chosen, setChosen] = useState<string>(own[0]?.id ?? '');
  const [name, setName] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [done, setDone] = useState<{ id: string; name: string }>();

  const save = async () => {
    setTried(true);
    if (busy || !canWrite || (chosen === '' && !name.trim())) return;
    setBusy(true);
    setFailure('');
    try {
      if (chosen === '') {
        const existing = await api.listDefinitions(tenant);
        const id = recipeIdFor(name.trim(), [
          ...entries.filter((e) => e.kind === 'recipe').map((e) => e.id),
          ...existing.filter((d) => d.kind === 'StepFlow').map((d) => d.id),
        ]);
        await api.publishDefinition(
          recipeDefinition({
            tenant,
            id,
            name: name.trim(),
            fits: '',
            source: { steps: withStep([], step.id) },
          }),
          {},
          t('catalogue.addStepReason', { step: step.name, recipe: name.trim() }),
          undefined,
          false,
          0,
        );
        setDone({ id, name: name.trim() });
      } else {
        const recipe = own.find((r) => r.id === chosen);
        const found = await api.getDefinition(tenant, 'StepFlow', chosen);
        const definition = found.latest.definition as { spec?: { steps?: Steps } };
        await api.publishDefinition(
          {
            ...definition,
            spec: { ...definition.spec, steps: withStep(definition.spec?.steps ?? [], step.id) },
          },
          {},
          t('catalogue.addStepReason', { step: step.name, recipe: recipe?.name ?? chosen }),
          undefined,
          false,
          found.latest.version,
        );
        setDone({ id: chosen, name: recipe?.name ?? chosen });
      }
      onChanged();
    } catch (error) {
      setFailure(refusalOf(error, t) ?? t('catalogue.addFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <div className="stack-sm">
        <Alert data-color="success" data-size="sm">
          {t('catalogue.stepAdded', { step: step.name, recipe: done.name })}
        </Alert>
        <div className="actions">
          <Button asChild>
            <a href={stepFlowHref(done.id)}>{t('catalogue.setOptions')}</a>
          </Button>
          <Button asChild variant="tertiary">
            <a href={entryHref({ kind: 'recipe', id: done.id })}>{t('catalogue.seeRecipe')}</a>
          </Button>
        </div>
      </div>
    );

  return (
    <div className="stack-sm">
      <fieldset className="cat-pick" aria-labelledby={legend}>
        <legend id={legend} className="ds-label">
          {t('catalogue.whichRecipe')}
        </legend>
        {own.map((r) => (
          <Radio
            key={r.id}
            name="cat-recipe"
            label={r.name}
            description={t('catalogue.recipeSteps', { count: r.steps?.length ?? 0 })}
            checked={chosen === r.id}
            onChange={() => setChosen(r.id)}
          />
        ))}
        <Radio
          name="cat-recipe"
          label={t('catalogue.newRecipe')}
          checked={chosen === ''}
          onChange={() => setChosen('')}
        />
      </fieldset>
      {chosen === '' ? (
        <Textfield
          label={t('catalogue.recipeName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          {...(tried && !name.trim() ? { error: t('catalogue.recipeNameMissing') } : {})}
        />
      ) : null}
      <Paragraph data-size="sm" className="cat-meta">
        {chosen === '' ? t('catalogue.newRecipeLead') : t('catalogue.addStepLead')}
      </Paragraph>
      {canWrite ? null : <p className="cat-meta">{needsRight('manage-services', t)}</p>}
      {failure ? (
        <Alert data-color="danger" data-size="sm">
          {failure}
        </Alert>
      ) : null}
      <Button
        aria-disabled={busy || !canWrite || undefined}
        aria-busy={busy || undefined}
        onClick={() => void save()}
      >
        {t('catalogue.addStep')}
      </Button>
    </div>
  );
};
