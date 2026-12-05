// @vitest-environment jsdom
import { ApiError, type StreamEvent } from '@genai/client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fromTemplate, type AssistantLayout, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskParams, AssistantApi } from './api.js';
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

const suggested: string[] = [];

const fake = (noAnswer = false, refuse = false) => {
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
      if (refuse) throw new ApiError(429, 'Used up.', 'research_limit_reached');
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'text', text: noAnswer ? '' : 'Ventetiden gikk ned.' };
      if (params.followUps) yield { type: 'follow-ups', questions: suggested };
      yield {
        type: 'done',
        answer: {
          id: 'a',
          text: noAnswer ? '' : 'Ventetiden gikk ned.',
          sources: [],
          citations: [],
          noAnswer,
          taskId: `task-${asked.length}`,
          ...(params.followUps ? { followUps: suggested } : {}),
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

const research = { technique: 'deep-research@1', preset: 'standard', monthlyKr: 50 };

const layout = (on: boolean): AssistantLayout => {
  const base = fromTemplate('without-filter').layout;
  return {
    ...base,
    zones: Object.fromEntries(
      Object.entries(base.zones).map(([zone, placed]) => [
        zone,
        placed.map((p) => (p.block === 'chat' && on ? { ...p, research } : p)),
      ]),
    ) as AssistantLayout['zones'],
  };
};

const ask = async (question: string) => {
  const field = await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy());
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

const chip = () => screen.queryByRole('checkbox', { name: 'Dyp research' });

describe('the «Dyp research» chip in the composer', () => {
  it('shows no chip when the owner has not bound research to the chat block', async () => {
    const { api } = fake();
    render(<Assistant api={api} layout={layout(false)} service="ka" tenant="digdir" />);
    await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
    expect(chip()).toBeNull();
  });

  it('sends the next question with research, then turns itself off for the question after', async () => {
    const { api, asked } = fake();
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" />);
    const toggle = await screen.findByRole('checkbox', { name: 'Dyp research' });
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect((chip() as HTMLInputElement).checked).toBe(true);

    await ask('Hva sier evalueringene om digital veiledning?');
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.research).toBe(true);
    expect((chip() as HTMLInputElement).checked).toBe(false);

    await screen.findByText('Ventetiden gikk ned.');
    await ask('Og i 2024?');
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.research).toBeUndefined();
  });

  it("says the month's deep research is used up when genki refuses for the cap", async () => {
    const { api } = fake(false, true);
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" />);
    await act(async () => {
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Dyp research' }));
    });
    await ask('Hva sier evalueringene?');
    expect(await screen.findByText('Månedens dyp research er brukt opp')).toBeTruthy();
  });
});
