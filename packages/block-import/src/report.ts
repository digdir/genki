import { templateLimits } from '@genai/contracts/block-template';

export type ImportNoteKind = 'converted' | 'dropped' | 'text' | 'data';

export const importNoteCodes = [
  'convertedDeclarative',
  'droppedScript',
  'droppedStylesheet',
  'droppedHandler',
  'droppedLink',
  'droppedBase',
  'droppedStyle',
  'droppedClass',
  'droppedProperty',
  'droppedElement',
  'colours',
  'mappedToken',
  'mappedCard',
  'mappedSubtle',
  'englishLeftOut',
  'buttonWithoutEvent',
  'linkAsText',
  'tooManySettings',
  'bindOutsideFields',
  'eachOutsideFields',
] as const;

export type ImportNoteCode = (typeof importNoteCodes)[number];

/** One thing the import did, by a stable code; the API words it in the caller's language. */
export interface ImportFinding {
  kind: ImportNoteKind;
  code: ImportNoteCode;
  where: string;
  values?: Record<string, string | number>;
}

const maxFindings = 5 * templateLimits.nodes + 50;

const perPlace = new Set<ImportNoteCode>([
  'mappedToken',
  'mappedCard',
  'mappedSubtle',
  'droppedClass',
  'droppedProperty',
]);

/** Collects findings once per kind and code, counting repeats, in the order first seen. */
export const findings = () => {
  const seen = new Map<string, ImportFinding & { values: Record<string, string | number> }>();
  return {
    add(
      kind: ImportNoteKind,
      code: ImportNoteCode,
      where: string,
      values: Record<string, string | number> = {},
    ) {
      const key = perPlace.has(code) ? `${kind}:${code}:${where}` : `${kind}:${code}`;
      const found = seen.get(key);
      if (found) {
        found.values.count = Number(found.values.count ?? 1) + 1;
        return;
      }
      if (seen.size >= maxFindings) return;
      seen.set(key, { kind, code, where, values: { ...values } });
    },
    list(): ImportFinding[] {
      return [...seen.values()].map(({ values, ...rest }) =>
        Object.keys(values).length > 0 ? { ...rest, values } : rest,
      );
    },
  };
};

export type Findings = ReturnType<typeof findings>;
