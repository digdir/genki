import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../api';
import type { ServiceCase, ServiceTestSet } from '../../api/quality';

export interface TestQuestion {
  input: string;
  set: string;
  caseId: string;
}

export type TestQuestions =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; sets: ServiceTestSet[]; questions: TestQuestion[] };

export const questionsOf = (sets: { set: ServiceTestSet; cases: ServiceCase[] }[]) => {
  const seen = new Set<string>();
  const out: TestQuestion[] = [];
  for (const { set, cases } of sets)
    for (const c of cases) {
      const key = c.input.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ input: c.input.trim(), set: set.id, caseId: c.id });
    }
  return out;
};

export const testSetIdFor = (service: string) =>
  `${service
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')}-testsporsmal`;

export const useTestQuestions = (
  api: ApiClient,
  tenant: string,
  service: string,
  live: boolean,
) => {
  const [state, setState] = useState<TestQuestions>({ status: 'loading' });
  const [round, setRound] = useState(0);
  const creating = useRef<{ owner: string; set: Promise<ServiceTestSet> }>(undefined);
  useEffect(() => {
    if (!live) {
      setState({ status: 'ready', sets: [], questions: [] });
      return;
    }
    const controller = new AbortController();
    const load = async () => {
      const sets = await api.quality.testSets(tenant, service, controller.signal);
      const withCases = await Promise.all(
        sets.map(async (set) => ({
          set,
          cases: await api.quality.cases(tenant, set.id, controller.signal),
        })),
      );
      return { sets, questions: questionsOf(withCases) };
    };
    load().then(
      (data) => !controller.signal.aborted && setState({ status: 'ready', ...data }),
      () => !controller.signal.aborted && setState({ status: 'error' }),
    );
    return () => controller.abort();
  }, [api, tenant, service, live, round]);

  const add = useCallback(
    async ({
      question,
      expected,
      setName,
      setReason,
      caseReason,
    }: {
      question: string;
      expected: string;
      setName: string;
      setReason: string;
      caseReason: (setName: string) => string;
    }) => {
      if (state.status !== 'ready') throw new Error('test sets not loaded');
      const owner = `${tenant}/${service}`;
      const createSet = () => {
        const set = api.quality.createTestSet(
          tenant,
          { id: testSetIdFor(service), name: setName, service },
          setReason,
        );
        creating.current = { owner, set };
        set.catch(() => {
          if (creating.current?.set === set) creating.current = undefined;
        });
        return set;
      };
      const target =
        state.sets[0] ??
        (await (creating.current?.owner === owner ? creating.current.set : createSet()));
      await api.quality.addCase(
        tenant,
        target.id,
        { input: question.trim(), expected, type: 'criteria', split: 'open' },
        caseReason(target.name),
      );
      setRound((r) => r + 1);
    },
    [api, tenant, service, state],
  );

  return { state, add };
};
