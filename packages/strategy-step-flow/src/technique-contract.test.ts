import {
  compileTechnique,
  isTechnique,
  type FlowStep,
  type StepFlowDefinition,
} from '@genai/definitions';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtinBlocks } from './builtins.js';
import { loadDefinition } from './harness.test-utils.js';

const folder = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'apps',
  'api',
  'config',
  'local',
  'techniques',
);

const shipped = readdirSync(folder)
  .filter((name) => name.endsWith('.yaml'))
  .flatMap((name) => {
    const definition = loadDefinition(join(folder, name));
    return definition.kind === 'StepFlow' && isTechnique(definition)
      ? [{ name, flow: definition as StepFlowDefinition }]
      : [];
  });

const blocks = builtinBlocks();

const writers = new Set(['synthesize@1', 'model@1', 'refine@1']);
const checks = new Set(['source-check@1', 'cell-check@1', 'agent@2']);

const citing = (step: FlowStep) => {
  if (step.block !== 'answer@1') return false;
  const input = step.input ?? {};
  const meta = input.meta as { noAnswer?: unknown } | undefined;
  return meta?.noAnswer !== true && ('citations' in input || 'chunks' in input);
};

const children = (step: FlowStep): FlowStep[][] =>
  step.switchOn
    ? [...(step.cases ?? []).map((c) => c.steps), step.else ?? []]
    : step.forEach
      ? [step.forEach.steps]
      : step.repeat
        ? [step.repeat.steps]
        : [];

const uncheckedAnswers = (steps: FlowStep[]): string[] => {
  const found = new Set<string>();
  const walk = (list: FlowStep[], trails: string[][]): string[][] => {
    let now = trails;
    for (const step of list) {
      if (step.block) {
        now = now.map((trail) => [...trail, step.block as string]);
        if (citing(step))
          for (const trail of now) {
            const wrote = trail.findLastIndex((b) => writers.has(b));
            const checked = trail.findLastIndex((b) => checks.has(b));
            if (wrote >= 0 && checked < wrote) found.add(step.id);
          }
        continue;
      }
      const branches = children(step);
      if (branches.length === 0) continue;
      const next = branches.flatMap((branch) => walk(branch, now));
      now = [...new Map(next.map((t) => [t.join('>'), t])).values()];
    }
    return now;
  };
  walk(steps, [[]]);
  return [...found];
};

const unguardedModelSteps = (steps: FlowStep[]): string[] => {
  const found: string[] = [];
  const walk = (list: FlowStep[], inLoop: boolean) => {
    for (const step of list) {
      const block = step.block ? blocks.get(step.block) : undefined;
      if (!inLoop && block?.models?.length && step.onError === undefined) found.push(step.id);
      for (const branch of children(step)) walk(branch, inLoop || step.forEach !== undefined);
    }
  };
  walk(steps, false);
  return found;
};

const unnamedTopSteps = (steps: FlowStep[]) =>
  steps.filter((step) => !step.name?.trim()).map((step) => step.id);

const stepsOf = (flow: StepFlowDefinition, preset: string) => {
  const compiled = compileTechnique(flow, preset);
  return compiled.ok ? JSON.stringify(compiled.value.steps) : `error:${preset}`;
};

const idleChoices = (flow: StepFlowDefinition): string[] => {
  const technique = flow.spec.technique;
  if (!technique) return [];
  const declared = flow.spec.settings?.properties ?? {};
  return technique.presets.flatMap((preset) => {
    const own = stepsOf(flow, preset.id);
    const without = (change: (p: typeof preset) => typeof preset) => {
      const copy = structuredClone(flow);
      const presets = copy.spec.technique?.presets ?? [];
      const at = presets.findIndex((p) => p.id === preset.id);
      presets[at] = change(structuredClone(preset));
      return stepsOf(copy, preset.id);
    };
    const fills = Object.keys(preset.fills ?? {}).filter(
      (slot) =>
        without((p) => {
          delete p.fills?.[slot];
          return p;
        }) === own,
    );
    const settings = Object.entries(preset.settings ?? {}).filter(([key, value]) =>
      key.includes('.')
        ? without((p) => {
            delete p.settings?.[key];
            return p;
          }) === own
        : JSON.stringify((declared[key] as { default?: unknown } | undefined)?.default) ===
          JSON.stringify(value),
    );
    return [
      ...fills.map((slot) => `${preset.id}.fills.${slot}`),
      ...settings.map(([key]) => `${preset.id}.settings.${key}`),
    ];
  });
};

