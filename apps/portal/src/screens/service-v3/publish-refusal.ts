interface Problem {
  path: string;
  message: string;
}

export const isGateProblem = (p: Problem) => p.path.startsWith('spec.evaluation');

/** The ids of the gates a refusal names; undefined when no gate refused. */
export const refusedGateIds = (problems: readonly Problem[]): string[] | undefined => {
  const refusals = problems.filter(isGateProblem);
  if (!refusals.length) return undefined;
  return [
    ...new Set(
      refusals.flatMap(
        (p) =>
          /\(([^)]*)\)/
            .exec(p.message)?.[1]
            ?.split(',')
            .map((id) => id.trim())
            .filter(Boolean) ?? [],
      ),
    ),
  ];
};
