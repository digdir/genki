import { Button, Link, Switch, Tag, Textarea } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import {
  ArrowUpIcon,
  CheckmarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
} from '@navikt/aksel-icons';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Icon } from '../../components/Icon';
import { variantsOf } from '../../data/service-form';
import { PublishedTest } from '../service/PublishedTest';
import { formatKr, formatSecondsShort } from '../../data/playground';
import { useT } from '../../i18n';
import { useRights } from '../../Shell';
import { useQualityStore } from './compare-store';
import { useServiceV3 } from './context';
import { useKr } from './money';
import { useRunPrice } from './quality-run';
import { MetaLine, revealInRail, scrollRailToEnd, SideAnswer, useModelName } from './run-answer';
import { explainSteps, modelOfSteps, removedClaims } from './run-explain';
import { ExplainList } from './run-explain-list';
import { TechniqueRun, useServiceUsesTechnique } from '../techniques/ServiceTechnique';
import { v3Href } from './tabs';
import { testSetIdFor, useTestQuestions } from './try-cases';
import { changeSummary, differences } from './try-diff';
import { setupErrorText } from './try-refusal';
import { askTry, type TryEdition } from './try-run';
import {
  previousAnswer,
  questionKey,
  setupKeyOf,
  tryKey,
  tryStore,
  useTryState,
  type TryAnswer,
  type TrySide,
} from './try-store';
import './run-drawer.css';
import './try.css';

const chipLimit = 6;

const SideActions = ({
  side,
  open,
  onExplain,
  onTrace,
  explainLabel,
  extra,
}: {
  side: TrySide | undefined;
  open: boolean;
  onExplain: (event: MouseEvent<HTMLButtonElement>) => void;
  onTrace: (runId: string) => void;
  explainLabel: string;
  extra?: ReactNode;
}) => {
  const t = useT();
  const runId = side?.runId;
  return (
    <div className="v3-try-actions">
      <Button variant="tertiary" data-size="sm" aria-expanded={open} onClick={onExplain}>
        <Icon icon={open ? ChevronDownIcon : ChevronRightIcon} size={16} />
        {explainLabel}
      </Button>
      {runId && side?.status !== 'running' ? (
        <Button variant="tertiary" data-size="sm" onClick={() => onTrace(runId)}>
          <Icon icon={ChevronRightIcon} size={16} />
          {t('v3Try.trace')}
        </Button>
      ) : null}
      {extra}
    </div>
  );
};

export const playgroundHref = (service: string, edition: 'test' | 'inUse') =>
  `#/playground?${new URLSearchParams({ service, edition: edition === 'inUse' ? 'live' : 'test' })}`;

export const showsPublishedTest = (primary: string, operationSteps: boolean | undefined) =>
  primary === 'inUse' && operationSteps === true;

