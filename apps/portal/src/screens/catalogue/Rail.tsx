import { Alert, Button, Heading, Paragraph, Radio } from '@digdir/designsystemet-react';
import { useId, useState } from 'react';
import { ApiError } from '../../api';
import { SidePanel } from '../../components/SidePanel';
import { useAsync } from '../../hooks';
import { useT, type T } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { needsRight, useRights } from '../../Shell';
import { Loading } from '../../states';
import type { ServiceSpec, SpecPatch } from '../../data/service-definition';
import { servicePath } from '../service/sections';
import { entryHref, type Entry } from './entries';
import { AddStepToRecipe } from './AddStepToRecipe';
import { NewServiceFromRecipe } from './NewServiceFromRecipe';
import { SaveRecipeForm, type SavedRecipe } from './SaveRecipe';
import {
  alreadyHas,
  applyProposal,
  pickableServices,
  testEditionSpec,
  undoProposal,
  writeToTestEdition,
  type Proposal,
} from './test-edition';

export type RailState =
  | {
      kind: 'use';
      entry: Entry;
      mode?: 'new' | 'existing' | undefined;
      service?: string | undefined;
    }
  | { kind: 'saved'; name: string; id: string; askedAll: boolean }
  | { kind: 'addStep'; entry: Entry }
  | { kind: 'copy'; entry: Entry };

const proposalFor = async (
  api: ScreenProps['api'],
  tenant: string,
  entry: Entry,
  signal: AbortSignal,
): Promise<Proposal | undefined> => {
  if (entry.recipe) return { kind: 'recipe', recipe: entry.recipe };
  if (entry.kind === 'model') return { kind: 'model', to: entry.id };
  if (entry.kind === 'dataset') return { kind: 'dataset', dataset: entry.id };
  if (entry.kind === 'skill') return { kind: 'skill', ref: `${entry.id}@${entry.version ?? '1'}` };
  if (entry.kind === 'tool') {
    const { connections } = await api.integrations(tenant, signal);
    const connection = connections.find((c) => c.id === entry.id);
    if (!connection || connection.tools.length === 0) return undefined;
    return {
      kind: 'tools',
      refs: connection.tools.map((x) => `${x.name}@${connection.version}`),
      labels: connection.tools.map((x) => x.description || x.name),
    };
  }
  return undefined;
};

const diffLines = (t: T, entry: Entry, proposal: Proposal): string[] => {
  if (proposal.kind === 'tools')
    return proposal.labels.map((l, i) => `+ ${l} (${proposal.refs[i] ?? ''})`);
  if (proposal.kind === 'recipe') return [t('catalogue.diffRecipe', { name: entry.name })];
  if (proposal.kind === 'model') return [t('catalogue.diffModel', { name: entry.name })];
  return [`+ ${entry.name}`];
};

