import { randomBytes } from 'node:crypto';
import { templateIcons } from '@genai/contracts/block-template';

const iconSvg =
  /<svg\b[^>]*?\sdata-genki-icon\s*=\s*["']([a-z-]+)["'][^>]*?(?:\/>|>(?:(?!<svg\b)[\s\S])*?<\/svg\s*>)/gi;
const allowed = new Set<string>(templateIcons);

export interface MarkedIcons {
  html: string;
  marks: Map<string, string>;
}

export const markIcons = (html: string): MarkedIcons => {
  const nonce = randomBytes(6).toString('hex');
  const marks = new Map<string, string>();
  const marked = html.replace(iconSvg, (whole, name: string) => {
    if (!allowed.has(name)) return whole;
    const mark = `genkiicon${nonce}n${marks.size}`;
    marks.set(mark, name);
    return `<p>${mark}</p>`;
  });
  return { html: marked, marks };
};

type Tree = Record<string, unknown>;

const isTree = (value: unknown): value is Tree =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const nodeLists = ['children', 'items', 'then', 'else'] as const;

export const restoreIcons = (spec: Tree, marks: Map<string, string>) => {
  if (marks.size === 0) return spec;
  const texts = isTree(spec.texts) ? (spec.texts as Record<string, Record<string, string>>) : {};
  const nb = texts.nb ?? {};
  const iconOf = (node: unknown) => {
    if (!isTree(node) || !isTree(node.text) || typeof node.text.t !== 'string') return undefined;
    const value = nb[node.text.t];
    return value === undefined ? undefined : marks.get(value.trim());
  };
  const used = new Set<string>();
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!isTree(node)) return node;
    const icon = iconOf(node);
    if (icon && (node.type === 'paragraph' || node.type === 'heading')) {
      used.add((node.text as { t: string }).t);
      return { type: 'icon', name: icon };
    }
    const next: Tree = { ...node };
    for (const list of nodeLists) if (Array.isArray(next[list])) next[list] = walk(next[list]);
    if (Array.isArray(next.columns))
      next.columns = next.columns.map((c: unknown) =>
        isTree(c) ? { ...c, cell: walk(c.cell) } : c,
      );
    return next;
  };
  const template = isTree(spec.template) ? spec.template : undefined;
  if (!template) return spec;
  const states = isTree(template.states)
    ? Object.fromEntries(Object.entries(template.states).map(([k, v]) => [k, walk(v)]))
    : undefined;
  const restored: Tree = {
    ...template,
    root: walk(template.root),
    ...(states ? { states } : {}),
  };
  const strip = (language: Record<string, string> | undefined) =>
    language &&
    Object.fromEntries(
      Object.entries(language)
        .filter(([key]) => !used.has(key))
        .map(([key, value]) => [
          key,
          [...marks.keys()].reduce((text, mark) => text.replaceAll(mark, ''), value).trim(),
        ]),
    );
  return {
    ...spec,
    template: restored,
    texts: Object.fromEntries(Object.entries(texts).map(([lang, words]) => [lang, strip(words)])),
  };
};
