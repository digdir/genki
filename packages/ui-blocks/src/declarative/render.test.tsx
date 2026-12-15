// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { BlockData } from '@genai/contracts/block-fields';
import type { BlockTemplate, TemplateNode } from '@genai/contracts/block-template';
import type { BlockState, BlockTexts } from '@genai/contracts/blocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Render } from './Render.js';
import { plainFromMarkdown } from './text.js';

afterEach(cleanup);

const texts: BlockTexts = {
  nb: {
    label: 'Spørsmålet ditt:',
    open: 'Åpne',
    again: 'Spør igjen',
    'n.one': '{count} kilde',
    'n.other': '{count} kilder',
    title: 'Tittel',
    empty: 'Ingen kilder',
    done: 'Lagret',
    more: 'Mer',
    les: 'Les mer',
  },
  en: { label: 'Your question:', 'n.one': '{count} source', 'n.other': '{count} sources' },
};

const data: BlockData = {
  question: { text: 'Hva er klarspråk?' },
  sources: [
    { index: 1, title: 'Klarspråk i staten', url: 'https://www.digdir.no/klarsprak' },
    { index: 2, title: 'Språkrådet', url: 'javascript:alert(1)' },
    { index: 3, title: 'Veileder', url: '/om' },
  ],
};

const draw = (
  root: TemplateNode,
  options: {
    data?: BlockData;
    state?: BlockState;
    locale?: 'nb' | 'en';
    states?: BlockTemplate['states'];
  } = {},
) => {
  const onEvent = vi.fn();
  const template: BlockTemplate = {
    version: 1,
    root,
    ...(options.states ? { states: options.states } : {}),
  };
  const view = render(
    <Render
      template={template}
      data={options.data ?? data}
      texts={texts}
      locale={options.locale ?? 'nb'}
      state={options.state ?? 'filled'}
      onEvent={onEvent}
    />,
  );
  return { ...view, onEvent };
};

