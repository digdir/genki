// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fromTemplate, type ModelRow } from '@genai/ui-blocks';
import type { StreamEvent } from '@genai/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantApi } from './api.js';
import { Assistant } from './Assistant.js';
import type { MemoryApi, MemoryView } from './memory.js';

const rows: ModelRow[] = [
  {
    id: 'ka__default',
    _service: 'ka',
    _service_title: 'KA',
    _variant_title: 'Svar med kilder',
    _pickable: true,
    _chat: true,
  },
];

const view = (): MemoryView => ({
  offers: { about: true, learn: true },
  about: { role: 'Rådgiver', subjects: ['Datadeling'] },
  remember: true,
  memories: [
    {
      id: 'm1',
      text: 'Jobber med datadeling i kommunene',
      project: null,
      thread: 't-old',
      task: 'run-1',
      created: 1,
    },
  ],
});

const fakes = (memoryOn = true, given: MemoryView = view()) => {
  const memory: MemoryApi = {
    load: vi.fn(async () => (memoryOn ? given : undefined)),
    saveAbout: vi.fn(async () => {}),
    setRemember: vi.fn(async () => {}),
    edit: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    forgetAll: vi.fn(async () => {}),
  };
  const api: AssistantApi = {
    loadModels: vi.fn(async () => rows),
    loadThreads: vi.fn(async () => [
      { id: 't-old', title: 'Datadeling', updatedAt: Date.now(), service: 'ka' },
    ]),
    loadThread: vi.fn(async () => ({
      title: 'Datadeling',
      turns: [
        {
          id: 'q1',
          question: 'Jeg jobber med datadeling i kommunene. Hva sier rapportene?',
          askedAt: 1,
          answer: {
            text: 'Rapportene sier mye.',
            status: 'complete' as const,
            sources: [],
            created: 2,
            runId: 'run-1',
          },
        },
      ],
    })),
    loadCorpora: vi.fn(async () => []),
    loadFields: vi.fn(async () => []),
    loadFacets: vi.fn(async () => []),
    loadAbout: vi.fn(async () => undefined),
    ask: async function* (): AsyncGenerator<StreamEvent, void> {},
    memory,
  };
  return { api, memory };
};

const layout = fromTemplate('knowledge-assistant-next').layout;
const profile = { assistantName: 'KA', signedInAs: 'Kari Marie Nordmann', organisation: 'Digdir' };

const draw = (
  api: AssistantApi,
  address: string,
  look = layout,
  shown: typeof profile & { settingsNote?: string } = profile,
) => {
  history.replaceState(null, '', address);
  render(
    <Assistant
      api={api}
      layout={look}
      service="ka"
      tenant="digdir"
      profile={shown}
      threadInUrl
      colorScheme="light"
      onColorSchemeChange={vi.fn()}
    />,
  );
};

const settingsPage = async (name: string) => {
  fireEvent.click(
    within(await screen.findByRole('navigation', { name: 'Innstillinger' })).getByRole('button', {
      name: new RegExp(`^${name}`),
    }),
  );
  await screen.findByRole('heading', { level: 1, name });
};

const aboutYou = () => settingsPage('Om deg');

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
afterEach(cleanup);

