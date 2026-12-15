import {
  templateExtensionPattern,
  withSlotFills,
  type TemplateSlotFills,
} from '@genai/contracts/block-template';
import {
  blockTemplateShape,
  fixedValueProblems,
  lintBlockTemplate,
  templateReads,
  type BlockLint,
} from './block-template.js';
import { jsonSchemaOf } from './json-schema.js';
import { blockDefinition, type BlockDefinition } from './schema.js';
import { validateDefinition, type PluginSchemas, type ValidationError } from './validate.js';

export type BlockCheck =
  | { ok: true; definition: BlockDefinition; warnings: BlockLint[] }
  | { ok: false; errors: ValidationError[]; warnings: BlockLint[] };

const noPlugins: PluginSchemas = {
  strategies: new Map(),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set(),
  models: new Map(),
};

const checkStored = (input: unknown): BlockCheck => {
  const kind =
    typeof input === 'object' && input !== null ? (input as { kind?: unknown }).kind : undefined;
  if (kind !== 'Block')
    return { ok: false, errors: [{ path: 'kind', message: 'must be Block' }], warnings: [] };
  const checked = validateDefinition(input, noPlugins);
  if (!checked.ok) return { ok: false, errors: checked.errors, warnings: [] };
  const definition = checked.definition as BlockDefinition;
  return {
    ok: true,
    definition,
    warnings: definition.spec.tier === 'declarative' ? lintBlockTemplate(definition.spec) : [],
  };
};

const fixedIn = (definition: BlockDefinition) =>
  definition.spec.tier === 'declarative' ? fixedValueProblems(definition.spec) : [];

const sameAs = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const newEditionProblems = (definition: unknown, latest?: unknown): ValidationError[] => {
  const kind = (definition as { kind?: unknown } | undefined)?.kind;
  if (kind !== 'Block') return [];
  const checked = checkStored(definition);
  if (!checked.ok) return [];
  const before = (latest as { spec?: { template?: unknown; props?: unknown } } | undefined)?.spec;
  const { spec } = checked.definition;
  if (before && sameAs(before.template, spec.template) && sameAs(before.props, spec.props))
    return [];
  return fixedIn(checked.definition);
};

export const validateBlock = (input: unknown): BlockCheck => {
  const checked = checkStored(input);
  if (!checked.ok) return checked;
  const errors = fixedIn(checked.definition);
  return errors.length > 0 ? { ok: false, errors, warnings: checked.warnings } : checked;
};

const slotPath = /^spec\.template\.slots\.([A-Za-z0-9]+)\.default(.*)$/;

export const slotFillProblems = (
  definition: BlockDefinition,
  fills: Readonly<Record<string, readonly unknown[]>>,
): ValidationError[] => {
  const names = Object.keys(fills);
  if (names.length === 0) return [];
  const { spec } = definition;
  if (spec.tier !== 'declarative' || !spec.template)
    return [{ path: '', message: 'only a declarative block has slots to fill' }];
  const slots = spec.template.slots ?? {};
  const unknown = names.filter((name) => !Object.hasOwn(slots, name));
  if (unknown.length > 0)
    return unknown.map((name) => ({ path: name, message: `${name} is not a slot of the block` }));
  const template = withSlotFills(spec.template, fills as TemplateSlotFills);
  const checked = checkStored({ ...definition, spec: { ...spec, template } });
  if (checked.ok) {
    const read = templateReads(spec.template);
    return templateReads(template)
      .filter((path) => !read.some((own) => path === own || path.startsWith(`${own}.`)))
      .map((path) => ({
        path: '',
        message: `${path} is not a field the block reads, so a slot fill cannot show it`,
      }));
  }
  return checked.errors.map((error) => {
    const found = slotPath.exec(error.path);
    return found
      ? { path: `${found[1]}${found[2]}`, message: error.message }
      : { ...error, path: '' };
  });
};

const closeExtensible = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(closeExtensible);
  if (typeof value !== 'object' || value === null) return value;
  const out = Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, closeExtensible(inner)]),
  );
  const open = out.additionalProperties;
  if (
    'properties' in out &&
    typeof open === 'object' &&
    open !== null &&
    Object.keys(open).length === 0
  )
    return {
      ...out,
      patternProperties: { [templateExtensionPattern.source]: {} },
      additionalProperties: false,
    };
  return out;
};

export const blockTemplateJsonSchema = () =>
  closeExtensible(jsonSchemaOf(blockTemplateShape, { io: 'input' })) as Record<string, unknown>;

export const blockJsonSchema = (): Record<string, unknown> => {
  const { $defs, $schema, ...template } = blockTemplateJsonSchema();
  const block = closeExtensible(jsonSchemaOf(blockDefinition, { io: 'input' })) as {
    properties: { spec: { properties: Record<string, unknown> } };
  };
  block.properties.spec.properties.template = template;
  return { ...block, $schema, $defs };
};
