import { figuresPart, type Figure, type Part } from '@genai/contracts';
import {
  pairwiseJudge,
  type EvalContext,
  type JudgeModel,
  type PairwiseVerdict,
} from './evaluators.js';
import { bundledJudge } from './judges.js';
import type { Observation } from './observe.js';
import { researchChecks, researchChecksVersion, researchMetrics } from './research.js';
import type { Score, TestCase, TestSet } from './schema.js';
import { percentile } from './stats.js';

export interface Arm {
  id: string;
  model: string;
  mode?: string;
}

export interface ArmCase {
  set: TestSet;
  testCase: TestCase;
}

export interface ArmsPlan {
  cases: ArmCase[];
  repeats: number;
  pairwise: boolean;
}

export const smokeCaseCount = 8;
export const fullRepeats = 3;

export const armUnitKr = {
  baseline: { low: 1.5, expected: 3, high: 8.6 },
  candidate: { low: 1, expected: 1.5, high: 3.4 },
  pairwise: { low: 0.3, expected: 0.45, high: 0.6 },
} as const;

export const planArms = (
  sets: TestSet[],
  options: { smoke: boolean; repeats?: number; pairwise: boolean },
): ArmsPlan => {
  const all = sets.flatMap((set) => set.spec.cases.map((testCase) => ({ set, testCase })));
  const cases = options.smoke
    ? all.filter((c) => c.testCase.tags.includes('smoke')).slice(0, smokeCaseCount)
    : all;
  const repeats = options.repeats ?? (options.smoke ? 1 : fullRepeats);
  if (cases.length === 0) throw new Error('no cases to run');
  if (!Number.isInteger(repeats) || repeats < 1)
    throw new Error('repeats must be a positive integer');
  return { cases, repeats, pairwise: options.pairwise };
};

export interface CostRange {
  low: number;
  expected: number;
  high: number;
}

export interface CostEstimate extends CostRange {
  baseline: CostRange;
  candidate: CostRange;
  pairwise: CostRange;
}

const times = (n: number, unit: CostRange): CostRange => ({
  low: Math.round(n * unit.low),
  expected: Math.round(n * unit.expected),
  high: Math.round(n * unit.high),
});

export const turnsOf = (testCase: TestCase) => 1 + (testCase.thread?.length ?? 0);

export const estimateArmsCost = (plan: ArmsPlan): CostEstimate => {
  const pairs = plan.cases.length * plan.repeats;
  const answers = plan.cases.reduce((n, c) => n + turnsOf(c.testCase), 0) * plan.repeats;
  const baseline = times(answers, armUnitKr.baseline);
  const candidate = times(answers, armUnitKr.candidate);
  const pairwise = times(plan.pairwise ? pairs : 0, armUnitKr.pairwise);
  return {
    low: baseline.low + candidate.low + pairwise.low,
    expected: baseline.expected + candidate.expected + pairwise.expected,
    high: baseline.high + candidate.high + pairwise.high,
    baseline,
    candidate,
    pairwise,
  };
};

export const signTest = (wins: number, losses: number) => {
  const n = wins + losses;
  if (n === 0) return 1;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= n; k++) {
    if (k >= wins) tail += term;
    term = (term * (n - k)) / (k + 1);
  }
  return Math.min(1, tail);
};

export interface PairwiseSummary {
  candidateWins: number;
  baselineWins: number;
  ties: number;
  positionBias: number;
  pCandidateBetter: number;
  pCandidateWorse: number;
  judged: number;
  winOrTieRate: number | null;
  clearLosses: string[];
}

export const pairwiseSummary = (
  verdicts: { case: string; verdict: PairwiseVerdict }[],
): PairwiseSummary => {
  const of = (winner: PairwiseVerdict['winner']) =>
    verdicts.filter((v) => v.verdict.winner === winner);
  const candidateWins = of('candidate').length;
  const baselineWins = of('baseline').length;
  return {
    candidateWins,
    baselineWins,
    ties: of('tie').length,
    positionBias: verdicts.filter((v) => v.verdict.positionBias).length,
    pCandidateBetter: signTest(candidateWins, baselineWins),
    pCandidateWorse: signTest(baselineWins, candidateWins),
    judged: verdicts.length,
    winOrTieRate: verdicts.length === 0 ? null : (verdicts.length - baselineWins) / verdicts.length,
    clearLosses: [...new Set(of('baseline').map((v) => v.case))],
  };
};

