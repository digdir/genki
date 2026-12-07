// @vitest-environment jsdom
import type { StreamEvent } from '@genai/client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fromTemplate, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskParams, AssistantApi } from './api.js';
import { Assistant } from './Assistant.js';
import { droppedOf, filtersFound } from './screened.js';

const rows: ModelRow[] = [
  {
    id: 'ka__default',
    _service: 'ka',
    _service_title: 'KA',
    _variant_title: 'Standard',
    _pickable: true,
    _chat: true,
    _default: true,
    _datasets: [{ tenant: 'digdir', 'dataset-config-key': 'kudos', filters: [] }],
  },
];

const screened = {
  stage: 'screen',
  label: 'Valgte bort 1 av 3 dokumenter',
  count: 3,
  dropped: [{ id: 'd7', title: 'Veiledning av nyutdannede lærere', reason: 'Annet tema.' }],
};

const fake = () => {
  const asked: AskParams[] = [];
  const api: AssistantApi = {
    loadModels: vi.fn(async () => rows),
    loadThreads: vi.fn(async () => []),
    loadThread: vi.fn(async () => ({ title: 'Tråd', turns: [] })),
    loadCorpora: vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]),
    loadFields: vi.fn(async () => []),
    loadFacets: vi.fn(async () => []),
    loadAbout: vi.fn(async () => undefined),
    ask: async function* (params): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'step', step: screened };
      yield { type: 'text', text: 'Fant to evalueringer.' };
      yield {
        type: 'done',
        answer: {
          id: 'a',
          text: 'Fant to evalueringer.',
          sources: [],
          citations: [],
          noAnswer: false,
          taskId: `task-${asked.length}`,
        },
      };
    },
  };
  return { api, asked };
};

beforeEach(() => {
  window.matchMedia = ((media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
  document.getAnimations ??= () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  history.replaceState(null, '', '/');
});
afterEach(cleanup);

const ask = async (question: string) => {
  const field = await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy());
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

describe('«Valgt bort» in the hosted assistant', () => {
  it('shows the documents screening dropped, and sends one the user added back with the next question only', async () => {
    const { api, asked } = fake();
    render(
      <Assistant
        api={api}
        layout={fromTemplate('without-filter').layout}
        service="ka"
        tenant="digdir"
      />,
    );
    await ask('Hva sier evalueringene om digital veiledning?');

    expect(await screen.findByText('Valgt bort (1)')).toBeTruthy();
    expect(screen.getByText('Annet tema.')).toBeTruthy();
    const addBack = screen.getByRole('button', {
      name: 'Ta med Veiledning av nyutdannede lærere neste gang',
    });
    await waitFor(() => expect(addBack.hasAttribute('disabled')).toBe(false));
    await act(async () => {
      fireEvent.click(addBack);
    });
    await ask('Spør igjen');
    await waitFor(() => expect(asked).toHaveLength(2));
    await ask('Og en gang til');
    await waitFor(() => expect(asked).toHaveLength(3));

    expect(asked[0]?.keep).toBeUndefined();
    expect(asked[1]?.keep).toEqual(['d7']);
    expect(asked[2]?.keep).toBeUndefined();
  });

  it('reads the filters a documents frame found by only for the fields the filter shows', () => {
    const fields = [{ id: 'type', label: 'Dokumenttyper', options: [] }];
    expect(
      filtersFound(
        { stage: 'documents', filters: { type: ['Evaluering', 3], orgs_short: ['NAV'] } },
        fields,
      ),
    ).toEqual({ type: ['Evaluering'] });
    expect(filtersFound({ stage: 'documents', filters: { orgs_short: ['NAV'] } }, fields)).toBe(
      undefined,
    );
    expect(filtersFound({ stage: 'screen', filters: { type: ['x'] } }, fields)).toBeUndefined();
  });

  it('reads only http and https links from a screening frame', () => {
    expect(
      droppedOf({
        stage: 'screen',
        dropped: [
          { id: 'x', title: 'X', url: 'javascript:alert(1)', reason: 'r' },
          { title: 'no id' },
        ],
      }),
    ).toEqual([{ id: 'x', title: 'X', reason: 'r' }]);
  });
});
