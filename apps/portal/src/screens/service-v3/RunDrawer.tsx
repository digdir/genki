import {
  Button,
  Link,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  Tag,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { CheckmarkIcon, ChevronLeftIcon, XMarkIcon } from '@navikt/aksel-icons';
import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { AnswerMarkdown } from '../../components/AnswerMarkdown';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { ErrorState } from '../../states';
import { noFilters } from '../log/filters';
import { RunActions } from '../log/RunActions';
import { runCostText } from '../log/RunPage';
import { logHash } from '../log/RunsTab';
import type { TimelineStep } from '../../types';
import { useServiceV3 } from './context';
import { MetaLine, SideAnswer, useModelName } from './run-answer';
import { answerOf, explainSteps, modelOfSteps, questionOf, techniqueLine } from './run-explain';
import { ExplainList } from './run-explain-list';
import { runChanged } from './run-changes';
import { RunSteps } from './run-steps';
import { v3Href } from './tabs';
import { useTestQuestions } from './try-cases';
import { sameQuestion, setupKeyOf, tryKey, tryStore, useTryState, type TrySide } from './try-store';
import './run-drawer.css';
import { TechniqueRun, useServiceUsesTechnique } from '../techniques/ServiceTechnique';

type DrawerTab = 'explain' | 'trace';

interface DrawerRun {
  at: number;
  question: string | undefined;
  steps: TimelineStep[];
  side?: TrySide;
  answer?: string | undefined;
  timeMs?: number;
  costNok?: number | null;
  costMicroNok?: number | null | undefined;
  running?: boolean;
  model?: string | undefined;
}

const kroner = (costMicroNok: number | null | undefined, costOre: number | null | undefined) =>
  costMicroNok !== undefined
    ? costMicroNok === null
      ? null
      : costMicroNok / 1_000_000
    : costOre === undefined || costOre === null
      ? null
      : costOre / 100;

export const RunDrawer = ({ taskId, onClose }: { taskId: string; onClose: () => void }) => {
  const t = useT();
  const f = useFormat();
  const techniquesOn = useServiceUsesTechnique();
  const { api, tenant, id, routeId, edition, live, rail, definition, files } = useServiceV3();
  const key = tryKey(tenant, id);
  const { trace } = useTryState(key);
  const local = tryStore.runOf(key, taskId);
  const [tab, setTab] = useState<DrawerTab>(trace === taskId ? 'trace' : 'explain');
  useEffect(() => {
    if (trace !== taskId) return;
    setTab('trace');
    tryStore.traceShown(key);
  }, [trace, taskId, key]);
  const [saveState, setSaveState] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const { state: cases, add } = useTestQuestions(api, tenant, id, live);
  const [timeline, retry] = useAsync(
    async (signal) => (local ? undefined : api.getTaskTimeline(tenant, taskId, signal)),
    [api, tenant, taskId, !!local],
  );
  const [header, refreshHeader] = useAsync(
    async (signal) =>
      local ? undefined : await api.task(tenant, taskId, signal).catch(() => undefined),
    [api, tenant, taskId, !!local],
  );
  const row = header.status === 'ready' ? header.data : undefined;

  const run: DrawerRun | undefined = local
    ? {
        at: local.answer.at,
        question: local.answer.question,
        steps: local.side.steps,
        side: local.side,
        ...(local.side.result
          ? { timeMs: local.side.result.timeMs, costNok: local.side.result.costNok }
          : {}),
        model: modelOfSteps(local.side.steps) ?? local.side.model,
      }
    : timeline.status === 'ready' && timeline.data
      ? {
          at: new Date(timeline.data.startedAt).getTime(),
          question: questionOf(timeline.data.steps),
          steps: timeline.data.steps,
          answer: answerOf(timeline.data.steps),
          timeMs: timeline.data.durationSeconds * 1000,
          costNok: kroner(timeline.data.costMicroNok, timeline.data.costOre),
          costMicroNok:
            row?.usage?.costMicroNok ??
            (timeline.data.costMicroNok !== undefined
              ? timeline.data.costMicroNok
              : timeline.data.costOre == null
                ? timeline.data.costOre
                : timeline.data.costOre * 10_000),
          running: ['queued', 'running', 'interrupted'].includes(
            row?.status ?? timeline.data.status,
          ),
          model: modelOfSteps(timeline.data.steps) ?? timeline.data.stats?.byModel?.[0]?.model,
        }
      : undefined;

  const modelName = useModelName();
  const runEdition = local?.side.edition === 'inUse' ? 'inUse' : edition;
  const lines = run ? explainSteps(run.steps, t, { routeId, edition: runEdition, modelName }) : [];
  const question = run?.question;
  const known =
    cases.status === 'ready' && question
      ? cases.questions.some((q) => sameQuestion(q.input, question))
      : false;

  const save = async () => {
    if (!question || known || saveState === 'busy') return;
    setSaveState('busy');
    try {
      await add({
        question,
        expected: t('v3Try.defaultExpected'),
        setName: t('v3Try.newSetName'),
        setReason: t('v3Try.newSetReason'),
        caseReason: (name) => t('v3Try.newCaseReason', { name }),
      });
      setSaveState('done');
    } catch {
      setSaveState('failed');
    }
  };

  const tryIt = () => {
    if (!question) return;
    rail.show('try');
    tryStore.request(key, question);
  };

  const title = run
    ? t('v3Try.drawerTitle', {
        date: f.date(new Date(run.at), 'medium'),
        time: f.time(new Date(run.at)),
      })
    : t('v3Try.drawerTitleLoading');

  return (
    <div className="v3-drawer v3-run-drawer" data-size="sm">
      {local ? (
        <Button
          variant="tertiary"
          data-size="sm"
          className="v3-run-drawer-back"
          onClick={() => rail.show('try')}
        >
          <Icon icon={ChevronLeftIcon} size={16} />
          {t('v3Try.backToTry')}
        </Button>
      ) : null}
      <div className="v3-run-drawer-head">
        <h2 className="v3-run-drawer-title">{title}</h2>
        {local &&
        local.side.edition === 'test' &&
        !local.answer.proposal &&
        local.answer.setup !== undefined &&
        local.answer.setup !== setupKeyOf(definition, files) ? (
          <Tag data-size="sm" data-color="warning">
            {t('v3Try.beforeChange')}
          </Tag>
        ) : null}
        {local ? null : (
          <Button
            variant="tertiary"
            data-size="sm"
            icon
            aria-label={t('v3Try.drawerClose')}
            onClick={onClose}
          >
            <Icon icon={XMarkIcon} />
          </Button>
        )}
      </div>
      {row ? (
        <div className="v3-run-drawer-actions">
          <RunActions
            api={api}
            tenant={tenant}
            row={row}
            onChanged={() => {
              retry();
              refreshHeader();
              runChanged();
            }}
          />
        </div>
      ) : null}
      {!run ? (
        <div className="v3-run-drawer-body">
          {timeline.status === 'error' ? (
            <ErrorState error={timeline.error} onRetry={retry} />
          ) : (
            <p className="v3-run-waiting">{t('v3Try.drawerLoading')}</p>
          )}
        </div>
      ) : (
        <Tabs
          data-size="sm"
          value={tab}
          onChange={(v) => setTab(v as DrawerTab)}
          className="v3-run-drawer-tabs"
        >
          <TabsList>
            <TabsTab value="explain">{t('v3Try.explainTab')}</TabsTab>
            <TabsTab value="trace">{t('v3Try.traceTab')}</TabsTab>
          </TabsList>
          <TabsPanel value="explain" className="v3-run-drawer-body">
            {question ? <p className="v3-try-question">{question}</p> : null}
            <div className="v3-try-card">
              {run.side ? (
                <SideAnswer side={run.side} />
              ) : run.answer ? (
                <AnswerMarkdown text={run.answer} />
              ) : run.running ? (
                <p className="v3-run-meta">{t('logRun.answerRunning')}</p>
              ) : (
                <p className="v3-run-meta">{t('v3Try.drawerNoAnswer')}</p>
              )}
              {run.running ? (
                <p className="v3-run-meta">{runCostText(run.costMicroNok, true, f, t)}</p>
              ) : run.timeMs !== undefined ? (
                <MetaLine
                  timeMs={run.timeMs}
                  costNok={run.costNok ?? null}
                  model={run.model ? modelName(run.model) : undefined}
                />
              ) : null}
            </div>
            <h3 className="v3-try-explain-title">{t('v3Try.explainTitle')}</h3>
            {techniquesOn ? (
              <>
                {techniqueLine(run.steps) ? (
                  <p className="v3-run-meta">{techniqueLine(run.steps)}</p>
                ) : null}
                <TechniqueRun />
              </>
            ) : (
              <ExplainList lines={lines} label={t('v3Try.explainTitle')} />
            )}
            <div className="v3-run-drawer-links">
              {local ? null : (
                <Link href={logHash({ ...noFilters, service: id }, taskId)}>
                  {t('v3Log.openRun')}
                </Link>
              )}
              <Link href={v3Href(routeId, 'advanced', runEdition, '/config')}>
                {t('v3Try.changeSourceRule')}
              </Link>
              {question && saveState === 'done' ? (
                <span className="v3-try-saved" role="status">
                  <Icon icon={CheckmarkIcon} size={16} />
                  {t('v3Try.savedAsQuestion')}
                </span>
              ) : question && !known && cases.status === 'ready' ? (
                <Button
                  variant="tertiary"
                  data-size="sm"
                  aria-disabled={saveState === 'busy' ? true : undefined}
                  onClick={() => void save()}
                >
                  {saveState === 'failed' ? t('v3Try.saveFailed') : t('v3Try.saveAsQuestion')}
                </Button>
              ) : null}
              {question && runEdition !== 'test' ? (
                <Button variant="tertiary" data-size="sm" onClick={tryIt}>
                  {t('v3Try.tryInTest')}
                </Button>
              ) : null}
            </div>
          </TabsPanel>
          <TabsPanel value="trace" className="v3-run-drawer-body">
            <RunSteps steps={run.steps} />
          </TabsPanel>
        </Tabs>
      )}
    </div>
  );
};
