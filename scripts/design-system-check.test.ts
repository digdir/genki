import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

// What the design-system-check scanner lists and what it leaves to the skill.

const scanner = join(import.meta.dirname, '../.claude/skills/design-system-check/scan.mjs');
const dir = mkdtempSync(join(tmpdir(), 'ds-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let count = 0;
const scan = (name: string, source: string) => {
  const file = join(dir, `${(count += 1)}-${name}`);
  writeFileSync(file, source);
  return execFileSync(process.execPath, [scanner, file], { encoding: 'utf8' });
};

const gitIn = (repo: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
const gitRepo = (prefix: string, files: Record<string, string>) => {
  const repo = mkdtempSync(join(dir, prefix));
  gitIn(repo, 'init', '-q', '-b', 'main');
  for (const [name, source] of Object.entries(files)) writeFileSync(join(repo, name), source);
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'base');
  gitIn(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return repo;
};
const diffScan = (repo: string, ...args: string[]) =>
  execFileSync(process.execPath, [scanner, ...args], { cwd: repo, encoding: 'utf8' });
const button = (label: string) => `export const B${label} = () => <button>${label}</button>;\n`;

describe('design system check scanner', () => {
  it('suggests Button for a raw button and links to its docs', () => {
    const out = scan('a.tsx', 'export const A = () => <button>Ok</button>;\n');
    expect(out).toContain('[element] → Button');
    expect(out).toContain('https://designsystemet.no/no/components/docs/button/overview');
  });

  it('suggests Tabs for a hand-built tab list', () => {
    expect(scan('b.tsx', 'export const B = () => <div role="tablist" />;\n')).toContain(
      '[role] → Tabs',
    );
  });

  it('skips a deviation marked ds-ok on the line or the line above', () => {
    const out = scan(
      'c.tsx',
      'export const C = () => (\n  <>\n    {/* ds-ok: native on purpose */}\n    <button>x</button>\n    <button>y</button> {/* ds-ok: also */}\n  </>\n);\n',
    );
    expect(out).toContain('No candidates');
  });

  it('flags a font size written in px', () => {
    expect(scan('d.css', '.x {\n  font-size: 15px;\n}\n')).toContain('[css:type]');
  });

  it('leaves values that come from a token, fall back to one or draw nothing', () => {
    const out = scan(
      'e.css',
      [
        '.x {',
        '  gap: var(--ds-size-2);',
        '  padding: var(--genai-pad, var(--ds-size-3));',
        '  border-top: 1px solid var(--ds-color-neutral-border-subtle);',
        '  border: 0;',
        '  box-shadow: var(--genai-shadow, var(--ds-shadow-sm));',
        '  --dsc-button-border-radius: var(--genai-r, var(--ds-border-radius-xl));',
        '}',
        '',
      ].join('\n'),
    );
    expect(out).toContain('No candidates');
  });

  it('ignores what is inside a CSS comment', () => {
    expect(
      scan(
        'f.css',
        '/* color: #fff;\n   gap: 8px; */\n.x { color: var(--ds-color-text-default); }\n',
      ),
    ).toContain('No candidates');
  });

  it('ignores CSS comment text after a comment opened on a ds-ok line', () => {
    expect(scan('g.css', '/* ds-ok: kept\n   font-size: 15px;\n   gap: 8px; */\n')).toContain(
      'No candidates',
    );
  });

  it('ignores CSS comment text after a comment opened on a line the diff did not touch', () => {
    const repo = gitRepo('repo-', {
      'a.css': '/* open\n   gap: 8px;\n*/\n.x {\n  margin: 0;\n}\n',
    });
    writeFileSync(join(repo, 'a.css'), '/* open\n   gap: 16px;\n*/\n.x {\n  margin: 0;\n}\n');
    expect(diffScan(repo)).toContain('No candidates');
  });

  it('resolves a relative path from where it is run, not from the repo root', () => {
    const repo = mkdtempSync(join(dir, 'rel-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    mkdirSync(join(repo, 'sub'));
    writeFileSync(join(repo, 'sub', 'r.tsx'), 'export const R = () => <button>x</button>;\n');
    const out = execFileSync(process.execPath, [scanner, 'r.tsx'], {
      cwd: join(repo, 'sub'),
      encoding: 'utf8',
    });
    expect(out).toContain('[element] → Button');
  });

  it('in the default diff run lists only the lines the change touched', () => {
    const repo = mkdtempSync(join(dir, 'diff-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: repo,
        encoding: 'utf8',
      });
    git('init', '-q');
    const base = 'export const A = () => <button>old</button>;\nexport const B = () => <p>x</p>;\n';
    writeFileSync(join(repo, 'a.tsx'), base);
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(repo, 'a.tsx'), base + 'export const C = () => <button>new</button>;\n');
    const out = execFileSync(process.execPath, [scanner], { cwd: repo, encoding: 'utf8' });
    expect(out).toContain('<button>new</button>');
    expect(out).not.toContain('<button>old</button>');
  });

  it('does not read a bracket in a file name as a glob', () => {
    const base = 'export const A = () => <button>old</button>;\n';
    const repo = gitRepo('lit-', { '[a].tsx': base, 'a.tsx': base, '-b.tsx': base });
    for (const name of ['[a].tsx', 'a.tsx', '-b.tsx'])
      writeFileSync(join(repo, name), base + 'export const C = () => <button>new</button>;\n');
    const out = diffScan(repo);
    expect(out).toContain('<button>new</button>');
    expect(out).not.toContain('<button>old</button>');
  });

  it('marks a raw link, heading and list as consider, and a raw button as should replace', () => {
    const out = scan(
      'h.tsx',
      'export const H = () => <a href="x">l</a>;\nexport const I = () => <h2>t</h2>;\nexport const J = () => <ul />;\nexport const K = () => <button>b</button>;\n',
    );
    expect(out.match(/\[element:consider\]/g)).toHaveLength(3);
    expect(out).toContain('[element] → Button');
  });

  it('flags spacing in px but not 0 or a 1px hairline', () => {
    const out = scan(
      'i.css',
      '.a { gap: 8px; }\n.b { gap: 0; }\n.c { margin: 1px; }\n.d { padding: 0px; }\n',
    );
    expect(out).toContain('.a { gap: 8px; }');
    expect(out).not.toContain('gap: 0;');
    expect(out).not.toContain('margin: 1px');
    expect(out).not.toContain('padding: 0px');
  });

  it('reads a non-ASCII file name in the default diff run', () => {
    const repo = gitRepo('uni-', { 'ø.tsx': button('old') });
    writeFileSync(join(repo, 'ø.tsx'), button('old') + button('new'));
    const out = diffScan(repo);
    expect(out).toContain('<button>new</button>');
    expect(out).not.toContain('<button>old</button>');
  });

  it('counts only lines the branch changed, not lines main changed after it branched', () => {
    const repo = gitRepo('mb-', { 'a.tsx': button('one') + button('two') });
    gitIn(repo, 'checkout', '-q', '-b', 'feature');
    writeFileSync(join(repo, 'a.tsx'), button('one') + button('branch'));
    gitIn(repo, 'commit', '-q', '-am', 'branch');
    gitIn(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'a.tsx'), button('main') + button('two'));
    gitIn(repo, 'commit', '-q', '-am', 'main');
    gitIn(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    gitIn(repo, 'checkout', '-q', 'feature');
    const out = diffScan(repo);
    expect(out).toContain('<button>branch</button>');
    expect(out).not.toContain('<button>one</button>');
    expect(out).not.toContain('<button>main</button>');
  });

  it('counts only changed lines in a renamed file', () => {
    const repo = gitRepo('mv-', { 'a.tsx': button('old') + button('keep') });
    gitIn(repo, 'mv', 'a.tsx', 'b.tsx');
    writeFileSync(join(repo, 'b.tsx'), button('old') + button('keep') + button('new'));
    gitIn(repo, 'add', '.');
    const out = diffScan(repo);
    expect(out).toContain('<button>new</button>');
    expect(out).not.toContain('<button>old</button>');
  });

  it('flags a raw link whose tag ends the line', () => {
    expect(scan('j.tsx', 'export const L = () => (\n  <a\n    href="x"\n  >l</a>\n);\n')).toContain(
      '[element:consider]',
    );
  });

  it('does not call an input without a type on its line a Textfield', () => {
    const out = scan('k.tsx', 'export const I = () => <input value="a" />;\n');
    expect(out).toContain('[element]');
    expect(out).not.toContain('→ Textfield');
  });

  it('applies ds-ok on a line to that line only, not the next', () => {
    const out = scan(
      'l.tsx',
      'export const A = () => <button>a</button>; // ds-ok: native\nexport const B = () => <button>b</button>;\n',
    );
    expect(out).toContain('<button>b</button>');
    expect(out).not.toContain('<button>a</button>');
  });

  it('flags logical spacing properties', () => {
    expect(scan('m.css', '.a { margin-inline-start: 8px; }\n')).toContain('[css:spacing]');
  });

  it('reads a hex-looking id selector as a selector, not a colour', () => {
    expect(scan('n.css', '#feed .x {\n  display: block;\n}\n')).toContain('No candidates');
    expect(scan('o.css', '.x { color: #feed; }\n')).toContain('[css:colour]');
  });

  it('fails with a message for a missing path, an unknown flag and a missing origin/main', () => {
    const run = (cwd: string, ...args: string[]) =>
      spawnSync(process.execPath, [scanner, ...args], { cwd, encoding: 'utf8' });
    const repo = gitRepo('err-', { 'a.tsx': button('x') });
    const missing = run(repo, 'nope.tsx');
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('No such file or folder: nope.tsx');
    const flag = run(repo, '--al');
    expect(flag.status).not.toBe(0);
    expect(flag.stderr).toContain('Unknown flag --al');
    gitIn(repo, 'update-ref', '-d', 'refs/remotes/origin/main');
    const noMain = run(repo);
    expect(noMain.status).not.toBe(0);
    expect(noMain.stderr).toContain('Cannot find origin/main');
    expect(noMain.stderr).not.toContain('    at ');
  });
});
