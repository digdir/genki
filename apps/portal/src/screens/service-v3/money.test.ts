import { createFormat } from '@genai/i18n';
import { describe, expect, it } from 'vitest';
import type { CatalogModel } from '../../api/models';
import type { EvalRun } from '../../api/quality';
import type { ServiceDefinition } from '../../data/service-definition';
import { translator } from '../../i18n';
import { judgeTokensFor, listCostPerAnswer, typicalTokensFor } from '../../model-cost';
import { editionCost, krText } from './money';

const cheap = { inputPerThousand: 0.01, outputPerThousand: 0.02 };
const dear = { inputPerThousand: 0.5, outputPerThousand: 1 };

const models = [
  { id: 'a/cheap', name: 'Cheap', family: 'cheap', residency: 'norway', price: cheap },
  { id: 'b/dear', name: 'Dear', family: 'dear', residency: 'eu', price: dear },
] as CatalogModel[];

const service = (model: string) =>
  ({
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: '999888777', id: 's', name: 'S', version: 1 },
    spec: {
      purpose: 'S',
      strategy: { id: 'rag', version: 1, config: {} },
      model: { primary: model },
    },
  }) as unknown as ServiceDefinition;

const run = (over: Partial<EvalRun>) =>
  ({
    id: 'r',
    status: 'completed',
    testSet: 'ts',
    startedAt: '2026-12-01T10:00:00Z',
    endedAt: '2026-12-01T10:05:00Z',
    total: 10,
    cost: 1_000_000,
    answerCost: 400_000,
    model: 'a/cheap',
    ...over,
  }) as EvalRun;

const base = {
  runs: [] as EvalRun[],
  models,
  inUseVersion: 3,
  draftRevision: 5,
  unchanged: false,
};

describe('what a run costs', () => {
  it('prices each edition with its own model', () => {
    const draft = editionCost({ ...base, definition: service('b/dear'), edition: 'draft' });
    const inUse = editionCost({ ...base, definition: service('a/cheap'), edition: 'inUse' });
    const tokens = typicalTokensFor(service('a/cheap'));
    expect(draft?.perAnswer).toBeCloseTo(listCostPerAnswer(dear, tokens));
    expect(inUse?.perAnswer).toBeCloseTo(listCostPerAnswer(cheap, tokens));
  });

  it('a list price includes the judge calls each test case makes, at the first model of another family', () => {
    const cost = editionCost({ ...base, definition: service('a/cheap'), edition: 'draft' });
    const tokens = typicalTokensFor(service('a/cheap'));
    expect(cost?.measured).toBe(false);
    expect(cost?.perCase).toBeCloseTo(
      listCostPerAnswer(cheap, tokens) + listCostPerAnswer(dear, judgeTokensFor(tokens)),
    );
  });

  it('uses a measured draft run only while the draft is as it was then', () => {
    const measured = run({ version: 'draft', draftRevision: 5 });
    const now = editionCost({
      ...base,
      runs: [measured],
      definition: service('a/cheap'),
      edition: 'draft',
    });
    const changed = editionCost({
      ...base,
      runs: [measured],
      draftRevision: 6,
      definition: service('a/cheap'),
      edition: 'draft',
    });
    expect(now).toEqual({ perAnswer: 0.04, perCase: 0.1, measured: true });
    expect(changed?.measured).toBe(false);
  });

  it('prices the draft from the in-use run when nothing has changed', () => {
    const cost = editionCost({
      ...base,
      unchanged: true,
      runs: [run({ version: 3 })],
      definition: service('a/cheap'),
      edition: 'draft',
    });
    expect(cost?.measured).toBe(true);
  });

  it('never shows 0,00 kr for a cost under one øre', () => {
    const f = createFormat('nb');
    const t = translator('nb');
    expect(krText(0.003, f, t)).toBe('under 0,01 kr');
    expect(krText(0, f, t)).not.toBe('under 0,01 kr');
  });
});
