/** The test files verify asks vitest to start first, one path per line; unset, the order is vitest's own. */
export const firstVariable = 'GENKI_VERIFY_FIRST';

const testFile = /\.test\.tsx?$/;

/** The change's own test files: those it changes, and those beside a source file it changes. */
export const ownTests = (changed: string[]): string[] => [
  ...new Set(
    changed.flatMap((path) => {
      if (testFile.test(path)) return [path];
      if (!/\.tsx?$/.test(path)) return [];
      const stem = path.replace(/\.tsx?$/, '');
      return [`${stem}.test.ts`, `${stem}.test.tsx`];
    }),
  ),
];

/** The items named in `first` ahead of the rest, each group in the order it had. */
export const firstOf = <T>(items: T[], pathOf: (item: T) => string, first: Set<string>): T[] => [
  ...items.filter((item) => first.has(pathOf(item))),
  ...items.filter((item) => !first.has(pathOf(item))),
];
