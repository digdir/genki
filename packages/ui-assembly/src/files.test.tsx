// @vitest-environment jsdom
// Files for a conversation (#1170): «+» on the field when the service takes files, the files' names
// under the question they were sent with, and the files searched under the answer.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fromTemplate, turnOn, withLook, type ModelRow } from '@genai/ui-blocks';
import type { StreamEvent } from '@genai/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskParams, AssistantApi, Turn } from './api.js';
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
  history.replaceState(null, '', '/');
});

const row = (documents: boolean): ModelRow => ({
  id: 'svarhjelp__default',
  _service: 'svarhjelp',
  _service_title: 'Svarhjelp',
  _pickable: true,
  _chat: true,
  ...(documents
    ? {
        _documents: {
          accepts: ['application/pdf', 'text/plain'],
          max_bytes: 10 * 1024 * 1024,
          max_count: 5,
        },
      }
    : {}),
});

const fakeApi = ({
  documents = true,
  stored = [],
  events = [],
}: {
  documents?: boolean;
  stored?: Turn[];
  events?: StreamEvent[];
} = {}) => {
  const asked: AskParams[] = [];
  const api: AssistantApi = {
    loadModels: vi.fn(async () => [row(documents)]),
    loadThreads: vi.fn(async () => [
      { id: 't-1', title: 'Rapporten', updatedAt: 1, service: 'svarhjelp' },
    ]),
    loadThread: vi.fn(async () => ({ title: 'Rapporten', turns: stored })),
    loadCorpora: vi.fn(async () => []),
    loadFields: vi.fn(async () => []),
    loadFacets: vi.fn(async () => []),
    loadAbout: vi.fn(async () => undefined),
    ask: async function* (params): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'text', text: 'Rapporten sier at fristen er 1. mars.' };
      yield* events;
      yield {
        type: 'done',
        answer: {
          id: 'a1',
          text: 'Rapporten sier at fristen er 1. mars.',
          sources: [],
          citations: [],
          noAnswer: false,
        },
      };
    },
  };
  return { api, asked };
};

const nextLook = () => withLook(fromTemplate('chat-only'), 'next').layout;

const draw = (api: AssistantApi, layout = nextLook(), threadInUrl = false) =>
  render(
    <Assistant
      api={api}
      layout={layout}
      service="svarhjelp"
      tenant="digdir"
      profile={{ assistantName: 'Svarhjelp' }}
      threadInUrl={threadInUrl}
    />,
  );

const pdf = (name: string) => new File(['%PDF-1.7'], name, { type: 'application/pdf' });

const picker = () => document.querySelector<HTMLInputElement>('input[type="file"]');

const sendWith = async (question: string, files: File[]) => {
  const field = await screen.findByRole('textbox', { name: 'Still et spørsmål' });
  await screen.findByRole('button', { name: 'Last opp dokumenter' });
  fireEvent.change(picker() as HTMLInputElement, { target: { files } });
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

describe('files for a conversation', () => {
  it('the start page field shows «+» named Last opp dokumenter when the service takes files', async () => {
    draw(fakeApi().api);
    const plus = await screen.findByRole('button', { name: 'Last opp dokumenter' });
    expect(plus.getAttribute('title')).toBe('Last opp dokumenter');
    // The big field of the start page, «+» bottom left under it.
    expect(document.querySelector('.uib-composer-frame')?.getAttribute('data-variant')).toBe(
      'stacked',
    );
    expect(
      screen.getByRole('textbox', { name: 'Still et spørsmål' }).getAttribute('placeholder'),
    ).toBe('Skriv her …');
  });

  it('no «+» when the service takes no files', async () => {
    draw(fakeApi({ documents: false }).api);
    await screen.findByRole('textbox', { name: 'Still et spørsmål' });
    // The service's facts have come: send is there.
    await screen.findByRole('button', { name: 'Send spørsmålet' });
    expect(screen.queryByRole('button', { name: /Last opp dokumenter/ })).toBeNull();
    expect(picker()).toBeNull();
  });

  it('keeps the field one row with «+» in a conversation', async () => {
    draw(fakeApi().api);
    await sendWith('Hva sier rapporten?', [pdf('rapport.pdf')]);
    await screen.findByText('Rapporten sier at fristen er 1. mars.');
    expect(screen.getByRole('button', { name: 'Last opp dokumenter' })).toBeTruthy();
    expect(document.querySelector('.uib-composer-frame')?.getAttribute('data-variant')).toBe(
      'inline',
    );
  });

  it('shows the picked files as chips before sending, and sends them with the question', async () => {
    const { api, asked } = fakeApi();
    draw(api);
    await screen.findByRole('button', { name: 'Last opp dokumenter' });
    fireEvent.change(picker() as HTMLInputElement, { target: { files: [pdf('rapport.pdf')] } });
    expect(await screen.findByRole('button', { name: 'Fjern vedlegget rapport.pdf' })).toBeTruthy();
    await sendWith('Hva sier rapporten?', []);
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]?.files?.map((file) => file.name)).toEqual(['rapport.pdf']);
    // Sent, the chips are gone from the field.
    expect(screen.queryByRole('button', { name: 'Fjern vedlegget rapport.pdf' })).toBeNull();
  });

  it('refuses a file of a type the service does not take, before anything is sent', async () => {
    const { api } = fakeApi();
    draw(api);
    await screen.findByRole('button', { name: 'Last opp dokumenter' });
    const sheet = new File(['a;b'], 'tall.xlsx', { type: 'application/vnd.ms-excel' });
    fireEvent.change(picker() as HTMLInputElement, { target: { files: [sheet] } });
    await waitFor(() =>
      expect(document.querySelector('.uib-composer-attachment-error')?.textContent).toBe(
        'Filtypen støttes ikke. Last opp PDF eller TXT.',
      ),
    );
  });

  it('a sent question shows its file name, also after reload', async () => {
    const { api } = fakeApi();
    const { unmount } = draw(api);
    await sendWith('Hva sier rapporten?', [pdf('rapport.pdf')]);
    await screen.findByText('Rapporten sier at fristen er 1. mars.');
    expect(screen.getByText('Med vedlegg: rapport.pdf')).toBeTruthy();
    unmount();

    // Read again, as genki keeps the thread: the user turn carries the files' names.
    const again = fakeApi({
      stored: [
        {
          id: 'm1',
          question: 'Hva sier rapporten?',
          askedAt: 1,
          attachments: ['rapport.pdf'],
          answer: { text: 'Rapporten sier at fristen er 1. mars.', status: 'complete', created: 2 },
        },
      ],
    });
    history.replaceState(null, '', '/?t=t-1');
    draw(again.api, withLook(turnOn(fromTemplate('chat-only'), 'threads'), 'next').layout, true);
    expect(await screen.findByText('Med vedlegg: rapport.pdf')).toBeTruthy();
  });

  it('a searched file shows «Søkte i <file>: for lang til å leses hel.» under the answer', async () => {
    const { api } = fakeApi({
      events: [
        {
          type: 'searched',
          documents: [
            { name: 'rapport.pdf', state: 'searched' },
            { name: 'vedlegg.pdf', state: 'reading' },
          ],
        },
      ],
    });
    draw(api);
    await sendWith('Hva sier rapporten?', [pdf('rapport.pdf'), pdf('vedlegg.pdf')]);
    expect(await screen.findByText('Søkte i rapport.pdf: for lang til å leses hel.')).toBeTruthy();
    expect(screen.getByText('vedlegg.pdf leses fortsatt')).toBeTruthy();
  });
});

