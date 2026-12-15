import type { FlowStep, ServiceDefinition, StepFlowDefinition } from './schema.js';
import { searchesKeptDocuments } from './uploads.js';
import type { ValidationError } from './validate.js';

type StrategyRef = ServiceDefinition['spec']['strategy'];

/** A service searches something: a dataset, or the documents a person kept (ADR 0077, #1374). */
const searchesSomething = (service: ServiceDefinition) =>
  service.spec.knowledge.datasets.length > 0 || searchesKeptDocuments(service.spec);

export const missingDatasetProblems = (
  service: ServiceDefinition,
  needsDataset: (strategy: StrategyRef) => boolean,
): ValidationError[] => {
  if (searchesSomething(service)) return [];
  const strategies = [
    { strategy: service.spec.strategy, path: 'spec.strategy' },
    ...service.spec.variants.flatMap((v, i) =>
      typeof v !== 'string' && v.strategy
        ? [{ strategy: v.strategy, path: `spec.variants[${i}].strategy` }]
        : [],
    ),
  ];
  return strategies
    .filter(({ strategy }) => needsDataset(strategy))
    .map(({ strategy, path }) => ({
      path,
      message: `${strategy.id} searches a dataset, and spec.knowledge.datasets is empty`,
    }));
};

const allSteps = (steps: FlowStep[]): FlowStep[] =>
  steps.flatMap((s) => [
    s,
    ...allSteps([
      ...(s.repeat?.steps ?? []),
      ...(s.forEach?.steps ?? []),
      ...(s.cases ?? []).flatMap((c) => c.steps),
      ...(s.else ?? []),
    ]),
  ]);

export const flowDatasetProblems = async (
  service: ServiceDefinition,
  flow: StepFlowDefinition,
  ref: string,
  needsDataset: (block: string) => boolean,
  flowOf: (ref: string) => Promise<StepFlowDefinition | undefined>,
): Promise<ValidationError[]> => {
  if (searchesSomething(service)) return [];
  const seen = new Set<string>([ref]);
  const problems: ValidationError[] = [];
  const visit = async (current: StepFlowDefinition, at: string) => {
    for (const s of allSteps(current.spec.steps)) {
      if (s.block !== undefined && needsDataset(s.block))
        problems.push({
          path: 'spec.knowledge.datasets',
          message: `the step flow ${at} searches a dataset in step ${s.id} (${s.block}), and spec.knowledge.datasets is empty`,
        });
      if (s.subflow && !seen.has(s.subflow)) {
        seen.add(s.subflow);
        const sub = await flowOf(s.subflow);
        if (sub) await visit(sub, s.subflow);
      }
    }
  };
  await visit(flow, ref);
  return problems;
};
