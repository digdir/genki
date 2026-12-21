import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addedLines,
  bicepComments,
  checksCopy,
  commentFindings,
  dashFindings,
  findingMessage,
  lineLimit,
  scanChange,
} from './comment-check.ts';

const lines = (...text: string[]) => `${text.join('\n')}\n`;
const all = (source: string) => new Set(source.split('\n').map((_, i) => i + 1));
const only = (...numbers: number[]) => new Set(numbers);
const found = (path: string, source: string, added = all(source)) =>
  commentFindings(path, source, added).map(({ line, lines, length, changed }) => ({
    line,
    lines,
    length,
    changed,
  }));

describe('comments a change adds', () => {
  it('fails when a change adds a two-line comment', () => {
    const source = lines('// first', '// second', 'export const a = 1;');
    expect(found('a.ts', source)).toEqual([{ line: 1, lines: 2 }]);
  });

  it('fails when a change adds a JSDoc block over several lines', () => {
    const source = lines('/**', ' * Says what a does.', ' */', 'export const a = 1;');
    expect(found('a.ts', source)).toEqual([{ line: 1, lines: 3 }]);
  });

  it('fails when a change adds a block comment over two lines inside a function', () => {
    const source = lines('function f() {', '  /* one', '     two */', '  return 1;', '}');
    expect(found('a.ts', source)).toEqual([{ line: 2, lines: 2 }]);
  });

  it(`fails when a change adds a comment line longer than ${lineLimit} characters`, () => {
    const long = `// ${'word '.repeat(30)}`.trimEnd();
    const source = lines(long, 'export const a = 1;');
    expect(found('a.ts', source)).toEqual([{ line: 1, length: long.length }]);
  });

  it(`passes a one-line comment of ${lineLimit} characters`, () => {
    const comment = `// ${'x'.repeat(lineLimit - 3)}`;
    expect(found('a.ts', lines(comment, 'export const a = 1;'))).toEqual([]);
  });

  it('passes a one-line comment and a one-line JSDoc', () => {
    const source = lines(
      '// why',
      'export const a = 1;',
      '/** what b is */',
      'export const b = 2;',
    );
    expect(found('a.ts', source)).toEqual([]);
  });

  it('ignores comments already on main', () => {
    const source = lines('// old', '// comment', 'export const a = 1;', 'export const b = 2;');
    expect(found('a.ts', source, only(4))).toEqual([]);
  });

  it('fails when a change adds a line to a one-line comment already on main', () => {
    const source = lines('// old', '// added', 'export const a = 1;');
    expect(found('a.ts', source, only(2))).toEqual([{ line: 1, lines: 2, changed: true }]);
  });

  it('fails when a change rewrites one line of a multi-line comment already on main', () => {
    const source = lines('/**', ' * rewritten', ' * old', ' */', 'export const a = 1;');
    expect(found('a.ts', source, only(2))).toEqual([{ line: 1, lines: 4, changed: true }]);
  });

  it('ignores // inside a string, a template, a regular expression and a URL', () => {
    const source = lines(
      "const url = 'https://example.com/a'; const b = `//${url}//`;",
      'const re = /\\/\\//g;',
      "const s = '/* not */';",
      "const t = 'one'; // https://example.com/a-long-path",
    );
    expect(found('a.ts', source)).toEqual([]);
  });

  it('ignores // in JSX text and finds a JSX comment', () => {
    const source = lines(
      'export const A = () => (',
      '  <p>',
      '    see // not a comment <b> // nor this</b>',
      '    {/* one',
      '      two */}',
      '  </p>',
      ');',
    );
    expect(found('a.tsx', source)).toEqual([{ line: 4, lines: 2 }]);
  });

  it('counts trailing comments on consecutive lines as separate one-line comments', () => {
    const source = lines('const a = 1; // one', 'const b = 2; // two');
    expect(found('a.ts', source)).toEqual([]);
  });

  it('ignores lint pragmas next to a one-line comment', () => {
    const source = lines(
      '// eslint-disable-next-line no-console -- this says a lot more than most comments would need to say',
      '// the reason',
      'console.log(1);',
      '// @ts-expect-error the value is checked at runtime and the type cannot know it at all here',
      'f(2);',
      '/* eslint-disable max-lines */',
    );
    expect(found('a.ts', source)).toEqual([]);
  });

  it.each([
    ['// eslint-disable-next-line no-console', '// eslint-enable no-console'],
    ['/* eslint no-console: "off" */', '/* eslint-env node */'],
    ['// @ts-expect-error the value is checked at runtime', '// @ts-ignore'],
    ['// @ts-nocheck', '// @ts-check'],
    ['// prettier-ignore', '/* c8 ignore next */'],
    ['/* v8 ignore start */', '/* istanbul ignore else */'],
    ['// @vitest-environment jsdom', '/** @jsx h */'],
    ['/// <reference types="vite/client" />', '/* global window */'],
    ['/* @__PURE__ */', '/*#__PURE__*/'],
    ['/* webpackChunkName: "a" */', '/* @vite-ignore */'],
  ])('ignores the pragmas %s and %s, which also split a run of // lines', (first, second) => {
    const source = lines('// one', first, '// two', second, '// three', 'x;');
    expect(found('a.ts', source)).toEqual([]);
  });

  it.each([
    ['global', '// global cache shared by requests'],
    ['eslint', '// eslint is happy with this'],
    ['webpack', '// webpack bundles this file'],
  ])('counts a comment that only starts with the word %s', (_, text) => {
    expect(found('a.ts', lines(text, '// and kept for an hour', 'x;'))).toEqual([
      { line: 1, lines: 2 },
    ]);
  });

  it.each([
    ['an SPDX block', ['/*', ' * SPDX-License-Identifier: MIT', ' */']],
    [
      'a // copyright header',
      ['// Copyright 2026 Digdir', '// Licensed under the MIT licence', '// All rights reserved.'],
    ],
    ['an @license block after a shebang', ['#!/usr/bin/env node', '/**', ' * @license MIT', ' */']],
  ])('ignores a licence header: %s', (_, header) => {
    expect(found('a.ts', lines(...header, 'export const a = 1;'))).toEqual([]);
  });

  it('counts a comment after the licence header and a blank line', () => {
    const source = lines('// SPDX-License-Identifier: MIT', '', '/**', ' * a', ' */', 'x;');
    expect(found('a.ts', source)).toEqual([{ line: 3, lines: 3 }]);
  });

  it('counts a comment at the top of a file that only mentions a licence', () => {
    const source = lines(
      '/**',
      " * Maps a dataset's licence to a label",
      ' * and more',
      ' */',
      'x;',
    );
    expect(found('a.ts', source)).toEqual([{ line: 1, lines: 4 }]);
  });

  it('skips a generated file', () => {
    const source = lines(
      '// Generated by npm run theme:template; do not edit.',
      '// two',
      '// three',
      'export const a = 1;',
    );
    expect(found('a.ts', source)).toEqual([]);
  });

  it('skips a generated file whose // header says so over two lines', () => {
    const source = lines(
      '// Generated by npm run theme:template.',
      '// Do not edit.',
      'x;',
      '// a',
      '// b',
    );
    expect(found('a.ts', source)).toEqual([]);
  });

  it('checks a file whose header only mentions generated code and editing', () => {
    const source = lines(
      '// Reads the generated client.',
      '// Do not edit the client by hand; run npm run gen.',
      'x;',
      '/**',
      ' * a',
      ' * b',
      ' */',
      'y;',
    );
    expect(found('a.ts', source)).toEqual([
      { line: 1, lines: 2 },
      { line: 4, lines: 4 },
    ]);
  });

  it('checks a file whose header only mentions @generated code later on', () => {
    const source = lines('// Wraps the @generated client.', '// It retries on 429.', 'x;');
    expect(found('a.ts', source)).toEqual([{ line: 1, lines: 2 }]);
  });

  it('skips a file whose header opens with @generated', () => {
    expect(found('a.ts', lines('// @generated', '// by the client tool', 'x;'))).toEqual([]);
  });

  it('allows a long comment line that holds a URL', () => {
    const source = lines(`// See https://example.com/${'path/'.repeat(30)} for the format.`);
    expect(found('a.ts', source)).toEqual([]);
  });

  it('skips files that are neither TypeScript, JavaScript nor Bicep', () => {
    expect(found('a.md', lines('// one', '// two'))).toEqual([]);
  });
});