interface ChatTable {
  columns: { key: string; label: string }[];
  rows: { cells: Record<string, { value: unknown; sources?: unknown }> }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const citedCells = (table: ChatTable) => {
  const cites: Record<string, Record<string, string[]>> = {};
  table.rows.forEach((row, r) => {
    for (const c of table.columns) {
      const sources = row.cells[c.key]?.sources;
      if (Array.isArray(sources) && sources.length > 0)
        (cites[String(r)] ??= {})[c.key] = sources.map((_, i) => String(i + 1));
    }
  });
  return cites;
};

const tableFigure = (table: ChatTable): Figure => ({
  title: { nb: 'Tabell', en: 'Table' },
  origin: 'extracted',
  table: {
    columns: table.columns.map((c) => ({ key: c.key, label: { nb: c.label, en: c.label } })),
    rows: table.rows.map((row) =>
      Object.fromEntries(
        table.columns.map((c) => {
          const value = row.cells[c.key]?.value;
          return [c.key, typeof value === 'number' || typeof value === 'string' ? value : null];
        }),
      ),
    ),
    ...(Object.keys(citedCells(table)).length > 0 ? { cites: citedCells(table) } : {}),
  },
  source: { cite: { nb: 'Svaret', en: 'The answer' } },
});

const chatTableOf = (value: unknown): ChatTable | undefined => {
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows))
    return undefined;
  const columns = value.columns.flatMap((c) =>
    isRecord(c) && typeof c.key === 'string'
      ? [{ key: c.key, label: typeof c.label === 'string' ? c.label : c.key }]
      : [],
  );
  const rows = value.rows.flatMap((r) =>
    isRecord(r) && isRecord(r.cells)
      ? [{ cells: r.cells as Record<string, { value: unknown; sources?: unknown }> }]
      : [],
  );
  return { columns, rows };
};

const markerPattern = /\[(\d+)\]/g;

const markersInText = (text: string) => [
  ...new Set([...text.matchAll(markerPattern)].map((m) => Number(m[1]))),
];

const listedMarkers = (reply: Record<string, unknown>) =>
  Array.isArray(reply.markers)
    ? new Map(
        reply.markers.flatMap((m) =>
          isRecord(m) && (typeof m.marker === 'string' || typeof m.marker === 'number')
            ? [
                [
                  Number(m.marker),
                  {
                    ...(typeof m.chunk_id === 'string' ? { chunkId: m.chunk_id } : {}),
                    ...(typeof m.document === 'string' ? { document: m.document } : {}),
                  },
                ] as const,
              ]
            : [],
        ),
      )
    : undefined;

const answerOf = (reply: Record<string, unknown>) => {
  const choice = Array.isArray(reply.choices) && isRecord(reply.choices[0]) ? reply.choices[0] : {};
  const message = isRecord(choice.message) ? choice.message : {};
  return typeof message.content === 'string' ? message.content : '';
};

export const chatObservation = (body: unknown): Observation => {
  const reply = isRecord(body) ? body : {};
  const answer = answerOf(reply);
  const table = chatTableOf(reply.table);
  const parts: Part[] = table ? [figuresPart([tableFigure(table)])] : [];
  const listed = listedMarkers(reply);
  const resolved = listed ? markersInText(answer).filter((n) => listed.has(n)) : [];
  const citations = resolved.flatMap((n) => {
    const at = listed?.get(n);
    return at && (at.chunkId !== undefined || at.document !== undefined) ? [at] : [];
  });
  return {
    answer,
    retrieved: [],
    citations,
    ...(listed ? { markers: resolved } : {}),
    ...(reply.no_answer === true ? { noAnswer: true } : {}),
    parts,
  };
};

