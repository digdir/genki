import { useEffect, useRef, useState } from 'react';
import type { ConfigEntry } from '../../api';
import type { EvalRun, ServiceTestSet } from '../../api/quality';
import type { TraceConnection } from '../../api/tracing';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { completedRuns } from '../quality/QualityOverview';
import { active, sendingRefusal } from '../quality/RunHistory';
import { problemTitle } from '../quality/shared';
import { compareEditions, type EditionComparison } from './compare';
import { useServiceV3 } from './context';

const pollMs = 3000;

export interface QualityStore {
  ready: boolean;
  failed: boolean;
  runs: EvalRun[];
  sets: ServiceTestSet[];
  gates: ConfigEntry[];
  comparison: EditionComparison;
  testSet: ServiceTestSet | undefined;
  running: EvalRun | undefined;
  sidesFor: (set: ServiceTestSet | undefined) => number;
  starting: boolean;
  startError: string | undefined;
  sink: TraceConnection | undefined;
  trace: boolean;
  setTrace: (trace: boolean) => void;
  sendingJudges: string;
  refused: string | undefined;
  start: (set?: ServiceTestSet) => Promise<void>;
  reload: () => void;
}

export const startEditions = async (
  versions: readonly ('draft' | 'published')[],
  startRun: (version: 'draft' | 'published') => Promise<unknown>,
  onStarted: () => void,
) => {
  let started = false;
  try {
    for (const version of versions) {
      await startRun(version);
      started = true;
    }
  } finally {
    if (started) onStarted();
  }
};

export const useQualityStore = (): QualityStore => {
  const t = useT();
  const { api, tenant, id, isNew, live, inUseVersion, draftRevision, changes } = useServiceV3();
  const [round, setRound] = useState(0);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [startedOn, setStartedOn] = useState<object>();
  const [startError, setStartError] = useState<string>();
  const [trace, setTrace] = useState(false);
  const owner = `${tenant}/${id}`;
  const [state] = useAsync(
    async (signal) => {
      if (!live || isNew) return { owner, runs: [], sets: [] };
      const [runs, sets] = await Promise.all([
        api.quality.runs(tenant, id, signal),
        api.quality.testSets(tenant, id, signal),
      ]);
      return { owner, runs, sets };
    },
    [api, tenant, id, live, isNew, round],
    { keepPreviousFor: owner },
  );
  const [gateState] = useAsync(
    async (signal) =>
      live && !isNew
        ? (await api.configList(`/tenants/${encodeURIComponent(tenant)}/gates`, signal)).data
        : [],
    [api, tenant, live, isNew],
  );
  const [sinkState] = useAsync(
    (signal) =>
      live && !isNew ? api.tracing.list(tenant, signal).catch(() => []) : Promise.resolve([]),
    [api, tenant, live, isNew],
  );
  const sink =
    sinkState.status === 'ready'
      ? sinkState.data.find((c) => !c.removing && c.services.includes(id))
      : undefined;
  const data = state.status === 'ready' && state.data.owner === owner ? state.data : undefined;
  const runs = data?.runs ?? [];
  const sets = data?.sets ?? [];
  const running = runs.find(active);
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setRound((r) => r + 1), pollMs);
    return () => clearTimeout(timer);
  }, [running, round]);
  const comparison = compareEditions(runs, inUseVersion, draftRevision);
  const testSet = sets.find((s) => s.id === comparison.testSet) ?? sets[0];
  const hasDraft = changes.length > 0;
  const needsInUseOn = (set: ServiceTestSet | undefined) =>
    hasDraft &&
    inUseVersion !== undefined &&
    !completedRuns(runs).some((r) => r.version === inUseVersion && r.testSet === set?.id);
  const sidesFor = (set: ServiceTestSet | undefined) => (needsInUseOn(set) ? 2 : 1);
  const versionsFor = (set: ServiceTestSet | undefined) => [
    hasDraft ? ('draft' as const) : ('published' as const),
    ...(needsInUseOn(set) ? (['published'] as const) : []),
  ];
  const checked = sink && testSet ? versionsFor(testSet) : [];
  const [sendingState] = useAsync(
    (signal) =>
      Promise.all(
        checked.map((version) =>
          api.quality
            .sending(tenant, id, version, testSet?.id ?? '', signal)
            .catch(() => undefined),
        ),
      ),
    [api, tenant, id, testSet?.id, sink?.id, checked.join()],
  );
  const plans = sendingState.status === 'ready' ? sendingState.data : [];
  const sendingJudges = [...new Set(plans.flatMap((p) => p?.judges.map((j) => j.name) ?? []))].join(
    ', ',
  );
  const refused = plans
    .map((plan) => sendingRefusal(t, plan, sendingJudges))
    .find((text) => text !== undefined);
  const traced = trace && sink !== undefined;

  const reloading = startedOn !== undefined && startedOn === data;
  const start = async (chosen?: ServiceTestSet) => {
    const set = chosen ?? testSet;
    if (!set || startingRef.current || reloading || running || (traced && refused)) return;
    startingRef.current = true;
    setStarting(true);
    setStartError(undefined);
    try {
      const reason = t('v3Quality.runReason', { name: set.name });
      await startEditions(
        versionsFor(set),
        (version) =>
          api.quality.startRun(
            tenant,
            id,
            { testSet: set.id, version, ...(traced ? { trace: true } : {}) },
            reason,
          ),
        () => {
          setTrace(false);
          setStartedOn(data);
          setRound((r) => r + 1);
        },
      );
    } catch (error) {
      setStartError(problemTitle(error, t));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  };

  return {
    ready: data !== undefined,
    failed: state.status === 'error' && data === undefined,
    runs,
    sets,
    gates: gateState.status === 'ready' ? gateState.data : [],
    comparison,
    testSet,
    running,
    sidesFor,
    starting: starting || reloading,
    startError,
    sink,
    trace: traced,
    setTrace,
    sendingJudges,
    refused: traced ? refused : undefined,
    start,
    reload: () => setRound((r) => r + 1),
  };
};
