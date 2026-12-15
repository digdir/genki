import { figuresOf, type Figure } from '@genai/contracts';
import { judgeUnits, type CitedExcerpt, type ClaimUnit } from './claim-support.js';
import {
  assertOtherFamily,
  type EvalContext,
  type Evaluator,
  type JudgeModel,
} from './evaluators.js';
import type { Observation } from './observe.js';
import type { Score, TestCase, UsageSummary } from './schema.js';

export const cellSupportJudgeId = 'judge:cell-support';
export const cellSupportVersion = '1';
export const cellSupportMetric = 'judge.cell-support';

export interface FigureCellsToJudge {
  units: ClaimUnit[];
  excerpts: Map<number, CitedExcerpt>;
}

/** Every filled, cited cell of the extracted figures as a claim, with its own excerpts as markers. */
export const cellUnits = (figures: readonly Figure[], o: Observation): FigureCellsToJudge => {
  const texts = new Map<string, string>();
  for (const s of [...(o.returned ?? []), ...o.retrieved])
    if (s.chunkId && s.text && !texts.has(s.chunkId)) texts.set(s.chunkId, s.text);
  const markerOf = new Map<string, number>();
  const excerpts = new Map<number, CitedExcerpt>();
  const units: ClaimUnit[] = [];
  for (const figure of figures) {
    if (figure.origin !== 'extracted') continue;
    const [first, ...rest] = figure.table.columns;
    figure.table.rows.forEach((row, r) => {
      const name = first ? String(row[first.key] ?? '') : '';
      for (const column of rest) {
        const value = row[column.key];
        if (value === null || value === undefined || value === '') continue;
        const markers = (figure.table.cites?.[String(r)]?.[column.key] ?? []).map((id) => {
          let n = markerOf.get(id);
          if (n === undefined) {
            n = markerOf.size + 1;
            markerOf.set(id, n);
            const text = texts.get(id);
            excerpts.set(n, { marker: n, chunkId: id, ...(text ? { text } : {}) });
          }
          return n;
        });
        units.push({
          id: units.length + 1,
          text: `${column.label.nb}${name ? ` (${name})` : ''}: ${String(value)}`,
          markers,
        });
      }
    });
  }
  return { units, excerpts };
};

/** The share of an extracted table's filled cells that their own excerpts support. */
export const cellSupportJudge = (
  pick: (writers: string[], model?: string) => Promise<JudgeModel | undefined>,
  options: { model?: string; usage?: () => UsageSummary } = {},
): Evaluator => {
  let model: JudgeModel | undefined;
  const version = () => (model ? `${cellSupportVersion}+${model.id}` : cellSupportVersion);
  const score = (fields: Omit<Score, 'evaluator' | 'version' | 'metric'>): Score[] => [
    { evaluator: cellSupportJudgeId, version: version(), metric: cellSupportMetric, ...fields },
  ];
  return {
    id: cellSupportJudgeId,
    get version() {
      return version();
    },
    get judge() {
      return model ? `${cellSupportJudgeId}@${cellSupportVersion}+${model.id}` : undefined;
    },
    kind: 'model',
    ...(options.usage ? { usage: options.usage } : {}),
    evaluate: async (c: TestCase, o: Observation, ctx: EvalContext) => {
      const { units, excerpts } = cellUnits(figuresOf(o.parts ?? []), o);
      if (units.length === 0)
        return score({
          value: null,
          applicable: false,
          state: 'not-applicable',
          reason: 'the answer has no extracted table',
        });
      try {
        model = await pick(ctx.servedModels, options.model);
        if (!model)
          return score({
            value: null,
            applicable: true,
            state: 'failed',
            reason: `no judge model from another family than ${ctx.servedModels.join(', ')}`,
          });
        assertOtherFamily(model, ctx);
        const question = typeof c.input === 'string' ? c.input : JSON.stringify(c.input);
        const judged = new Map(
          (await judgeUnits(model, question, units, excerpts)).map((j) => [j.id, j]),
        );
        const failing = units.filter(
          (u) => u.markers.length === 0 || judged.get(u.id)?.verdict !== 'supported',
        );
        return score({
          value: (units.length - failing.length) / units.length,
          applicable: true,
          state: 'scored',
          details: { cells: units.length, supported: units.length - failing.length },
          ...(failing.length
            ? {
                reason: failing
                  .slice(0, 10)
                  .map((u) => u.text.slice(0, 160))
                  .join(' | '),
              }
            : {}),
        });
      } catch (error) {
        return score({
          value: null,
          applicable: true,
          state: 'failed',
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
};
