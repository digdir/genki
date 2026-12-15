import type { Step } from '../../data/stepflows';
import type { T } from '../../i18n';
import { refParts } from '../stepflows/model';

type Raw = Record<string, unknown>;

const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

export const moveStep = (steps: Step[], from: number, to: number): Step[] => {
  if (from === to || to < 0 || to >= steps.length) return steps;
  const next = [...steps];
  const [moved] = next.splice(from, 1);
  if (moved) next.splice(to, 0, moved);
  return next;
};

export const insertAt = (steps: Step[], index: number, added: Step): Step[] => [
  ...steps.slice(0, index),
  added,
  ...steps.slice(index),
];

export const sourceText = (ref: string, labels: Record<string, string>, t: T): string => {
  const first = refParts(ref)[0] ?? ref;
  const [head = '', second = '', ...rest] = first.split('.');
  if (head === 'input') return t('v3Advanced.fromInput', { name: second || head });
  if (head === 'settings' || head === 'vars' || head === 'config')
    return t('v3Advanced.fromSetting', { name: second || head });
  const step = head === 'steps' ? second : head;
  if (labels[step]) return t('v3Advanced.fromStep', { step: labels[step] });
  return [head, second, ...rest].filter(Boolean).join('.');
};

export const nestedSummary = (s: Step, t: T): string => {
  if (s.kind === 'repeat') return t('v3Advanced.repeatSummary', { count: s.steps.length });
  if (s.kind === 'foreach') return t('v3Advanced.forEachSummary', { count: s.steps.length });
  if (s.kind === 'branch')
    return t('v3Advanced.branchSummary', { count: s.cases.length + (s.else.length ? 1 : 0) });
  if (s.kind === 'sub') return t('v3Advanced.subSummary', { flow: s.flow });
  return '';
};

/** Settings the service sets to something other than the recipe's default. */
export const recipeChangeCount = (schema: unknown, values: unknown): number => {
  if (!isRaw(values)) return 0;
  const properties = isRaw(schema) && isRaw(schema.properties) ? schema.properties : {};
  return Object.entries(values).filter(([name, value]) => {
    const property = properties[name];
    const fallback = isRaw(property) ? property.default : undefined;
    return JSON.stringify(value) !== JSON.stringify(fallback);
  }).length;
};

export const flowRefParts = (ref: unknown): { id: string; version: number | undefined } => {
  const text = typeof ref === 'string' ? ref : '';
  const m = /^(.*)@(\d+)$/.exec(text);
  return m ? { id: m[1] ?? '', version: Number(m[2]) } : { id: text, version: undefined };
};

export const shownElsewhere = new Set(['instructions', 'examples', 'languageInstructions']);

export const withoutShownElsewhere = (config: Raw): Raw =>
  Object.fromEntries(Object.entries(config).filter(([key]) => !shownElsewhere.has(key)));

export const instructionKeys = ['system', 'systemPrompt', 'generationPrompt'] as const;

export const agentStepFor = (config: Raw) => ({
  id: 'agent',
  name: 'Agent',
  block: 'agent@1',
  input: { query: '{{input.query}}', history: '{{input.history}}' },
  params: { variant: 'bundled', agent: withoutShownElsewhere(config) },
});

export const citesSources = (steps: Raw[]) =>
  steps.some((step) => step.block === 'answer@1' && isRaw(step.input) && 'citations' in step.input);

const withDefaults = (schema: unknown, values: unknown): unknown => {
  if (!isRaw(schema) || !isRaw(schema.properties) || !isRaw(values)) return schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([key, property]) =>
      isRaw(property) && values[key] !== undefined
        ? [key, { ...property, default: values[key] }]
        : [key, property],
    ),
  );
  return { ...schema, properties };
};

export const freeId = (base: string, taken: Set<string>) => {
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
};

export const recipeDefinition = ({
  tenant,
  id,
  name,
  fits,
  steps,
  settings,
  values,
}: {
  tenant: string;
  id: string;
  name: string;
  fits: string;
  steps: Raw[];
  settings?: unknown;
  values?: unknown;
}) => ({
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant, id, name, version: 1 },
  spec: {
    purpose: fits,
    input: {},
    recipe: { title: { nb: name, en: name }, summary: { nb: fits, en: fits } },
    ...(isRaw(settings) ? { settings: withDefaults(settings, values) } : {}),
    steps,
  },
});

const shortValue = (v: unknown): string | undefined =>
  typeof v === 'number'
    ? String(v)
    : typeof v === 'string' && v.length <= 40 && !v.includes('{{')
      ? v
      : undefined;

export const valueSummary = (schema: unknown, values: Raw, locale: 'nb' | 'en'): string => {
  const properties = isRaw(schema) && isRaw(schema.properties) ? schema.properties : {};
  return Object.entries(properties)
    .flatMap(([key, p]) => {
      const value = shortValue(values[key]);
      if (value === undefined || !isRaw(p) || p['x-advanced']) return [];
      const label = isRaw(p['x-label']) ? String(p['x-label'][locale]) : key;
      return [`${label}: ${value}`];
    })
    .slice(0, 2)
    .join(', ');
};