describe('memory in the hosted assistant', () => {
  it('«Om deg» edits save for the service', async () => {
    const { api, memory } = fakes();
    draw(api, '/#innstillinger');
    await aboutYou();
    const role = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rolle' });
    expect(role.value).toBe('Rådgiver');
    fireEvent.change(role, { target: { value: 'Seniorrådgiver' } });
    await waitFor(() =>
      expect(memory.saveAbout).toHaveBeenLastCalledWith(
        'ka',
        expect.objectContaining({ role: 'Seniorrådgiver', subjects: ['Datadeling'] }),
      ),
    );
  });

  it('«Glem» removes one memory, and «Husk» turns learning off', async () => {
    const { api, memory } = fakes();
    draw(api, '/#innstillinger');
    await aboutYou();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Glem: Jobber med datadeling i kommunene' }),
    );
    expect(memory.forget).toHaveBeenCalledWith('ka', 'm1');
    expect(screen.queryByText('Jobber med datadeling i kommunene')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Husk ting fra tidligere tråder' }));
    expect(memory.setRemember).toHaveBeenCalledWith('ka', false);
  });

  it('«Glem alt» clears everything only after it is confirmed', async () => {
    const { api, memory } = fakes();
    draw(api, '/#innstillinger');
    await aboutYou();
    fireEvent.click(await screen.findByRole('button', { name: 'Glem alt' }));
    expect(memory.forgetAll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    await waitFor(() => expect(memory.forgetAll).toHaveBeenCalledWith('ka'));
    expect(screen.queryByText('Jobber med datadeling i kommunene')).toBeNull();
  });

  it('«Glem alt» drops an «Om deg» edit not yet saved, so it cannot bring the profile back', async () => {
    const { api, memory } = fakes();
    draw(api, '/#innstillinger');
    await aboutYou();
    const role = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rolle' });
    fireEvent.change(role, { target: { value: 'Seniorrådgiver' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Glem alt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    await waitFor(() => expect(memory.forgetAll).toHaveBeenCalledWith('ka'));
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(memory.saveAbout).not.toHaveBeenCalled();
  });

  it('«Glem alt» waits for an «Om deg» save already sent', async () => {
    const { api, memory } = fakes();
    let saved!: () => void;
    vi.mocked(memory.saveAbout).mockImplementation(
      () => new Promise<void>((resolve) => (saved = resolve)),
    );
    draw(api, '/#innstillinger');
    await aboutYou();
    const role = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rolle' });
    fireEvent.change(role, { target: { value: 'Seniorrådgiver' } });
    await waitFor(() => expect(memory.saveAbout).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole('button', { name: 'Glem alt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(memory.forgetAll).not.toHaveBeenCalled();
    saved();
    await waitFor(() => expect(memory.forgetAll).toHaveBeenCalledWith('ka'));
  });

  it('a later change that saves clears the not-saved warning', async () => {
    const { api, memory } = fakes();
    vi.mocked(memory.saveAbout).mockRejectedValueOnce(new Error('offline'));
    draw(api, '/#innstillinger');
    await aboutYou();
    const role = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rolle' });
    fireEvent.change(role, { target: { value: 'Seniorrådgiver' } });
    expect(await screen.findByText('Endringen ble ikke lagret. Prøv igjen.')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Husk ting fra tidligere tråder' }));
    await waitFor(() =>
      expect(screen.queryByText('Endringen ble ikke lagret. Prøv igjen.')).toBeNull(),
    );
    expect(memory.setRemember).toHaveBeenCalledWith('ka', false);
  });

  it('«Angre» on the «Husket» line forgets what that answer saved', async () => {
    const { api, memory } = fakes();
    draw(api, '/?t=t-old');
    expect(await screen.findByText('Husket: Jobber med datadeling i kommunene')).toBeTruthy();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Angre: glem «Jobber med datadeling i kommunene»' }),
      );
    });
    expect(memory.forget).toHaveBeenCalledWith('ka', 'm1');
  });

  it('draws nothing of memory when the service has it off', async () => {
    const { api } = fakes(false);
    draw(api, '/?t=t-old');
    await screen.findByText('Rapportene sier mye.');
    expect(screen.queryByText(/^Husket/)).toBeNull();
    cleanup();
    draw(api, '/#innstillinger');
    await aboutYou();
    expect(screen.queryByRole('textbox', { name: 'Rolle' })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Husk ting fra tidligere tråder' })).toBeNull();
  });

  it('shows «Om deg» in the current look too, and saves edits for the service', async () => {
    const { api, memory } = fakes();
    draw(api, '/#innstillinger', fromTemplate('knowledge-assistant').layout);
    expect(await screen.findByRole('heading', { name: 'Om deg' })).toBeTruthy();
    const role = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rolle' });
    fireEvent.change(role, { target: { value: 'Seniorrådgiver' } });
    await waitFor(() =>
      expect(memory.saveAbout).toHaveBeenLastCalledWith(
        'ka',
        expect.objectContaining({ role: 'Seniorrådgiver' }),
      ),
    );
    expect(screen.getByText('Jobber med datadeling i kommunene')).toBeTruthy();
  });

  it('«Personvern og data» says what is remembered, for how long, and offers «Glem alt»', async () => {
    const { api, memory } = fakes(true, { ...view(), retentionDays: 180 });
    draw(api, '/#innstillinger');
    await settingsPage('Personvern og data');
    expect(screen.queryByText('Ingen valg her ennå.')).toBeNull();
    expect(
      await screen.findByText(
        '1 notat fra tidligere tråder. Notater som ikke er brukt på 180 dager, slettes.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Glem alt' }));
    await waitFor(() => expect(memory.forgetAll).toHaveBeenCalledWith('ka'));
    fireEvent.click(screen.getByRole('button', { name: 'Se alt' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Om deg' })).toBeTruthy();
  });

  it('«Om deg» lists what is remembered even when it is nothing, and offers «Glem alt» for the profile', async () => {
    const { api } = fakes(true, { ...view(), memories: [], retentionDays: 180 });
    draw(api, '/#innstillinger');
    await aboutYou();
    expect(await screen.findByText('Ingenting ennå.')).toBeTruthy();
    expect(screen.getByText(/Notater som ikke er brukt på 180 dager, slettes\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Glem alt' })).toBeTruthy();
  });

  it('never says server-kept memory is kept in the browser', async () => {
    const note = 'Valgene huskes i denne nettleseren.';
    const { api } = fakes();
    draw(api, '/#innstillinger', layout, { ...profile, settingsNote: note });
    expect(await screen.findByText(note)).toBeTruthy();
    await aboutYou();
    expect(screen.queryByText(note)).toBeNull();
    await settingsPage('Personvern og data');
    expect(screen.queryByText(note)).toBeNull();
  });

  it('leaves «Om deg» out of the current look when the service has memory off', async () => {
    const { api } = fakes(false);
    draw(api, '/#innstillinger', fromTemplate('knowledge-assistant').layout);
    await screen.findByRole('heading', { name: 'Innstillinger' });
    expect(screen.queryByRole('heading', { name: 'Om deg' })).toBeNull();
  });
});