export const unresolvedMarkers = (body: unknown): number | undefined => {
  const reply = isRecord(body) ? body : {};
  const listed = listedMarkers(reply);
  return listed ? markersInText(answerOf(reply)).filter((n) => !listed.has(n)).length : undefined;
};

export interface ChatStream {
  body: Record<string, unknown>;
  retracts: number;
}

export const readChatStream = (sse: string): ChatStream => {
  const body: Record<string, unknown> = {};
  let text = '';
  let retracts = 0;
  for (const line of sse.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (data === '' || data === '[DONE]') continue;
    const frame = JSON.parse(data) as unknown;
    if (!isRecord(frame)) continue;
    const { choices, retract, error, ...rest } = frame;
    const choice = Array.isArray(choices) && isRecord(choices[0]) ? choices[0] : {};
    if (choice.finish_reason === 'error' || isRecord(error)) {
      const failure = isRecord(error) ? (error.failure_code ?? error.code ?? error.message) : '';
      throw new Error(`the stream ended with an error${failure ? ` (${String(failure)})` : ''}`);
    }
    if (retract === true) {
      retracts += 1;
      text = '';
    }
    const delta = isRecord(choice.delta) ? choice.delta : {};
    if (typeof delta.content === 'string') text += delta.content;
    Object.assign(body, rest);
  }
  return {
    body: { ...body, choices: [{ message: { role: 'assistant', content: text } }] },
    retracts,
  };
};

export const threadQuestion = (testCase: TestCase) => {
  const question =
    typeof testCase.input === 'string' ? testCase.input : JSON.stringify(testCase.input);
  return testCase.thread
    ? `Earlier questions in the same conversation:\n${testCase.thread.map((q, i) => `${i + 1}. ${q}`).join('\n')}\n\nFollow-up question:\n${question}`
    : question;
};

const removedPattern =
  /(?<![\p{L}\d])(\d+|én|one)\s+(?:påstand(?:er)?|claims?)\s+(?:uten|without)\s+(?:støtte|support)/giu;
const notCoveredPattern = /\bdekker ikke\b|\bdo(?:es)? not cover\b/gi;

export const removedClaimsIn = (answer: string) =>
  [...answer.matchAll(removedPattern)].reduce((n, m) => {
    const count = m[1] as string;
    return n + (/^\d+$/.test(count) ? Number(count) : 1);
  }, 0);

export const citedSentencesIn = (answer: string) =>
  answer.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => /\[\d+\]/.test(sentence)).length;

export const notCoveredIn = (answer: string) => answer.match(notCoveredPattern)?.length ?? 0;

export const armMetrics = [
  researchMetrics.entityRecall,
  researchMetrics.keyFactRecall,
  researchMetrics.delivered,
] as const;

export interface ArmAnswer {
  observation: Observation;
  seconds: number;
  kr?: number;
  retracts?: number;
  unresolvedMarkers?: number;
  earlier?: Observation[];
}

export interface ArmRecord {
  arm: Arm;
  repeat: number;
  item: ArmCase;
  answer?: ArmAnswer;
  error?: string;
  scores: Score[];
  pairwise?: PairwiseVerdict;
}

export interface ArmsDeps {
  ask(arm: Arm, testCase: TestCase): Promise<ArmAnswer>;
  judge?: JudgeModel;
  record?(entry: ArmRecord): Promise<void>;
  log?(line: string): void;
}

const failedDelivery = (error: string): Score[] => [
  {
    evaluator: 'research',
    version: researchChecksVersion,
    metric: researchMetrics.delivered,
    value: 0,
    applicable: true,
    state: 'scored',
    reason: error,
  },
];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export interface ArmSummary {
  arm: Arm;
  answers: number;
  delivered: number;
  entityRecall: number | null;
  keyFactRecall: number | null;
  secondsP50: number | null;
  secondsP95: number | null;
  kr: number | null;
  counts: AnswerCounts;
}

