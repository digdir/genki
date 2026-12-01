// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fromTemplate, type AssistantLayout, type ModelRow } from '@genai/ui-blocks';
import type { StreamEvent } from '@genai/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AskParams, AssistantApi, ProjectsApi, ThreadRow } from './api.js';
import { Assistant } from './Assistant.js';

// A fake genki: one variant, a thread in no project, and one in «Utredning: KI i staten».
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

const utredning = { id: 'p1', name: 'Utredning: KI i staten', goal: 'Svar i punkter.' };

const fakes = () => {
  let threads: ThreadRow[] = [
    { id: 't-old', title: 'En gammel tråd', updatedAt: Date.now(), service: 'ka' },
    {
      id: 't-in',
      title: 'Hindre for KI i årsrapportene',
      updatedAt: Date.now() - 1,
      service: 'ka',
      projectId: 'p1',
    },
  ];
  let projects = [utredning];
  const asked: AskParams[] = [];
  const api: AssistantApi = {
    loadModels: vi.fn(async () => rows),
    loadThreads: vi.fn(async () => threads),
    loadThread: vi.fn(async (id: string) => ({
      title: threads.find((t) => t.id === id)?.title ?? '',
      turns: [],
    })),
    loadCorpora: vi.fn(async () => []),
    loadFields: vi.fn(async () => []),
    loadFacets: vi.fn(async () => []),
    loadAbout: vi.fn(async () => undefined),
    ask: async function* (params: AskParams): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      yield { type: 'conversation', conversationId: 't-new' } as StreamEvent;
    },
  };
  const move = (threadId: string, projectId: string | null) => {
    threads = threads.map((t) => {
      if (t.id !== threadId) return t;
      const rest = { ...t };
      delete rest.projectId;
      return projectId ? { ...rest, projectId } : rest;
    });
  };
  const projectsApi: ProjectsApi = {
    list: vi.fn(async () => projects),
    create: vi.fn(async (input: { name: string; goal: string }) => {
      const made = { id: 'p2', ...input };
      projects = [made, ...projects];
      return made;
    }),
    update: vi.fn(async (id: string, input: { name: string; goal: string }) => {
      const changed = { id, ...input };
      projects = projects.map((p) => (p.id === id ? changed : p));
      return changed;
    }),
    remove: vi.fn(async (id: string) => {
      const inside = threads.filter((t) => t.projectId === id);
      for (const t of inside) move(t.id, null);
      projects = projects.filter((p) => p.id !== id);
      return { threads: inside.length };
    }),
    moveThread: vi.fn(async (threadId: string, projectId: string | null) => {
      move(threadId, projectId);
    }),
  };
  return { api, projectsApi, asked };
};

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
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  history.replaceState(null, '', '/');
});
afterEach(cleanup);

/** The next look with «Prosjekter» put last among the primary blocks: the catalogue moves it up. */
const withProjects = (): AssistantLayout => {
  const { layout } = fromTemplate('knowledge-assistant-next');
  return {
    ...layout,
    zones: { ...layout.zones, primary: [...layout.zones.primary, { block: 'projects' }] },
  };
};

const draw = (given = fakes(), layout = withProjects(), onNotice?: (text: string) => void) => {
  render(
    <Assistant
      onNotice={onNotice}
      api={given.api}
      projects={given.projectsApi}
      layout={layout}
      service="ka"
      tenant="digdir"
      profile={{ assistantName: 'KA' }}
      threadInUrl
    />,
  );
  return given;
};
const nav = () => screen.getByRole('navigation', { name: /Tråder/ });
const projectsRegion = () => within(nav()).getByRole('region', { name: 'Prosjekter' });
const threadList = () => nav().querySelector<HTMLElement>('.uib-threads') as HTMLElement;