export const TryPane = () => {
  const techniquesOn = useServiceUsesTechnique();
  const t = useT();
  const f = useFormat();
  const ctx = useServiceV3();
  const { api, tenant, id, routeId, live, edition, definition, files, inUse, inUseVersion, rail } =
    ctx;
  const key = tryKey(tenant, id);
  const state = useTryState(key);
  const { state: cases, add } = useTestQuestions(api, tenant, id, live);
  const [text, setText] = useState('');
  const [explained, setExplained] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<Record<string, 'busy' | 'failed' | 'done'>>({});
  const [busy, setBusy] = useState(false);
  const [allChips, setAllChips] = useState(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  const primary = edition === 'inUse' ? 'inUse' : 'test';
  const canCompare = primary === 'test' && inUse !== undefined && inUseVersion !== undefined;
  const comparing = canCompare && rail.comparing;
  const quality = useQualityStore();
  const allQuestions = cases.status === 'ready' ? cases.questions : [];
  const runSet = quality.testSet?.id;
  const questions = runSet
    ? allQuestions.filter((q) => q.set === runSet || q.set === testSetIdFor(id))
    : allQuestions;
  const saved = new Set(allQuestions.map((q) => questionKey(q.input)));
  const canSave = useRights().has('manage-services') && cases.status === 'ready';
  const modelName = useModelName();

  const testEdition: TryEdition = { definition, files, version: 'draft' };
  const currentSetup = setupKeyOf(definition, files);
  const inUseEdition: TryEdition | undefined = !inUse
    ? undefined
    : inUseVersion !== undefined
      ? { definition: inUse, version: inUseVersion }
      : primary === 'inUse'
        ? { definition: inUse, files: ctx.inUseFiles, version: 'draft' }
        : undefined;

  const ask = (raw: string, proposal?: TryEdition['definition']) => {
    const question = raw.trim();
    if (!question || busy) return;
    rail.setLastQuestion(question);
    setBusy(true);
    const primaryEdition = proposal
      ? { ...testEdition, definition: proposal }
      : primary === 'inUse' && inUseEdition
        ? inUseEdition
        : testEdition;
    void askTry({
      api,
      tenant,
      id,
      key,
      question,
      primary,
      primaryEdition,
      compareWith: comparing && !proposal ? inUseEdition : undefined,
      proposal: !!proposal,
      setup: currentSetup,
      changes: ctx.changes,
      failedText: t('v3Try.failed'),
      refusedText: (model) => t('v3Try.modelRefused', { model: modelName(model) }),
      setupErrorText: (errors) => setupErrorText(errors, t),
    }).finally(() => setBusy(false));
  };
  const askRef = useRef(ask);
  askRef.current = ask;

  useEffect(() => {
    const take = () => {
      const requested = tryStore.take(key);
      if (requested) askRef.current(requested.question, requested.definition);
    };
    take();
    return tryStore.subscribe(key, take);
  }, [key]);

  const count = state.answers.length;
  const lastSides = Object.values(state.answers.at(-1)?.sides ?? {});
  const lastRunning = lastSides.some((side) => side?.status === 'running');
  useEffect(() => {
    if (count) scrollRailToEnd(end.current);
  }, [count, lastRunning]);

  const send = () => {
    if (!text.trim() || busy) return;
    ask(text);
    setText('');
  };

  const save = async (question: string, savingKey: string) => {
    const trimmed = question.trim();
    if (!canSave || !trimmed || saved.has(questionKey(trimmed)) || saving[savingKey] === 'busy')
      return;
    setSaving((s) => ({ ...s, [savingKey]: 'busy' }));
    try {
      await add({
        question: trimmed,
        expected: t('v3Try.defaultExpected'),
        setName: t('v3Try.newSetName'),
        setReason: t('v3Try.newSetReason'),
        caseReason: (name) => t('v3Try.newCaseReason', { name }),
      });
      setSaving((s) => ({ ...s, [savingKey]: 'done' }));
    } catch {
      setSaving((s) => ({ ...s, [savingKey]: 'failed' }));
    }
  };

  const addNew = () => {
    if (!text.trim()) {
      composer.current?.focus();
      return;
    }
    void save(text, 'new');
  };

  const onPaneKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest('textarea, input, [contenteditable="true"]')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const n = Number(event.key);
    if (!Number.isInteger(n) || n < 1 || n > 9) return;
    const found = questions[n - 1];
    if (!found) return;
    event.preventDefault();
    ask(found.input);
  };

  const explainOf = (side: TrySide) =>
    explainSteps(side.steps, t, {
      routeId,
      edition: side.edition === 'inUse' ? 'inUse' : 'test',
      modelName,
    });

  const batchCount = quality.testSet?.cases ?? questions.length;
  const kr = useKr();
  const seconds = (ms: number) => formatSecondsShort(ms, f, t);
  const batchEstimate = useRunPrice(quality)(quality.testSet, batchCount);

  const stale = (answer: TryAnswer) =>
    !answer.proposal &&
    answer.setup !== undefined &&
    answer.setup !== currentSetup &&
    !!answer.sides.test;
  const firstStale = state.answers.find(stale)?.id;
  const toggle = (k: string, event: MouseEvent<HTMLButtonElement>) => {
    const card = event.currentTarget.closest('.v3-try-card');
    setExplained((e) => ({ ...e, [k]: !e[k] }));
    requestAnimationFrame(() => revealInRail(card));
  };
  const trace = (runId: string) => {
    tryStore.showTrace(key, runId);
    rail.showRun(runId);
  };

  const saveButton = (answer: TryAnswer) => {
    const status = saving[answer.id];
    if (saved.has(questionKey(answer.question)) && status !== 'done') return null;
    if (status === 'done')
      return (
        <span className="v3-try-saved" role="status">
          <Icon icon={CheckmarkIcon} size={16} />
          {t('v3Try.savedAsQuestion')}
        </span>
      );
    if (!canSave) return null;
    return (
      <Button
        variant="tertiary"
        data-size="sm"
        aria-disabled={status === 'busy' ? true : undefined}
        onClick={() => void save(answer.question, answer.id)}
      >
        {status === 'failed' ? t('v3Try.saveFailed') : t('v3Try.saveAsQuestion')}
      </Button>
    );
  };

  const previous = (answer: TryAnswer) => {
    const before = previousAnswer(state.answers, answer);
    const side = before?.sides[answer.primary];
    if (!before || !side || side.status !== 'done') return null;
    return (
      <details className="v3-try-previous">
        <summary>
          {t('v3Try.previous')}
          {side.result ? (
            <span className="v3-try-previous-meta">
              {' · '}
              {formatSecondsShort(side.result.timeMs, f, t)} · {formatKr(side.result.costNok, f, t)}
            </span>
          ) : null}
        </summary>
        <SideAnswer side={side} />
      </details>
    );
  };

  const single = (answer: TryAnswer, side: TrySide) => {
    const k = `${answer.id}:${side.edition}`;
    return (
      <article className="v3-try-card" aria-label={t('v3Try.answerLabel')}>
        <div className="v3-try-tags">
          <Tag data-size="sm" data-color="neutral">
            {t(
              side.edition === 'inUse'
                ? 'v3Try.inUse'
                : primary === 'inUse'
                  ? 'v3Try.fromTest'
                  : 'v3Try.test',
            )}
          </Tag>
          {answer.proposal ? (
            <Tag data-size="sm" data-color="accent">
              {t('v3Try.withProposal')}
            </Tag>
          ) : null}
          {stale(answer) ? (
            <Tag data-size="sm" data-color="warning">
              {t('v3Try.beforeChange')}
            </Tag>
          ) : null}
        </div>
        <SideAnswer side={side} />
        {side.result ? (
          <MetaLine
            timeMs={side.result.timeMs}
            costNok={side.result.costNok}
            model={modelName(modelOfSteps(side.steps) ?? side.model)}
          />
        ) : null}
        {explained[k] ? (
          <div className="v3-try-explain">
            <p className="v3-try-explain-title">{t('v3Try.explainTitle')}</p>
            {techniquesOn ? (
              <TechniqueRun />
            ) : (
              <ExplainList lines={explainOf(side)} label={t('v3Try.explainTitle')} />
            )}
          </div>
        ) : null}
        {side.status === 'running' ? null : (
          <SideActions
            side={side}
            open={!!explained[k]}
            onExplain={(event) => toggle(k, event)}
            onTrace={trace}
            explainLabel={t('v3Try.explain')}
            extra={saveButton(answer)}
          />
        )}
        {previous(answer)}
      </article>
    );
  };

  const column = (side: TrySide, old: boolean) => {
    const removed = removedClaims(side.retracted, side.text).length;
    const label = t(
      side.edition === 'inUse' ? 'v3Try.inUse' : old ? 'v3Try.testBefore' : 'v3Try.test',
    );
    return (
      <section className="v3-try-column" aria-label={label}>
        <p className="v3-try-column-label">
          {label}
          {side.model ? ` · ${modelName(modelOfSteps(side.steps) ?? side.model)}` : ''}
        </p>
        <SideAnswer side={side} />
        {side.result ? (
          <MetaLine timeMs={side.result.timeMs} costNok={side.result.costNok} />
        ) : null}
        {removed ? (
          <p className="v3-try-claims">{t('v3Try.claimsRemoved', { count: removed })}</p>
        ) : null}
        {side.runId && side.status !== 'running' ? (
          <Button
            variant="tertiary"
            data-size="sm"
            className="v3-try-column-steps"
            onClick={() => trace(side.runId as string)}
          >
            <Icon icon={ChevronRightIcon} size={16} />
            {t('v3Try.traceFor', {
              edition: t(side.edition === 'inUse' ? 'v3Try.inUse' : 'v3Try.test'),
            })}
          </Button>
        ) : null}
      </section>
    );
  };

  const compared = (answer: TryAnswer, test: TrySide, used: TrySide) => {
    const k = `${answer.id}:diff`;
    const done = test.status !== 'running' && used.status !== 'running';
    return (
      <article className="v3-try-compare-wrap" aria-label={t('v3Try.compareLabel')}>
        {stale(answer) ? (
          <Tag data-size="sm" data-color="warning" className="v3-try-stale">
            {t('v3Try.beforeChange')}
          </Tag>
        ) : null}
        <div className="v3-try-compare">
          {column(used, false)}
          {column(test, stale(answer))}
        </div>
        {done && (test.status !== 'done' || used.status !== 'done') ? (
          <div className="v3-try-card v3-try-compare-foot">
            <div className="v3-try-actions">{saveButton(answer)}</div>
          </div>
        ) : null}
        {done && test.status === 'done' && used.status === 'done' ? (
          <div className="v3-try-card v3-try-compare-foot">
            <div className="v3-try-actions">
              <Button
                variant="tertiary"
                data-size="sm"
                aria-expanded={!!explained[k]}
                onClick={(event) => toggle(k, event)}
              >
                <Icon icon={explained[k] ? ChevronDownIcon : ChevronRightIcon} size={16} />
                {t('v3Try.explainDifference')}
              </Button>
              {saveButton(answer)}
            </div>
            {explained[k] ? (
              <ul className="v3-try-diff" aria-label={t('v3Try.explainDifference')}>
                {differences(
                  used,
                  test,
                  t,
                  modelName,
                  { kr, seconds },
                  answer.changes ?? ctx.changes,
                ).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </article>
    );
  };

  return (
    <div className="v3-try" data-size="sm" onKeyDown={onPaneKey}>
      <div className="v3-try-top">
        {count ? null : (
          <Tag data-size="sm" data-color="info">
            {t(primary === 'inUse' ? 'v3Try.inUse' : 'v3Try.test')}
          </Tag>
        )}
        {canCompare ? (
          <Switch
            data-size="sm"
            label={t('v3Try.compare')}
            checked={comparing}
            onChange={() => rail.setComparing(!rail.comparing)}
          />
        ) : null}
        <Link href={playgroundHref(id, primary)} className="v3-try-playground">
          {t('v3Try.openInPlayground')}
        </Link>
      </div>
      {comparing && ctx.changes.length ? (
        <p className="v3-run-meta">{changeSummary(ctx.changes, t)}</p>
      ) : null}

      <section className="v3-try-questions" aria-labelledby="v3-try-questions-h">
        <h3 id="v3-try-questions-h" className="v3-try-label">
          {t('v3Try.questions')}
        </h3>
        <div className="v3-try-chips">
          {(allChips ? questions : questions.slice(0, chipLimit)).map((q, i) => (
            <button
              key={q.caseId}
              type="button"
              className="v3-try-chip"
              title={q.input}
              onClick={() => ask(q.input)}
            >
              {i < 9 ? (
                <span className="v3-try-chip-n" aria-hidden="true">
                  {i + 1}
                </span>
              ) : null}
              <span className="v3-try-chip-text">{q.input}</span>
            </button>
          ))}
          {!allChips && questions.length > chipLimit ? (
            <button
              type="button"
              className="v3-try-chip"
              data-more
              onClick={() => setAllChips(true)}
            >
              {t('v3Try.moreQuestions', { count: questions.length - chipLimit })}
            </button>
          ) : null}
          {canSave ? (
            <button
              type="button"
              className="v3-try-chip"
              data-new
              aria-disabled={saving.new === 'busy' ? true : undefined}
              onClick={addNew}
            >
              <Icon icon={PlusIcon} size={16} />
              {t('v3Try.newQuestion')}
            </button>
          ) : null}
        </div>
        {canSave && !questions.length ? (
          <p className="v3-run-meta">{t('v3Try.noQuestions')}</p>
        ) : null}
        {cases.status === 'error' ? (
          <p className="v3-run-meta">{t('v3Try.questionsFailed')}</p>
        ) : null}
        {saving.new === 'failed' ? <p className="v3-run-meta">{t('v3Try.saveFailed')}</p> : null}
      </section>

      <div className="v3-try-answers" aria-live="polite">
        {state.answers.map((answer) => {
          const test = answer.sides.test;
          const used = answer.sides.inUse;
          return (
            <div key={answer.id} className="v3-try-turn">
              {answer.id === firstStale ? (
                <p className="v3-try-stale-note" role="note">
                  {t('v3Try.staleNote')}
                </p>
              ) : null}
              <p className="v3-try-question">{answer.question}</p>
              {test && used
                ? compared(answer, test, used)
                : (() => {
                    const side = answer.sides[answer.primary];
                    return side ? single(answer, side) : null;
                  })()}
            </div>
          );
        })}
        {comparing && batchCount > 0 ? (
          <p className="v3-try-batch">
            <Link href={v3Href(routeId, 'quality', edition)}>
              {batchEstimate !== undefined
                ? t('v3Try.runAllCost', { count: batchCount, cost: kr(batchEstimate) })
                : t('v3Try.runAll', { count: batchCount })}
            </Link>
          </p>
        ) : null}
        <div ref={end} />
      </div>

      {inUse && inUseVersion !== undefined && showsPublishedTest(primary, ctx.operationSteps) ? (
        <PublishedTest
          api={api}
          model={variantsOf(inUse.spec)[0]?.publicName || `${id}__default`}
          version={inUseVersion}
        />
      ) : null}
      <form
        className="v3-run-composer"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <Textarea
          ref={composer}
          data-size="sm"
          rows={1}
          aria-label={t('v3Try.composerLabel')}
          placeholder={t('v3Try.composer')}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
        />
        <Button
          type="submit"
          data-size="sm"
          icon
          aria-label={t('v3Try.send')}
          aria-disabled={!text.trim() || busy ? true : undefined}
        >
          <Icon icon={ArrowUpIcon} size={20} />
        </Button>
      </form>
    </div>
  );
};
