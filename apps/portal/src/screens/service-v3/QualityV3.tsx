import { Alert, Button, Details, Heading, Paragraph, Skeleton } from '@digdir/designsystemet-react';
import { useState } from 'react';
import { BatchSection } from '../batch/BatchSection';
import { usePortalFormat } from '../../format';
import { qualityTrend } from '../service/overview-model';
import { Improvements } from '../quality/Improvements';
import {
  CompareSection,
  JudgesCard,
  RunningCard,
  secondsPerCase,
  TrendBars,
} from '../quality/QualityOverview';
import { FeedbackSection } from '../quality/QualityPage';
import { NotSentNote } from '../quality/RunHistory';
import type { Flash } from '../quality/shared';
import { useQualityStore, type QualityStore } from './compare-store';
import { BasisLine, basisText, CompareTable } from './compare-summary';
import { useServiceV3 } from './context';
import { useAnchor, QualityNav } from './quality-nav';
import { QuestionByQuestion } from './quality-questions';
import { Requirements } from './quality-requirements';
import { RunButton, SendingRefused, SendToSink } from './quality-run';
import { TestQuestions } from './quality-testset';
import '../quality.css';
import { V3Layout } from './layout';
import './quality.css';

const RunMeta = ({ store }: { store: QualityStore }) => {
  const { t } = usePortalFormat();
  const set = store.testSet;
  if (!set) return null;
  const perCase = secondsPerCase(store.runs.filter((r) => r.testSet === set.id));
  const parts = [
    store.sets.length > 1 ? set.name : undefined,
    t('v3Quality.caseCount', { count: set.cases }),
    perCase === undefined
      ? undefined
      : t('v3Quality.aboutMinutes', {
          count: Math.max(1, Math.round((perCase * set.cases) / 60)),
        }),
  ];
  return <span className="v3-quality-meta">{parts.filter(Boolean).join(' · ')}</span>;
};

const Trend = ({ store }: { store: QualityStore }) => {
  const { t } = usePortalFormat();
  const trend = qualityTrend(store.runs, store.sets);
  if (!trend || trend.points.length < 2) return null;
  return (
    <div className="v3-quality-trend">
      <Paragraph data-size="sm" className="v3-quality-meta">
        {t('v3Quality.trendTitle', { set: trend.set?.name ?? trend.latest.testSet })}
      </Paragraph>
      <TrendBars points={trend.points} />
    </div>
  );
};

const Runs = ({ store }: { store: QualityStore }) => {
  const { t } = usePortalFormat();
  const { api, tenant, id, inUseVersion } = useServiceV3();
  const heading = useAnchor<HTMLHeadingElement>('runs', true);
  const run = store.comparison.draft?.run ?? store.comparison.inUse?.run;
  return (
    <section aria-labelledby="v3-quality-runs" className="v3-quality-section">
      <Heading level={2} data-size="xs" id="v3-quality-runs" tabIndex={-1} ref={heading}>
        {t('v3Quality.runsTitle')}
      </Heading>
      <CompareSection
        api={api}
        tenant={tenant}
        serviceId={id}
        runs={store.runs}
        publishedVersion={inUseVersion}
      />
      <Details data-size="sm" className="v3-quality-judges">
        <Details.Summary>{t('qualityTabs.judgesTitle')}</Details.Summary>
        <Details.Content>
          <JudgesCard api={api} run={run} />
        </Details.Content>
      </Details>
    </section>
  );
};

export const batchRunOf = (detail: string | undefined) => {
  const [part, run] = detail?.split('/') ?? [];
  return part === 'batch' ? { run } : undefined;
};

const Batch = () => {
  const asked = batchRunOf(useServiceV3().detail);
  return <BatchDetails key={asked ? 'asked' : 'closed'} asked={asked} />;
};

const BatchDetails = ({ asked }: { asked: { run: string | undefined } | undefined }) => {
  const { t } = usePortalFormat();
  const { api, tenant, id } = useServiceV3();
  const [open, setOpen] = useState(asked !== undefined);
  return (
    <Details defaultOpen={open} onToggle={() => setOpen(true)}>
      <Details.Summary>{t('serviceDev.batchTitle')}</Details.Summary>
      <Details.Content>
        {open ? <BatchSection api={api} tenant={tenant} id={id} runId={asked?.run} /> : null}
      </Details.Content>
    </Details>
  );
};