export interface AnswerCounts {
  retracts: number | null;
  removedClaims: number;
  removedShare: number | null;
  notCovered: number;
  notCoveredTwice: number;
  unresolvedMarkers: number | null;
  followUps: { threads: number; answered: number; keptSource: number } | null;
}

const documentsOf = (o: Observation) =>
  new Set(o.citations.flatMap((c) => (c.document === undefined ? [] : [c.document])));

const answeredFollowUp = (o: Observation) =>
  o.noAnswer !== true && o.answer.trim() !== '' && notCoveredIn(o.answer) === 0;

export const answerCounts = (
  entries: { answer: ArmAnswer; declineExpected?: boolean }[],
): AnswerCounts => {
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const answers = entries.map((e) => e.answer);
  const all = answers.flatMap((a) => [...(a.earlier ?? []), a.observation]);
  const shares = all.flatMap((o) => {
    const removed = removedClaimsIn(o.answer);
    const total = removed + citedSentencesIn(o.answer);
    return total === 0 ? [] : [removed / total];
  });
  const retracts = answers.flatMap((a) => (a.retracts === undefined ? [] : [a.retracts]));
  const unresolved = answers.flatMap((a) =>
    a.unresolvedMarkers === undefined ? [] : [a.unresolvedMarkers],
  );
  const threads = entries
    .filter((e) => !e.declineExpected && (e.answer.earlier?.length ?? 0) > 0)
    .map((e) => e.answer);
  return {
    retracts: retracts.length === 0 ? null : sum(retracts),
    removedClaims: sum(all.map((o) => removedClaimsIn(o.answer))),
    removedShare: meanOrNull(shares),
    notCovered: sum(all.map((o) => notCoveredIn(o.answer))),
    notCoveredTwice: all.filter((o) => notCoveredIn(o.answer) > 1).length,
    unresolvedMarkers: unresolved.length === 0 ? null : sum(unresolved),
    followUps:
      threads.length === 0
        ? null
        : {
            threads: threads.length,
            answered: threads.filter((a) => answeredFollowUp(a.observation)).length,
            keptSource: threads.filter((a) => {
              const earlier = new Set((a.earlier ?? []).flatMap((o) => [...documentsOf(o)]));
              return [...documentsOf(a.observation)].some((d) => earlier.has(d));
            }).length,
          },
  };
};

export type ArmsVerdict = 'not-worse' | 'worse' | 'not-judged';

export interface ArmsReport {
  baseline: ArmSummary;
  candidate: ArmSummary;
  entityRecallByCase: { case: string; baseline: number; candidate: number }[];
  entityRecallWorseOn: string[];
  pairwise?: PairwiseSummary;
  pairs: number;
  judgeFailures: number;
  verdict: ArmsVerdict;
  reasons: string[];
  records: ArmRecord[];
}

const valuesOf = (records: ArmRecord[], metric: string) =>
  records.flatMap((r) =>
    r.scores
      .filter((s) => s.metric === metric && typeof s.value === 'number')
      .map((s) => s.value as number),
  );

const meanOrNull = (values: number[]) =>
  values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;

const summaryOf = (arm: Arm, records: ArmRecord[]): ArmSummary => {
  const seconds = records
    .flatMap((r) => (r.answer ? [r.answer.seconds] : []))
    .sort((a, b) => a - b);
  const kr = records.flatMap((r) => (r.answer?.kr === undefined ? [] : [r.answer.kr]));
  return {
    arm,
    answers: records.length,
    delivered: valuesOf(records, researchMetrics.delivered).filter((v) => v === 1).length,
    entityRecall: meanOrNull(valuesOf(records, researchMetrics.entityRecall)),
    keyFactRecall: meanOrNull(valuesOf(records, researchMetrics.keyFactRecall)),
    secondsP50: seconds.length ? percentile(seconds, 0.5) : null,
    secondsP95: seconds.length ? percentile(seconds, 0.95) : null,
    kr: kr.length ? kr.reduce((a, b) => a + b, 0) : null,
    counts: answerCounts(
      records.flatMap((r) =>
        r.answer
          ? [
              {
                answer: r.answer,
                declineExpected: r.item.testCase.grounding === 'refusal-expected',
              },
            ]
          : [],
      ),
    ),
  };
};

