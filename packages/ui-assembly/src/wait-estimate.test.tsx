// @vitest-environment jsdom
import type { StreamEvent } from '@genai/client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fromTemplate, type AssistantLayout, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerPlan, AssistantApi } from './api.js';
import { Assistant } from './Assistant.js';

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

const plan: AnswerPlan = {
  questions: ['Hvilke tiltak er evaluert?'],
  scope: {},
  format: 'answer',
  depth: 'thorough',
  estimateSeconds: 140,
};

const api: AssistantApi = {
  loadModels: vi.fn(async () => rows),
  loadThreads: vi.fn(async () => []),
  loadThread: vi.fn(async () => ({ title: 'Tråd', turns: [] })),
  loadCorpora: vi.fn(async () => [{ key: 'kudos', label: 'Kudos' }]),
  loadFields: vi.fn(async () => []),
  loadFacets: vi.fn(async () => []),
  loadAbout: vi.fn(async () => undefined),
  ask: async function* (params): AsyncGenerator<StreamEvent, void> {
    if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
    if (params.plan) {
      await new Promise<void>((done) => params.signal?.addEventListener('abort', () => done()));
      return;
    }
    yield { type: 'text', text: 'Slik vil jeg gå fram.' };
    yield {
      type: 'done',
      answer: {
        id: 'a',
        text: 'Slik vil jeg gå fram.',
        sources: [],
        citations: [],
        noAnswer: false,
        taskId: 'task-1',
        plan,
      },
    };
  },
};

const base = fromTemplate('without-filter').layout;
const layout: AssistantLayout = {
  ...base,
  zones: Object.fromEntries(
    Object.entries(base.zones).map(([zone, placed]) => [
      zone,
      placed.map((p) =>
        p.block === 'chat'
          ? { ...p, research: { technique: 'deep-research@1', preset: 'standard', monthlyKr: 50 } }
          : p,
      ),
    ]),
  ) as AssistantLayout['zones'],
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

describe('waiting for a planned run', () => {
  it('a run started from a plan card waits against the plan estimate, not the ordinary slow threshold', async () => {
    render(<Assistant api={api} layout={layout} service="ka" tenant="digdir" />);
    const field = await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy(),
    );
    fireEvent.change(field, { target: { value: 'Hva sier evalueringene?' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
    });
    const start = await screen.findByRole('button', { name: 'Start' });
    await act(async () => {
      fireEvent.click(start);
    });
    expect(await screen.findByText(/^\d+ s av ca\. 2 min$/)).toBeTruthy();
    expect(screen.queryByText('Dette tar lengre tid enn vanlig.')).toBeNull();
  });
});
