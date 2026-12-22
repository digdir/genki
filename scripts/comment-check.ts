import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface Comment {
  line: number;
  endLine: number;
  ownLine: boolean;
  text: string;
  start: number;
}

export interface Finding {
  path: string;
  line: number;
  lines?: number;
  length?: number;
  changed?: boolean;
  dash?: true;
}

export const lineLimit = 120;

const scriptKinds: Record<string, ts.ScriptKind> = {
  ts: ts.ScriptKind.TS,
  mts: ts.ScriptKind.TS,
  cts: ts.ScriptKind.TS,
  tsx: ts.ScriptKind.TSX,
  js: ts.ScriptKind.JS,
  mjs: ts.ScriptKind.JS,
  cjs: ts.ScriptKind.JS,
  jsx: ts.ScriptKind.JSX,
};

const extensionOf = (path: string) => /\.([^./]+)$/.exec(path)?.[1] ?? '';

const isBicep = (path: string) => ['bicep', 'bicepparam'].includes(extensionOf(path));

export const checksFile = (path: string) => extensionOf(path) in scriptKinds || isBicep(path);

const copyPath =
  /^(docs\/|packages\/i18n\/|(apps|packages)\/[^/]+\/src\/i18n\/)|(-text|(^|\/)schema-labels)\.ts$|(^|\/)i18n\.tsx?$/;

export const checksCopy = (path: string) => copyPath.test(path) && !/\.test\.[^/]+$/.test(path);

const emDash = '\u2014';

export const dashFindings = (path: string, source: string, added: Set<number>): Finding[] =>
  checksCopy(path)
    ? source
        .split('\n')
        .flatMap((text, index) =>
          added.has(index + 1) && text.includes(emDash)
            ? [{ path, line: index + 1, dash: true as const }]
            : [],
        )
    : [];

const scanned = (path: string) => checksFile(path) || checksCopy(path);

const lineStarts = (source: string) => {
  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1);
  return starts;
};

const lineAt = (starts: number[], offset: number) => {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
};

const toComments = (source: string, ranges: { pos: number; end: number }[]): Comment[] => {
  const starts = lineStarts(source);
  return ranges.map(({ pos, end }) => {
    const line = lineAt(starts, pos);
    const before = source.slice(starts[line - 1] ?? 0, pos);
    return {
      line,
      endLine: lineAt(starts, Math.max(pos, end - 1)),
      ownLine: /^\s*\{?\s*$/.test(before),
      text: source.slice(pos, end),
      start: pos,
    };
  });
};

export const scriptComments = (path: string, source: string): Comment[] => {
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKinds[extensionOf(path)],
  );
  const seen = new Map<number, { pos: number; end: number }>();
  const jsxText: ts.Node[] = [];
  const visit = (node: ts.Node) => {
    if (node.kind === ts.SyntaxKind.JsxText) jsxText.push(node);
    else
      for (const range of [
        ...(ts.getLeadingCommentRanges(source, node.pos) ?? []),
        ...(ts.getTrailingCommentRanges(source, node.end) ?? []),
      ])
        seen.set(range.pos, range);
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  const inText = ({ pos }: { pos: number }) =>
    jsxText.some((text) => pos >= text.pos && pos < text.end);
  return toComments(
    source,
    [...seen.values()].filter((range) => !inText(range)).sort((a, b) => a.pos - b.pos),
  );
};

export const bicepComments = (source: string): Comment[] => {
  const ranges: { pos: number; end: number }[] = [];
  const braces: number[] = [];
  let i = 0;
  // Scans a string's text from just after its quote or an interpolation's closing brace.
  const stringText = () => {
    while (i < source.length) {
      const c = source[i];
      if (c === '\\') i += 2;
      else if (c === "'") return void i++;
      else if (c === '$' && source[i + 1] === '{') {
        braces.push(0);
        return void (i += 2);
      } else i++;
    }
  };
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const newline = source.indexOf('\n', i);
      const stop = newline < 0 ? source.length : newline;
      ranges.push({ pos: i, end: source[stop - 1] === '\r' ? stop - 1 : stop });
      i = stop;
    } else if (c === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const end = close < 0 ? source.length : close + 2;
      ranges.push({ pos: i, end });
      i = end;
    } else if (source.startsWith("'''", i)) {
      const close = source.indexOf("'''", i + 3);
      i = close < 0 ? source.length : close + 3;
    } else if (c === "'") {
      i++;
      stringText();
    } else if (c === '{' && braces.length) {
      braces.push((braces.pop() ?? 0) + 1);
      i++;
    } else if (c === '}' && braces.length) {
      const depth = braces.pop() ?? 0;
      i++;
      if (depth === 0) stringText();
      else braces.push(depth - 1);
    } else i++;
  }
  return toComments(source, ranges);
};

