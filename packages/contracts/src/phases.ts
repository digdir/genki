import type { UiText } from './schema-meta.js';

export const phaseModelSlots = ['primary', 'planner', 'judge', 'verifier', 'synthesis'] as const;
export type PhaseModelSlot = (typeof phaseModelSlots)[number];

/** A model the phase calls: spec.model.primary or spec.model.roles.<use>, else its fallback. */
export interface PhaseModel {
  use: PhaseModelSlot;
  fallback?: PhaseModelSlot;
}

export interface StrategyPhase {
  id: string;
  title: UiText;
  description: UiText;
  repeats?: true;
  settings: string[];
  instructions?: string;
  models?: PhaseModel[];
  tools: string[];
}

type SchemaNode = Record<string, unknown>;

const child = (node: SchemaNode, key: string): SchemaNode | undefined => {
  const properties = node.properties as Record<string, SchemaNode> | undefined;
  if (properties && key in properties) return properties[key];
  const names = (node.propertyNames as { enum?: unknown[] } | undefined)?.enum;
  return names?.includes(key) ? (node.additionalProperties as SchemaNode) : undefined;
};

/** Whether a dotted path such as budget.searches names a property in a JSON Schema. */
export const hasSettingPath = (schema: SchemaNode, path: string): boolean => {
  let node: SchemaNode | undefined = schema;
  for (const key of path.split('.')) {
    node = node && child(node, key);
    if (!node) return false;
  }
  return true;
};