describe('a declarative block', () => {
  it('draws each element with its Designsystemet component', () => {
    const { container } = draw({
      type: 'card',
      children: [
        { type: 'heading', level: 3, text: { t: 'title' } },
        { type: 'paragraph', text: { bind: 'question.text' } },
        { type: 'tag', color: 'info', text: { t: 'more' } },
        { type: 'alert', color: 'warning', text: { t: 'more' } },
        { type: 'divider' },
        { type: 'details', summary: { t: 'more' }, children: [] },
        { type: 'button', text: { t: 'again' }, event: { name: 'notify', text: { t: 'done' } } },
        {
          type: 'table',
          rows: 'sources',
          as: 'source',
          columns: [
            { header: { t: 'title' }, cell: { type: 'paragraph', text: { bind: 'source.title' } } },
          ],
        },
        { type: 'keyValue', items: [{ key: { t: 'label' }, value: { bind: 'question.text' } }] },
      ],
    });

    expect(container.querySelector('.ds-card')).not.toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'Tittel' }).className).toContain(
      'ds-heading',
    );
    expect(screen.getAllByText('Hva er klarspråk?')[0]?.className).toContain('ds-paragraph');
    expect(container.querySelector('.ds-tag')?.getAttribute('data-color')).toBe('info');
    expect(container.querySelector('.ds-alert')?.getAttribute('data-color')).toBe('warning');
    expect(container.querySelector('hr.ds-divider')).not.toBeNull();
    expect(container.querySelector('.ds-details')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Spør igjen' }).className).toContain('ds-button');
    expect(screen.getByRole('table').className).toContain('ds-table');
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(screen.getByRole('term').textContent).toBe('Spørsmålet ditt:');
  });

  it('writes data as text, never as HTML', () => {
    const { container } = draw(
      { type: 'paragraph', text: { bind: 'question.text' } },
      { data: { question: { text: '<img src=x onerror=alert(1)><script>alert(2)</script>' } } },
    );

    expect(container.querySelector('img, script')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)><script>alert(2)</script>')).toBeTruthy();
  });

  it('writes a text that looks like markup as text, never as HTML', () => {
    const { container } = render(
      <Render
        template={{ version: 1, root: { type: 'paragraph', text: { t: 'x' } } }}
        data={{}}
        texts={{ nb: { x: '<b onclick="alert(1)">fet</b>' } }}
        locale="nb"
        state="filled"
        onEvent={() => undefined}
      />,
    );

    expect(container.querySelector('b')).toBeNull();
    expect(screen.getByText('<b onclick="alert(1)">fet</b>')).toBeTruthy();
  });

  it('draws at most the max items of an each', () => {
    const many: BlockData = {
      sources: Array.from({ length: 30 }, (_, i) => ({ index: i + 1, title: `Kilde ${i + 1}` })),
    };
    const each = (max?: number): TemplateNode => ({
      type: 'list',
      items: [
        {
          type: 'each',
          of: 'sources',
          as: 'source',
          ...(max ? { max } : {}),
          children: [{ type: 'paragraph', text: { bind: 'source.title' } }],
        },
      ],
    });

    draw(each(3), { data: many });
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    cleanup();
    draw(each(), { data: many });
    expect(screen.getAllByRole('listitem')).toHaveLength(10);
    cleanup();
    draw(each(500), { data: many });
    expect(screen.getAllByRole('listitem')).toHaveLength(30);
  });

  it('draws nothing of a template whose lists would repeat it past 2000 elements', () => {
    const many: BlockData = {
      sources: Array.from({ length: 50 }, (_, i) => ({ index: i + 1, title: `Kilde ${i + 1}` })),
    };
    const nested = (inner: number): TemplateNode => ({
      type: 'each',
      of: 'sources',
      as: 'a',
      max: 50,
      children: [
        {
          type: 'each',
          of: 'sources',
          as: 'b',
          max: 50,
          children: Array.from({ length: inner }, () => ({ type: 'divider' as const })),
        },
      ],
    });

    const { container } = draw(nested(10), { data: many });
    expect(container.querySelectorAll('hr')).toHaveLength(0);
    cleanup();
    const small = draw({ ...nested(1), max: 1 }, { data: many });
    expect(small.container.querySelectorAll('hr')).toHaveLength(50);
  });

  it('sends no open-page event for a page name the language does not allow', () => {
    const page = (name: string) => {
      const { onEvent } = draw({
        type: 'button',
        text: { t: 'more' },
        event: { name: 'open-page', page: name },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Mer' }));
      cleanup();
      return onEvent;
    };

    expect(page('//evil.example')).not.toHaveBeenCalled();
    expect(page('om-tjenesten')).toHaveBeenCalledWith({ name: 'open-page', page: 'om-tjenesten' });
  });

  it('sends the question of an ask button when the person clicks it', () => {
    const { onEvent } = draw({
      type: 'button',
      text: { t: 'again' },
      event: { name: 'ask', question: { bind: 'question.text' } },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Spør igjen' }));

    expect(onEvent).toHaveBeenCalledWith({ name: 'ask', question: 'Hva er klarspråk?' });
  });

  it('opens the document of the clicked source', () => {
    const { onEvent } = draw({
      type: 'each',
      of: 'sources',
      as: 'source',
      children: [
        {
          type: 'button',
          text: [{ t: 'open' }, ' ', { bind: 'source.title' }],
          event: { name: 'open-document', source: 'source.index' },
        },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Åpne Språkrådet' }));

    expect(onEvent).toHaveBeenCalledWith({ name: 'open-document', index: 2 });
  });

  it("draws the state's own template when there is one", () => {
    const root: TemplateNode = { type: 'paragraph', text: { bind: 'question.text' } };
    const states = { empty: { type: 'paragraph', text: { t: 'empty' } } } as const;

    draw(root, { state: 'empty', states });
    expect(screen.getByText('Ingen kilder')).toBeTruthy();
    cleanup();
    draw(root, { state: 'filled', states });
    expect(screen.getByText('Hva er klarspråk?')).toBeTruthy();
  });

  it('draws one branch of an if, by data or by state', () => {
    const node: TemplateNode = {
      type: 'if',
      when: { not: { state: 'loading' } },
      then: [{ type: 'paragraph', text: { t: 'more' } }],
      else: [{ type: 'paragraph', text: { t: 'empty' } }],
    };

    draw(node, { state: 'loading' });
    expect(screen.getByText('Ingen kilder')).toBeTruthy();
    cleanup();
    draw({ ...node, when: { empty: 'sources' } }, { data: {} });
    expect(screen.getByText('Mer')).toBeTruthy();
  });

  it('picks the plural text for a count', () => {
    const node: TemplateNode = {
      type: 'paragraph',
      text: { t: 'n', args: { count: { count: 'sources' } } },
    };

    draw(node);
    expect(screen.getByText('3 kilder')).toBeTruthy();
    cleanup();
    draw(node, { data: { sources: [{ title: 'En' }] } });
    expect(screen.getByText('1 kilde')).toBeTruthy();
    cleanup();
    draw(node, { locale: 'en' });
    expect(screen.getByText('3 sources')).toBeTruthy();
  });

  it('draws no link whose address is not https or a page of the service, also at render time', () => {
    draw({
      type: 'stack',
      children: [
        {
          type: 'each',
          of: 'sources',
          as: 'source',
          children: [
            { type: 'link', href: { bind: 'source.url' }, text: { bind: 'source.title' } },
          ],
        },
        { type: 'link', href: 'javascript:alert(1)', text: { t: 'les' } },
        { type: 'link', href: { page: 'om' }, text: { t: 'more' } },
      ],
    });

    const external = screen.getByRole('link', { name: 'Klarspråk i staten' });
    expect(external.getAttribute('href')).toBe('https://www.digdir.no/klarsprak');
    expect(external.getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.getByRole('link', { name: 'Veileder' }).getAttribute('href')).toBe('/om');
    expect(screen.getByRole('link', { name: 'Mer' }).getAttribute('href')).toBe('/om');
    expect(screen.queryByRole('link', { name: 'Språkrådet' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Les mer' })).toBeNull();
    expect(screen.getByText('Språkrådet')).toBeTruthy();
  });

  it('draws a decorative icon hidden from screen readers', () => {
    const { container } = draw({
      type: 'row',
      children: [
        { type: 'icon', name: 'file-text' },
        { type: 'icon', name: 'star', label: { t: 'more' } },
      ],
    });

    const icons = container.querySelectorAll('svg');
    expect(icons[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('img', { name: 'Mer' })).toBe(icons[1]);
  });

  it('reads no inherited property of the data', () => {
    draw({ type: 'paragraph', text: [{ bind: 'question.constructor' }, '·'] });

    expect(screen.getByText('·')).toBeTruthy();
    expect(within(document.body).queryByText(/function/)).toBeNull();
  });
});

describe('a declarative block with spec v2 parts', () => {
  const v2 = (
    template: Omit<BlockTemplate, 'version'>,
    extra: {
      props?: Record<string, string | number>;
      variants?: Record<string, string>;
      state?: BlockState;
    } = {},
  ) =>
    render(
      <Render
        template={{ version: 1, ...template }}
        data={data}
        texts={texts}
        locale="nb"
        props={extra.props}
        variants={extra.variants}
        state={extra.state ?? 'filled'}
        onEvent={vi.fn()}
      />,
    );
  const card: TemplateNode = {
    type: 'card',
    id: 'box',
    children: [{ type: 'heading', id: 'title', level: 3, text: { t: 'title' } }],
  };
  const tone = {
    values: ['plain', 'tinted'],
    default: 'plain',
    apply: {
      tinted: {
        box: { variant: 'tinted', look: { shadow: 'shadow.sm' } },
        title: { text: { t: 'more' } },
      },
    },
  };
  const box = (container: HTMLElement) => container.querySelector('[data-node="box"]');

  it('draws the default variant unless a setting or the variants prop picks another', () => {
    expect(
      box(v2({ root: card, variants: { tone } }).container)?.getAttribute('data-variant'),
    ).toBe('default');
    cleanup();
    expect(
      box(
        v2({ root: card, variants: { tone } }, { props: { tone: 'tinted' } }).container,
      )?.getAttribute('data-variant'),
    ).toBe('tinted');
    cleanup();
    const picked = v2(
      { root: card, variants: { tone } },
      { variants: { tone: 'tinted' } },
    ).container;
    expect(box(picked)?.getAttribute('data-variant')).toBe('tinted');
    expect(box(picked)?.getAttribute('data-shadow')).toBe('sm');
    cleanup();
    expect(
      box(
        v2({ root: card, variants: { tone } }, { variants: { tone: 'loud' } }).container,
      )?.getAttribute('data-variant'),
    ).toBe('default');
  });

  it('never lets a variant change a text, even in a template that skipped the check', () => {
    v2({ root: card, variants: { tone } }, { variants: { tone: 'tinted' } });
    expect(screen.getByRole('heading', { name: 'Tittel' })).toBeTruthy();
  });

  it('never lets a variant rebind a table to another list, even in a template that skipped the check', () => {
    const table: TemplateNode = {
      type: 'table',
      id: 'tbl',
      rows: 'sources',
      as: 's',
      columns: [{ header: { t: 'title' }, cell: { type: 'paragraph', text: { bind: 's.title' } } }],
    };
    v2({
      root: table,
      variants: {
        tone: { values: ['a', 'b'], default: 'b', apply: { b: { tbl: { rows: 'other' } } } },
      },
    });
    expect(screen.getByText('Klarspråk i staten')).toBeTruthy();
  });

  it('draws a look as Designsystemet token attributes, through the template tokens', () => {
    const { container } = v2({
      root: { ...card, look: { padding: 'roomy', radius: 'radius.lg', color: 'color.brand1' } },
      tokens: { roomy: 'size.6' },
    });
    const node = box(container);
    expect(node?.getAttribute('data-pad')).toBe('6');
    expect(node?.getAttribute('data-radius')).toBe('lg');
    expect(node?.getAttribute('data-color')).toBe('brand1');
  });

  it('draws no look that is not an allow-listed token', () => {
    const { container } = v2({ root: { ...card, look: { padding: '12px', shadow: 'radius.lg' } } });
    expect(box(container)?.getAttribute('data-pad')).toBeNull();
    expect(box(container)?.getAttribute('data-shadow')).toBeNull();
  });

  it('marks nodes for the responsive verbs and turns on the container query', () => {
    const { container } = v2({
      root: { type: 'stack', id: 'list', children: [card] },
      responsive: {
        narrow: { hide: ['box'], gap: { list: 'sm' } },
        wide: { columns: { list: 2 } },
      },
    });
    expect(container.querySelector('.uib-declarative')?.getAttribute('data-responsive')).toBe(
      'true',
    );
    const list = container.querySelector('[data-node="list"]');
    expect(list?.getAttribute('data-narrow-gap')).toBe('sm');
    expect(list?.getAttribute('data-wide-columns')).toBe('2');
    expect(box(container)?.getAttribute('data-narrow-hide')).toBe('true');
  });

  it("keeps a skeleton's own rows when a variant changes only its shape", () => {
    Object.assign(document, { getAnimations: () => [] });
    const { container } = v2({
      root: { type: 'skeleton', id: 'load', rows: 3 },
      variants: {
        shape: { values: ['a', 'b'], default: 'b', apply: { b: { load: { variant: 'circle' } } } },
      },
    });
    expect(container.querySelectorAll('.ds-skeleton[data-variant="circle"]')).toHaveLength(3);
  });

  it('draws a loading state as skeleton rows', () => {
    Object.assign(document, { getAnimations: () => [] });
    const { container } = v2(
      { root: card, states: { loading: { type: 'skeleton', rows: 3 } } },
      { state: 'loading' },
    );
    expect(container.querySelectorAll('.ds-skeleton')).toHaveLength(3);
  });

  it('draws a slot by its default, and no slot inside it', () => {
    const { container } = v2({
      root: { type: 'stack', children: [{ type: 'slot', name: 'footer' }] },
      slots: {
        footer: {
          allow: ['tag', 'card'],
          default: [
            { type: 'tag', text: { t: 'more' } },
            { type: 'card', children: [{ type: 'slot', name: 'footer' }] },
          ],
        },
      },
    });
    expect(screen.getAllByText('Mer')).toHaveLength(1);
    expect(container.querySelectorAll('.ds-card')).toHaveLength(1);
  });

  it('repeats an each as often as its prop says, within the limit', () => {
    const each = (props: Record<string, string | number>) => {
      cleanup();
      v2(
        {
          root: {
            type: 'each',
            of: 'sources',
            as: 's',
            max: { prop: 'max' },
            children: [{ type: 'paragraph', text: { bind: 's.title' } }],
          },
        },
        { props },
      );
      return screen.queryAllByText(/Klarspråk|Språkrådet|Veileder/).length;
    };
    expect(each({ max: 2 })).toBe(2);
    expect(each({ max: '1' })).toBe(1);
    expect(each({})).toBe(3);
  });

  it('draws a menu whose items send their events', () => {
    HTMLElement.prototype.togglePopover ??= () => false;
    const onEvent = vi.fn();
    render(
      <Render
        template={{
          version: 1,
          root: {
            type: 'menu',
            id: 'actions',
            label: { t: 'more' },
            items: [
              { text: { t: 'open' }, event: { name: 'copy', text: { bind: 'question.text' } } },
              {
                text: { t: 'les' },
                event: { name: 'copy', text: { bind: 'question.text' }, format: 'markdown' },
              },
            ],
          },
        }}
        data={{ question: { text: '## Hva er [klarspråk](https://www.digdir.no)?' } }}
        texts={texts}
        locale="nb"
        state="filled"
        onEvent={onEvent}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Åpne', hidden: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Les mer', hidden: true }));

    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
      { name: 'copy', text: 'Hva er klarspråk?', format: 'plain' },
      { name: 'copy', text: '## Hva er [klarspråk](https://www.digdir.no)?', format: 'markdown' },
    ]);
  });

  it('turns Markdown into plain text in linear time', () => {
    const started = performance.now();
    plainFromMarkdown(`${'['.repeat(50_000)}${'](x'.repeat(50_000)}`);
    plainFromMarkdown('#'.repeat(100_000));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(plainFromMarkdown('# Tittel\n- **punkt** med `kode`\n> sitat\n1. første')).toBe(
      'Tittel\npunkt med kode\nsitat\nførste',
    );
  });
});