const known: Record<string, Record<string, string[]>> = {
  claims: {
    't-ai-overview.yaml': ['answer'],
    't-answer-briefly-with-sources.yaml': ['answer'],
    't-basic-rag.yaml': ['answer'],
    't-compare-documents.yaml': ['answer'],
    't-fact-checker.yaml': ['answer'],
    't-multi-query-rag.yaml': ['answer'],
    't-ordered-sources-answer.yaml': ['answer'],
  },
  onError: {
    'agent.yaml': ['agent'],
    'fact-check.yaml': ['retrieve', 'check'],
    'ka-agent.yaml': ['research'],
    'ka-svar.yaml': ['research'],
    'scope-router.yaml': ['route'],
    'search-only.yaml': ['retrieve'],
    'simple-answer.yaml': ['answer-model'],
    'sparring.yaml': ['route', 'rewrite', 'check', 'run', 'direct'],
    't-agent-rag.yaml': ['agent'],
    't-ai-overview.yaml': ['retrieve', 'synthesize'],
    't-altinn-docs-tuned.yaml': ['agent'],
    't-answer-briefly-with-sources.yaml': ['retrieve', 'synthesize'],
    't-basic-rag.yaml': ['retrieve', 'synthesize'],
    't-compare-documents.yaml': ['retrieve', 'compare'],
    't-docs-outline.yaml': ['retrieve', 'outline'],
    't-docs-release-cross-check.yaml': ['entities', 'retrieve', 'todos'],
    't-entity-extraction.yaml': ['extract'],
    't-fact-checker.yaml': ['retrieve', 'verify'],
    't-multi-query-rag.yaml': ['retrieve', 'synthesize'],
    't-multi-retrieval.yaml': ['retrieve'],
    't-ordered-sources-answer.yaml': ['retrieve', 'synthesize'],
    't-research-assistant.yaml': ['agent'],
    't-retrieve-and-rerank.yaml': ['retrieve'],
    't-summarization.yaml': ['summarize'],
  },
  names: {
    'agent.yaml': ['agent'],
    'fact-check.yaml': ['retrieve', 'rerank', 'check', 'answer'],
    'ka-agent.yaml': ['research'],
    'ka-svar.yaml': ['research'],
    'scope-router.yaml': ['route', 'by-scope'],
    'search-only.yaml': ['retrieve', 'rank', 'answer'],
    'simple-answer.yaml': ['answer-model', 'answer'],
    'sparring.yaml': ['route', 'by-mode'],
    't-agent-rag.yaml': ['agent'],
    't-ai-overview.yaml': ['retrieve', 'rerank', 'gate', 'overview', 'finalize', 'answer'],
    't-altinn-docs-tuned.yaml': ['agent'],
    't-answer-briefly-with-sources.yaml': ['retrieve', 'rerank', 'synthesize', 'answer'],
    't-basic-rag.yaml': ['retrieve', 'rerank', 'synthesize', 'answer'],
    't-compare-documents.yaml': ['retrieve', 'context', 'compare', 'answer'],
    't-docs-outline.yaml': ['retrieve', 'rerank', 'outline', 'answer'],
    't-docs-release-cross-check.yaml': ['entities', 'retrieve', 'rerank', 'todos', 'answer'],
    't-entity-extraction.yaml': ['extract', 'answer'],
    't-fact-checker.yaml': ['retrieve', 'rerank', 'verify', 'answer'],
    't-multi-query-rag.yaml': ['retrieve', 'rerank', 'synthesize', 'answer'],
    't-multi-retrieval.yaml': ['retrieve', 'answer'],
    't-ordered-sources-answer.yaml': ['retrieve', 'context', 'synthesize', 'answer'],
    't-research-assistant.yaml': ['agent'],
    't-retrieve-and-rerank.yaml': ['retrieve', 'rerank', 'answer'],
    't-summarization.yaml': ['summarize', 'answer'],
  },
};

const lint = (rule: string, find: (flow: StepFlowDefinition) => string[]) =>
  expect(
    Object.fromEntries(
      shipped.map(({ name, flow }) => [name, find(flow)] as const).filter(([, ids]) => ids.length),
    ),
  ).toEqual(known[rule] ?? {});

describe('the shipped techniques keep the technique contract', () => {
  it('finds shipped techniques to check', () => {
    expect(shipped.map((s) => s.name)).toContain('deep-research.yaml');
  });

  it('every answer branch that cites sources passes a claim check after its last written text', () => {
    lint('claims', (flow) => uncheckedAnswers(flow.spec.steps));
  });

  it('every model step outside a loop says what happens when it fails', () => {
    lint('onError', (flow) => unguardedModelSteps(flow.spec.steps));
  });

  it('every top step has a name for the run log', () => {
    lint('names', (flow) => unnamedTopSteps(flow.spec.steps));
  });

  it('every preset fill and setting changes the technique it is in', () => {
    lint('presets', idleChoices);
  });

  it('the known exceptions are still exceptions, so the list only shrinks', () => {
    const finders: Record<string, (flow: StepFlowDefinition) => string[]> = {
      claims: (flow) => uncheckedAnswers(flow.spec.steps),
      onError: (flow) => unguardedModelSteps(flow.spec.steps),
      names: (flow) => unnamedTopSteps(flow.spec.steps),
      presets: idleChoices,
    };
    for (const [rule, files] of Object.entries(known))
      for (const [name, ids] of Object.entries(files)) {
        const flow = shipped.find((s) => s.name === name)?.flow;
        expect(flow && (finders[rule] as (f: StepFlowDefinition) => string[])(flow)).toEqual(ids);
      }
  });
});
