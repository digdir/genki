import { describe, expect, it } from 'vitest';
import { markIcons, restoreIcons } from './icons.js';

const svg = (name: string) =>
  `<svg data-genki-icon="${name}" viewBox="0 0 24 24"><path d="M0 0h4"/></svg>`;

describe('icons in an imported design', () => {
  it('marks only an svg that names an allowed icon', () => {
    const marked = markIcons(`<div>${svg('checkmark-circle')}${svg('rocket')}<svg></svg></div>`);

    expect([...marked.marks.values()]).toEqual(['checkmark-circle']);
    expect(marked.html).toContain('data-genki-icon="rocket"');
    expect(marked.html).toContain('<svg></svg>');
    expect(marked.html).not.toContain('checkmark-circle');
  });

  it('keeps what follows a self-closing icon, and leaves an svg nested in an icon to the import', () => {
    const closed = markIcons(
      '<svg data-genki-icon="checkmark-circle" /><h1>Tittel</h1><svg class="x"><path/></svg><p>Etter</p>',
    );
    const nested = markIcons(
      '<svg data-genki-icon="checkmark-circle"><svg><script>x()</script></svg></svg>',
    );

    expect(closed.html).toMatch(
      /^<p>genkiicon\w+<\/p><h1>Tittel<\/h1><svg class="x"><path\/><\/svg><p>Etter<\/p>$/,
    );
    expect(nested.marks.size).toBe(0);
    expect(nested.html).toContain('<script>');
  });

  it('turns a marked paragraph into the icon and removes the mark from every text', () => {
    const { marks } = markIcons(svg('checkmark-circle') + svg('information-square'));
    const [first, second] = [...marks.keys()];
    const spec = {
      texts: { nb: { a: first, b: `${second} Les mer` } },
      template: {
        root: {
          type: 'stack',
          children: [
            { type: 'paragraph', text: { t: 'a' } },
            { type: 'button', text: { t: 'b' }, event: { name: 'ask' } },
          ],
        },
      },
    };

    const restored = restoreIcons(spec, marks);

    expect(restored.template).toEqual({
      root: {
        type: 'stack',
        children: [
          { type: 'icon', name: 'checkmark-circle' },
          { type: 'button', text: { t: 'b' }, event: { name: 'ask' } },
        ],
      },
    });
    expect(restored.texts).toEqual({ nb: { b: 'Les mer' } });
  });
});
