import { describe, expect, it } from 'vitest';
import type { ServiceDefinition } from './data/service-definition';
import {
  estimatePerAnswer,
  listCostPerAnswer,
  typicalAnswerTokens,
  typicalTokensFor,
} from './model-cost';

const price = { inputPerThousand: 0.02, outputPerThousand: 0.1 };

const service = (strategy: string, datasets: number) =>
  ({
    spec: {
      strategy: { id: strategy, version: 1, config: {} },
      knowledge: { datasets: Array.from({ length: datasets }, (_, i) => ({ dataset: `d${i}` })) },
    },
  }) as unknown as ServiceDefinition;

describe('listCostPerAnswer', () => {
  it('prices the tokens a run used at the list price per thousand', () => {
    expect(listCostPerAnswer(price, { input: 2000, output: 500 })).toBeCloseTo(0.09);
  });

  it('prices a typical answer when the tokens are not known', () => {
    expect(listCostPerAnswer(price)).toBe(listCostPerAnswer(price, typicalAnswerTokens));
  });
});

describe('typicalTokensFor', () => {
  it('an agent searching in rounds reads more than a one-search recipe, which reads more than a service without sources', () => {
    const agent = typicalTokensFor(service('agent-loop', 1)).input;
    const recipe = typicalTokensFor(service('step-flow', 1)).input;
    const direct = typicalTokensFor(service('step-flow', 0)).input;
    expect(agent).toBeGreaterThan(recipe);
    expect(recipe).toBeGreaterThan(direct);
  });

  it('estimates per answer in whole øre', () => {
    const value = estimatePerAnswer(price, service('agent-loop', 1));
    expect(Math.round(value * 100) / 100).toBe(value);
  });
});
