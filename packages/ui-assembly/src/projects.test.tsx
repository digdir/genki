// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  fromTemplate,
  type AssistantLayout,
  type ModelRow,
  type OwnDocument,
  type WorkFile,
} from '@genai/ui-blocks';
import type { StreamEvent } from '@genai/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HttpError,
  type AskParams,
  type AssistantApi,
  DocumentUploadError,
  type ProjectDocumentsApi,
  type ProjectsApi,
  type ThreadRow,
  type WorkFilesApi,
} from './api.js';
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
// A fixed clock, so «Sist brukt i dag» does not turn at midnight while a test runs.
const now = Date.parse('2026-12-01T10:00:00Z');

const fakes = () => {
  let threads: ThreadRow[] = [
    { id: 't-old', title: 'En gammel tråd', updatedAt: now, service: 'ka' },
    {
      id: 't-in',
      title: 'Hindre for KI i årsrapportene',
      updatedAt: now - 1,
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
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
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
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The next look with «Prosjekter» put last among the primary blocks: the catalogue moves it up. */
const withProjects = (): AssistantLayout => {
  const { layout } = fromTemplate('knowledge-assistant-next');
  return {
    ...layout,
    zones: { ...layout.zones, primary: [...layout.zones.primary, { block: 'projects' }] },
  };
};

const draw = (
  given = fakes(),
  layout = withProjects(),
  onNotice?: (text: string) => void,
  goalInAnswers?: boolean,
  flags: readonly string[] = [],
  workFiles?: WorkFilesApi,
) => {
  const kept = new Map<string, unknown>([['flags', flags]]);
  render(
    <Assistant
      {...(goalInAnswers === undefined ? {} : { projectGoalInAnswers: goalInAnswers })}
      {...(workFiles ? { workFiles } : {})}
      storage={{
        read: (key) => kept.get(key),
        write: (key, value) => void kept.set(key, value),
        remove: (key) => void kept.delete(key),
      }}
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
/** The main column, where the projects page, a project and the form stand. */
const mainArea = () => screen.getByRole('main');
const threadList = () => nav().querySelector<HTMLElement>('.uib-threads') as HTMLElement;
const projectsLink = () => within(nav()).findByRole('button', { name: 'Prosjekter' });
/** «Prosjekter» in the side panel, then the projects page it opens. */
const openProjects = async () => {
  fireEvent.click(await projectsLink());
  // The page's own heading too: the projects page loads on the first click.
  await screen.findByRole('heading', { level: 2, name: 'Prosjektene dine' });
  return screen.findByRole('heading', { level: 1, name: 'Prosjekter' });
};
/** A project's page, from its card on the projects page. */
const openProject = async (name = utredning.name) => {
  await openProjects();
  fireEvent.click(await within(mainArea()).findByRole('button', { name }));
  return screen.findByRole('heading', { level: 1, name });
};

describe('projects in the hosted assistant', () => {
  it('puts «Ny tråd» first in the side panel, then «Prosjekter» as one link, then the threads, with no projects and no «Nytt prosjekt»', async () => {
    const given = draw();
    const link = await projectsLink();
    const first = await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    const newThread = within(nav()).getByRole('link', { name: 'Ny tråd' });
    expect(newThread.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(given.projectsApi.list).toHaveBeenCalled());
    expect(within(nav()).queryByRole('button', { name: utredning.name })).toBeNull();
    expect(within(nav()).queryByRole('button', { name: 'Nytt prosjekt' })).toBeNull();
  });

  it('a project’s page has its name in the top bar, and «Prosjekter» in the side panel is marked there', async () => {
    draw();
    const title = await openProject();
    expect(title.classList.contains('uib-shell-title')).toBe(true);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect((await projectsLink()).getAttribute('aria-current')).toBe('page');
  });

  it('puts «Legg i prosjekt» on the line of the thread’s title', async () => {
    draw();
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    const move = await screen.findByRole('button', { name: 'Legg i prosjekt' });
    const title = await screen.findByRole('heading', { level: 1, name: 'En gammel tråd' });
    expect(move.closest('.uib-shell-title-row')).toBe(title.parentElement);
  });

  it('«Prosjekter» opens the projects page and is marked there, and a card opens the project’s page', async () => {
    draw();
    await openProjects();
    expect((await projectsLink()).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('heading', { level: 2, name: 'Prosjektene dine' })).toBeTruthy();
    expect(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' })).toBeTruthy();
    const card = within(mainArea())
      .getByRole('button', { name: utredning.name })
      .closest('li') as HTMLElement;
    expect(within(card).getByText('Svar i punkter.')).toBeTruthy();
    expect(within(card).getByText(/^1 tråd\s*Sist brukt i dag$/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: utredning.name })).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: utredning.name }));
    expect(await screen.findByRole('heading', { level: 1, name: utredning.name })).toBeTruthy();
    expect((await projectsLink()).getAttribute('aria-current')).toBe('page');
  });

  it('a project’s card shows the later of its own last change and its newest thread', async () => {
    const given = fakes();
    vi.mocked(given.projectsApi.list).mockResolvedValue([
      { ...utredning, updatedAt: now + 60_000 },
      {
        id: 'p9',
        name: 'Eldre',
        goal: 'Svar kort.',
        updatedAt: Date.parse('2026-11-26T12:00:00Z'),
      },
    ]);
    draw(given);
    await openProjects();
    const card = (name: string) =>
      within(mainArea()).getByRole('button', { name }).closest('li') as HTMLElement;
    await within(mainArea()).findByRole('button', { name: 'Eldre' });
    expect(within(card(utredning.name)).getByText(/^1 tråd\s*Sist brukt i dag$/)).toBeTruthy();
    expect(
      within(card('Eldre')).getByText(/^Ingen tråder\s*Sist brukt 26\.11\.2026$/),
    ).toBeTruthy();
  });

  it('the projects page shows no thread counts until the reader’s threads have loaded', async () => {
    const given = fakes();
    let loaded: (rows: ThreadRow[]) => void = () => {};
    vi.mocked(given.api.loadThreads).mockReturnValue(
      new Promise<ThreadRow[]>((resolve) => {
        loaded = resolve;
      }),
    );
    draw(given);
    await openProjects();
    expect(screen.getByLabelText('Henter prosjekter').getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByText(/Ingen tråder/)).toBeNull();
    loaded([{ id: 't-in', title: 'Inne', updatedAt: now, service: 'ka', projectId: 'p1' }]);
    expect(await screen.findByText(/^1 tråd\s*Sist brukt i dag$/)).toBeTruthy();
  });

  it('the projects page offers «Prøv igjen» when the threads could not be read, which reads them again', async () => {
    const given = fakes();
    vi.mocked(given.api.loadThreads).mockRejectedValueOnce(new Error('500'));
    draw(given);
    await openProjects();
    fireEvent.click(await within(mainArea()).findByRole('button', { name: 'Prøv igjen' }));
    expect(await screen.findByText(/^1 tråd\s*Sist brukt i dag$/)).toBeTruthy();
  });

  it('marks «Prosjekter» as nothing when a thread is on screen', async () => {
    draw();
    await openProjects();
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    await waitFor(async () =>
      expect((await projectsLink()).getAttribute('aria-current')).toBeNull(),
    );
  });

  it('a thread in a project is not listed under «Tråder»', async () => {
    draw();
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    expect(
      within(threadList()).queryByRole('link', { name: 'Hindre for KI i årsrapportene' }),
    ).toBeNull();
    await openProject();
    expect(within(mainArea()).getByText('Svar i punkter.')).toBeTruthy();
    expect(
      within(mainArea()).getByRole('link', { name: /^Hindre for KI i årsrapportene I dag$/ }),
    ).toBeTruthy();
  });

  it('the folded panel has only «Ny tråd», no «Prosjekter» icon', async () => {
    draw();
    await projectsLink();
    fireEvent.click(screen.getByRole('button', { name: /^Skjul tråder/ }));
    const rail = nav().querySelector<HTMLElement>('.uib-shell-rail');
    if (!rail) throw new Error('The folded panel has no rail');
    expect(
      within(rail)
        .getAllByRole('link')
        .map((l) => l.getAttribute('aria-label')),
    ).toEqual(['Ny tråd']);
    expect(within(rail).queryByRole('button', { name: 'Prosjekter' })).toBeNull();
  });

  it('draws no «Prosjekter» when the layout does not place it', async () => {
    draw(fakes(), fromTemplate('knowledge-assistant-next').layout);
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    expect(within(nav()).queryByRole('button', { name: 'Prosjekter' })).toBeNull();
  });

  it('«Avbryt» on «Nytt prosjekt» goes back to the projects page', async () => {
    draw();
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Prosjekter' })).toBeTruthy();
  });

  it('«Avbryt» on «Nytt prosjekt» opened from a thread’s «Flytt tråden til» goes back to that thread', async () => {
    const { projectsApi } = draw();
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Legg i prosjekt' }));
    const menu = (await screen.findByText('Flytt tråden til')).closest(
      '.uib-move-thread',
    ) as HTMLElement;
    fireEvent.click(within(menu).getByRole('button', { name: 'Nytt prosjekt', hidden: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    expect(await screen.findByRole('button', { name: 'Legg i prosjekt' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1, name: 'Prosjekter' })).toBeNull();
    expect(projectsApi.create).not.toHaveBeenCalled();
  });

  it('makes a project from «Nytt prosjekt», moves the picked threads in, and opens its page', async () => {
    const { projectsApi } = draw();
    await within(threadList()).findByRole('link', { name: 'En gammel tråd' });
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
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
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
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
    await openProject();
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

  it('asks what is written on the project’s page in a new thread in the project', async () => {
    const { asked } = draw();
    await openProject();
    const field = await screen.findByRole('textbox', { name: 'Start en tråd i prosjektet' });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
    expect(asked[0]?.conversationId).toBeUndefined();
  });

  it('a thread started from a project’s page shows only its own turns', async () => {
    const given = fakes();
    const asked: AskParams[] = [];
    given.api.ask = async function* (params: AskParams): AsyncGenerator<StreamEvent, void> {
      asked.push(params);
      if (!params.conversationId)
        yield { type: 'conversation', conversationId: `t-${asked.length}` } as StreamEvent;
      yield { type: 'text', text: `Svar ${asked.length}` } as StreamEvent;
    };
    draw(given);
    const chat = await screen.findByRole('textbox', { name: /Still et spørsmål|Spørsmål til/ });
    fireEvent.change(chat, { target: { value: 'Hva sa vi i går?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    expect(await within(mainArea()).findByText('Svar 1')).toBeTruthy();
    await openProject();
    const field = await screen.findByRole('textbox', { name: 'Start en tråd i prosjektet' });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    expect(await within(mainArea()).findByText('Svar 2')).toBeTruthy();
    // The model hears nothing of the earlier thread: no id, and the API sends no turns.
    expect(asked[1]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
    expect(asked[1]?.conversationId).toBeUndefined();
    expect(within(mainArea()).queryByText('Hva sa vi i går?')).toBeNull();
    expect(within(mainArea()).queryByText('Svar 1')).toBeNull();
  });

  it('a thread started from a project’s page does not take the collection of the thread on screen before', async () => {
    history.replaceState(null, '', '/?t=t-old');
    const given = fakes();
    let made = false;
    const listed = given.api.loadThreads;
    given.api.loadThreads = vi.fn(async () => [
      ...(made
        ? [
            {
              id: 't-new',
              title: 'Hva er fristen?',
              updatedAt: now,
              service: 'ka',
              projectId: 'p1',
            },
          ]
        : []),
      ...(await listed()),
    ]);
    given.api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      corpus: 'genki-docs',
      turns: [
        {
          id: 'o1',
          question: 'Hva var gammelt?',
          askedAt: now,
          answer: { text: 'Det gamle svaret.', status: 'complete' as const, created: now },
        },
      ],
    }));
    // The answer is still coming when the reader comes back to its thread.
    given.api.ask = async function* (): AsyncGenerator<StreamEvent, void> {
      made = true;
      yield { type: 'conversation', conversationId: 't-new' } as StreamEvent;
      yield { type: 'text', text: 'Fristen er' } as StreamEvent;
      await new Promise(() => {});
    };
    draw(given);
    expect(await screen.findByText(/Hentet fra genki-docs/)).toBeTruthy();
    await openProject();
    const field = await screen.findByRole('textbox', { name: 'Start en tråd i prosjektet' });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    expect(await within(mainArea()).findByText(/Fristen er/)).toBeTruthy();
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    expect(await within(mainArea()).findByText('Det gamle svaret.')).toBeTruthy();
    await openProject();
    fireEvent.click(await within(mainArea()).findByRole('link', { name: /^Hva er fristen\?/ }));
    expect(await within(mainArea()).findByText(/Fristen er/)).toBeTruthy();
    expect(within(mainArea()).queryByText(/Hentet fra genki-docs/)).toBeNull();
  });

  it('asks the project’s question even when the thread on screen before could not be found', async () => {
    history.replaceState(null, '', '/?t=gone');
    const given = fakes();
    const found = given.api.loadThread;
    given.api.loadThread = vi.fn(async (id: string) => {
      if (id === 'gone') throw new HttpError(404, '404 Not Found');
      return found(id);
    });
    const { asked } = draw(given);
    await waitFor(() => expect(given.api.loadThread).toHaveBeenCalledWith('gone'));
    await openProject();
    const field = await screen.findByRole('textbox', { name: 'Start en tråd i prosjektet' });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
  });

  it('asks the project’s question once the models load, after they failed', async () => {
    const given = fakes();
    let calls = 0;
    given.api.loadModels = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('models down');
      return rows;
    });
    const { asked } = draw(given);
    await waitFor(() => expect(calls).toBe(1));
    await openProject();
    const field = await screen.findByRole('textbox', { name: 'Start en tråd i prosjektet' });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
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
    await openProject();
    const field = await screen.findByRole('textbox', { name: 'Start en tråd i prosjektet' });
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Prøv igjen' }));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toMatchObject({ question: 'Hva er fristen?', projectId: 'p1' });
  });

  it('deleting a project from its page puts its threads back under «Tråder»', async () => {
    const { projectsApi } = draw();
    await openProject();
    fireEvent.click(await screen.findByRole('button', { name: 'Slett prosjektet' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Tråden i prosjektet går tilbake til «Tråder»');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett prosjektet' }));
    await waitFor(() => expect(projectsApi.remove).toHaveBeenCalledWith('p1'));
    expect(
      await within(threadList()).findByRole('link', { name: 'Hindre for KI i årsrapportene' }),
    ).toBeTruthy();
    await openProjects();
    expect(screen.queryByRole('button', { name: utredning.name })).toBeNull();
    expect(screen.getByText('Du har ingen prosjekter ennå.')).toBeTruthy();
  });

  it("the project's page in the preview says the goal is not used in answers", async () => {
    draw(fakes(), withProjects(), undefined, false);
    await openProject();
    expect(
      within(mainArea()).getByText(
        'I forhåndsvisningen brukes ikke målet i svarene. I den publiserte tjenesten gjør det det.',
      ),
    ).toBeTruthy();
  });

  it("the hosted assistant's project page does not say it", async () => {
    draw();
    await openProject();
    expect(within(mainArea()).getByText(utredning.goal)).toBeTruthy();
    expect(within(mainArea()).queryByText(/I forhåndsvisningen/)).toBeNull();
  });
});

describe("a project's own documents in the hosted assistant", () => {
  const notat: OwnDocument = {
    id: 'd1',
    name: 'Notat.pdf',
    type: 'PDF',
    size: 400_000,
    status: 'ready',
  };
  /** genki's «Egne dokumenter» for a service with `uploads.kept`: Notat.pdf in «Utredning». */
  const withDocuments = (rows: Record<string, OwnDocument[]> = { p1: [notat] }) => {
    const given = fakes();
    vi.mocked(given.projectsApi.list).mockResolvedValue([
      { ...utredning, documents: rows.p1?.length ?? 0 },
    ]);
    let made = 0;
    const documents: ProjectDocumentsApi = {
      maxBytes: 10 * 1024 * 1024,
      pollMs: 20,
      list: vi.fn(async (project: string) => rows[project] ?? []),
      upload: vi.fn(async (project: string, file: File) => {
        made += 1;
        const row: OwnDocument = {
          id: `n${made}`,
          name: file.name,
          type: 'PDF',
          size: file.size,
          status: 'reading',
        };
        rows[project] = [row, ...(rows[project] ?? [])];
        return row;
      }),
      remove: vi.fn(async (project: string, id: string) => {
        rows[project] = (rows[project] ?? []).filter((row) => row.id !== id);
      }),
    };
    given.projectsApi.documents = documents;
    return { ...given, documents, rows };
  };
  const pick = (...files: File[]) =>
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files },
    });

  it('saves an answer in a project and downloads it as Word, through genki, by its thread and run', async () => {
    const given = withDocuments();
    given.documents.saveAnswer = vi.fn(async () => ({
      ...notat,
      id: 's1',
      status: 'reading' as const,
    }));
    const answerDocument = vi.fn(async () => ({ blob: new Blob(['x']), name: 'Svar.docx' }));
    given.api.answerDocument = answerDocument;
    given.api.loadThread = vi.fn(async () => ({
      title: 'En gammel tråd',
      turns: [
        {
          id: 'o1',
          question: 'Hva var gammelt?',
          askedAt: now,
          answer: {
            text: 'Det gamle svaret.',
            status: 'complete' as const,
            created: now,
            runId: 'run-1',
          },
        },
      ],
    }));
    const createObjectURL = vi.fn(() => 'blob:svar');
    Object.assign(URL, { createObjectURL, revokeObjectURL: () => {} });
    draw(given);
    fireEvent.click(await within(threadList()).findByRole('link', { name: 'En gammel tråd' }));
    expect(await within(mainArea()).findByText('Det gamle svaret.')).toBeTruthy();
    const actions = mainArea().querySelector<HTMLElement>('.uib-answer-actions') as HTMLElement;
    fireEvent.click(within(actions).getByRole('button', { name: utredning.name, hidden: true }));
    await waitFor(() =>
      expect(given.documents.saveAnswer).toHaveBeenCalledWith('p1', 't-old', 'run-1'),
    );
    expect(await screen.findByText(`Svaret er lagret i ${utredning.name}.`)).toBeTruthy();
    fireEvent.click(within(actions).getByRole('button', { name: 'Word', hidden: true }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
    expect(answerDocument).toHaveBeenCalledWith('t-old', 'run-1', 'docx');
  });

  it('a service without uploads.kept neither shows nor searches project documents', async () => {
    draw();
    await openProject();
    expect(screen.queryByText(/Egne dokumenter/u)).toBeNull();
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
    await screen.findByLabelText('Navn på prosjektet');
    expect(screen.queryByText(/Egne dokumenter/u)).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('lists the project’s documents on its page under «Egne dokumenter», with the limit genki gives', async () => {
    draw(withDocuments());
    await openProject();
    expect(await screen.findByRole('heading', { name: 'Egne dokumenter, 1' })).toBeTruthy();
    expect(screen.getByText('PDF, Word, HTML eller tekst. Inntil 10 MB per fil.')).toBeTruthy();
    expect(screen.getByText('PDF · 400 kB · Klar')).toBeTruthy();
  });

  it('asks again while a document is being read, and stops once none is', async () => {
    const given = withDocuments({ p1: [{ ...notat, status: 'reading' }] });
    draw(given);
    await openProject();
    expect(await screen.findByText('PDF · 400 kB · Leses')).toBeTruthy();
    given.rows.p1 = [notat];
    expect(await screen.findByText('PDF · 400 kB · Klar')).toBeTruthy();
    const asked = vi.mocked(given.documents.list).mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(vi.mocked(given.documents.list).mock.calls.length).toBe(asked);
  });

  it('uploads with «Last opp», shows the row being read, and says why genki refused one', async () => {
    const given = withDocuments();
    vi.mocked(given.documents.upload).mockRejectedValueOnce(new DocumentUploadError('too-large'));
    draw(given);
    await openProject();
    await screen.findByRole('heading', { name: 'Egne dokumenter, 1' });
    const stor = new File(['a'], 'Stor.pdf', { type: 'application/pdf' });
    const ny = new File(['b'], 'Ny.pdf', { type: 'application/pdf' });
    pick(stor, ny);
    expect(await screen.findByText('Filen er større enn 10 MB.')).toBeTruthy();
    await waitFor(() => expect(given.documents.upload).toHaveBeenCalledWith('p1', ny));
    expect(given.documents.upload).toHaveBeenCalledWith('p1', stor);
    expect(await screen.findByText('Ny.pdf')).toBeTruthy();
  });

  it('removes a document from the page and the card counts follow', async () => {
    const given = withDocuments();
    draw(given);
    await openProjects();
    const card = () =>
      within(mainArea()).getByRole('button', { name: utredning.name }).closest('li') as HTMLElement;
    expect(within(card()).getByText(/^1 tråd · 1 dokument/u)).toBeTruthy();
    fireEvent.click(within(card()).getByRole('button', { name: utredning.name }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fjern Notat.pdf' }));
    await waitFor(() => expect(given.documents.remove).toHaveBeenCalledWith('p1', 'd1'));
    await waitFor(() => expect(screen.queryByText('Notat.pdf')).toBeNull());
    await openProjects();
    expect(within(card()).queryByText(/dokument/u)).toBeNull();
  });

  /** An answer the test gives later, as a slow network would. */
  const later = <T,>() => {
    let give!: (value: T) => void;
    let refuse!: (error: Error) => void;
    const promise = new Promise<T>((resolve, reject) => {
      give = resolve;
      refuse = reject;
    });
    return { promise, give, refuse };
  };
  const card = () =>
    within(mainArea()).getByRole('button', { name: utredning.name }).closest('li') as HTMLElement;

  it('a file removed while it uploads is not kept: genki deletes it and the page does not show it again', async () => {
    const given = withDocuments();
    const sent = later<OwnDocument>();
    vi.mocked(given.documents.upload).mockReturnValueOnce(sent.promise);
    draw(given);
    await openProject();
    await screen.findByRole('heading', { name: 'Egne dokumenter, 1' });
    pick(new File(['a'], 'Sein.pdf', { type: 'application/pdf' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fjern Sein.pdf' }));
    expect(screen.queryByText('Sein.pdf')).toBeNull();
    sent.give({ id: 'n9', name: 'Sein.pdf', type: 'PDF', size: 1, status: 'reading' });
    await waitFor(() => expect(given.documents.remove).toHaveBeenCalledWith('p1', 'n9'));
    expect(screen.queryByText('Sein.pdf')).toBeNull();
    await openProjects();
    expect(within(card()).getByText(/^1 tråd · 1 dokument(?!er)/u)).toBeTruthy();
  });

  it('a file removed while it uploads stays gone when genki refuses it', async () => {
    const given = withDocuments();
    const sent = later<OwnDocument>();
    vi.mocked(given.documents.upload).mockReturnValueOnce(sent.promise);
    draw(given);
    await openProject();
    await screen.findByRole('heading', { name: 'Egne dokumenter, 1' });
    pick(new File(['a'], 'Sein.pdf', { type: 'application/pdf' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Fjern Sein.pdf' }));
    sent.refuse(new DocumentUploadError('too-large'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('Sein.pdf')).toBeNull();
    expect(screen.queryByText('Filen er større enn 10 MB.')).toBeNull();
  });

  it('a list asked before an upload lands does not take the new file off the page', async () => {
    const given = withDocuments();
    const sent = later<OwnDocument>();
    const listed = later<OwnDocument[]>();
    vi.mocked(given.documents.upload).mockReturnValueOnce(sent.promise);
    const list = given.documents.list;
    let first = true;
    given.documents.list = vi.fn((project: string) => {
      if (project !== 'p2' || !first) return list(project);
      first = false;
      return listed.promise;
    });
    draw(given);
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.change(await screen.findByLabelText('Navn på prosjektet'), {
      target: { value: 'Tildelingsbrev 2025' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar kort.' },
    });
    pick(new File(['a'], 'Mandat.pdf', { type: 'application/pdf' }));
    await screen.findByText('Mandat.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    await screen.findByRole('heading', { level: 1, name: 'Tildelingsbrev 2025' });
    await waitFor(() => expect(given.documents.list).toHaveBeenCalledWith('p2'));
    const mandat: OwnDocument = {
      id: 'n9',
      name: 'Mandat.pdf',
      type: 'PDF',
      size: 1,
      status: 'reading',
    };
    given.rows.p2 = [mandat];
    sent.give(mandat);
    expect(await screen.findByRole('heading', { name: 'Egne dokumenter, 1' })).toBeTruthy();
    // The list asked as the page opened, before genki had the file.
    listed.give([]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('Mandat.pdf')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Egne dokumenter, 1' })).toBeTruthy();
  });

  it('a list that answers after a remove does not bring the removed document back', async () => {
    const given = withDocuments({ p1: [{ ...notat, status: 'reading' }] });
    const stale = later<OwnDocument[]>();
    draw(given);
    await openProject();
    await screen.findByText('PDF · 400 kB · Leses');
    // The next ask, while the document is still being read, answers only after the remove.
    const asked = vi.mocked(given.documents.list).mock.calls.length;
    vi.mocked(given.documents.list).mockReturnValueOnce(stale.promise);
    await waitFor(() => expect(given.documents.list).toHaveBeenCalledTimes(asked + 1));
    // No later ask mends the screen within the test.
    given.documents.pollMs = 60_000;
    fireEvent.click(screen.getByRole('button', { name: 'Fjern Notat.pdf' }));
    await waitFor(() => expect(given.documents.remove).toHaveBeenCalledWith('p1', 'd1'));
    stale.give([{ ...notat, status: 'reading' }]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('Notat.pdf')).toBeNull();
  });

  it('asks again after a list that failed while a document is being read', async () => {
    const given = withDocuments({ p1: [{ ...notat, status: 'reading' }] });
    vi.mocked(given.documents.list)
      .mockResolvedValueOnce([{ ...notat, status: 'reading' }])
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValue([notat]);
    draw(given);
    await openProject();
    await screen.findByText('PDF · 400 kB · Leses');
    expect(await screen.findByText('PDF · 400 kB · Klar')).toBeTruthy();
  });

  it('the page’s heading counts only the documents genki keeps, as the card does', async () => {
    const given = withDocuments();
    vi.mocked(given.documents.upload).mockRejectedValueOnce(new DocumentUploadError('too-large'));
    draw(given);
    await openProject();
    await screen.findByRole('heading', { name: 'Egne dokumenter, 1' });
    pick(new File(['a'], 'Stor.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText('Filen er større enn 10 MB.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Egne dokumenter, 1' })).toBeTruthy();
  });

  it('opens a new project’s page while its files are still uploading', async () => {
    const given = withDocuments();
    const sent = later<OwnDocument>();
    vi.mocked(given.documents.upload).mockReturnValueOnce(sent.promise);
    draw(given);
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.change(await screen.findByLabelText('Navn på prosjektet'), {
      target: { value: 'Tildelingsbrev 2025' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar kort.' },
    });
    pick(new File(['a'], 'Stor.pdf', { type: 'application/pdf' }));
    await screen.findByText('Stor.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Tildelingsbrev 2025' }),
    ).toBeTruthy();
    expect(await screen.findByText(/Laster opp/u)).toBeTruthy();
    sent.give({ id: 'n9', name: 'Stor.pdf', type: 'PDF', size: 1, status: 'reading' });
    expect(await screen.findByRole('heading', { name: 'Egne dokumenter, 1' })).toBeTruthy();
  });

  it('makes a project with the files picked in «Nytt prosjekt» and uploads each to it', async () => {
    const given = withDocuments();
    draw(given);
    await openProjects();
    fireEvent.click(within(mainArea()).getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.change(await screen.findByLabelText('Navn på prosjektet'), {
      target: { value: 'Tildelingsbrev 2025' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar kort.' },
    });
    expect(screen.getByText('PDF, Word, HTML eller tekst. Inntil 10 MB per fil.')).toBeTruthy();
    const en = new File(['a'], 'En.pdf', { type: 'application/pdf' });
    const to = new File(['b'], 'To.pdf', { type: 'application/pdf' });
    pick(en, to);
    await screen.findByText('To.pdf');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Tildelingsbrev 2025' }),
    ).toBeTruthy();
    expect(vi.mocked(given.documents.upload).mock.calls).toEqual([
      ['p2', en],
      ['p2', to],
    ]);
    expect(await screen.findByRole('heading', { name: 'Egne dokumenter, 2' })).toBeTruthy();
  });
});

describe('«Arbeidsfiler», a trial in the hosted assistant', () => {
  const workFilesLink = () => within(nav()).findByRole('button', { name: 'Arbeidsfiler' });

  it('is not in the side panel while the trial is off', async () => {
    draw();
    await projectsLink();
    expect(within(nav()).queryByRole('button', { name: 'Arbeidsfiler' })).toBeNull();
  });

  it('puts «Arbeidsfiler» over «Prosjekter» when the trial is on, and opens its page, marked there', async () => {
    draw(fakes(), withProjects(), undefined, undefined, ['work-files']);
    const link = await workFilesLink();
    expect(
      link.compareDocumentPosition(await projectsLink()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Arbeidsfiler' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Arbeidsfiler' })).toBeTruthy();
    expect((await workFilesLink()).getAttribute('aria-current')).toBe('page');
    expect((await projectsLink()).getAttribute('aria-current')).toBeNull();
  });

  it('says the reader has no work files yet where the host gives no work files', async () => {
    draw(fakes(), withProjects(), undefined, undefined, ['work-files']);
    fireEvent.click(await workFilesLink());
    expect(
      await within(mainArea()).findByText(/Tabeller og figurer assistenten lager for deg/),
    ).toBeTruthy();
  });

  it('lists the host’s work files', async () => {
    const list = vi.fn(async (): Promise<WorkFile[]> => [
      { id: 'w1', name: 'Tall på gevinster', kind: 'table', changedAt: now },
    ]);
    draw(fakes(), withProjects(), undefined, undefined, ['work-files'], { list });
    fireEvent.click(await workFilesLink());
    expect(
      await within(mainArea()).findByRole('button', { name: 'Tall på gevinster' }),
    ).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('says the work files could not be read, and reads them again on «Prøv igjen»', async () => {
    const list = vi
      .fn<() => Promise<WorkFile[]>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce([
        { id: 'w1', name: 'Tall på gevinster', kind: 'table', changedAt: now },
      ]);
    draw(fakes(), withProjects(), undefined, undefined, ['work-files'], { list });
    fireEvent.click(await workFilesLink());
    fireEvent.click(await within(mainArea()).findByRole('button', { name: 'Prøv igjen' }));
    expect(
      await within(mainArea()).findByRole('button', { name: 'Tall på gevinster' }),
    ).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('reads the work files again each time the page opens', async () => {
    const list = vi.fn(async (): Promise<WorkFile[]> => []);
    draw(fakes(), withProjects(), undefined, undefined, ['work-files'], { list });
    fireEvent.click(await workFilesLink());
    await openProjects();
    fireEvent.click(await workFilesLink());
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });
});
