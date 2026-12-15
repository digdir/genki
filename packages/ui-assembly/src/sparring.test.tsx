// @vitest-environment jsdom
import type { AnswerPlan, StreamEvent } from '@genai/client';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fromTemplate, withSetting, type AssistantLayout, type ModelRow } from '@genai/ui-blocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskParams, AssistantApi } from './api.js';
import { Assistant } from './Assistant.js';

const rows: ModelRow[] = [
  {
    id: 'ka__grundig',
    _service: 'ka',
    _service_title: 'KA',
    _variant_title: 'Grundig',
    _pickable: true,
    _chat: true,
    _datasets: [{ tenant: 'digdir', 'dataset-config-key': 'kudos', filters: [] }],
  },
  {
    id: 'ka__rask',
    _service: 'ka',
    _service_title: 'KA',
    _variant_title: 'Rask',
    _pickable: true,
    _chat: true,
    _datasets: [{ tenant: 'digdir', 'dataset-config-key': 'kudos', filters: [] }],
  },
];

const plan: AnswerPlan = {
  questions: ['Hva hindrer deling av data?', 'Hvilke tiltak finnes?'],
  scope: { types: ['Årsrapport'] },
  format: 'answer',
  depth: 'thorough',
  estimateSeconds: 60,
};

const sources = [
  {
    index: 1,
    title: 'Årsrapport 2023',
    documentId: '1',
    document_type: 'Årsrapport',
    excerpts: [{ chunkId: 'c1', text: 'Data deles lite.' }],
  },
  {
    index: 2,
    title: 'Tildelingsbrev 2023',
    documentId: '2',
    document_type: 'Tildelingsbrev',
    excerpts: [{ chunkId: 'c2', text: 'Del mer data.' }],
  },
  {
    index: 3,
    title: 'Årsrapport 2024',
    documentId: '3',
    document_type: 'Årsrapport',
    excerpts: [{ chunkId: 'c3', text: 'Deling øker.' }],
  },
];

