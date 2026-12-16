/** The setup sections «Spør» asks about, and the fields each owns; the portal and the builder share it. */
export const askSections = ['instructions', 'sources', 'tools', 'how', 'depth', 'model'] as const;

export type AskSection = (typeof askSections)[number];

export const isAskSection = (value: unknown): value is AskSection =>
  typeof value === 'string' && (askSections as readonly string[]).includes(value);

/** JSON Pointer prefixes; the longest prefix that covers a path decides its section. */
export const sectionFields: Record<AskSection, readonly string[]> = {
  instructions: [
    '/spec/strategy/config/instructions',
    '/spec/strategy/config/languageInstructions',
    '/spec/strategy/config/examples',
  ],
  depth: ['/spec/strategy/config/maxIterations'],
  how: ['/spec/strategy', '/spec/improve', '/spec/input', '/spec/output'],
  sources: ['/spec/knowledge'],
  tools: ['/spec/tools', '/spec/skills'],
  model: ['/spec/model'],
};

const covers = (prefix: string, path: string) => path === prefix || path.startsWith(`${prefix}/`);

export const sectionOfPath = (path: string): AskSection | undefined => {
  let found: AskSection | undefined;
  let longest = -1;
  for (const section of askSections)
    for (const prefix of sectionFields[section])
      if (prefix.length > longest && covers(prefix, path)) {
        found = section;
        longest = prefix.length;
      }
  return found;
};

type Tree = Record<string, unknown>;

const isTree = (value: unknown): value is Tree =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : isTree(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .filter((key) => value[key] !== undefined)
            .map((key) => [key, canonical(value[key])]),
        )
      : value;

const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const pointerKey = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

/** The JSON Pointers of the values that differ between two documents; an array is one value. */
export const changedPaths = (before: unknown, after: unknown, at = ''): string[] => {
  const was = before === undefined && isTree(after) ? {} : before;
  const now = after === undefined && isTree(before) ? {} : after;
  if (isTree(was) && isTree(now))
    return [...new Set([...Object.keys(was), ...Object.keys(now)])].flatMap((key) =>
      changedPaths(was[key], now[key], `${at}/${pointerKey(key)}`),
    );
  return same(was, now) ? [] : [at];
};

/** What a proposal changes outside the section it was asked under; empty when it stays inside. */
export const pathsOutside = (section: AskSection, before: unknown, after: unknown): string[] =>
  changedPaths(before, after).filter((path) => sectionOfPath(path) !== section);
