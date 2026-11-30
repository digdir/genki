import { describe, expect, it } from 'vitest';
import { blockOutline } from './block-outline.js';

describe('the outline of a declarative block', () => {
  it('names the variants, tokens, slots, responsive rules, node ids, looks and the new elements', () => {
    const outline = blockOutline(
      {
        tier: 'declarative',
        reads: ['sources.title'],
        texts: { nb: { more: 'Mer', copy: 'Kopier', title: 'Kilder' } },
        props: { properties: { count: { type: 'number', default: 2 } } },
        template: {
          version: 1,
          variants: { emphasis: { values: ['plain', 'tinted'], default: 'plain' } },
          tokens: { brand: 'color.accent' },
          slots: { footer: { allow: ['tag'], default: [{ type: 'tag', text: { t: 'title' } }] } },
          responsive: { narrow: { hide: ['list'] } },
          root: {
            type: 'stack',
            id: 'root',
            look: { gap: 'size.4' },
            children: [
              {
                type: 'each',
                id: 'list',
                of: 'sources',
                as: 's',
                max: { prop: 'count' },
                children: [{ type: 'paragraph', text: { bind: 's.title' } }],
              },
              { type: 'skeleton', rows: 3 },
              {
                type: 'menu',
                label: { t: 'more' },
                items: [{ text: { t: 'copy' }, event: { name: 'copy', text: { t: 'title' } } }],
              },
              { type: 'slot', name: 'footer' },
            ],
          },
        },
      },
      { sources: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] },
      'filled',
    );
    expect(outline.split('\n')).toEqual([
      'variant emphasis: plain (default), tinted',
      'token brand: color.accent',
      'slot footer takes tag',
      'narrow: hide list',
      '- stack #root (gap size.4)',
      '  - each sources: 2 rows #list',
      '    - paragraph: A',
      '    - paragraph: B',
      '  - skeleton text, 3 rows',
      '  - menu: Mer',
      '    - Kopier (copy)',
      '  - slot footer',
      '    - tag: Kilder',
    ]);
  });
});