const fake = (
  answer: (params: AskParams) => Partial<Extract<StreamEvent, { type: 'done' }>['answer']>,
  fails: (call: number) => boolean = () => false,
) => {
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
      if (fails(asked.length)) throw new Error('network');
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      const done = { id: 'a', text: 'Svar [1].', sources: [], citations: [], noAnswer: false };
      yield {
        type: 'done',
        answer: { ...done, taskId: `task-${asked.length}`, ...answer(params) },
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

const layout = (refine: boolean): AssistantLayout =>
  withSetting(fromTemplate('without-filter'), 'chat', 'refine', refine).layout;

const draw = (api: AssistantApi, refine = true) =>
  render(<Assistant api={api} layout={layout(refine)} service="ka" tenant="digdir" />);

const ask = async (question: string) => {
  const field = await screen.findByRole('textbox', { name: /^(Spørsmål til|Still et spørsmål)/ });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send spørsmålet' })).toBeTruthy());
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

describe('sparring in the hosted assistant', () => {
  it('the plan card starts a new turn with the edited plan', async () => {
    const { api, asked } = fake((params) =>
      params.plan ? { sources } : { text: 'Forslag til plan.', plan },
    );
    draw(api);
    await ask('Hva hindrer datadeling?');
    fireEvent.click(await screen.findByRole('button', { name: 'Fjern delspørsmål 2' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    });
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.plan).toEqual({ ...plan, questions: ['Hva hindrer deling av data?'] });
    expect(asked[1]?.question).toBe('- Hva hindrer deling av data?');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start' })).toBeNull());
  });

  it('a plan card is not an answer: no copy or feedback row, and its sources are not «none»', async () => {
    const { api } = fake((params) =>
      params.plan ? { sources } : { text: 'Forslag til plan.', plan },
    );
    render(
      <Assistant
        api={api}
        layout={layout(true)}
        service="ka"
        tenant="digdir"
        onFeedback={vi.fn()}
      />,
    );
    await ask('Hva hindrer datadeling?');
    await screen.findByRole('button', { name: 'Start' });
    expect(screen.queryByRole('button', { name: /^Kopier/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Nyttig|Ikke nyttig)$/ })).toBeNull();
    expect(document.body.textContent).not.toContain('Ingen kilder til dette svaret');
    expect(document.body.textContent).toContain('Kildene vises her når planen er gjennomført.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    });
    expect(await screen.findByRole('button', { name: /^Kopier/ })).toBeTruthy();
  });

  it('after «Start» the person’s message says «Start planen», not the sub-questions it sent', async () => {
    const { api, asked } = fake((params) =>
      params.plan ? { sources } : { text: 'Forslag til plan.', plan },
    );
    draw(api);
    await ask('Hva hindrer datadeling?');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    });
    await waitFor(() => expect(asked).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Start' })).toBeNull());
    const said = [...document.querySelectorAll('.uib-conversation-question')].map((q) =>
      q.textContent?.trim(),
    );
    expect(said).toEqual(['Hva hindrer datadeling?', 'Start planen']);
  });

  it('after a reload a started plan’s card shows the plan as edited, under «Start planen»', async () => {
    const { api } = fake(() => ({}));
    const edited = { ...plan, questions: ['Hva hindrer deling av data?'] };
    api.loadThreads = vi.fn(async () => [
      { id: 't-plan', title: 'Plan', updatedAt: Date.now(), service: 'ka' },
    ]);
    api.loadThread = vi.fn(async () => ({
      title: 'Plan',
      turns: [
        {
          id: 'm1',
          question: 'Hva hindrer datadeling?',
          askedAt: 1,
          answer: { text: 'Forslag til plan.', status: 'complete' as const, created: 2, plan },
        },
        {
          id: 'm3',
          question: '- Hva hindrer deling av data?\nÅrsrapport',
          askedAt: 3,
          steering: { plan: edited },
          answer: { text: 'Svar [1].', status: 'complete' as const, created: 4, sources },
        },
      ],
    }));
    history.replaceState(null, '', '/?t=t-plan');
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" threadInUrl />);
    const first = await screen.findByRole('textbox', { name: 'Delspørsmål 1' });
    expect((first as HTMLInputElement).value).toBe('Hva hindrer deling av data?');
    expect(screen.queryByRole('textbox', { name: 'Delspørsmål 2' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    const said = [...document.querySelectorAll('.uib-conversation-question')].map((q) =>
      q.textContent?.trim(),
    );
    expect(said).toEqual(['Hva hindrer datadeling?', 'Start planen']);
  });

  it('a scope plan asks which meaning the user means, then starts a new turn with the chosen term', async () => {
    const research = {
      brief: 'Hva evalueringer sier om digital veiledning.',
      include: [],
      exclude: [],
      subQuestions: plan.questions,
      filters: { types: ['Evaluering'] },
      format: 'answer-table' as const,
      estimate: { kr: 3.5, seconds: 110 },
      ambiguity: { question: 'Hva mener du?', options: ['Innbyggere', 'Lærere'] },
    };
    const { api, asked } = fake((params) =>
      params.plan ? { sources } : { text: 'Forslag til plan.', plan: { ...plan, research } },
    );
    draw(api);
    await ask('Hva sier evalueringene om digital veiledning?');
    fireEvent.click(await screen.findByRole('radio', { name: 'Innbyggere' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    });
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.plan?.research).toMatchObject({
      term: 'Innbyggere',
      subQuestions: plan.questions,
    });
    expect(asked[1]?.plan?.research).not.toHaveProperty('ambiguity');
  });

  it('refine chips send a refine of the answer’s run', async () => {
    const { api, asked } = fake(() => ({ sources }));
    draw(api);
    await ask('Hva hindrer datadeling?');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Bare årsrapport' }));
    });
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]?.refine).toEqual({ of: 'task-1', ask: 'scope', scope: 'Årsrapport' });
    expect(asked[1]?.question).toBe('Bare årsrapport');
  });

  it('regenerating a refine or a started plan sends the refine or plan again', async () => {
    const { api, asked } = fake(
      (params) =>
        params.plan || params.refine ? { sources } : { text: 'Forslag til plan.', plan },
      (call) => call === 2 || call === 4,
    );
    draw(api);
    await ask('Hva hindrer datadeling?');
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Start' }));
    });
    await waitFor(() => expect(asked).toHaveLength(2));
    const regenerateLast = async () => {
      const buttons = await screen.findAllByRole('button', { name: 'Prøv igjen' });
      await act(async () => {
        fireEvent.click(buttons.at(-1) as HTMLElement);
      });
    };

    await regenerateLast();
    await waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2]?.plan).toEqual(plan);
    expect(asked[2]?.question).toBe(asked[1]?.question);

    await act(async () => {
      fireEvent.click(
        (await screen.findAllByRole('button', { name: 'Kortere' })).at(-1) as HTMLElement,
      );
    });
    await waitFor(() => expect(asked).toHaveLength(4));
    await regenerateLast();
    await waitFor(() => expect(asked).toHaveLength(5));
    expect(asked[4]?.refine).toEqual(asked[3]?.refine);
    expect(asked[4]?.question).toBe('Kortere');
  });

  it('no refine chips under an answer without sources, nor where the layout leaves them off', async () => {
    const bare = fake(() => ({}));
    draw(bare.api);
    await ask('Hei');
    await waitFor(() => expect(document.querySelector('.uib-answer-text')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Kortere' })).toBeNull();
    cleanup();
    draw(fake(() => ({ sources })).api, false);
    await ask('Hva hindrer datadeling?');
    await waitFor(() => expect(document.querySelector('.uib-answer-text')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Kortere' })).toBeNull();
  });

  it('a stored plan turn shows its card after reload', async () => {
    const { api } = fake(() => ({}));
    api.loadThreads = vi.fn(async () => [
      { id: 't-plan', title: 'Plan', updatedAt: Date.now(), service: 'ka' },
    ]);
    api.loadThread = vi.fn(async () => ({
      title: 'Plan',
      turns: [
        {
          id: 'm1',
          question: 'Hva hindrer datadeling?',
          askedAt: 1,
          answer: { text: 'Forslag til plan.', status: 'complete' as const, created: 2, plan },
        },
      ],
    }));
    history.replaceState(null, '', '/?t=t-plan');
    render(<Assistant api={api} layout={layout(true)} service="ka" tenant="digdir" threadInUrl />);
    expect(await screen.findByRole('textbox', { name: 'Delspørsmål 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  });

  it('Rask and Grundig switch the variant', async () => {
    const { api, asked } = fake(() => ({}));
    draw(api);
    fireEvent.click(await screen.findByRole('radio', { name: 'Rask' }));
    await ask('Hei');
    expect(asked[0]?.model).toBe('ka__rask');
  });
});