export const compareArms = async (
  plan: ArmsPlan,
  arms: { baseline: Arm; candidate: Arm },
  deps: ArmsDeps,
  ctx: EvalContext,
): Promise<ArmsReport> => {
  const checks = researchChecks();
  const judge =
    plan.pairwise && deps.judge
      ? pairwiseJudge(deps.judge, bundledJudge('pairwise-preference'))
      : undefined;
  const records: ArmRecord[] = [];
  let judgeFailures = 0;
  const answer = async (arm: Arm, repeat: number, item: ArmCase): Promise<ArmRecord> => {
    try {
      const got = await deps.ask(arm, item.testCase);
      const scores = (await checks.evaluate(item.testCase, got.observation, ctx)).filter((s) =>
        (armMetrics as readonly string[]).includes(s.metric),
      );
      return { arm, repeat, item, answer: got, scores };
    } catch (error) {
      return {
        arm,
        repeat,
        item,
        error: messageOf(error),
        scores: failedDelivery(messageOf(error)),
      };
    }
  };
  for (let repeat = 0; repeat < plan.repeats; repeat++)
    for (const item of plan.cases) {
      const [a, b] = await Promise.all([
        answer(arms.baseline, repeat, item),
        answer(arms.candidate, repeat, item),
      ]);
      if (judge && a.answer && b.answer)
        try {
          b.pairwise = await judge(
            item.testCase.thread
              ? { ...item.testCase, input: threadQuestion(item.testCase) }
              : item.testCase,
            a.answer.observation,
            b.answer.observation,
            ctx,
          );
        } catch (error) {
          judgeFailures += 1;
          deps.log?.(`${item.testCase.id} #${repeat + 1}: pairwise failed (${messageOf(error)})`);
        }
      for (const r of [a, b]) {
        records.push(r);
        try {
          await deps.record?.(r);
        } catch (error) {
          deps.log?.(`${item.testCase.id} #${repeat + 1}: recording failed (${messageOf(error)})`);
        }
      }
      deps.log?.(
        `${item.testCase.id} #${repeat + 1}: ${[a, b]
          .map(
            (r) => `${r.arm.id} ${r.error ? `failed (${r.error})` : `${r.answer?.seconds ?? 0}s`}`,
          )
          .join(', ')}${b.pairwise ? `, pairwise ${b.pairwise.winner}` : ''}`,
      );
    }
  const of = (arm: Arm) => records.filter((r) => r.arm === arm);
  const recallOf = (arm: Arm, id: string) =>
    meanOrNull(
      valuesOf(
        of(arm).filter((r) => r.item.testCase.id === id),
        researchMetrics.entityRecall,
      ),
    );
  const entityRecallByCase = [...new Set(plan.cases.map((c) => c.testCase.id))].flatMap((id) => {
    const baseline = recallOf(arms.baseline, id);
    const candidate = recallOf(arms.candidate, id);
    return baseline === null || candidate === null ? [] : [{ case: id, baseline, candidate }];
  });
  const entityRecallWorseOn = entityRecallByCase
    .filter((c) => c.candidate < c.baseline)
    .map((c) => c.case);
  const baseline = summaryOf(arms.baseline, of(arms.baseline));
  const candidate = summaryOf(arms.candidate, of(arms.candidate));
  const verdicts = of(arms.candidate).flatMap((r) =>
    r.pairwise ? [{ case: r.item.testCase.id, verdict: r.pairwise }] : [],
  );
  const pairwise = judge ? pairwiseSummary(verdicts) : undefined;
  const pairs = plan.cases.length * plan.repeats;
  const reasons = [
    ...(candidate.delivered < candidate.answers
      ? [`${arms.candidate.id} delivered ${candidate.delivered} of ${candidate.answers} answers`]
      : []),
    ...(entityRecallWorseOn.length > 0
      ? [`${arms.candidate.id} has lower entity recall on: ${entityRecallWorseOn.join(', ')}`]
      : []),
    ...(pairwise && pairwise.winOrTieRate !== null && pairwise.winOrTieRate < 0.5
      ? [`${arms.candidate.id} wins or ties ${Math.round(pairwise.winOrTieRate * 100)} % of pairs`]
      : []),
    ...(pairwise && pairwise.clearLosses.length > 0
      ? [`both orders preferred ${arms.baseline.id} on: ${pairwise.clearLosses.join(', ')}`]
      : []),
  ];
  return {
    baseline,
    candidate,
    entityRecallByCase,
    entityRecallWorseOn,
    ...(pairwise ? { pairwise } : {}),
    pairs,
    judgeFailures,
    verdict:
      plan.pairwise && verdicts.length === 0
        ? 'not-judged'
        : reasons.length === 0
          ? 'not-worse'
          : 'worse',
    reasons,
    records,
  };
};

