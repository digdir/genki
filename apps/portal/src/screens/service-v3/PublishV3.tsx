import {
  Alert,
  Button,
  Fieldset,
  Heading,
  Link,
  Paragraph,
  Radio,
  Textarea,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { XMarkOctagonIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import { BackLink } from '../../components/BackLink';
import { BusyButton } from '../../components/BusyButton';
import { audienceIds, offeredAudiences, riskClasses, withRisk } from '../../data/service-form';
import { Icon } from '../../components/Icon';
import { riskConfirmedFor } from '../services/SetupTab';
import { reasonProblem } from '../../components/ReasonField';
import { useFlag } from '../../flags';
import { usePortalFormat } from '../../format';
import { useQualityStore } from './compare-store';
import { BasisLine, changedAreas, CompareCells, whenOf } from './compare-summary';
import { measuredAt } from './compare';
import { useServiceV3 } from './context';
import { useKr } from './money';
import { useRunPrice } from './quality-run';
import { PublishChanges } from './publish-changes';
import {
  changesAnswers,
  measuredStale,
  noRunText,
  skipsQualityRun,
  useQualityRunNeeded,
} from './publish-gate';
import { suggestedReason } from './publish-reason';
import type { PublishSetup } from './publish-setup';
import { appliesTo, gateName, gateStopText, judgeGate } from './quality-gates';
import { v3Href } from './tabs';
import { V3Layout } from './layout';
import './publish.css';

interface Blocker {
  key: string;
  text: string;
  action?: { label: string; href?: string; onClick?: () => void; disabled?: boolean };
}

const audienceKeys = {
  employees: 'setup.audienceEmployees',
  agencies: 'setup.audienceAgencies',
  public: 'setup.audiencePublic',
} as const;

const riskText = {
  minimal: ['setup.riskMinimal', 'setup.riskMinimalDesc'],
  limited: ['setup.riskLimited', 'setup.riskLimitedDesc'],
  high: ['setup.riskHigh', 'setup.riskHighDesc'],
} as const;

export const PublishV3 = ({ setup }: { setup: PublishSetup }) => {
  const { t, f } = usePortalFormat();
  const { definition, routeId, changes, changeNames, id, patch, inUseVersion } = useServiceV3();
  const runNeeded = useQualityRunNeeded();
  const sameAnswers = runNeeded === false;
  const answerChanges = changes.filter(changesAnswers);
  const riskClass = definition.spec.riskClass;
  const riskStep = useFlag('riskStep');
  // A service with no risk class picks one here, and keeps the radios after the first pick.
  const [askRiskFor, setAskRiskFor] = useState(() => (riskClass ? undefined : id));
  if (!riskClass && askRiskFor !== id) setAskRiskFor(id);
  const askRisk = askRiskFor === id;
  const [riskConfirmedHere, setRiskConfirmedHere] = useState<string>();
  const riskConfirmedNow =
    riskConfirmedHere === id && !!riskClass && riskConfirmedFor(definition.spec);
  const riskConfirmedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (riskConfirmedNow) riskConfirmedRef.current?.focus();
  }, [riskConfirmedNow]);
  const audience = (definition.spec.audience ?? []) as string[];
  const store = useQualityStore();
  const stale = measuredStale(store.comparison.stale, runNeeded, inUseVersion !== undefined);
  const kr = useKr();
  const priceOf = useRunPrice(store);
  const estimate = (store.testSet && priceOf(store.testSet)) || undefined;
  const suggested = suggestedReason(t, changes, changeNames);
  const [written, setWritten] = useState<string>();
  const reason = written ?? suggested;
  const [reasonError, setReasonError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const blockersRef = useRef<HTMLHeadingElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // A link that opened this step and went away with Oppsett leaves focus on the page itself.
    if (document.activeElement === document.body) titleRef.current?.focus();
  }, []);
  const name = definition.metadata.name || id;
  const qualityHref = v3Href(routeId, 'quality');
  const setupHref = v3Href(routeId, 'setup');

  const noRunNeeded = skipsQualityRun(sameAnswers, setup);
  const listed = definition.spec.evaluation?.gates ?? [];
  const judged = store.gates
    .filter((g) => appliesTo(g, listed))
    .map((g) => judgeGate(g, store.comparison));
  const stopping = noRunNeeded ? [] : judged.filter((j) => j.state === 'stops');
  const waiting = noRunNeeded
    ? []
    : judged.filter((j) => j.state === 'waiting' || j.state === 'stale');
  const runLabel =
    estimate === undefined
      ? t('v3Publish.runTests')
      : t('v3Publish.runTestsCost', { cost: kr(estimate) });
  const runAction = store.testSet
    ? store.running
      ? undefined
      : { label: runLabel, onClick: () => void store.start(), disabled: store.starting }
    : { label: t('v3Publish.makeTests'), href: qualityHref };
  const qualityBlockers: Blocker[] = [
    ...stopping.map((j) => ({
      key: `gate-${j.gate.id}`,
      text: `${gateStopText(t, f, j)}.`,
      action: { label: t('v3Frame.tabQuality'), href: qualityHref },
    })),
    ...(waiting.length && store.ready
      ? [
          {
            key: 'not-measured',
            ...(store.comparison.draft && !store.comparison.stale && !store.running
              ? {
                  text: t('v3Publish.notMeasuredBySet', {
                    gates: waiting.map((j) => `«${gateName(t, f, j.gate)}»`).join(', '),
                  }),
                  action: { label: t('v3Frame.tabQuality'), href: qualityHref },
                }
              : {
                  text:
                    store.running || store.starting
                      ? t('v3Publish.measuring')
                      : answerChanges.length
                        ? t('v3Publish.notMeasuredAfter', { areas: changedAreas(t, answerChanges) })
                        : t('v3Publish.notMeasured'),
                  ...(runAction ? { action: runAction } : {}),
                }),
          },
        ]
      : []),
  ];
  const measured = store.runs.filter((r) => r.endedAt).length;
  const refusalKey =
    setup.refusedGates?.join(',') ?? (setup.blockers.some((b) => b.gate) ? '' : undefined);
  const [refusal, setRefusal] = useState<{
    key?: string | undefined;
    measured: number;
    ready: boolean;
  }>({
    measured: 0,
    ready: false,
  });
  if (refusal.key !== refusalKey || (!refusal.ready && store.ready))
    setRefusal({ key: refusalKey, measured, ready: store.ready });
  const refusalStale = refusal.ready && refusal.measured !== measured;
  const refusedGates = refusalStale ? undefined : setup.refusedGates;
  const refusedByGate = refusalKey !== undefined && !refusalStale;
  const refusedNamed = store.gates.filter(
    (g) =>
      refusedGates?.includes(g.id) &&
      !judged.some(
        (j) =>
          j.gate.id === g.id &&
          (j.state === 'stops' || j.state === 'waiting' || j.state === 'stale'),
      ),
  );
  if (refusedNamed.length)
    qualityBlockers.unshift(
      ...refusedNamed.map((g) => ({
        key: `refused-${g.id}`,
        text: t('v3Publish.gateRefusedNamed', { gate: gateName(t, f, g) }),
        action: { label: t('v3Frame.tabQuality'), href: qualityHref },
      })),
    );
  else if (refusedByGate && qualityBlockers.length === 0)
    qualityBlockers.push({
      key: 'gate-refused',
      text: t('v3Publish.gateRefused'),
      action: { label: t('v3Frame.tabQuality'), href: qualityHref },
    });
  const blockers: Blocker[] = [
    ...qualityBlockers,
    ...setup.blockers
      .filter((b) => !b.gate)
      .map((b) =>
        b.key === 'risk' && setup.confirmRisk
          ? {
              key: b.key,
              text: t('v3Publish.riskToConfirm', { level: setup.riskLevel ?? '' }),
              action: {
                label: t('v3Publish.confirmRisk'),
                onClick: () => {
                  setup.confirmRisk?.();
                  setRiskConfirmedHere(id);
                },
              },
            }
          : {
              key: b.key,
              text: b.text,
              ...(b.href ? { action: { label: t('v3Publish.goThere'), href: b.href } } : {}),
            },
      ),
  ];
  const at = measuredAt(store.comparison);
  const qualityMeta = at
    ? t(stale ? 'v3Publish.qualityMetaStale' : 'v3Publish.qualityMeta', {
        count: store.testSet?.cases ?? 0,
        when: whenOf(t, f, at),
      })
    : t('v3Quality.notMeasured');
  const noRunLine =
    noRunNeeded && inUseVersion !== undefined && changes.length > 0 && judged.length > 0;
  const anyway =
    !noRunNeeded &&
    (stale || !store.comparison.draft) &&
    store.ready &&
    stopping.length === 0 &&
    waiting.length === 0 &&
    !refusedByGate;

  const blocking = blockers.some((b) => !b.key.startsWith('refused-') && b.key !== 'gate-refused');
  const blocked = setup.checking
    ? t('v3Publish.stillChecking')
    : blocking
      ? t('v3Publish.leftToFix', { count: blockers.length })
      : undefined;

  const submit = async () => {
    const problem = reasonProblem(reason, t);
    setReasonError(problem);
    if (blockers.length) blockersRef.current?.focus();
    if (problem || blocked) return;
    setBusy(true);
    setRefusal({ measured, ready: false });
    try {
      await setup.onPublish(reason.trim(), setup.riskLevel !== undefined);
    } catch {
      // The refusal is shown in setup.problems above the reason.
    }
    setBusy(false);
  };

  return (
    <div className="v3-publish">
      <header className="v3-publish-header">
        <BackLink label={t('v3Publish.back')} href={setupHref} />
        <Heading ref={titleRef} tabIndex={-1} level={2} data-size="sm">
          {t('v3Publish.title', { name })}
        </Heading>
        <Paragraph>{t('v3Publish.lead')}</Paragraph>
      </header>

      <V3Layout
        sideLabel={t('v3Publish.blockersTitle')}
        side={
          blockers.length ? (
            <section aria-labelledby="v3-publish-blockers" className="v3-publish-section">
              <Heading
                level={2}
                data-size="xs"
                id="v3-publish-blockers"
                ref={blockersRef}
                tabIndex={-1}
              >
                {t('v3Publish.blockersTitle')}
              </Heading>
              <ul className="v3-publish-blockers">
                {blockers.map((b) => (
                  <li key={b.key}>
                    <Icon icon={XMarkOctagonIcon} size={20} />
                    <span className="v3-publish-blocker-text">{b.text}</span>
                    {b.action?.href ? (
                      <Link href={b.action.href}>{b.action.label} ›</Link>
                    ) : b.action?.onClick ? (
                      <Link asChild>
                        <button
                          type="button"
                          aria-disabled={b.action.disabled || undefined}
                          onClick={() => !b.action?.disabled && b.action?.onClick?.()}
                        >
                          {b.action.label} ›
                        </button>
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
              {store.startError ? <ValidationMessage>{store.startError}</ValidationMessage> : null}
            </section>
          ) : null
        }
      >
        <PublishChanges />

        {inUseVersion !== undefined ? (
          <section aria-labelledby="v3-publish-quality" className="v3-publish-section">
            <div className="v3-publish-head">
              <Heading level={2} data-size="xs" id="v3-publish-quality">
                {t('v3Publish.qualityTitle')}
              </Heading>
              <span className="v3-publish-meta" aria-live="polite">
                {qualityMeta}
              </span>
            </div>
            {at ? <CompareCells comparison={store.comparison} /> : null}
            {noRunLine ? (
              <BasisLine text={t(noRunText(changes))} />
            ) : anyway ? (
              <BasisLine text={t('v3Publish.publishAnyway')} />
            ) : null}
          </section>
        ) : null}

        <section aria-labelledby="v3-publish-risk" className="v3-publish-section">
          <Heading level={2} data-size="xs" id="v3-publish-risk">
            {t('setupList.areaRisk')}
          </Heading>
          {riskStep || askRisk ? (
            <div className="stack-sm">
              <Heading level={3} data-size="2xs" id="v3-publish-risk-level">
                {t('v3Publish.riskLevelTitle')}
              </Heading>
              {(riskStep ? setup.risk : null) ?? (
                <>
                  <Fieldset aria-labelledby="v3-publish-risk-level">
                    {riskClasses.map((rc) => (
                      <Radio
                        key={rc}
                        name="v3-publish-risk"
                        label={t(riskText[rc][0])}
                        description={t(riskText[rc][1])}
                        checked={riskClass === rc}
                        onChange={() => patch(withRisk(rc))}
                      />
                    ))}
                  </Fieldset>
                  {riskClass && riskConfirmedFor(definition.spec) && !riskConfirmedNow ? (
                    <Paragraph data-size="sm">{t('v3Publish.riskConfirmed')}</Paragraph>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
          {riskConfirmedNow ? (
            <Alert
              data-color="success"
              data-size="sm"
              // ds-ok: the status role sits on Designsystemet's own Alert, so the confirm is announced
              role="status"
              tabIndex={-1}
              ref={riskConfirmedRef}
            >
              {t('v3Publish.riskConfirmed')}
            </Alert>
          ) : null}
          <div className="stack-sm">
            <Heading level={3} data-size="2xs" id="v3-publish-audience">
              {t('v3Publish.audienceTitle')}
            </Heading>
            <Fieldset aria-labelledby="v3-publish-audience">
              {audienceIds
                .filter((id) => offeredAudiences.has(id))
                .map((id) => (
                  <Radio
                    key={id}
                    name="v3-publish-audience"
                    label={t(audienceKeys[id])}
                    checked={audience[0] === id}
                    onChange={() => patch({ audience: [id as 'employees'] })}
                  />
                ))}
            </Fieldset>
          </div>
          <div className="stack-sm">
            <Heading level={3} data-size="2xs">
              {/* ds-ok: a label that is the subsection's heading, as Hvorfor publiserer du? below */}
              <label htmlFor="v3-publish-purpose">{t('v3Publish.purposeTitle')}</label>
            </Heading>
            <Paragraph data-size="sm" className="v3-publish-meta" id="v3-publish-purpose-help">
              {t('v3Setup.purposeDesc')}
            </Paragraph>
            <Textarea
              id="v3-publish-purpose"
              aria-describedby="v3-publish-purpose-help"
              rows={3}
              value={definition.spec.purpose}
              onChange={(e) => patch({ purpose: e.target.value })}
            />
          </div>
        </section>

        {setup.problems}

        <section aria-labelledby="v3-publish-reason" className="v3-publish-section">
          <div>
            <Heading level={2} data-size="xs" id="v3-publish-reason">
              <label htmlFor="v3-publish-reason-text">{t('v3Publish.reasonTitle')}</label>
            </Heading>
            <Paragraph data-size="sm" className="v3-publish-meta" id="v3-publish-reason-help">
              {t('v3Publish.reasonHelp')}
            </Paragraph>
          </div>
          <Textarea
            id="v3-publish-reason-text"
            rows={2}
            value={reason}
            required
            aria-describedby="v3-publish-reason-help"
            aria-invalid={reasonError ? true : undefined}
            onChange={(e) => {
              setWritten(e.target.value);
              setReasonError(undefined);
            }}
          />
          {reasonError ? <ValidationMessage>{reasonError}</ValidationMessage> : null}
          {blocked ? (
            <Paragraph data-size="sm" className="v3-publish-blocked" id="v3-publish-blocked">
              {blocked}
            </Paragraph>
          ) : null}
          <div className="v3-publish-actions">
            <Button asChild variant="tertiary">
              <a href={setupHref}>{t('v3Publish.cancel')}</a>
            </Button>
            <BusyButton
              variant="primary"
              busy={busy}
              busyLabel={t('serviceDraft.publishing')}
              aria-disabled={blocked ? true : undefined}
              aria-describedby={blocked ? 'v3-publish-blocked' : undefined}
              onClick={() => void submit()}
            >
              {t('v3Publish.publish')}
            </BusyButton>
          </div>
        </section>
      </V3Layout>
    </div>
  );
};
