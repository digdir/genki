import { Button, Heading, Link, Textarea } from '@digdir/designsystemet-react';
import { PlusIcon } from '@navikt/aksel-icons';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../api';
import { Icon } from '../../components/Icon';
import type { ServiceDefinition } from '../../data/service-definition';
import { withFlow } from '../../data/service-form';
import type { StepBlockSchema } from '../../data/step-blocks';
import type { BlockStep, Flow, Step } from '../../data/stepflows';
import { useAsync } from '../../hooks';
import { phaseModelIds, strategyEntry, strategyFor } from '../../data/strategies';
import { useT, type T } from '../../i18n';
import { fromDefinition, nextStepId, toDefinition } from '../stepflows/model';
import { writeServiceDraft } from '../stepflows/UseInService';
import { useServiceV3 } from './context';
import { useModelName } from './run-answer';
import { AgentParams, SettingsForm, hasSettings, useSettingsSchema } from './step-agent';
import {
  flowRefParts,
  insertAt,
  instructionKeys,
  moveStep,
  nestedSummary,
  freeId,
  sourceText,
  valueSummary,
} from './step-flow';
import { InOut, StepRow, type StepMove } from './step-row';
import { PhaseSettings } from './phase-settings';
import type { UiSchema } from '@genai/schema-forms';
import { setupAnchor, v3Href } from './tabs';

type Raw = Record<string, unknown>;

const flowHref = (flow: string, service: string) =>
  `#/developer/step-flows/${encodeURIComponent(flow)}?service=${encodeURIComponent(service)}`;

export const oneAtATime = () => {
  let last: Promise<void> = Promise.resolve();
  return (run: () => Promise<void>) => (last = last.then(run, run));
};

const outputText = (t: T, kind: string | undefined, sources: boolean | undefined) =>
  kind === 'fields'
    ? t('v3Advanced.outFields')
    : kind === 'document'
      ? t('v3Advanced.outDocument')
      : sources
        ? t('v3Advanced.outAnswerSources')
        : t('v3Advanced.outAnswer');

export const StrategyWay = () => {
  const t = useT();
  const { definition, readOnly, patch, routeId, edition } = useServiceV3();
  const sid = definition.spec.strategy.id;
  const strategy = strategyFor(sid, t);
  const { schema, loading, uncoveredOnSetup } = useSettingsSchema(sid);
  const modelName = useModelName();
  const model = modelName(definition.spec.model.primary);
  const phaseModels = strategyEntry(sid)?.phases?.map((phase) =>
    phase.models?.length
      ? phaseModelIds(phase.models, definition.spec.model).map(modelName).join(', ')
      : undefined,
  );
  const perPhase = Boolean(phaseModels?.some(Boolean));
  const config = definition.spec.strategy.config;
  const setConfig = (next: Raw) =>
    patch((cur) => ({ strategy: { ...cur.spec.strategy, config: next } }));
  const pipeline = strategy?.pipeline ?? [];
  return (
    <>
      <dl className="v3-adv-facts">
        <div>
          <dt>{t('v3Advanced.in')}</dt>
          <dd>{t('v3Advanced.inQuestion')}</dd>
        </div>
        <div>
          <dt>{t('v3Advanced.out')}</dt>
          <dd>{outputText(t, definition.spec.output.kind, definition.spec.output.withSources)}</dd>
        </div>
        {perPhase ? null : (
          <div>
            <dt>{t('v3Advanced.model')}</dt>
            <dd>{t('v3Advanced.modelService', { model })}</dd>
          </div>
        )}
      </dl>
      {schema && pipeline.length ? (
        <PhaseSettings
          title={t('v3Advanced.phases')}
          lead={t('v3Advanced.notSteps')}
          phaseMap={strategyEntry(sid)?.phases}
          schema={schema}
          phases={pipeline}
          {...(perPhase ? { models: phaseModels } : {})}
          value={config}
          disabled={readOnly}
          onChange={setConfig}
        />
      ) : schema && hasSettings(schema) ? (
        <div className="v3-phase-form">
          <SettingsForm
            schema={schema}
            value={config}
            disabled={readOnly}
            idPrefix="v3-adv-strategy"
            onChange={setConfig}
          />
        </div>
      ) : (
        <p className="v3-note">{loading ? t('v3Advanced.loading') : t('v3Advanced.noSettings')}</p>
      )}
      <p className="v3-note">
        {t('v3Advanced.metaFixed')}
        {uncoveredOnSetup ? (
          <>
            {' '}
            <Link href={v3Href(routeId, 'setup', edition, `/${setupAnchor('guards')}`)}>
              {t('v3Advanced.uncoveredOnSetup')}
            </Link>
          </>
        ) : null}
      </p>
    </>
  );
};