describe('projects in the hosted assistant', () => {
  it('«Prosjekter» sits above «Tråder» in the side panel', async () => {
    draw();
    await within(nav()).findByRole('button', { name: utredning.name });
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    expect(
      projectsRegion().compareDocumentPosition(threadList()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('a project in the side panel opens its page and never links to the thread on screen', async () => {
    draw();
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    const row = await within(projectsRegion()).findByRole('button', { name: utredning.name });
    expect(within(projectsRegion()).queryByRole('link', { name: utredning.name })).toBeNull();
    fireEvent.click(row);
    expect(await screen.findByRole('heading', { level: 1, name: utredning.name })).toBeTruthy();
  });

  it('a thread in a project is not listed under «Tråder»', async () => {
    draw();
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    expect(
      within(threadList()).queryByRole('link', { name: 'Hindre for KI i årsrapportene' }),
    ).toBeNull();
    fireEvent.click(within(projectsRegion()).getByRole('button', { name: utredning.name }));
    const main = await screen.findByRole('heading', { level: 1, name: utredning.name });
    const page = main.closest('article') as HTMLElement;
    expect(within(page).getByText('Svar i punkter.')).toBeTruthy();
    expect(within(page).getByRole('link', { name: 'Hindre for KI i årsrapportene' })).toBeTruthy();
  });

  it('the collapsed panel has no project shortcuts', async () => {
    draw();
    await within(nav()).findByRole('button', { name: utredning.name });
    fireEvent.click(screen.getByRole('button', { name: /^Skjul tråder/ }));
    const rail = nav().querySelector<HTMLElement>('.uib-shell-rail');
    if (!rail) throw new Error('The folded panel has no rail');
    expect(
      within(rail)
        .getAllByRole('link')
        .map((l) => l.getAttribute('aria-label')),
    ).toEqual(['Ny tråd']);
    expect(within(nav()).queryByRole('button', { name: utredning.name })).toBeNull();
  });

  it('draws no «Prosjekter» when the layout does not place it', async () => {
    draw(fakes(), fromTemplate('knowledge-assistant-next').layout);
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    expect(within(nav()).queryByRole('region', { name: 'Prosjekter' })).toBeNull();
  });

  it('makes a project from «Nytt prosjekt», moves the picked threads in, and opens its page', async () => {
    const { projectsApi } = draw();
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    fireEvent.click(within(projectsRegion()).getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.change(await screen.findByLabelText('Navn på prosjektet'), {
      target: { value: 'Tildelingsbrev 2025' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar kort.' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'En gammel tråd' }));
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Tildelingsbrev 2025' }),
    ).toBeTruthy();
    expect(projectsApi.create).toHaveBeenCalledWith({
      name: 'Tildelingsbrev 2025',
      goal: 'Svar kort.',
    });
    expect(projectsApi.moveThread).toHaveBeenCalledWith('t-old', 'p2');
    expect(screen.getByText(/Prosjektet er opprettet/)).toBeTruthy();
    await waitFor(() =>
      expect(within(threadList()).queryByRole('link', { name: 'En gammel tråd' })).toBeNull(),
    );
  });

  it('opens a project once it is made even when a picked thread could not be moved, so saving again makes no second project', async () => {
    const given = fakes();
    vi.mocked(given.projectsApi.moveThread).mockRejectedValueOnce(new Error('500'));
    const notices: string[] = [];
    const { projectsApi } = draw(given, withProjects(), (text) => notices.push(text));
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    fireEvent.click(within(projectsRegion()).getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.change(await screen.findByLabelText('Navn på prosjektet'), {
      target: { value: 'Tildelingsbrev 2025' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar kort.' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'En gammel tråd' }));
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Tildelingsbrev 2025' }),
    ).toBeTruthy();
    expect(notices).toContain('Klarte ikke å flytte tråden.');
    expect(screen.queryByRole('button', { name: 'Opprett prosjekt' })).toBeNull();
    expect(projectsApi.create).toHaveBeenCalledTimes(1);
  });

  it('ends on the failure notice when a thread put in a new project from «Legg i prosjekt» could not be moved', async () => {
    const given = fakes();
    vi.mocked(given.projectsApi.moveThread).mockRejectedValueOnce(new Error('500'));
    const notices: string[] = [];
    draw(given, withProjects(), (text) => notices.push(text));
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Legg i prosjekt' }));
    const menu = (await screen.findByText('Flytt tråden til')).closest(
      '.uib-move-thread',
    ) as HTMLElement;
    fireEvent.click(within(menu).getByRole('button', { name: 'Nytt prosjekt', hidden: true }));
    fireEvent.change(await screen.findByLabelText('Navn på prosjektet'), {
      target: { value: 'Ny' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar kort.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    await waitFor(() => expect(notices).toContain('Klarte ikke å flytte tråden.'));
    expect(notices.at(-1)).toBe('Klarte ikke å flytte tråden.');
  });

  it('«Endre» changes the name and the goal on the project’s page', async () => {
    const { projectsApi } = draw();
    fireEvent.click(await within(nav()).findByRole('button', { name: utredning.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Endre' }));
    fireEvent.change(await screen.findByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar på engelsk.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    expect(await screen.findByText('Svar på engelsk.')).toBeTruthy();
    expect(projectsApi.update).toHaveBeenCalledWith('p1', {
      name: utredning.name,
      goal: 'Svar på engelsk.',
    });
  });

  it('«Legg i prosjekt» moves the thread on screen into a project', async () => {
    const { projectsApi } = draw();
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Legg i prosjekt' }));
    const menu = (await screen.findByText('Flytt tråden til', undefined, {})).closest(
      '.uib-move-thread',
    ) as HTMLElement;
    fireEvent.click(within(menu).getByRole('button', { name: utredning.name, hidden: true }));
    await waitFor(() => expect(projectsApi.moveThread).toHaveBeenCalledWith('t-old', 'p1'));
    expect(
      await screen.findByRole('button', { name: `I prosjektet «${utredning.name}»` }),
    ).toBeTruthy();
  });

  it('starts a thread from the project’s page in the project, from its first question', async () => {
    const { asked } = draw();
    fireEvent.click(await within(nav()).findByRole('button', { name: utredning.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start en tråd i prosjektet' }));
    const field = await screen.findByRole('textbox', { name: /Spørsmål til KA|Still et spørsmål/ });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
    expect(asked[0]?.conversationId).toBeUndefined();
  });

  it('asks again in the project when a thread started in it failed before it was made', async () => {
    const given = fakes();
    const asked: AskParams[] = [];
    given.api.ask = async function* (params: AskParams): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (asked.length === 1) throw new Error('move failed');
      yield { type: 'conversation', conversationId: 't-new' } as StreamEvent;
    };
    draw(given);
    fireEvent.click(await within(nav()).findByRole('button', { name: utredning.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start en tråd i prosjektet' }));
    const field = await screen.findByRole('textbox', { name: /Spørsmål til KA|Still et spørsmål/ });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prøv igjen' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
  });

  it('deleting a project from its page puts its threads back under «Tråder»', async () => {
    const { projectsApi } = draw();
    fireEvent.click(await within(nav()).findByRole('button', { name: utredning.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Slett prosjektet' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Tråden i prosjektet går tilbake til «Tråder»');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett prosjektet' }));
    await waitFor(() => expect(projectsApi.remove).toHaveBeenCalledWith('p1'));
    expect(
      await within(threadList()).findByRole('link', { name: 'Hindre for KI i årsrapportene' }),
    ).toBeTruthy();
    await waitFor(() =>
      expect(within(nav()).queryByRole('button', { name: utredning.name })).toBeNull(),
    );
  });
});
