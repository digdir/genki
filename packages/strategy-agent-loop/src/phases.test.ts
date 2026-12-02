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

  it('only the assess phase judges and only the answer phase answers', () => {
    expect(Object.fromEntries(agentLoopPhases.map((p) => [p.id, p.modelRole]))).toEqual({
      plan: 'planning',
      'search-read': 'planning',
      assess: 'judging',
      answer: 'answering',
    });
  });
});
