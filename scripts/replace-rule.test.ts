import { join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { replaceEveryEscape } from '../eslint.config.js';

const root = join(import.meta.dirname, '..');
const eslint = new ESLint({ cwd: root });
const rule = 'checks/replace-every-escape';

const flagged = async (code: string, filePath = 'scripts/a.ts') => {
  const [result] = await eslint.lintText(code, { filePath: join(root, filePath) });
  return (result?.messages ?? []).filter((message) => message.ruleId === rule).length;
};

describe('single-string replace on a wildcard or escape character', () => {
  it.each([
    ["target.replace('*', middle);"],
    ['path.replace("\\\\", "/");'],
    ["html.replace('<', '&lt;');"],
    ["text.replace('\"', '\\\\\"');"],
    ['text.replace(`*`, middle);'],
    ['text.replace(/\\*/, middle);'],
    ["text.replace(/'/i, '');"],
  ])('fails on the #1669 kind of escaping bug: %s', async (code) => {
    expect(await flagged(code)).toBe(1);
  });

  it.each([
    ["target.replaceAll('*', middle);"],
    ['text.replace(/\\*/g, middle);'],
    ["path.replace(/\\\\/g, '/');"],
    ["template.replace(':tenant', id);"],
    ["header.replace('Bearer ', '');"],
    ["status.replace('_', ' ');"],
    ["value.replace('.', decimal);"],
    ['text.replace(pattern, middle);'],
  ])('lets the fixed call and other replace calls through: %s', async (code) => {
    expect(await flagged(code)).toBe(0);
  });

  it('is on as an error for app, package and script code alike', async () => {
    for (const path of ['apps/portal/src/a.tsx', 'packages/kernel/src/a.ts', 'scripts/a.js']) {
      const config = await eslint.calculateConfigForFile(join(root, path));
      expect(config.rules[rule]).toEqual([2, replaceEveryEscape]);
    }
  });
});
