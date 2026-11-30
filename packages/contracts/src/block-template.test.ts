import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  isStyleLiteral,
  isTemplateToken,
  templateDrawn,
  templateTokenNames,
  templateChildren,
  withNodeIds,
  withoutExtensions,
  type BlockTemplate,
  type TemplateNode,
} from './block-template.js';

const text = { t: 'x' };

describe('the template contract', () => {
  it('gives every node without an id one in document order, keeping the ids it has and the input', () => {
    const template: BlockTemplate = {
      version: 1,
      root: {
        type: 'stack',
        children: [
          { type: 'heading', level: 3, text },
          { type: 'paragraph', id: 'paragraph-1', text },
          { type: 'paragraph', text },
        ],
      },
      states: { empty: { type: 'paragraph', text } },
      slots: { footer: { allow: ['tag'], default: [{ type: 'tag', text }] } },
    };
    const before = JSON.stringify(template);
    const named = withNodeIds(template);

    expect(JSON.stringify(template)).toBe(before);
    expect(named.root).toMatchObject({
      id: 'stack-1',
      children: [{ id: 'heading-1' }, { id: 'paragraph-1' }, { id: 'paragraph-2' }],
    });
    expect(named.states?.empty?.id).toBe('paragraph-3');
    expect(named.slots?.footer?.default?.[0]?.id).toBe('tag-1');
    expect(withNodeIds(named)).toEqual(named);
  });

  it('counts a slot default once where the slot stands, and never a slot inside it', () => {
    const template: BlockTemplate = {
      version: 1,
      root: {
        type: 'stack',
        children: [{ type: 'slot', name: 'a' }],
      },
      slots: {
        a: {
          allow: ['card'],
          default: [{ type: 'card', children: [{ type: 'slot', name: 'a' }] }],
        },
      },
    };
    expect(templateDrawn(template)).toBe(4);
  });

  it('counts a prop-valued max as the largest a list may repeat', () => {
    const each = (max: number | { prop: string }) =>
      templateDrawn({
        version: 1,
        root: { type: 'each', of: 'sources', as: 's', max, children: [{ type: 'divider' }] },
      });
    expect(each({ prop: 'max' })).toBe(51);
    expect(each(3)).toBe(4);
  });

  it('drops every x- key, at any depth, and keeps the rest', () => {
    const template = {
      version: 1 as const,
      'x-a': 1,
      root: {
        type: 'stack' as const,
        'x-b': { c: 1 },
        children: [{ type: 'divider' as const, 'x-c': [1] }],
      },
    };
    expect(withoutExtensions(template)).toEqual({
      version: 1,
      root: { type: 'stack', children: [{ type: 'divider' }] },
    });
  });

  it('counts each row of a skeleton', () => {
    expect(templateDrawn({ version: 1, root: { type: 'skeleton', rows: 4 } })).toBe(4);
  });

  it('knows a CSS value from a token', () => {
    for (const literal of ['#0062ba', '12px', '1.5rem', '50%', 'rgb(0 0 0)', 'var(--ds-size-4)'])
      expect(isStyleLiteral(literal), literal).toBe(true);
    for (const token of ['size.4', 'color.accent', 'cardGap'])
      expect(isStyleLiteral(token)).toBe(false);
  });

  it('allows only Designsystemet tokens by group and name', () => {
    expect(templateTokenNames).toContain('size.4');
    expect(templateTokenNames).toContain('radius.full');
    expect(isTemplateToken('color.brand3')).toBe(true);
    expect(isTemplateToken('color.pink')).toBe(false);
    expect(isTemplateToken('size.16')).toBe(false);
  });
});

const tree = fc.letrec<{ node: TemplateNode }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'small' },
    fc.record(
      {
        type: fc.constant('paragraph' as const),
        text: fc.constant(text),
        id: fc.constantFrom('a', 'b', 'paragraph-1', 'paragraph-2'),
      },
      { requiredKeys: ['type', 'text'] },
    ),
    fc.record(
      {
        type: fc.constant('stack' as const),
        children: fc.array(tie('node'), { maxLength: 4 }),
        id: fc.constantFrom('s', 'stack-1'),
      },
      { requiredKeys: ['type', 'children'] },
    ),
  ),
})).node;

const nodesOf = (root: TemplateNode) => {
  const out: TemplateNode[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop() as TemplateNode;
    out.push(node);
    stack.push(...[...templateChildren(node)].reverse());
  }
  return out;
};

const idsOf = (root: TemplateNode) => nodesOf(root).map((node) => node.id);

const uniqueIds = (root: TemplateNode) => {
  const ids = idsOf(root).filter((id) => id !== undefined);
  return new Set(ids).size === ids.length;
};

const reversed = (node: TemplateNode): TemplateNode =>
  node.type === 'stack' ? { ...node, children: [...node.children].reverse().map(reversed) } : node;

describe('node ids', () => {
  it('never changes an id a node already has, and gives every node a different id', () => {
    fc.assert(
      fc.property(tree, (root) => {
        fc.pre(uniqueIds(root));
        const named = withNodeIds({ version: 1, root }).root;
        const before = idsOf(root);
        const after = idsOf(named);
        before.forEach((id, i) => id !== undefined && expect(after[i]).toBe(id));
        expect(after.every((id) => id !== undefined)).toBe(true);
        expect(uniqueIds(named)).toBe(true);
      }),
    );
  });

  it('keeps every id when nodes are reordered, edited or named again', () => {
    fc.assert(
      fc.property(tree, (root) => {
        fc.pre(uniqueIds(root));
        const named = withNodeIds({ version: 1, root });
        expect(withNodeIds(named)).toEqual(named);
        const moved = { ...named, root: reversed(named.root) };
        expect(withNodeIds(moved)).toEqual(moved);
        const edited = {
          ...named,
          root: {
            type: 'stack' as const,
            children: [{ type: 'paragraph' as const, text }, named.root],
          },
        };
        const again = withNodeIds(edited).root as { children: TemplateNode[] };
        expect(again.children[1]).toEqual(named.root);
        expect(uniqueIds(again as TemplateNode)).toBe(true);
      }),
    );
  });
});