describe('the reading line while a file sent with a question is read (#1316)', () => {
  /** An ask that says it reads the file, then waits until `go` before the run starts. */
  const waitingApi = (after: (StreamEvent | Error)[]) => {
    let go = () => {};
    const started = new Promise<void>((done) => (go = done));
    const { api } = fakeApi();
    api.ask = async function* (params): AsyncGenerator<StreamEvent, void> {
      if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
      yield { type: 'reading', documents: ['rapport.pdf'] };
      await started;
      for (const event of after) {
        if (event instanceof Error) throw event;
        yield event;
      }
    };
    return { api, go };
  };
  const done: StreamEvent = {
    type: 'done',
    answer: { id: 'a1', text: 'Fristen er 1. mars.', sources: [], citations: [], noAnswer: false },
  };

  it('the hosted assistant shows «Leser <file> · N s» from send while the file is read, counting up', async () => {
    const { api, go } = waitingApi([{ type: 'text', text: 'Fristen er 1. mars.' }, done]);
    draw(api);
    await sendWith('Hva sier rapporten?', [pdf('rapport.pdf')]);

    expect(await screen.findByText(/^Leser rapport\.pdf · \d+ s$/)).toBeTruthy();
    // The seconds count up while the file is read.
    await waitFor(() => expect(screen.getByText('Leser rapport.pdf · 1 s')).toBeTruthy(), {
      timeout: 2_500,
    });

    await act(async () => go());

    expect(await screen.findByText('Fristen er 1. mars.')).toBeTruthy();
    expect(screen.queryByText(/^Leser rapport\.pdf · /)).toBeNull();
  });

  it('the reading line goes when the run starts, before any step or word', async () => {
    // With the approach panel off no step comes, and the answer's first word can be far off.
    const { api, go } = waitingApi([{ type: 'task', taskId: 't1' }]);
    draw(api);
    await sendWith('Hva sier rapporten?', [pdf('rapport.pdf')]);
    expect(await screen.findByText(/^Leser rapport\.pdf · \d+ s$/)).toBeTruthy();

    await act(async () => go());

    await waitFor(() => expect(screen.queryByText(/^Leser rapport\.pdf · /)).toBeNull());
  });

  it('the reading line goes when the question is refused or fails', async () => {
    const { api, go } = waitingApi([new Error('rapport.pdf could not be read in 120 seconds.')]);
    draw(api);
    await sendWith('Hva sier rapporten?', [pdf('rapport.pdf')]);
    expect(await screen.findByText(/^Leser rapport\.pdf · \d+ s$/)).toBeTruthy();

    await act(async () => go());

    await waitFor(() => expect(screen.queryByText(/^Leser rapport\.pdf · /)).toBeNull());
  });
});
