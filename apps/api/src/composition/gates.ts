import { type Gate, researchGates, answerGates } from '@genai/eval';

export const serviceRequirement = (resource: string) => ({
  resource,
  action: 'use-services',
  scope: 'legacy:query',
});

export interface ServiceRequirementShape {
  resource: string;
  action: string;
  scope?: string;
}

export const defaultGates = new Map<string, Gate>([
  [
    'klarsprak-overall',
    {
      id: 'klarsprak-overall',
      metric: 'klarsprak.overall',
      kind: 'threshold',
      threshold: 0.6,
      maxRegression: 0,
      perTag: false,
      split: 'validation',
    } as Gate,
  ],
  [
    'nynorsk-chrf',
    {
      id: 'nynorsk-chrf',
      metric: 'nynorsk.chrf',
      kind: 'threshold',
      threshold: 0.5,
      maxRegression: 0,
      perTag: false,
      split: 'validation',
    } as Gate,
  ],
  [
    'recall-at-10',
    {
      id: 'recall-at-10',
      metric: 'recall@10',
      kind: 'no-regression',
      maxRegression: 0.05,
      perTag: false,
      split: 'validation',
    } as Gate,
  ],
  [
    'no-tag-regression',
    {
      id: 'no-tag-regression',
      metric: 'answer-pattern',
      kind: 'no-regression',
      maxRegression: 0.05,
      perTag: true,
      split: 'validation',
    } as Gate,
  ],
  ...(['claim-support', 'citation-precision'] as const).map((metric): [string, Gate] => [
    `${metric}-no-decrease`,
    {
      id: `${metric}-no-decrease`,
      metric: `judge.${metric}`,
      kind: 'no-decrease',
      maxRegression: 0,
      perTag: false,
      split: 'validation',
      mode: 'report',
    } as Gate,
  ]),
  ...researchGates,
  ...answerGates,
]);

export interface EarlierPass {
  sameAnswersAs: number;
  subject: string;
  runs: { testSet: string; run: string }[];
  gates: { gate: string; testSet: string; pass: boolean }[];
}

export const earlierPassReason = (pass: EarlierPass) =>
  `no new quality run: same answers as version ${pass.sameAnswersAs}; runs ${pass.runs
    .map((r) => `${r.run} (${r.testSet})`)
    .join(', ')}; gates ${pass.gates
    .map((g) => `${g.gate} on ${g.testSet}: ${g.pass ? 'pass' : 'fail'}`)
    .join(', ')}`;

/** A Langfuse judge is advisory (ADR 0040): no gate may read its metric. */
export const advisoryGate = (gate: string, metric: string | undefined) => {
  const judge = /^langfuse:([^/]+)\/(.+)$/.exec(metric ?? '');
  return judge
    ? `the gate ${gate} reads the Langfuse judge ${judge[2]} on the connection ${judge[1]}, which is advisory and never blocks a publish`
    : undefined;
};
