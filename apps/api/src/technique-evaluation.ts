export interface Evaluation {
  testSets: string[];
  gates: string[];
}

export type TechniqueEvaluationOf = (
  flow: string,
) => Promise<{ testSets?: string[]; gates?: string[] } | undefined>;

const listOf = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

const serviceTechnique = (spec: { strategy?: unknown }) => {
  const strategy = spec.strategy as { id?: unknown; config?: { flow?: unknown } } | undefined;
  const flow = strategy?.config?.flow;
  return strategy?.id === 'step-flow' && typeof flow === 'string' && flow.includes('@')
    ? flow
    : undefined;
};

export const evaluationOf = async (
  spec: unknown,
  techniqueOf: TechniqueEvaluationOf,
): Promise<Evaluation> => {
  const record = (spec ?? {}) as { evaluation?: Record<string, unknown>; strategy?: unknown };
  const own = {
    testSets: listOf(record.evaluation?.testSets),
    gates: listOf(record.evaluation?.gates),
  };
  if (record.evaluation?.fromTechnique !== true) return own;
  const flow = serviceTechnique(record);
  const technique = flow ? await techniqueOf(flow) : undefined;
  if (!technique) return own;
  return {
    testSets: own.testSets.length > 0 ? own.testSets : (technique.testSets ?? []),
    gates: own.gates.length > 0 ? own.gates : (technique.gates ?? []),
  };
};
