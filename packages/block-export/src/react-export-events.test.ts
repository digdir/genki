// @vitest-environment jsdom
import type { BlockData } from '@genai/contracts/block-fields';
import type { BlockTemplate } from '@genai/contracts/block-template';
import type { BlockTexts } from '@genai/contracts/blocks';
import { Render } from '@genai/ui-blocks/declarative';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ComponentType } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { everyElement, everyElementData, load } from './examples.test-utils.js';
import { exportReact, type ExportableBlock } from './index.js';

afterEach(cleanup);

const pressAll = () => {
  for (const button of screen.getAllByRole('button')) fireEvent.click(button);
};

describe('React export events', () => {
  it('sends the same events as the stage when every button is pressed', () => {
    const fromStage: unknown[] = [];
    render(
      createElement(Render, {
        template: everyElement.spec?.template as BlockTemplate,
        data: everyElementData as BlockData,
        texts: everyElement.spec?.texts as BlockTexts,
        locale: 'nb',
        state: 'filled',
        onEvent: (event) => fromStage.push(event),
      }),
    );
    pressAll();
    cleanup();
    const result = exportReact(everyElement);
    if (!result) throw new Error('not exported');
    const Exported = load(result.source)[result.componentName] as ComponentType<
      Record<string, unknown>
    >;
    const fromExport: unknown[] = [];
    render(
      createElement(Exported, {
        data: everyElementData,
        onEvent: (event: unknown) => fromExport.push(event),
      }),
    );
    pressAll();
    expect(fromStage).toContainEqual({ name: 'ask', question: 'Hva er klarspråk?' });
    expect(fromStage).toContainEqual({ name: 'open-document', index: 2 });
    expect(fromExport).toEqual(fromStage);
  });

  it('sends a page and a filter taken from props, like the stage', () => {
    const fromProps: ExportableBlock = {
      metadata: { id: 'fra-props', name: 'Fra props' },
      spec: {
        tier: 'declarative',
        texts: { nb: { go: 'Gå', filter: 'Filtrer' } },
        template: {
          version: 1,
          root: {
            type: 'row',
            children: [
              {
                type: 'button',
                text: { t: 'go' },
                event: { name: 'open-page', page: 'props.page' },
              },
              {
                type: 'button',
                text: { t: 'filter' },
                event: { name: 'set-filter', field: 'props.field', values: 'props.value' },
              },
            ],
          },
        },
      },
    };
    const props = { page: 'om', field: 'tema', value: 'skatt' };
    const fromStage: unknown[] = [];
    render(
      createElement(Render, {
        template: fromProps.spec?.template as BlockTemplate,
        data: {},
        texts: fromProps.spec?.texts as BlockTexts,
        locale: 'nb',
        state: 'filled',
        props,
        onEvent: (event) => fromStage.push(event),
      }),
    );
    pressAll();
    cleanup();
    const result = exportReact(fromProps);
    if (!result) throw new Error('not exported');
    const Exported = load(result.source)[result.componentName] as ComponentType<
      Record<string, unknown>
    >;
    const fromExport: unknown[] = [];
    render(
      createElement(Exported, {
        data: {},
        props,
        onEvent: (event: unknown) => fromExport.push(event),
      }),
    );
    pressAll();
    expect(fromStage).toEqual([
      { name: 'open-page', page: 'om' },
      { name: 'set-filter', field: 'tema', values: ['skatt'] },
    ]);
    expect(fromExport).toEqual(fromStage);
  });

  it('uses the prop defaults when the caller passes no props, so an imported link and page still work', () => {
    const withDefaults: ExportableBlock = {
      metadata: { id: 'standard', name: 'Standard' },
      spec: {
        tier: 'declarative',
        texts: { nb: { go: 'Gå' } },
        props: { type: 'object', properties: { page: { type: 'string', default: 'om' } } },
        template: {
          version: 1,
          root: {
            type: 'button',
            text: { t: 'go' },
            event: { name: 'open-page', page: 'props.page' },
          },
        },
      },
    };
    const result = exportReact(withDefaults);
    if (!result) throw new Error('not exported');
    const Exported = load(result.source)[result.componentName] as ComponentType<
      Record<string, unknown>
    >;
    const sent: unknown[] = [];
    render(createElement(Exported, { data: {}, onEvent: (event: unknown) => sent.push(event) }));
    pressAll();
    expect(sent).toEqual([{ name: 'open-page', page: 'om' }]);
  });
});