export interface LoadedFlow {
  flow: Flow;
  own: boolean;
  latest: number;
}

export const useFlow = (ref: string | undefined) => {
  const t = useT();
  const { api, tenant } = useServiceV3();
  return useAsync(
    async (signal): Promise<LoadedFlow | undefined> => {
      if (!ref) return undefined;
      const { id, version } = flowRefParts(ref);
      try {
        const found = await api.getDefinition(tenant, 'StepFlow', id, signal);
        const shown =
          version === undefined || version === found.latest.version
            ? found.latest
            : await api.getVersion(tenant, 'StepFlow', id, version, signal);
        return {
          flow: fromDefinition(shown.definition, { version: shown.version }, t),
          own: true,
          latest: found.latest.version,
        };
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404 || version === undefined)
          throw error;
        const recipe = await api.recipes.version(tenant, id, version, signal);
        const raw = {
          apiVersion: 'genai/v1',
          kind: 'StepFlow',
          metadata: { id, name: recipe.title[t.locale], version },
          spec: { purpose: recipe.purpose, settings: recipe.settings, steps: recipe.steps },
        };
        return { flow: fromDefinition(raw, { version }, t), own: false, latest: version };
      }
    },
    [api, tenant, ref, t],
  );
};

const useBlocks = () => {
  const { api, tenant } = useServiceV3();
  const [state] = useAsync(
    async (signal) => (await api.listStepBlocks(tenant, signal).catch(() => [])) ?? [],
    [api, tenant],
  );
  return useMemo(
    () =>
      Object.fromEntries(
        (state.status === 'ready' && Array.isArray(state.data) ? state.data : []).map((b) => [
          b.name,
          b,
        ]),
      ) as Record<string, StepBlockSchema>,
    [state],
  );
};

const paramSchemaOf = (block: StepBlockSchema | undefined): UiSchema | undefined => {
  const properties = (block?.params.properties ?? {}) as Record<string, unknown>;
  const shown = Object.fromEntries(
    Object.entries(properties).filter(
      ([key]) => key !== 'model' && !(instructionKeys as readonly string[]).includes(key),
    ),
  );
  return block ? ({ ...block.params, properties: shown } as UiSchema) : undefined;
};

const settingsCount = (block: StepBlockSchema | undefined) =>
  Object.keys(block?.params.properties ?? {}).length;

const wiredInputs = (
  block: StepBlockSchema,
  previous: Step | undefined,
  prevBlock?: StepBlockSchema,
) => {
  const firstOut = Object.keys(prevBlock?.output.properties ?? {})[0];
  return Object.fromEntries(
    (block.input.required ?? []).map((name) => [
      name,
      name === 'query' || name === 'history' || !previous || !firstOut
        ? `input.${name}`
        : `steps.${previous.id}.${firstOut}`,
    ]),
  );
};