const pragma =
  /^(\/\/\/\s*<reference\b|\/\*\s*globals?\s|\/[/*]+\s*(eslint-(disable|enable|env)\b|eslint\s+[\w/@-]+\s*:|@ts-(expect-error|ignore|nocheck|check)\b|prettier-ignore\b|(istanbul|c8|v8)\s+ignore\b|@vitest-environment\b|@jsx(Frag|ImportSource|Runtime)?\b|[#@]__PURE__|webpack[A-Z]\w*\s*:|@?vite-ignore\b))/;

const licence = /SPDX-License-Identifier|@license|copyright|licensed under/i;

const generated = /^\/[/*]+\s*((this file (is|was) )?(auto-?)?generated\b|@generated\b)/i;
const doNotEdit = /do not edit|^\/[/*]+\s*@generated\b/i;

const headerComments = (source: string, comments: Comment[]) => {
  const header: Comment[] = [];
  let from = /^#![^\n]*\n/.exec(source)?.[0].length ?? 0;
  for (const comment of comments) {
    const gap = source.slice(from, comment.start);
    if (!/^\s*$/.test(gap) || (header.length > 0 && gap.split('\n').length > 2)) break;
    header.push(comment);
    from = comment.start + comment.text.length;
  }
  return header;
};

const url = /https?:\/\//;

export const commentFindings = (path: string, source: string, added: Set<number>): Finding[] => {
  if (!checksFile(path) || !added.size) return [];
  const comments = isBicep(path) ? bicepComments(source) : scriptComments(path, source);
  const header = headerComments(source, comments);
  const headerText = header.map((c) => c.text).join('\n');
  if (header[0] && header[0].line <= 2 && generated.test(headerText) && doNotEdit.test(headerText))
    return [];
  const exempt = new Set(licence.test(headerText) ? header : []);
  const counted = comments.filter((c) => !pragma.test(c.text) && !exempt.has(c));
  const addedIn = (from: number, to: number) => {
    let count = 0;
    for (let line = from; line <= to; line++) if (added.has(line)) count++;
    return count;
  };
  const findings: Finding[] = [];
  const groups: { first: Comment; endLine: number; ownLine: boolean }[] = [];
  for (const comment of counted) {
    const last = groups.at(-1);
    if (last?.ownLine && comment.ownLine && comment.line === last.endLine + 1)
      last.endLine = comment.endLine;
    else groups.push({ first: comment, endLine: comment.endLine, ownLine: comment.ownLine });
  }
  const sourceLines = source.split('\n');
  for (const { first, endLine } of groups) {
    const count = addedIn(first.line, endLine);
    if (!count) continue;
    const span = endLine - first.line + 1;
    if (span > 1) {
      findings.push({
        path,
        line: first.line,
        lines: span,
        ...(count < span && { changed: true }),
      });
      continue;
    }
    const text = (sourceLines[first.line - 1] ?? '').replace(/\r$/, '');
    if (text.length > lineLimit && !url.test(first.text))
      findings.push({ path, line: first.line, length: text.length });
  }
  return findings;
};

export const findingMessage = ({ path, line, lines, length, changed, dash }: Finding) =>
  dash
    ? `${path}:${line} adds an em-dash (U+2014); use a colon, a comma or a full stop (REVIEW.md)`
    : lines
      ? `${path}:${line} ${changed ? 'changes' : 'adds'} a ${lines}-line comment; keep it to one short line (REVIEW.md)`
      : `${path}:${line} adds a ${length}-character comment line; keep it to one short line of at most ${lineLimit} characters (REVIEW.md)`;

export const addedLines = (diff: string): Map<string, Set<number>> => {
  const added = new Map<string, Set<number>>();
  let current: Set<number> | undefined;
  let inHeader = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inHeader = true;
    else if (line.startsWith('@@')) inHeader = false;
    if (inHeader && line.startsWith('+++ ')) {
      const target = line
        .slice(4)
        .replace(/\t$/, '')
        .replace(/^"(.*)"$/, '$1');
      if (target === '/dev/null') current = undefined;
      else {
        current = new Set();
        added.set(target.replace(/^b\//, ''), current);
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && current) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let n = start; n < start + count; n++) current.add(n);
    }
  }
  for (const [path, lines] of added) if (!lines.size) added.delete(path);
  return added;
};

const git = (root: string, args: string[]) =>
  execFileSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });

export const regularFile = (path: string) => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

const untracked = (root: string) =>
  git(root, ['ls-files', '--others', '--exclude-standard', '-z', '--', ':/'])
    .split('\0')
    .filter(Boolean);

// Without a head it reads the working tree, new untracked files included.
export const scanChange = (root: string, base: string, head?: string): Finding[] => {
  const diffArgs = [
    'diff',
    '-U0',
    '--no-color',
    '--no-ext-diff',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '-M',
    base,
  ];
  const added = addedLines(git(root, [...diffArgs, ...(head ? [head] : []), '--', ':/']));
  if (!head)
    for (const path of untracked(root)) {
      if (!scanned(path) || !regularFile(join(root, path))) continue;
      const source = readFileSync(join(root, path), 'utf8');
      if (source.includes('\0')) continue;
      const count = source.split('\n').length;
      added.set(path, new Set(Array.from({ length: count }, (_, i) => i + 1)));
    }
  return [...added]
    .filter(([path]) => scanned(path))
    .flatMap(([path, lines]) => {
      if (!head && !regularFile(join(root, path))) return [];
      const source = head
        ? git(root, ['show', `${head}:${path}`])
        : readFileSync(join(root, path), 'utf8');
      return [...commentFindings(path, source, lines), ...dashFindings(path, source, lines)];
    });
};

const main = () => {
  const args = process.argv.slice(2);
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const base = args[0] ?? git(root, ['merge-base', 'origin/main', 'HEAD']).trim();
  const findings = scanChange(root, base, args[1]);
  for (const finding of findings) console.error(findingMessage(finding));
  if (findings.length) process.exit(1);
  console.log('comments: every comment the change adds is one short line, with no em-dash in copy');
};

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