const dash = '\u2014';

describe('em-dashes a change adds to copy and docs', () => {
  it('fails when a change adds an em-dash to a doc or an i18n catalogue', () => {
    const source = lines('# Title', `Plain text ${dash} with a dash.`);
    expect(dashFindings('docs/guide.md', source, all(source))).toEqual([
      { path: 'docs/guide.md', line: 2, dash: true },
    ]);
    const catalogue = lines(`export const nb = { title: 'Kilder ${dash} alle' };`);
    for (const path of [
      'packages/i18n/src/nb.ts',
      'apps/portal/src/i18n/nb.ts',
      'packages/ui-blocks/src/i18n/en.ts',
      'apps/portal/src/components/model-text.ts',
      'packages/definitions/src/schema-labels.ts',
      'packages/ui-blocks/src/answer/i18n.ts',
      'apps/assistant/src/i18n.ts',
      'packages/schema-forms/src/i18n.tsx',
    ])
      expect(dashFindings(path, catalogue, all(catalogue))).toHaveLength(1);
  });

  it('passes the same copy written with a colon instead of an em-dash', () => {
    const source = lines('# Title', 'Plain text: with a colon, and an en-dash \u2013 too.');
    expect(dashFindings('docs/guide.md', source, all(source))).toEqual([]);
  });

  it('ignores em-dashes already on main', () => {
    const source = lines(`Old ${dash} line`, 'New line');
    expect(dashFindings('docs/guide.md', source, only(2))).toEqual([]);
  });

  it('ignores em-dashes in code, tests and files outside docs and the catalogues', () => {
    const source = lines(`export const a = '${dash}';`);
    for (const path of [
      'apps/api/src/routes.ts',
      'apps/portal/src/i18n/nb.test.ts',
      'packages/eval/testsets/a.yaml',
      'README.md',
      'packages/ui-blocks/src/answer/i18n.test.ts',
      'apps/api/src/i18n-keys.ts',
    ]) {
      expect(checksCopy(path)).toBe(false);
      expect(dashFindings(path, source, all(source))).toEqual([]);
    }
  });
});

