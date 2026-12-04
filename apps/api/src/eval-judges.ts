import type { Principal } from '@genai/contracts';
import {
  cellSupportJudge,
  cellSupportJudgeId,
  claimSupportJudge,
  claimSupportJudgeId,
  criteriaJudge,
  criteriaJudgeId,
  type Evaluator,
} from '@genai/eval';
import type { Meter, ModelChoice } from './model-choice.js';

/** Judges made per eval run, with models picked and charged for the run's tenant. */
export const runJudges =
  (choice: () => ModelChoice) =>
  (
    principal: Principal,
    run: { avoid: string[]; judgeModels?: Record<string, string> } = { avoid: [] },
  ): Map<string, Evaluator> => {
    const tenant = principal.tenant;
    if (!tenant) return new Map();
    const models = choice();
    const meter = models.meter();
    const claimMeter = models.meter();
    const usageOf = (m: Meter) => () => ({
      inputTokens: m.inputTokens,
      outputTokens: m.outputTokens,
      costMicroNok: m.costMicroNok(),
    });
    const claimModel = run.judgeModels?.['claim-support'];
    const cellModel = run.judgeModels?.['cell-support'];
    const cellMeter = models.meter();
    const pickFor = (meter: Meter) => async (writers: string[], requested?: string) => {
      const id = models.pickJudge(
        await models.usable(tenant),
        tenant,
        [...writers, ...run.avoid],
        requested,
      );
      return id ? models.judgeModel(principal, tenant, id, 'builder', meter) : undefined;
    };
    return new Map([
      [
        claimSupportJudgeId,
        claimSupportJudge(
          async (writers, requested) => {
            const id = models.pickJudge(
              await models.usable(tenant),
              tenant,
              [...writers, ...run.avoid],
              requested,
            );
            return id ? models.judgeModel(principal, tenant, id, 'builder', claimMeter) : undefined;
          },
          { ...(claimModel ? { model: claimModel } : {}), usage: usageOf(claimMeter) },
        ),
      ],
      [
        cellSupportJudgeId,
        cellSupportJudge(pickFor(cellMeter), {
          ...(cellModel ? { model: cellModel } : {}),
          usage: usageOf(cellMeter),
        }),
      ],
      [
        criteriaJudgeId,
        criteriaJudge(async (writers) => {
          const id = models.pickJudge(await models.usable(tenant), tenant, [
            ...writers,
            ...run.avoid,
          ]);
          return id ? models.judgeModel(principal, tenant, id, 'builder', meter) : undefined;
        }, usageOf(meter)),
      ],
    ]);
  };
