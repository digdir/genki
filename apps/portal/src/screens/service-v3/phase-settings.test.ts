import { describe, expect, it } from 'vitest';
import { phaseModelIds } from '../../data/strategies';
import { platformStrategies } from '../../mock/strategies';
import { phaseGroups } from './phase-settings';

describe('phaseModelIds', () => {
  it('names the model a phase calls: the role when set, else its fallback, else the primary', () => {
    const model = { primary: 'gpt', roles: { judge: 'judge-model' } };
    expect(
      phaseModelIds(
        [
          { use: 'judge', fallback: 'primary' },
          { use: 'verifier', fallback: 'judge' },
        ],
        model,
      ),
    ).toEqual(['judge-model']);
    expect(phaseModelIds([{ use: 'planner', fallback: 'primary' }], model)).toEqual(['gpt']);
    expect(phaseModelIds([{ use: 'synthesis' }], model)).toEqual(['gpt']);
  });
});

describe('phaseGroups', () => {
  const agentLoop = platformStrategies.find((s) => s.id === 'agent-loop')?.phases;

  it('puts each setting under the one phase whose API settings name it, and the rest under other settings', () => {
    const { groups, rest } = phaseGroups(agentLoop, 4, [
      'maxIterations',
      'budget',
      'evaluatorTemperature',
      'synthesisMaxTokens',
      'somethingNew',
    ]);
    expect(groups).toEqual([
      ['maxIterations'],
      ['budget'],
      ['evaluatorTemperature'],
      ['synthesisMaxTokens'],
    ]);
    expect(rest).toEqual(['somethingNew']);
  });

  it('leaves a setting that tunes several phases under other settings', () => {
    const { groups, rest } = phaseGroups(agentLoop, 4, ['promptSections']);
    expect(groups.flat()).toEqual([]);
    expect(rest).toEqual(['promptSections']);
  });

  it('leaves every setting under other settings for a strategy without a phase map', () => {
    expect(phaseGroups(undefined, 2, ['temperature'])).toEqual({
      groups: [[], []],
      rest: ['temperature'],
    });
  });
});