const Feedback = () => {
  const { api, tenant, id } = useServiceV3();
  const heading = useAnchor<HTMLDivElement>('feedback', true);
  return (
    <div className="v3-quality-feedback" ref={heading} tabIndex={-1}>
      <FeedbackSection api={api} tenant={tenant} serviceId={id} showAll={false} />
    </div>
  );
};

export const QualityV3 = () => {
  const { t, f } = usePortalFormat();
  const { api, tenant, id, changes, rail } = useServiceV3();
  const store = useQualityStore();
  const [flash, setFlash] = useState<Flash>();
  const [improvementsOpen, setImprovementsOpen] = useState(false);
  const caseCount = store.sets.reduce((n, s) => n + s.cases, 0);
  const head = (
    <div className="v3-quality-head">
      <Heading level={2} data-size="xs" id="v3-quality-title">
        {t('v3Quality.title')}
      </Heading>
      {caseCount > 0 && store.testSet ? (
        <div className="v3-quality-run">
          <RunMeta store={store} />
          <RunButton store={store} />
        </div>
      ) : null}
      {caseCount > 0 ? <SendToSink store={store} /> : null}
    </div>
  );
  if (!store.ready)
    return (
      <div className="v3-quality" aria-busy="true">
        {head}
        {store.failed ? (
          <Alert data-color="danger" data-size="sm">
            {t('states.couldNotFetch')}{' '}
            <Button variant="tertiary" data-size="sm" onClick={store.reload}>
              {t('qualityPage.retry')}
            </Button>
          </Alert>
        ) : (
          <Skeleton variant="rectangle" height={160} />
        )}
      </div>
    );
  if (caseCount === 0)
    return (
      <div className="v3-quality">
        <section aria-labelledby="v3-quality-title" className="v3-quality-section">
          {head}
          <Paragraph>{t('v3Quality.empty')}</Paragraph>
          <div>
            <Button variant="secondary" data-size="sm" onClick={() => rail.show('try')}>
              {t('v3Quality.saveFromTry')}
            </Button>
          </div>
        </section>
        <TestQuestions store={store} setFlash={setFlash} />
        <Batch />
        <Feedback />
      </div>
    );
  const measured = store.comparison.draft ?? store.comparison.inUse;
  return (
    <div className="v3-quality">
      {head}
      <QualityNav
        shown={[
          ...(measured ? (['cases'] as const) : []),
          ...(store.gates.length ? (['requirements'] as const) : []),
          'sets',
          'runs',
          'feedback',
        ]}
      />
      <section aria-labelledby="v3-quality-title" className="v3-quality-section v3-quality-summary">
        {store.running ? (
          <RunningCard
            api={api}
            tenant={tenant}
            serviceId={id}
            run={store.running}
            setFlash={setFlash}
            onChanged={store.reload}
          />
        ) : null}
        {store.startError ? (
          <Alert data-color="danger" data-size="sm">
            {store.startError}
          </Alert>
        ) : null}
        <SendingRefused store={store} />
        <CompareTable comparison={store.comparison} />
        <BasisLine text={basisText(t, f, store.comparison, changes)} />
        {measured ? <NotSentNote run={measured.run} /> : null}
      </section>
      {flash ? (
        <Alert data-color={flash.color} data-size="sm" role="status">
          {flash.text}
        </Alert>
      ) : null}
      <V3Layout
        sideLabel={t('v3Quality.title')}
        side={
          <>
            <Trend store={store} />
            <Requirements store={store} />
            <Feedback />
          </>
        }
      >
        <QuestionByQuestion comparison={store.comparison} />
        <TestQuestions store={store} setFlash={setFlash} />
        <Runs store={store} />
        <Batch />
        <Details onToggle={() => setImprovementsOpen(true)}>
          <Details.Summary>{t('v3Quality.improvementsTitle')}</Details.Summary>
          <Details.Content>
            {improvementsOpen ? (
              <Improvements api={api} tenant={tenant} serviceId={id} setFlash={setFlash} />
            ) : null}
          </Details.Content>
        </Details>
      </V3Layout>
    </div>
  );
};