const shown = (value: number | null, digits = 2) =>
  value === null ? 'n/a' : value.toFixed(digits);

const countsLine = (c: AnswerCounts) =>
  [
    `retracts ${c.retracts ?? 'n/a'}`,
    `removed claims ${c.removedClaims} (share ${shown(c.removedShare)})`,
    `«dekker ikke» ${c.notCovered} (${c.notCoveredTwice} answers more than once)`,
    `unresolved [N] ${c.unresolvedMarkers ?? 'n/a'}`,
    ...(c.followUps
      ? [
          `follow-ups answered ${c.followUps.answered}/${c.followUps.threads}, kept a cited document ${c.followUps.keptSource}/${c.followUps.threads}`,
        ]
      : []),
  ].join(', ');

export const armsReportLines = (report: ArmsReport): string[] => [
  ...[report.baseline, report.candidate].map(
    (s) =>
      `${s.arm.id}: delivered ${s.delivered}/${s.answers}, entity recall ${shown(s.entityRecall)}, key-fact recall ${shown(s.keyFactRecall)}, seconds p50 ${shown(s.secondsP50, 0)} p95 ${shown(s.secondsP95, 0)}${s.kr === null ? '' : `, ${s.kr.toFixed(2)} kr`}`,
  ),
  ...[report.baseline, report.candidate].map((s) => `  ${s.arm.id} ${countsLine(s.counts)}`),
  ...report.entityRecallByCase.map(
    (c) => `  ${c.case}: entity recall ${c.baseline.toFixed(2)} -> ${c.candidate.toFixed(2)}`,
  ),
  ...(report.pairwise
    ? [
        `pairwise: judged ${report.pairwise.judged} of ${report.pairs} pairs${report.judgeFailures > 0 ? ` (${report.judgeFailures} failed)` : ''}; ${report.candidate.arm.id} wins ${report.pairwise.candidateWins}, ${report.baseline.arm.id} wins ${report.pairwise.baselineWins}, ties dropped ${report.pairwise.ties} (position bias ${report.pairwise.positionBias}); sign test p(better) ${report.pairwise.pCandidateBetter.toFixed(3)}, p(worse) ${report.pairwise.pCandidateWorse.toFixed(3)}`,
      ]
    : ['pairwise: not run']),
  report.verdict === 'not-judged'
    ? `${report.candidate.arm.id} is not judged: no pair of ${report.pairs} was judged${report.reasons.length > 0 ? `; also seen: ${report.reasons.join('; ')}` : ''}`
    : report.verdict === 'not-worse'
      ? `${report.candidate.arm.id} is not worse than ${report.baseline.arm.id}`
      : `${report.candidate.arm.id} is worse than ${report.baseline.arm.id}: ${report.reasons.join('; ')}`,
];

export const verdictExitCode: Record<ArmsVerdict, number> = {
  'not-worse': 0,
  worse: 1,
  'not-judged': 3,
};