describe('Bicep comments', () => {
  it('fails when a change adds a two-line Bicep comment', () => {
    const source = lines('// one', '// two', "param a string = 'x'");
    expect(found('main.bicep', source)).toEqual([{ line: 1, lines: 2 }]);
    expect(found('test.bicepparam', source)).toEqual([{ line: 1, lines: 2 }]);
  });

  it('fails when a change adds a Bicep block comment over two lines', () => {
    const source = lines('/* one', '   two */', "param a string = 'x'");
    expect(found('main.bicep', source)).toEqual([{ line: 1, lines: 2 }]);
  });

  it(`fails when a change adds a Bicep comment line longer than ${lineLimit} characters`, () => {
    const long = `  // ${'word '.repeat(32)}`.trimEnd();
    expect(found('main.bicep', lines("param a string = 'x'", long))).toEqual([
      { line: 2, length: long.length },
    ]);
  });

  it('ignores // inside a Bicep string, an interpolation and a multi-line string', () => {
    const source = lines(
      "var url = 'https://example.com/${'a//b'}/c' // one",
      "var esc = 'it\\'s // not'",
      "var multi = '''",
      '// not a comment',
      "/* nor this */'''",
      'var obj = { a: 1 } // two',
    );
    expect(bicepComments(source).map(({ line }) => line)).toEqual([1, 6]);
    expect(found('main.bicep', source)).toEqual([]);
  });
});

describe('the lines a diff adds', () => {
  it('reads the added line numbers of each file from a unified diff', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,0 +2,2 @@',
      '+one',
      '+two',
      '@@ -9 +10 @@',
      '-old',
      '+new',
      'diff --git a/gone.ts b/gone.ts',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-x',
    ].join('\n');
    expect(addedLines(diff)).toEqual(new Map([['a.ts', new Set([2, 3, 10])]]));
  });

  it('reads a path with a space and an added line that starts with ++', () => {
    const diff = [
      'diff --git a/my file.ts b/my file.ts',
      '--- a/my file.ts\t',
      '+++ b/my file.ts\t',
      '@@ -1,0 +1,1 @@',
      '+++ x',
      '@@ -5,0 +6,1 @@',
      '+y',
    ].join('\n');
    expect(addedLines(diff)).toEqual(new Map([['my file.ts', new Set([1, 6])]]));
  });
});

describe('the error', () => {
  it('names the file, the line and the rule', () => {
    expect(findingMessage({ path: 'apps/api/src/x.ts', line: 12, lines: 4 })).toBe(
      'apps/api/src/x.ts:12 adds a 4-line comment; keep it to one short line (REVIEW.md)',
    );
    expect(findingMessage({ path: 'a.ts', line: 5, lines: 6, changed: true })).toBe(
      'a.ts:5 changes a 6-line comment; keep it to one short line (REVIEW.md)',
    );
    expect(findingMessage({ path: 'docs/a.md', line: 7, dash: true })).toBe(
      'docs/a.md:7 adds an em-dash (U+2014); use a colon, a comma or a full stop (REVIEW.md)',
    );
    expect(findingMessage({ path: 'infra/main.bicep', line: 3, length: 160 })).toBe(
      `infra/main.bicep:3 adds a 160-character comment line; keep it to one short line of at most ${lineLimit} characters (REVIEW.md)`,
    );
  });
});