const UseInService = ({
  api,
  tenant,
  entry,
  preset,
}: Pick<ScreenProps, 'api' | 'tenant'> & { entry: Entry; preset?: string | undefined }) => {
  const t = useT();
  const legend = useId();
  const canWrite = useRights().has('manage-services');
  const [chosen, setChosen] = useState<string | undefined>(preset);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{
    id: string;
    name: string;
    undo: (now: ServiceSpec) => SpecPatch;
  }>();
  const [undone, setUndone] = useState(false);
  const [failure, setFailure] = useState('');
  const [services] = useAsync((signal) => pickableServices(api, tenant, signal), [api, tenant]);
  const [proposal] = useAsync(
    (signal) => proposalFor(api, tenant, entry, signal),
    [api, tenant, entry.kind, entry.id],
  );
  const [spec] = useAsync(
    (signal) =>
      chosen ? testEditionSpec(api, tenant, chosen, signal) : Promise.resolve(undefined),
    [api, tenant, chosen],
  );
  if (services.status === 'loading' || proposal.status === 'loading')
    return <Loading label={t('catalogue.loading')} shape="list" />;
  const list = services.status === 'ready' ? services.data : [];
  const wanted = proposal.status === 'ready' ? proposal.data : undefined;
  const service = list.find((s) => s.id === chosen);
  const current = spec.status === 'ready' ? spec.data : undefined;
  const has = (id: string) => entry.usedBy.some((u) => u.id === id);

  const undo = async () => {
    if (!done || busy) return;
    setBusy(true);
    setFailure('');
    try {
      await writeToTestEdition(
        api,
        tenant,
        done.id,
        done.undo,
        t('catalogue.undoReason', { name: entry.name }),
      );
      setUndone(true);
    } catch {
      setFailure(t('catalogue.addFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (done)
    return (
      <div className="stack-sm">
        <Alert data-color={undone ? 'info' : 'success'} data-size="sm">
          {undone
            ? t('catalogue.undone', { service: done.name })
            : t('catalogue.added', { name: entry.name, service: done.name })}
        </Alert>
        {failure ? (
          <Alert data-color="danger" data-size="sm">
            {failure}
          </Alert>
        ) : null}
        <div className="actions">
          <Button asChild>
            <a href={`#${servicePath(done.id, 'setup')}`}>{t('catalogue.goToService')}</a>
          </Button>
          {undone ? null : (
            <Button
              variant="tertiary"
              aria-disabled={busy || undefined}
              aria-busy={busy || undefined}
              onClick={() => void undo()}
            >
              {t('catalogue.undo')}
            </Button>
          )}
        </div>
      </div>
    );

  if (!wanted)
    return (
      <Paragraph data-size="sm">
        {entry.kind !== 'tool'
          ? t('catalogue.cannotAdd')
          : entry.origin === 'own'
            ? t('catalogue.toolNotConnected')
            : t('catalogue.toolNoRefs')}
      </Paragraph>
    );

  const apply = async () => {
    if (!service || busy || !canWrite) return;
    setBusy(true);
    setFailure('');
    try {
      let reverse: (now: ServiceSpec) => SpecPatch = () => ({});
      await writeToTestEdition(
        api,
        tenant,
        service.id,
        (s) => {
          reverse = undoProposal(s, wanted);
          return applyProposal(s, wanted);
        },
        t('catalogue.addReason', { name: entry.name }),
      );
      setDone({ id: service.id, name: service.name, undo: reverse });
    } catch (error) {
      setFailure(
        error instanceof ApiError && error.status === 409
          ? t('catalogue.addConflict')
          : t('catalogue.addFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-sm">
      <Paragraph data-size="sm">
        {preset && service
          ? t('catalogue.useLeadFor', { service: service.name })
          : t('catalogue.useLead')}
      </Paragraph>
      {preset && service ? null : list.length === 0 ? (
        <Paragraph data-size="sm">{t('catalogue.noServices')}</Paragraph>
      ) : (
        <fieldset className="cat-pick" aria-labelledby={legend}>
          <legend id={legend} className="visually-hidden">
            {t('catalogue.pickService')}
          </legend>
          {list.map((s) => (
            <Radio
              key={s.id}
              name="cat-service"
              label={s.name}
              description={
                has(s.id)
                  ? t('catalogue.hasIt')
                  : s.published
                    ? t('catalogue.servicePublished')
                    : t('catalogue.serviceNotPublished')
              }
              checked={chosen === s.id}
              onChange={() => setChosen(s.id)}
            />
          ))}
        </fieldset>
      )}
      {service && spec.status === 'loading' ? (
        <Loading label={t('catalogue.loading')} shape="list" />
      ) : null}
      {service && current && alreadyHas(current, wanted) ? (
        <Paragraph data-size="sm">
          {t('catalogue.alreadyThere', { service: service.name })}
        </Paragraph>
      ) : null}
      {service && current && !alreadyHas(current, wanted) ? (
        <section className="cat-proposal" aria-label={t('catalogue.proposal')}>
          <Heading level={3} data-size="2xs">
            {t('catalogue.proposalFor', { service: service.name })}
          </Heading>
          <ul className="cat-diff">
            {diffLines(t, entry, wanted).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <Paragraph data-size="sm" className="cat-meta">
            {t('catalogue.onlyTestEdition')}
          </Paragraph>
          {canWrite ? null : <p className="cat-meta">{needsRight('manage-services', t)}</p>}
          {failure ? (
            <Alert data-color="danger" data-size="sm">
              {failure}
            </Alert>
          ) : null}
          <div className="actions">
            <Button
              data-size="sm"
              aria-disabled={busy || !canWrite || undefined}
              aria-busy={busy || undefined}
              onClick={() => void apply()}
            >
              {t('catalogue.putInTestEdition')}
            </Button>
            {preset ? null : (
              <Button variant="tertiary" data-size="sm" onClick={() => setChosen(undefined)}>
                {t('catalogue.discard')}
              </Button>
            )}
          </div>
        </section>
      ) : null}
      {service && spec.status === 'error' ? (
        <Alert data-color="danger" data-size="sm">
          {t('catalogue.serviceFailed')}
        </Alert>
      ) : null}
    </div>
  );
};

const RecipeChoices = ({
  api,
  tenant,
  entry,
  start,
  preset,
}: Pick<ScreenProps, 'api' | 'tenant'> & {
  entry: Entry;
  start: 'new' | 'existing' | undefined;
  preset: string | undefined;
}) => {
  const t = useT();
  const canWrite = useRights().has('manage-services');
  const [mode, setMode] = useState<'new' | 'existing' | undefined>(start);
  if (!entry.recipe) return null;
  if (mode === 'new')
    return (
      <NewServiceFromRecipe
        api={api}
        tenant={tenant}
        recipe={entry.recipe}
        name={entry.name}
        onCancel={() => setMode(undefined)}
      />
    );
  if (mode === 'existing')
    return <UseInService api={api} tenant={tenant} entry={entry} preset={preset} />;
  return (
    <div className="stack-sm">
      <Paragraph data-size="sm">{entry.line}</Paragraph>
      {canWrite ? (
        <Button onClick={() => setMode('new')}>{t('catalogue.newFromRecipe')}</Button>
      ) : (
        <p className="cat-meta">{needsRight('manage-services', t)}</p>
      )}
      <Button variant="secondary" onClick={() => setMode('existing')}>
        {t('catalogue.useInExisting')}
      </Button>
      <Paragraph data-size="sm" className="cat-meta">
        {t('catalogue.recipeReplacesWay')}
      </Paragraph>
    </div>
  );
};

export const Rail = ({
  api,
  tenant,
  state,
  onClose,
  onUse,
  onSaved,
  onChanged,
  entries,
}: Pick<ScreenProps, 'api' | 'tenant'> & {
  state: RailState;
  onClose: () => void;
  onUse: (e: Entry, mode?: 'new' | 'existing') => void;
  onSaved: (saved: SavedRecipe) => void;
  onChanged: () => void;
  entries: Entry[];
}) => {
  const t = useT();
  if (state.kind === 'addStep')
    return (
      <SidePanel
        title={t('catalogue.useInRecipeTitle', { name: state.entry.name })}
        onClose={onClose}
        width={380}
      >
        <AddStepToRecipe
          api={api}
          tenant={tenant}
          step={state.entry}
          entries={entries}
          onChanged={onChanged}
        />
      </SidePanel>
    );
  if (state.kind === 'copy' && state.entry.recipe)
    return (
      <SidePanel title={t('catalogue.makeCopy')} onClose={onClose} width={380}>
        <SaveRecipeForm
          api={api}
          tenant={tenant}
          source={{ steps: state.entry.recipe.steps, settings: state.entry.recipe.settings }}
          defaultName={t('catalogue.copyName', { name: state.entry.name })}
          takenIds={entries.filter((e) => e.kind === 'recipe').map((e) => e.id)}
          onSaved={onSaved}
          onCancel={onClose}
        />
      </SidePanel>
    );
  if (state.kind === 'saved') {
    const saved = entries.find((e) => e.kind === 'recipe' && e.id === state.id);
    return (
      <SidePanel title={t('catalogue.recipe')} onClose={onClose} width={380}>
        <div className="stack-sm">
          <Alert data-color="success" data-size="sm">
            {t('catalogue.recipeSaved', { name: state.name })}
          </Alert>
          {state.askedAll ? (
            <Alert data-color="info" data-size="sm">
              {t('catalogue.shareAllHonest')} <a href="#/contact">{t('catalogue.contactDigdir')}</a>
            </Alert>
          ) : null}
          <Heading level={3} data-size="2xs">
            {t('catalogue.next')}
          </Heading>
          <a href={entryHref({ kind: 'recipe', id: state.id })}>{t('catalogue.seeRecipe')}</a>
          {saved ? (
            <>
              <Button variant="tertiary" data-size="sm" onClick={() => onUse(saved, 'new')}>
                {t('catalogue.newFromRecipe')} ›
              </Button>
              <Button variant="tertiary" data-size="sm" onClick={() => onUse(saved, 'existing')}>
                {t('catalogue.useInService')} ›
              </Button>
            </>
          ) : null}
        </div>
      </SidePanel>
    );
  }
  if (state.kind !== 'use') return null;
  const { entry } = state;
  return (
    <SidePanel
      key={`${entry.kind}:${entry.id}`}
      title={
        entry.recipe
          ? t('catalogue.useRecipeTitle', { name: entry.name })
          : t('catalogue.useInServiceTitle', { name: entry.name })
      }
      onClose={onClose}
      width={380}
    >
      {entry.recipe ? (
        <RecipeChoices
          api={api}
          tenant={tenant}
          entry={entry}
          start={state.mode}
          preset={state.service}
        />
      ) : (
        <UseInService api={api} tenant={tenant} entry={entry} preset={state.service} />
      )}
    </SidePanel>
  );
};
