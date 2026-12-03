import { describe, expect, it } from 'vitest';
import { phaseGroups } from './phase-settings';

describe('phaseGroups', () => {
  it('puts each agent-loop setting under the phase it tunes and the unknown ones under other settings', () => {
    const { groups, rest } = phaseGroups('agent-loop', 4, [
      'maxIterations',
      'evaluatorTemperature',
      'synthesisMaxTokens',
      'somethingNew',
    ]);
    expect(groups).toEqual([
      [],
      ['maxIterations'],
      ['evaluatorTemperature'],
      ['synthesisMaxTokens'],
    ]);
    expect(rest).toEqual(['somethingNew']);
  });

  it('leaves every setting under other settings for a strategy without a phase map', () => {
    expect(phaseGroups('single-pass', 2, ['temperature'])).toEqual({
      groups: [[], []],
      rest: ['temperature'],
    });
  });
});
