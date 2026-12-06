// @vitest-environment jsdom
import { ApiError, type StreamEvent } from '@genai/client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fromTemplate, type AssistantLayout, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnswerPlan, AskParams, AssistantApi } from './api.js';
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

const scoped: AnswerPlan = {
  questions: ['Hvilke tiltak er evaluert?'],
  scope: { types: ['Evaluering'] },
  format: 'table',
  depth: 'thorough',
  estimateSeconds: 140,
  research: {
    brief: 'Hva evalueringene sier om digital veiledning av innbyggere.',
    term: 'digital veiledning',
    include: [],
    exclude: ['veiledning av lærere'],
    subQuestions: ['Hvilke tiltak er evaluert?'],
    filters: { types: ['Evaluering'] },
    format: 'answer-table',
    estimate: { kr: 4.3, seconds: 140 },
  },
};

const fake = (noAnswer = false, refuse = false, planFor?: (params: AskParams) => boolean) => {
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
          ...(planFor?.(params) ? { plan: scoped } : {}),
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

describe('the plan card of a deep research question', () => {
  const start = async () => {
    const button = await screen.findByRole('button', { name: 'Start' });
    await act(async () => {
      fireEvent.click(button);
    });
  };

  it('starts the run as deep research, with the edited scope, though the chip turned itself off', async () => {
    const { api, asked } = fake(false, false, (params) => !params.plan);
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" />);
    await act(async () => {
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Dyp research' }));
    });
    await ask('Hva sier evalueringer 2022 til 2024 om digital veiledning?');
    await start();

    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.research).toBe(true);
    expect(asked[1]?.plan?.research?.term).toBe('digital veiledning');
  });

  it('starts a plan of a question asked without deep research as an ordinary run', async () => {
    const { api, asked } = fake(false, false, (params) => !params.plan);
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" />);
    await ask('Hva sier evalueringene om digital veiledning?');
    await start();

    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.research).toBeUndefined();
    expect(asked[1]?.plan).toBeTruthy();
  });

  it('starts a stored scope card as deep research after a reload', async () => {
    const { api, asked } = fake();
    api.loadThreads = vi.fn(async () => [
      { id: 't-scope', title: 'Scope', updatedAt: Date.now(), service: 'ka' },
    ]);
    api.loadThread = vi.fn(async () => ({
      title: 'Scope',
      turns: [
        {
          id: 'm1',
          question: 'Hva sier evalueringene om digital veiledning?',
          askedAt: 1,
          answer: {
            text: 'Forslag til plan.',
            status: 'complete' as const,
            created: 2,
            plan: scoped,
          },
        },
      ],
    }));
    history.replaceState(null, '', '/?t=t-scope');
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" threadInUrl />);
    await start();

    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.research).toBe(true);
  });
});
