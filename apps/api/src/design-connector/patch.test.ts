import { describe, expect, it } from 'vitest';
import { applyPatch, diffOf, diffText, lookPathProblem, maxDiffEntries } from './patch.js';

const element = () => ({
  kind: 'Block',
  metadata: { tenant: '991825827', id: 'kort' },
  spec: {
    tier: 'declarative',
    sharing: 'organisation',
    texts: { nb: { heading: 'Kilder' } },
    template: { root: { type: 'stack', children: [{ type: 'divider' }] } },
  },
});

describe('a design patch', () => {
  it.each(['/spec/tier', '/spec/sharing', '/spec/code', '/spec/builtIn'])(
    "refuses to touch %s, which is not Claude's to change",
    (path) => {
      const result = applyPatch(element(), [{ op: 'replace', path, value: 'x' }]);

      expect(result).toEqual({ ok: false, problem: expect.stringContaining(path) });
    },
  );

  it.each(['/metadata/tenant', '/kind', '/spec', '/apiVersion'])(
    'refuses a path outside a field of /spec: %s',
    (path) => {
      expect(applyPatch(element(), [{ op: 'add', path, value: 'x' }]).ok).toBe(false);
    },
  );

  it('refuses to copy or move from a field outside the design', () => {
    expect(
      applyPatch(element(), [
        { op: 'copy', from: '/metadata/tenant', path: '/spec/texts/nb/heading' },
      ]).ok,
    ).toBe(false);
    expect(
      applyPatch(element(), [{ op: 'move', from: '/spec/tier', path: '/spec/texts/nb/tier' }]).ok,
    ).toBe(false);
  });

  it('adds, moves and removes in arrays by index and appends with -', () => {
    const result = applyPatch(element(), [
      { op: 'add', path: '/spec/template/root/children/-', value: { type: 'icon', name: 'book' } },
      {
        op: 'move',
        from: '/spec/template/root/children/1',
        path: '/spec/template/root/children/0',
      },
      { op: 'remove', path: '/spec/template/root/children/1' },
    ]);

    expect(result.ok && (result.value as ReturnType<typeof element>).spec.template.root).toEqual({
      type: 'stack',
      children: [{ type: 'icon', name: 'book' }],
    });
  });

  it('leaves the edition it patched as it was', () => {
    const base = element();

    applyPatch(base, [{ op: 'replace', path: '/spec/texts/nb/heading', value: 'Kildene' }]);

    expect(base).toEqual(element());
  });

  it('refuses a path that does not exist, an index out of range and a move into itself', () => {
    expect(applyPatch(element(), [{ op: 'remove', path: '/spec/texts/en' }]).ok).toBe(false);
    expect(
      applyPatch(element(), [
        { op: 'add', path: '/spec/template/root/children/5', value: { type: 'divider' } },
      ]).ok,
    ).toBe(false);
    expect(
      applyPatch(element(), [
        { op: 'move', from: '/spec/template', path: '/spec/template/root/children/0' },
      ]).ok,
    ).toBe(false);
  });

  it('refuses the whole patch when a test operation does not hold', () => {
    const result = applyPatch(element(), [
      { op: 'test', path: '/spec/texts/nb/heading', value: 'Annet' },
    ]);

    expect(result).toEqual({ ok: false, problem: expect.stringContaining('test') });
  });
});

describe('a look patch of a built-in element', () => {
  it.each(['/spec/look/--genai-sources-gap', '/spec/texts/en/sources.title'])(
    'may change %s',
    (path) => {
      expect(lookPathProblem(path)).toBeUndefined();
    },
  );

  it.each([
    '/spec/look',
    '/spec/texts',
    '/spec/texts/nb',
    '/spec/title',
    '/spec/template',
    '/spec/look/color',
    '/spec/look/--genai-sources-gap/deep',
    '/spec/texts/de',
    '/spec/texts/nb/',
    '/spec/texts/nb/key/deep',
    '/spec/builtIn',
  ])('refuses %s', (path) => {
    expect(lookPathProblem(path)).toBeDefined();
  });
});

describe('the diff between two editions', () => {
  it('names each change by its JSON Pointer', () => {
    const after = element();
    after.spec.texts.nb.heading = 'Kildene';
    (after.spec.texts as Record<string, unknown>).en = { heading: 'Sources' };
    after.spec.template.root.children = [];

    expect(diffText(diffOf(element(), after))).toBe(
      [
        '~ /spec/texts/nb/heading: "Kilder" -> "Kildene"',
        '+ /spec/texts/en: {"heading":"Sources"}',
        '- /spec/template/root/children/0: {"type":"divider"}',
      ].join('\n'),
    );
  });

  it(`stops after ${maxDiffEntries} changes`, () => {
    const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, i]));

    expect(diffOf({}, many)).toHaveLength(maxDiffEntries);
  });
});
