// @vitest-environment jsdom
import type { BlockData } from '@genai/contracts/block-fields';
import type { BlockTemplate } from '@genai/contracts/block-template';
import type { BlockTexts } from '@genai/contracts/blocks';
import { Render } from '@genai/ui-blocks/declarative';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ComponentType } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { everyElement, everyElementData, load } from './examples.test-utils.js';
import { exportReact } from './index.js';

afterEach(cleanup);

const pressAll = () => {
  for (const button of screen.getAllByRole('button')) fireEvent.click(button);
};

describe('React export events', () => {
  it('sends the same events as the stage when every button is pressed', async () => {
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
    const result = await exportReact(everyElement);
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
});