export const familyOf = (model: string) => {
  const id = model.toLowerCase();
  if (id.includes('claude')) return 'anthropic';
  if (id.includes('gpt') || id.includes('openai') || /\bo\d/.test(id)) return 'openai';
  if (id.includes('mistral')) return 'mistral';
  if (id.includes('llama')) return 'meta';
  if (id.includes('gemini')) return 'google';
  if (id.includes('cohere') || id.includes('command')) return 'cohere';
  return id.split('/')[0] ?? id;
};

export interface ArmsOptions {
  testSets: string[];
  smoke: boolean;
  repeats?: number;
  service: string;
  baseline: Arm;
  candidate: Arm;
  served: string[];
  judge?: { model: string; family: string; url: string };
  genkiUrl: string;
  runName: string;
  modeCapKr: number;
  yes: boolean;
}

export const defaultArmsTestSets = [
  'packages/eval/testsets/ka-research-comparison.yaml',
  'packages/eval/testsets/ka-research.yaml',
];

export const parseArmsArgs = (argv: string[], today: string): ArmsOptions => {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!arg.startsWith('--')) throw new Error(`unexpected argument ${arg}`);
    const name = arg.slice(2);
    if (['yes', 'smoke', 'no-pairwise'].includes(name)) {
      flags.add(name);
      continue;
    }
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    values.set(name, [...(values.get(name) ?? []), value]);
  }
  const known = [
    'test-set',
    'repeats',
    'service',
    'baseline-variant',
    'candidate-variant',
    'candidate-mode',
    'served',
    'judge-model',
    'judge-family',
    'judge-url',
    'genki-url',
    'run-name',
    'mode-cap-kr',
  ];
  for (const name of values.keys())
    if (!known.includes(name)) throw new Error(`unknown flag --${name}`);
  const one = (name: string) => values.get(name)?.at(-1);
  const service = one('service') ?? 'ka-agent-test';
  const genkiUrl = one('genki-url') ?? 'https://api.genki.digdir.cloud';
  const judgeModel = one('judge-model');
  if (!flags.has('no-pairwise') && !judgeModel)
    throw new Error('name a judge with --judge-model and --judge-family, or pass --no-pairwise');
  const repeats = one('repeats');
  const smoke = flags.has('smoke');
  const candidateMode = one('candidate-mode') ?? 'research';
  return {
    testSets: values.get('test-set') ?? defaultArmsTestSets,
    smoke,
    ...(repeats === undefined ? {} : { repeats: Number(repeats) }),
    service,
    baseline: { id: 'baseline', model: `${service}__${one('baseline-variant') ?? 'ka-today'}` },
    candidate: {
      id: 'candidate',
      model: `${service}__${one('candidate-variant') ?? 'default'}`,
      ...(candidateMode === 'none' ? {} : { mode: candidateMode }),
    },
    served: (one('served') ?? 'foundry-claude/claude-opus-5-5,foundry-openai/gpt-5.4-mini').split(
      ',',
    ),
    ...(judgeModel && !flags.has('no-pairwise')
      ? {
          judge: {
            model: judgeModel,
            family: one('judge-family') ?? familyOf(judgeModel),
            url: one('judge-url') ?? genkiUrl,
          },
        }
      : {}),
    genkiUrl,
    runName: one('run-name') ?? `arms-${today}${smoke ? '-smoke' : ''}`,
    modeCapKr: Number(one('mode-cap-kr') ?? 100),
    yes: flags.has('yes'),
  };
};

export interface ArmsIo {
  out(line: string): void;
  err(line: string): void;
}

const threadTurns = (plan: ArmsPlan) => plan.cases.reduce((n, c) => n + turnsOf(c.testCase), 0);

