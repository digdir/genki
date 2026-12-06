// @vitest-environment jsdom
import type { StreamEvent } from '@genai/client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  fromTemplate,
  withLook,
  withSetting,
  type AssistantLayout,
  type ModelRow,
} from '@genai/ui-blocks';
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

const suggested = ['Hva var ventetiden i 2023?', 'Hvordan ble den målt?'];

const fake = (noAnswer = false) => {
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

const layout = (on: boolean, look: 'current' | 'next' = 'current'): AssistantLayout => {
  const state = withSetting(fromTemplate('without-filter'), 'chat', 'followUps', on);
  return (look === 'next' ? withLook(state, 'next') : state).layout;
};

const ask = async (question: string) => {
  const field = await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy());
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

const chips = () => screen.queryByRole('list', { name: 'Forslag til oppfølgingsspørsmål' });

describe('suggested follow-up questions in the hosted assistant', () => {
  for (const look of ['current', 'next'] as const)
    it(`shows the follow-up questions as chips under the answer in the ${look} look, and asks one when chosen`, async () => {
      const { api, asked } = fake();
      render(<Assistant api={api} layout={layout(true, look)} service="ka" tenant="digdir" />);
      await ask('Hva sier årsrapportene om ventetid?');

      const chip = await screen.findByRole('button', { name: suggested[0] });
      expect(chips()).toBeTruthy();
      await act(async () => {
        fireEvent.click(chip);
      });

      await waitFor(() => expect(asked).toHaveLength(2));
      expect(asked[1]?.question).toBe(suggested[0]);
    });

  for (const on of [true, false])
    it(`ends an answer without the fixed closing question, with follow-ups ${on ? 'on' : 'off'}`, async () => {
      const { api } = fake();
      render(<Assistant api={api} layout={layout(on)} service="ka" tenant="digdir" />);
      await ask('Hva sier årsrapportene om ventetid?');

      await screen.findByText('Ventetiden gikk ned.');
      if (on) await screen.findByRole('button', { name: suggested[0] });
      expect(screen.queryByText('Er det noe mer jeg kan hjelpe deg med?')).toBeNull();
    });

  it('asks genki for follow-up questions only when the owner turned them on', async () => {
    const { api, asked } = fake();
    render(<Assistant api={api} layout={layout(false)} service="ka" tenant="digdir" />);
    await ask('Hva sier årsrapportene om ventetid?');

    await screen.findByText('Ventetiden gikk ned.');
    expect(asked[0]?.followUps).toBeUndefined();
    expect(chips()).toBeNull();
  });

  it('shows no follow-up questions under an answer that found nothing', async () => {
    const { api } = fake(true);
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" />);
    await ask('Hva sier årsrapportene om ventetid?');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy(),
    );
    expect(chips()).toBeNull();
  });

  it('keeps the follow-up questions under the latest answer only', async () => {
    const { api } = fake();
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" />);
    await ask('Hva sier årsrapportene om ventetid?');
    await screen.findByRole('button', { name: suggested[0] });
    await ask('Og for Nav?');

    await waitFor(() =>
      expect(screen.getAllByRole('list', { name: 'Forslag til oppfølgingsspørsmål' })).toHaveLength(
        1,
      ),
    );
  });
});
