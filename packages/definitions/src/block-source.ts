import { parseDocument } from 'yaml';
import { blockDefinition } from './schema.js';
import type { ValidationError } from './validate.js';

export const blockSourcePath = 'block/spec.yaml';

export const blockSourceMaxBytes = 64 * 1024;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .filter((key) => value[key] !== undefined)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;

const withoutVersion = (definition: unknown) => {
  if (!isRecord(definition) || !isRecord(definition.metadata)) return definition;
  const metadata = Object.fromEntries(
    Object.entries(definition.metadata).filter(([key]) => key !== 'version'),
  );
  return { ...definition, metadata };
};

const parsedSource = (text: string) => {
  const doc = parseDocument(text, { uniqueKeys: true });
  if (doc.errors.length > 0) return undefined;
  try {
    const checked = blockDefinition.safeParse(doc.toJS({ maxAliasCount: 0 }));
    return checked.success ? checked.data : undefined;
  } catch {
    return undefined;
  }
};

export const checkBlockSource = (
  definition: unknown,
  files: Record<string, string>,
): ValidationError[] => {
  const text = files[blockSourcePath];
  if (text === undefined) return [];
  const path = `files.${blockSourcePath}`;
  if (new TextEncoder().encode(text).length > blockSourceMaxBytes)
    return [{ path, message: `the element's YAML is at most ${blockSourceMaxBytes} bytes` }];
  const parsed = parsedSource(text);
  const same =
    parsed !== undefined &&
    JSON.stringify(canonical(withoutVersion(parsed))) ===
      JSON.stringify(canonical(withoutVersion(definition)));
  return same ? [] : [{ path, message: "the element's YAML does not read as this definition" }];
};
