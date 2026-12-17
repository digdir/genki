// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { BuiltInTextScope, fromTemplate, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantApi } from './api.js';
import { Assistant } from './Assistant.js';

afterEach(cleanup);

beforeEach(() => {
  window.matchMedia = ((media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => 1920,
  });
  Element.prototype.scrollIntoView ??= () => {};
  document.getAnimations ??= () => [];
  Element.prototype.scrollTo ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

const rows: ModelRow[] = [
  {
    id: 'ka__default',
    _service: 'ka',
    _service_title: 'KA',
    _variant_title: 'Svar med kilder',
    _pickable: true,
    _chat: true,
    _datasets: [],
  },
];

const api: AssistantApi = {
  loadModels: vi.fn(async () => rows),
  loadThreads: vi.fn(async () => []),
  loadThread: vi.fn(async () => ({ title: '', turns: [] })),
  loadCorpora: vi.fn(async () => []),
  loadFields: vi.fn(async () => []),
  loadFacets: vi.fn(async () => []),
  loadAbout: vi.fn(async () => undefined),
  ask: async function* () {},
};

describe('a hosted assistant with look editions of its built-in blocks', () => {
  it('draws the words of each pinned look inside the host’s text scope and leaves its variables to the stylesheet the host loads', async () => {
    const { container } = render(
      <BuiltInTextScope
        looks={{
          chat: {
            variables: { '--genai-composer-disclaimer-color': 'color.text-default' },
            texts: { nb: { 'composer.disclaimer': '{name} tar feil av og til.' } },
          },
        }}
      >
        <Assistant
          api={api}
          layout={fromTemplate('knowledge-assistant').layout}
          service="ka"
          tenant="digdir"
          profile={{ assistantName: 'KA' }}
        />
      </BuiltInTextScope>,
    );
    expect(await screen.findByText('KA tar feil av og til.')).toBeTruthy();
    expect(container.querySelector('[data-genai-look]')).toBeNull();
  });

  it('gives its words to what the assistant draws around the blocks too', async () => {
    render(
      <BuiltInTextScope
        looks={{ threads: { texts: { nb: { 'threads.heading': 'Mine samtaler' } } } }}
      >
        <Assistant
          api={api}
          layout={fromTemplate('knowledge-assistant').layout}
          service="ka"
          tenant="digdir"
          profile={{ assistantName: 'KA' }}
        />
      </BuiltInTextScope>,
    );
    await screen.findByText(/^KA kan gjøre feil/);
    expect(document.body.innerHTML).toContain('Mine samtaler');
  });
});