describe('a change in a repository', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const repo = () => {
    dir = mkdtempSync(join(tmpdir(), 'genki-comments-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    return { root: dir, git };
  };

  it('checks the committed and uncommitted lines and new files of the working tree, not main', () => {
    const { root, git } = repo();
    writeFileSync(join(root, 'old.ts'), lines('// on', '// main', 'export const a = 1;'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'committed.ts'), lines('// a', '// b', 'export const c = 1;'));
    git('add', '.');
    git('commit', '-q', '-m', 'change');
    writeFileSync(
      join(root, 'old.ts'),
      lines(
        '// on',
        '// main',
        'export const a = 1;',
        '/**',
        ' * new',
        ' */',
        'export const d = 1;',
      ),
    );
    writeFileSync(join(root, 'untracked.ts'), lines('// x', '// y', '// z'));
    mkdirSync(join(root, 'docs'));
    writeFileSync(join(root, 'docs', 'new.md'), lines('# New', `A ${dash} B`));
    expect(scanChange(root, base).map(findingMessage).sort()).toEqual([
      'committed.ts:1 adds a 2-line comment; keep it to one short line (REVIEW.md)',
      'docs/new.md:2 adds an em-dash (U+2014); use a colon, a comma or a full stop (REVIEW.md)',
      'old.ts:4 adds a 3-line comment; keep it to one short line (REVIEW.md)',
      'untracked.ts:1 adds a 3-line comment; keep it to one short line (REVIEW.md)',
    ]);
  });

  it('skips a new binary file in docs that happens to hold the bytes of an em-dash', () => {
    const { root, git } = repo();
    writeFileSync(join(root, 'a.ts'), lines('export const a = 1;'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    mkdirSync(join(root, 'docs', 'images'), { recursive: true });
    writeFileSync(
      join(root, 'docs', 'images', 'shot.png'),
      Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0a]), Buffer.from(dash)]),
    );
    expect(scanChange(root, base)).toEqual([]);
  });

  it('reads the diff the same with git set to other path prefixes', () => {
    const { root, git } = repo();
    writeFileSync(join(root, 'a.ts'), lines('export const a = 1;'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    git('config', 'diff.mnemonicPrefix', 'true');
    writeFileSync(join(root, 'a.ts'), lines('// one', '// two', 'export const a = 1;'));
    git('add', '.');
    expect(scanChange(root, base).map(findingMessage)).toEqual([
      'a.ts:1 adds a 2-line comment; keep it to one short line (REVIEW.md)',
    ]);
    git('config', 'diff.noprefix', 'true');
    expect(scanChange(root, base).map(findingMessage)).toEqual([
      'a.ts:1 adds a 2-line comment; keep it to one short line (REVIEW.md)',
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'skips untracked symlinks and directories instead of failing',
    () => {
      const { root, git } = repo();
      writeFileSync(join(root, 'a.ts'), lines('export const a = 1;'));
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      mkdirSync(join(root, 'dir.ts'));
      writeFileSync(join(root, 'dir.ts', 'x.md'), 'x');
      symlinkSync('missing', join(root, 'dangling'));
      symlinkSync('missing.ts', join(root, 'dangling.ts'));
      symlinkSync('dir.ts', join(root, 'linked'));
      expect(scanChange(root, base)).toEqual([]);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'skips a staged symlink to a directory instead of failing',
    () => {
      const { root, git } = repo();
      writeFileSync(join(root, 'a.ts'), lines('export const a = 1;'));
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      const base = git('rev-parse', 'HEAD');
      mkdirSync(join(root, 'dir'));
      symlinkSync('dir', join(root, 'linked.ts'));
      git('add', 'linked.ts');
      expect(scanChange(root, base)).toEqual([]);
    },
  );

  it('checks a commit against a base without the working tree when given a head', () => {
    const { root, git } = repo();
    writeFileSync(join(root, 'a.ts'), lines('export const a = 1;'));
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'a.ts'), lines('// one', '// two', 'export const a = 1;'));
    git('commit', '-q', '-am', 'change');
    const head = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'a.ts'), lines('export const a = 1;'));
    expect(scanChange(root, base, head).map(findingMessage)).toEqual([
      'a.ts:1 adds a 2-line comment; keep it to one short line (REVIEW.md)',
    ]);
  });
});
