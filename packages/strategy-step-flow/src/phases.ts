import type { StrategyPhase, UiText } from '@genai/contracts';
import type { FlowStep } from '@genai/definitions';
import type { BlockRegistry } from './blocks.js';

export interface BlockTexts {
  title: UiText;
  summary: UiText;
}

const text = (nb: string, en: string): UiText => ({ nb, en });

const groupTexts = {
  repeat: text(
    'Gjentar stegene sine til betingelsen holder.',
    'Repeats its steps until the condition holds.',
  ),
  forEach: text('Kjører stegene sine for hvert element.', 'Runs its steps for each item.'),
  switchOn: text('Velger stegene ut fra en verdi.', 'Picks the steps by a value.'),
  subflow: text('Kjører en annen stegflyt.', 'Runs another step flow.'),
};

const settingRef = /\{\{\s*settings\.([A-Za-z0-9_]+)/g;

const settingsIn = (step: FlowStep) => [
  ...new Set([...JSON.stringify(step).matchAll(settingRef)].map((m) => `settings.${m[1]}`)),
];

const innerSteps = (step: FlowStep): FlowStep[] => [
  ...(step.repeat?.steps ?? []),
  ...(step.forEach?.steps ?? []),
  ...(step.cases ?? []).flatMap((c) => c.steps),
  ...(step.else ?? []),
];

const blockName = (ref: string) => ref.slice(0, ref.lastIndexOf('@'));

const toolsIn = (step: FlowStep): string[] => {
  const own =
    step.block && blockName(step.block) === 'tool' && typeof step.params?.tool === 'string'
      ? [step.params.tool]
      : [];
  return [...new Set([...own, ...innerSteps(step).flatMap(toolsIn)])];
};

/** One phase per top-level step of a step flow, read from the steps and the blocks they use. */
export const stepFlowPhases = (
  steps: FlowStep[],
  blocks: BlockRegistry,
  textsOf: (blockName: string) => BlockTexts | undefined,
): StrategyPhase[] =>
  steps.map((step) => {
    const named = step.name ? text(step.name, step.name) : undefined;
    const block = step.block ? blocks.get(step.block) : undefined;
    const texts = step.block ? textsOf(blockName(step.block)) : undefined;
    const group = (['repeat', 'forEach', 'switchOn', 'subflow'] as const).find(
      (kind) => step[kind] !== undefined,
    );
    const instructions = block?.instructionsParam && `params.${block.instructionsParam}`;
    return {
      id: step.id,
      title: named ?? texts?.title ?? text(step.id, step.id),
      description: texts?.summary ?? (group ? groupTexts[group] : text('', '')),
      ...(step.repeat || step.forEach ? { repeats: true as const } : {}),
      settings: settingsIn(step),
      ...(instructions ? { instructions } : {}),
      ...(block?.modelRole ? { modelRole: block.modelRole } : {}),
      tools: toolsIn(step),
    };
  });
