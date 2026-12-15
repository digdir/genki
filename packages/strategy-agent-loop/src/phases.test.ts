import { hasSettingPath } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { agentLoopConfig } from './index.js';
import { agentLoopPhases } from './phases.js';
import { promptSectionIds } from './prompts.js';
import { builtinToolNames } from './tools.js';

const schema = z.toJSONSchema(agentLoopConfig, { unrepresentable: 'any' }) as Record<
  string,
  unknown
>;

describe('the agent-loop phases', () => {
  it('has the four phases plan, search and read, assess and answer, in that order', () => {
    expect(agentLoopPhases.map((p) => p.id)).toEqual(['plan', 'search-read', 'assess', 'answer']);
  });

  it('each phase names the settings that tune it, and each setting exists in the config', () => {
    for (const phase of agentLoopPhases) {
      expect(phase.settings.length, phase.id).toBeGreaterThan(0);
      const missing = phase.settings.filter((path) => !hasSettingPath(schema, path));
      expect(missing, phase.id).toEqual([]);
    }
  });

  it('every config setting tunes exactly one phase', () => {
    const named = agentLoopPhases.flatMap((p) => p.settings);
    const tops = Object.keys(agentLoopConfig.shape);

    expect(new Set(named).size).toBe(named.length);
    expect(tops.filter((key) => !named.some((path) => path.split('.')[0] === key))).toEqual([]);
  });

  it('each phase instructions point at a prompt section or prompt among its own settings', () => {
    for (const phase of agentLoopPhases.filter((p) => p.instructions)) {
      expect(phase.settings, phase.id).toContain(phase.instructions);
    }
    const sections = agentLoopPhases
      .flatMap((p) => p.settings)
      .filter((s) => s.startsWith('promptSections.'));
    expect(sections.map((s) => s.split('.')[1]).sort()).toEqual([...promptSectionIds].sort());
  });

  it('each phase uses only built-in agent tools, and every built-in tool belongs to a phase', () => {
    const tools = agentLoopPhases.flatMap((p) => p.tools);

    expect(tools.filter((t) => !(builtinToolNames as readonly string[]).includes(t))).toEqual([]);
    expect([...tools].sort()).toEqual([...builtinToolNames].sort());
  });

  const modelsOf = (id: string) => agentLoopPhases.find((p) => p.id === id)?.models;

  it('the plan phase names the planner model, which falls back to the primary', () => {
    expect(modelsOf('plan')).toContainEqual({ use: 'planner', fallback: 'primary' });
  });

  it('the assess phase names the judge, and the verifier that falls back to the judge', () => {
    expect(modelsOf('assess')).toEqual([
      { use: 'judge', fallback: 'primary' },
      { use: 'verifier', fallback: 'judge' },
    ]);
  });

  it('the answer phase names the synthesis model, and the primary for an answer when the loop runs out', () => {
    expect(modelsOf('answer')).toEqual([
      { use: 'synthesis', fallback: 'primary' },
      { use: 'primary' },
    ]);
  });
});
