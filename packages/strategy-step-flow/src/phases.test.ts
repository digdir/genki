import type { FlowStep } from '@genai/definitions';
import { describe, expect, it } from 'vitest';
import { builtinBlocks } from './builtins.js';
import { stepFlowPhases } from './phases.js';

const phasesOf = (steps: FlowStep[]) => stepFlowPhases(steps, builtinBlocks(), () => undefined);

describe('stepFlowPhases', () => {
  it('a repeat step is one phase that repeats and names the tools of the steps inside it', () => {
    const [phase] = phasesOf([
      {
        id: 'refine',
        repeat: {
          until: '{{ steps.check.output.done }}',
          max: 3,
          steps: [
            { id: 'look-up', block: 'tool@1', params: { tool: 'case-lookup' } },
            { id: 'check', block: 'model@1', params: { system: '{{ settings.tone }}' } },
          ],
        },
      },
    ]);

    expect(phase).toMatchObject({
      id: 'refine',
      repeats: true,
      tools: ['case-lookup'],
      description: {
        nb: 'Gjentar stegene sine til betingelsen holder.',
        en: 'Repeats its steps until the condition holds.',
      },
      settings: ['settings.tone'],
    });
  });

  it('an agent step names every model the agent loop calls', () => {
    const [phase] = phasesOf([{ id: 'answer', block: 'agent@1' }]);

    expect(phase?.models?.map((m) => m.use)).toEqual([
      'primary',
      'planner',
      'judge',
      'verifier',
      'synthesis',
    ]);
  });
});