const BlockBody = ({
  step,
  block,
  labels,
  editable,
  onChange,
  onRemove,
}: {
  step: BlockStep;
  block: StepBlockSchema | undefined;
  labels: Record<string, string>;
  editable: boolean;
  onChange: (next: BlockStep) => void;
  onRemove: () => void;
}) => {
  const t = useT();
  const { modelCatalog, definition } = useServiceV3();
  const model = useModelName()(definition.spec.model.primary);
  const gets = Object.values(step.in).map((ref) => sourceText(ref, labels, t));
  const gives = Object.keys(block?.output.properties ?? {});
  const props = (block?.params.properties ?? {}) as Record<string, unknown>;
  const instructionKey = instructionKeys.find((k) => k in props);
  const schema = paramSchemaOf(block);
  const setParams = (p: Raw) => onChange({ ...step, p });
  const chosenModel = typeof step.p.model === 'string' ? step.p.model : '';
  return (
    <>
      <InOut
        gets={gets.length ? gets.join(', ') : t('v3Advanced.nothing')}
        gives={gives.length ? gives.join(', ') : t('v3Advanced.nothing')}
      />
      {'model' in props ? (
        <label className="v3-adv-field">
          <span className="v3-adv-label">{t('v3Advanced.model')}</span>
          <select
            className="ds-input"
            data-size="sm"
            value={chosenModel}
            disabled={!editable}
            onChange={(e) =>
              setParams(
                e.target.value
                  ? { ...step.p, model: e.target.value }
                  : Object.fromEntries(Object.entries(step.p).filter(([k]) => k !== 'model')),
              )
            }
          >
            <option value="">{t('v3Advanced.modelService', { model })}</option>
            {(modelCatalog ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {step.block === 'agent' ? (
        <AgentParams stepId={step.id} params={step.p} disabled={!editable} onChange={setParams} />
      ) : schema && hasSettings(schema) ? (
        <div className="v3-adv-fields">
          <SettingsForm
            schema={schema}
            value={step.p}
            disabled={!editable}
            idPrefix={`v3-adv-${step.id}`}
            onChange={setParams}
          />
        </div>
      ) : !instructionKey && !('model' in props) ? (
        <p className="v3-adv-meta">{t('v3Advanced.noSettings')}</p>
      ) : null}
      {instructionKey ? (
        <label className="v3-adv-field">
          <span className="v3-adv-label">{t('v3Advanced.stepInstruction')}</span>
          <Textarea
            className="v3-adv-instruction"
            data-size="sm"
            rows={3}
            readOnly={!editable}
            value={
              typeof step.p[instructionKey] === 'string' ? (step.p[instructionKey] as string) : ''
            }
            onChange={(e) => setParams({ ...step.p, [instructionKey]: e.target.value })}
          />
        </label>
      ) : null}
      {editable ? (
        <Button variant="tertiary" data-size="sm" className="align-start" onClick={onRemove}>
          {t('v3Advanced.removeStep')}
        </Button>
      ) : null}
    </>
  );
};

const Picker = ({
  blocks,
  onPick,
  onCancel,
}: {
  blocks: StepBlockSchema[];
  onPick: (block: StepBlockSchema) => void;
  onCancel: () => void;
}) => {
  const t = useT();
  const offered = blocks.filter((b) => settingsCount(b) > 0);
  return (
    <div className="v3-adv-picker" role="group" aria-label={t('v3Advanced.insertTitle')}>
      <Heading level={3} data-size="2xs">
        {t('v3Advanced.insertTitle')}
      </Heading>
      {offered.length ? (
        <ul>
          {offered.map((b) => (
            <li key={b.name}>
              <button type="button" className="v3-adv-pick" onClick={() => onPick(b)}>
                <strong>{b.title[t.locale]}</strong>
                <span className="v3-adv-meta">{b.summary[t.locale]}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="v3-adv-meta">{t('v3Advanced.insertNone')}</p>
      )}
      <Button variant="tertiary" data-size="sm" className="align-start" onClick={onCancel}>
        {t('v3Advanced.insertCancel')}
      </Button>
    </div>
  );
};

type SaveState =
  | { state: 'idle' }
  | { state: 'saving' }
  | { state: 'saved'; version: number }
  | { state: 'failed'; error: string };

export const FlowWay = ({ loaded }: { loaded: LoadedFlow }) => {
  const t = useT();
  const { api, tenant, id, routeId, readOnly, patch, isOpen, definition } = useServiceV3();
  const blocks = useBlocks();
  const [flow, setFlow] = useState(loaded.flow);
  const [open, setOpen] = useState<string>();
  const [inserting, setInserting] = useState<number>();
  const [dragFrom, setDragFrom] = useState<number>();
  const [announce, setAnnounce] = useState('');
  const [save, setSave] = useState<SaveState>({ state: 'idle' });
  const pending = useRef<Flow | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handles = useRef(new Map<string, HTMLButtonElement>());
  const [focusAfter, setFocusAfter] = useState<string>();
  const editable = !readOnly && loaded.own;
  const serviceName = definition.metadata.name || routeId;
  const ownId = useRef(
    loaded.flow.recipe || loaded.flow.version !== loaded.latest ? undefined : loaded.flow.id,
  );

  useEffect(() => {
    if (!pending.current) setFlow(loaded.flow);
  }, [loaded.flow]);

  useEffect(() => {
    if (!focusAfter) return;
    handles.current.get(focusAfter)?.focus();
    setFocusAfter(undefined);
  }, [focusAfter, flow]);

  const publishNow = useCallback(async () => {
    const next = pending.current;
    if (!next) return;
    setSave({ state: 'saving' });
    try {
      const target =
        ownId.current ??
        freeId(`${id}-flow`, new Set((await api.listDefinitions(tenant)).map((d) => d.id)));
      const latest =
        target === ownId.current
          ? (await api.getDefinition(tenant, 'StepFlow', target)).latest.version
          : 0;
      ownId.current = target;
      const own: Flow = { ...next, id: target, version: latest + 1 };
      delete own.recipe;
      const definition = toDefinition(own, tenant, {});
      const check = await api.validate(definition);
      if (!check.valid) {
        setSave({
          state: 'failed',
          error: check.errors.map((e) => `${e.path}: ${e.message}`).join('; '),
        });
        return;
      }
      const reason = t('v3Advanced.stepReason', { service: serviceName });
      const saved = await api.publishDefinition(definition, {}, reason);
      if (pending.current === next) pending.current = undefined;
      const pin = (cur: ServiceDefinition) => withFlow(cur.spec, `${target}@${saved.version}`);
      if (isOpen()) patch(pin);
      else await writeServiceDraft(api, tenant, id, pin, reason);
      setSave({ state: 'saved', version: saved.version });
    } catch (error) {
      setSave({ state: 'failed', error: error instanceof Error ? error.message : String(error) });
    }
  }, [api, tenant, id, patch, isOpen, serviceName, t]);
  const queue = useRef(oneAtATime());
  const publish = useCallback(() => queue.current(publishNow), [publishNow]);

  const flush = useRef(publish);
  flush.current = publish;
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void flush.current();
    },
    [],
  );

  const update = (next: Flow) => {
    setFlow(next);
    pending.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void publish(), 800);
  };

  const labels = Object.fromEntries(flow.steps.map((s) => [s.id, s.label || s.id]));

  const move = (from: number, to: number) => {
    const moved = flow.steps[from];
    if (!moved || to < 0 || to >= flow.steps.length) return;
    update({ ...flow, steps: moveStep(flow.steps, from, to) });
    setAnnounce(t('v3Advanced.moved', { name: moved.label || moved.id, position: to + 1 }));
    setFocusAfter(moved.id);
  };

  const insert = (index: number, block: StepBlockSchema) => {
    const id = nextStepId(flow);
    const previous = flow.steps[index - 1];
    const prevBlock = previous?.kind === 'block' ? blocks[previous.block] : undefined;
    const added: BlockStep = {
      kind: 'block',
      id,
      label: block.title[t.locale],
      block: block.name,
      in: wiredInputs(block, previous, prevBlock),
      p: {},
      err: 'stop',
    };
    update({ ...flow, steps: insertAt(flow.steps, index, added) });
    setInserting(undefined);
    setOpen(id);
  };

  const moveFor = (index: number, step: Step): StepMove | undefined =>
    editable
      ? {
          handleRef: (el) => {
            if (el) handles.current.set(step.id, el);
            else handles.current.delete(step.id);
          },
          onKey: (e) => {
            if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
            e.preventDefault();
            move(index, index + (e.key === 'ArrowUp' ? -1 : 1));
          },
          onDragStart: (e) => {
            e.dataTransfer.effectAllowed = 'move';
            setDragFrom(index);
          },
          onDragOver: (e) => {
            if (dragFrom !== undefined) e.preventDefault();
          },
          onDrop: (e) => {
            e.preventDefault();
            if (dragFrom !== undefined) move(dragFrom, index);
            setDragFrom(undefined);
          },
          onDragEnd: () => setDragFrom(undefined),
          dragging: dragFrom === index,
        }
      : undefined;

  const gap = (index: number) =>
    editable ? (
      <li className="v3-adv-gap" data-open={inserting === index || undefined}>
        {inserting === index ? (
          <Picker
            blocks={Object.values(blocks)}
            onPick={(b) => insert(index, b)}
            onCancel={() => setInserting(undefined)}
          />
        ) : (
          <button
            type="button"
            className="v3-adv-insert"
            aria-label={t('v3Advanced.insertAfter', {
              name: labels[flow.steps[index - 1]?.id ?? ''] ?? '',
            })}
            onClick={() => setInserting(index)}
          >
            <Icon icon={PlusIcon} size={16} />
          </button>
        )}
      </li>
    ) : (
      <li className="v3-adv-gap" aria-hidden="true" />
    );

  return (
    <>
      {readOnly ? <p className="v3-adv-note">{t('v3Advanced.readOnly')}</p> : null}
      {!loaded.own ? <p className="v3-adv-note">{t('v3Advanced.notOwn')}</p> : null}
      <ol className="v3-adv-steps" aria-label={t('v3Advanced.stepsLabel')}>
        {flow.steps.map((step, index) => {
          const block = step.kind === 'block' ? blocks[step.block] : undefined;
          const summary =
            step.kind === 'block'
              ? valueSummary(block?.params, step.p, t.locale) ||
                [block?.title[t.locale] ?? step.block].filter((x) => x !== step.label).join('')
              : nestedSummary(step, t);
          return (
            <Fragment key={step.id}>
              {index > 0 ? gap(index) : null}
              <StepRow
                id={step.id}
                name={step.label || step.id}
                summary={summary}
                open={open === step.id}
                onToggle={() => setOpen((o) => (o === step.id ? undefined : step.id))}
                move={moveFor(index, step)}
              >
                {step.kind === 'block' ? (
                  <BlockBody
                    step={step}
                    block={block}
                    labels={labels}
                    editable={editable}
                    onChange={(next) =>
                      update({
                        ...flow,
                        steps: flow.steps.map((s) => (s.id === step.id ? next : s)),
                      })
                    }
                    onRemove={() => {
                      update({ ...flow, steps: flow.steps.filter((s) => s.id !== step.id) });
                      setOpen(undefined);
                    }}
                  />
                ) : (
                  <p className="v3-adv-meta">
                    {t('v3Advanced.nestedNote')}{' '}
                    <Link href={flowHref(flow.id, routeId)}>{t('v3Advanced.openFlow')}</Link>
                  </p>
                )}
              </StepRow>
            </Fragment>
          );
        })}
        {gap(flow.steps.length)}
      </ol>
      <p className="v3-adv-meta" role="status">
        {announce}{' '}
        {save.state === 'saving'
          ? t('v3Advanced.saving')
          : save.state === 'saved'
            ? t('v3Advanced.saved', { version: save.version, flow: flow.name })
            : save.state === 'failed'
              ? t('v3Advanced.saveFailed', { error: save.error })
              : ''}
      </p>
      <p className="v3-adv-meta">{t('v3Advanced.meta')}</p>
    </>
  );
};