export const armsPreamble = (options: ArmsOptions, plan: ArmsPlan, cost: CostEstimate) => [
  `${options.smoke ? 'smoke' : 'full'} run ${options.runName}: ${plan.cases.length} cases x ${plan.repeats} repeats on ${options.service}${threadTurns(plan) > plan.cases.length ? `, ${threadTurns(plan)} turns per arm and repeat` : ''}`,
  `  baseline: ${options.baseline.model}`,
  `  candidate: ${options.candidate.model} in mode ${options.candidate.mode ?? 'none'}`,
  `  pairwise: ${options.judge ? `${options.judge.model} (${options.judge.family}), both orders, ties dropped` : 'off'}`,
  `estimated cost: about ${cost.expected} kr (${cost.low} to ${cost.high} kr): baseline ${cost.baseline.expected}, candidate ${cost.candidate.expected}, pairwise ${cost.pairwise.expected}`,
  ...(options.candidate.mode && cost.candidate.high > options.modeCapKr
    ? [
        `warning: the candidate may spend up to ${cost.candidate.high} kr in mode ${options.candidate.mode}, above its cap of ${options.modeCapKr} kr per login a month; runs past the cap are refused`,
      ]
    : []),
];

export type ListModels = (url: string) => Promise<string[]>;

export const missingModelsMessage = async (
  options: ArmsOptions,
  listModels: ListModels,
): Promise<string | undefined> => {
  const wanted = new Map<string, string[]>([
    [options.genkiUrl, [options.baseline.model, options.candidate.model]],
  ]);
  if (options.judge)
    wanted.set(options.judge.url, [...(wanted.get(options.judge.url) ?? []), options.judge.model]);
  const problems: string[] = [];
  for (const [url, models] of wanted) {
    const listed = await listModels(url);
    const missing = models.filter((model) => !listed.includes(model));
    if (missing.length > 0)
      problems.push(
        `${url}/v1/models does not list ${missing.join(', ')}; it lists: ${listed.join(', ') || 'nothing'}`,
      );
  }
  return problems.length === 0 ? undefined : problems.join('\n');
};

export const judgeApiKey = (
  judgeUrl: string,
  genkiUrl: string,
  keys: { genki?: string | undefined; judge?: string | undefined },
) => {
  const key = judgeUrl === genkiUrl ? (keys.judge ?? keys.genki) : keys.judge;
  if (!key)
    throw new Error(
      judgeUrl === genkiUrl
        ? 'GENKI_API_KEY is not set'
        : `JUDGE_API_KEY is not set; the genki key is never sent to ${judgeUrl}`,
    );
  return key;
};

export const judgeFamilyClash = (options: ArmsOptions) =>
  options.judge !== undefined && options.served.map(familyOf).includes(options.judge.family);

export const runArmsCli = async (
  argv: string[],
  io: ArmsIo,
  load: (file: string) => TestSet,
  connect: (options: ArmsOptions) => ArmsDeps,
  listModels: (options: ArmsOptions) => ListModels,
  today: string,
): Promise<number> => {
  let options: ArmsOptions;
  let plan: ArmsPlan;
  try {
    options = parseArmsArgs(argv, today);
    plan = planArms(options.testSets.map(load), {
      smoke: options.smoke,
      ...(options.repeats === undefined ? {} : { repeats: options.repeats }),
      pairwise: options.judge !== undefined,
    });
  } catch (error) {
    io.err(messageOf(error));
    return 2;
  }
  const cost = estimateArmsCost(plan);
  for (const line of armsPreamble(options, plan, cost)) io.out(line);
  if (judgeFamilyClash(options)) {
    io.err(
      `the judge ${options.judge?.model} is of the same family as a model under test (${options.served.join(', ')}); pick a judge of another family`,
    );
    return 1;
  }
  let missing: string | undefined;
  try {
    missing = await missingModelsMessage(options, listModels(options));
  } catch (error) {
    io.err(`could not list models: ${messageOf(error)}`);
    return 2;
  }
  if (missing) {
    io.err(missing);
    return 2;
  }
  if (!options.yes) {
    io.err(`Nothing ran. Add --yes to spend about ${cost.expected} kr on live model calls.`);
    return 2;
  }
  const deps = connect(options);
  const ctx: EvalContext = { servedModels: options.served, modelFamily: familyOf };
  const report = await compareArms(
    plan,
    { baseline: options.baseline, candidate: options.candidate },
    deps,
    ctx,
  );
  for (const line of armsReportLines(report)) io.out(line);
  return verdictExitCode[report.verdict];
};
