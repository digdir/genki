// @vitest-environment jsdom
import type { StreamEvent } from '@genai/client';
import { LocaleProvider } from '@genai/i18n/react';
import {
  appPreviewProperty,
  createAppPreviewBridge,
  type AppPreview,
  type AssistantApi,
} from '@genai/ui-assembly';
import type { AssistantLayout } from '@genai/ui-blocks/builder';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawPreview, PreviewApp, PreviewRefused, previewBase, previewStart } from './preview';

// jsdom has no modal dialogs; the next look's «Tilbakemelding» opens one.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};

// The real assistant, with what the preview hands it noted.
const handed = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock('@genai/ui-assembly', async (original) => {
  const real = await original<typeof import('@genai/ui-assembly')>();
  const { createElement } = await import('react');
  return {
    ...real,
    Assistant: (props: Parameters<typeof real.Assistant>[0]) => {
      handed.push(props as unknown as Record<string, unknown>);
      return createElement(real.Assistant, props);
    },
  };
});

document.getAnimations ??= () => [];

const layout = {
  version: 1,
  look: 'next',
  zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
  profile: { assistantName: 'Klarspråkassistenten', suggestions: ['Skriv om dette'] },
} as unknown as AssistantLayout;

const fakeApi = (): AssistantApi => ({
  loadModels: vi.fn(async () => []),
  loadThreads: vi.fn(async () => [
    { id: 't-old', title: 'En gammel tråd', updatedAt: Date.now(), service: 'klarsprak' },
  ]),
  loadThread: vi.fn(async () => ({ title: 'En gammel tråd', turns: [] })),
  loadCorpora: vi.fn(async () => []),
  loadFields: vi.fn(async () => []),
  loadFacets: vi.fn(async () => []),
  loadAbout: vi.fn(async () => undefined),
  // eslint-disable-next-line require-yield -- nothing is asked in these tests
  ask: async function* (): AsyncGenerator<StreamEvent, void> {
    return;
  },
});

const draft = (over: Partial<AppPreview> = {}): AppPreview => ({
  tenant: '991825827',
  service: 'klarsprak',
  layout,
  api: fakeApi(),
  language: 'nb',
  person: 'Kari Nordmann',
  ...over,
});

const themeCss = ':root { --ds-color-accent-base-default: #0062ba; }';

beforeEach(() => {
  window.matchMedia = ((media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  history.replaceState(null, '', '/preview/');
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  handed.length = 0;
  vi.restoreAllMocks();
  document.head.querySelectorAll('[data-genki-theme],[data-genki-look]').forEach((e) => e.remove());
  delete document.documentElement.dataset.colorScheme;
});

const menuEntries = () =>
  [...document.querySelectorAll('.uib-shell-profile-menu li')].map((li) => li.textContent);

describe('the service’s app in the portal’s preview', () => {
  it('draws the draft in the preview frame with the host’s own app: its theme, look and words', async () => {
    const looks = {
      threads: {
        variables: { '--genai-threads-row-background': 'color.neutral.surface-tinted' },
        texts: { nb: { 'threads.heading': 'Mine samtaler' } },
      },
    };
    const { bridge } = createAppPreviewBridge(
      draft({ looks, theme: { css: themeCss, colorScheme: 'dark' } }),
    );
    render(<PreviewApp bridge={bridge} />);

    await screen.findByRole('button', { name: 'Kari Nordmann' });
    expect(document.querySelector('.ah-assistant #main')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Mine samtaler' })).toBeTruthy();
    expect(document.querySelector('style[data-genki-theme]')?.textContent).toBe(themeCss);
    expect(document.querySelector('link[data-genki-theme]')).toBeNull();
    expect(document.documentElement.dataset.colorScheme).toBe('dark');
    expect(document.querySelector('style[data-genki-look]')?.textContent).toContain(
      '--genai-threads-row-background: var(--ds-color-neutral-surface-tinted',
    );
  });

  it('names its main landmark, so the portal’s page around the frame tells the two apart', async () => {
    const { bridge } = createAppPreviewBridge(draft());
    render(<PreviewApp bridge={bridge} />);
    expect(await screen.findByRole('main', { name: 'Tjenesten i forhåndsvisningen' })).toBeTruthy();
  });

  it('draws each change of the draft in the same app, without loading it again', async () => {
    const first = draft({ looks: { threads: { texts: { nb: { 'threads.heading': 'Før' } } } } });
    const handle = createAppPreviewBridge(first);
    render(<PreviewApp bridge={handle.bridge} />);
    await screen.findByRole('heading', { name: 'Før' });
    const main = document.getElementById('main');

    act(() =>
      handle.show({
        ...first,
        looks: { threads: { texts: { nb: { 'threads.heading': 'Etter' } } } },
        theme: { css: themeCss },
      }),
    );

    expect(await screen.findByRole('heading', { name: 'Etter' })).toBeTruthy();
    expect(document.getElementById('main')).toBe(main);
    expect(document.querySelector('style[data-genki-theme]')?.textContent).toBe(themeCss);
    expect(first.api.loadThreads).toHaveBeenCalledTimes(1);
  });

  it('opens the thread the frame had before it loaded again, and tells the portal which is on screen', async () => {
    const shown = draft();
    const handle = createAppPreviewBridge(shown, 't-old');
    const heard = vi.fn();
    handle.hear(heard);
    render(<PreviewApp bridge={handle.bridge} />);

    await waitFor(() => expect(shown.api.loadThread).toHaveBeenCalledWith('t-old'));
    fireEvent.click(await screen.findByRole('link', { name: 'Ny tråd' }));
    await waitFor(() => expect(heard).toHaveBeenLastCalledWith(undefined));
    expect(handle.bridge.thread()).toBeUndefined();
  });

  it('offers no sign-out and none of the host’s menu pages, and keeps its storage apart', async () => {
    const read = vi.spyOn(Storage.prototype, 'getItem');
    const { bridge } = createAppPreviewBridge(draft());
    render(<PreviewApp bridge={bridge} />);

    await screen.findByRole('button', { name: 'Kari Nordmann' });
    expect(menuEntries()).not.toContain('Logg ut');
    expect(document.querySelector('a[href="/auth/logout"]')).toBeNull();
    // What the assistant keeps between visits; the tab's own session storage is not that.
    const keys = read.mock.calls.flatMap(([key], i) =>
      read.mock.contexts[i] === localStorage ? [key] : [],
    );
    expect(keys.some((key) => key.startsWith('genki.preview.991825827/klarsprak.'))).toBe(true);
    expect(keys.some((key) => key.startsWith('assistant.klarsprak.'))).toBe(false);
  });

  it('redraws the draft’s theme and look in the same stylesheets, and takes them away when the draft has none', async () => {
    const looks = (token: string) => ({
      threads: { variables: { '--genai-threads-row-background': token } },
    });
    const first = draft({ looks: looks('color.neutral.surface-tinted'), theme: { css: themeCss } });
    const handle = createAppPreviewBridge(first);
    render(<PreviewApp bridge={handle.bridge} />);
    await screen.findByRole('button', { name: 'Kari Nordmann' });
    const theme = document.querySelector('style[data-genki-theme]');
    const otherCss = ':root { --ds-color-accent-base-default: #00315f; }';

    act(() =>
      handle.show({
        ...first,
        looks: looks('color.accent.surface-tinted'),
        theme: { css: otherCss },
      }),
    );
    expect(document.querySelector('style[data-genki-theme]')).toBe(theme);
    expect(theme?.textContent).toBe(otherCss);
    expect(document.querySelectorAll('style[data-genki-look]')).toHaveLength(1);
    expect(document.querySelector('style[data-genki-look]')?.textContent).toContain(
      'var(--ds-color-accent-surface-tinted',
    );

    act(() => handle.show(draft({ api: first.api })));
    expect(document.querySelector('style[data-genki-theme]')).toBeNull();
    expect(document.querySelector('style[data-genki-look]')).toBeNull();
  });

  it('takes the theme’s colour scheme as the reader’s until the reader picks one, also when the draft’s theme changes', async () => {
    const withSettings = {
      ...layout,
      zones: { ...layout.zones, primary: [{ block: 'threads' }, { block: 'settings' }] },
    } as unknown as AssistantLayout;
    const first = draft({ layout: withSettings, theme: { css: themeCss, colorScheme: 'dark' } });
    const handle = createAppPreviewBridge(first);
    render(<PreviewApp bridge={handle.bridge} />);

    await waitFor(() => expect(localStorage.getItem('assistant.colorScheme')).toBe('dark'));
    expect(document.documentElement.dataset.colorScheme).toBe('dark');
    act(() => handle.show({ ...first, theme: { css: themeCss, colorScheme: 'light' } }));
    await waitFor(() => expect(localStorage.getItem('assistant.colorScheme')).toBe('light'));
    expect(document.documentElement.dataset.colorScheme).toBe('light');
    expect(handed.at(-1)?.colorScheme).toBe('light');
  });

  it('shows what the assistant says, such as a thread moved into a project, in a status region', async () => {
    const { bridge } = createAppPreviewBridge(draft());
    render(<PreviewApp bridge={bridge} />);
    await screen.findByRole('button', { name: 'Kari Nordmann' });

    const say = handed.at(-1)?.onNotice as ((text: string) => void) | undefined;
    act(() => say?.('Tråden ligger nå i «Garasje».'));
    expect(
      screen.getAllByRole('status').some((e) => e.textContent === 'Tråden ligger nå i «Garasje».'),
    ).toBe(true);
  });

  it('uses no project goal in the preview’s answers, as the portal’s playground does not', async () => {
    const { bridge } = createAppPreviewBridge(draft());
    render(<PreviewApp bridge={bridge} />);
    await screen.findByRole('button', { name: 'Kari Nordmann' });

    expect(handed.length).toBeGreaterThan(0);
    expect(handed.every((props) => props.projectGoalInAnswers === false)).toBe(true);
  });

  it('draws the draft in the language the portal is in', async () => {
    const { bridge } = createAppPreviewBridge(draft({ language: 'en' }));
    render(<PreviewApp bridge={bridge} />);

    expect(await screen.findByRole('heading', { name: 'Threads' })).toBeTruthy();
  });
});

describe('the preview build', () => {
  it('refuses the preview mode outside a same-origin parent', () => {
    // The test page is at the top level, as the preview's address opened on its own is.
    expect(previewStart(previewBase, window)).toBe('refused');
    render(
      <LocaleProvider preference="nb">
        <PreviewRefused />
      </LocaleProvider>,
    );
    expect(
      screen.getByRole('heading', { name: 'Forhåndsvisningen vises bare i portalen.' }),
    ).toBeTruthy();
  });

  it('leaves the host’s own build as it is: it reads no bridge', () => {
    const { bridge } = createAppPreviewBridge(draft());
    // Framed by a page of its own origin that offers a bridge.
    const framed = {
      location: { origin: 'https://portal.example' },
      parent: { location: { origin: 'https://portal.example' } },
      frameElement: { [appPreviewProperty]: bridge },
    } as unknown as Window;
    expect(previewStart(previewBase, framed)).toBe(bridge);
    expect(previewStart('/', framed)).toBeUndefined();
  });

  it('draws only the refusal at the top level, never the host’s app, and asks nothing', async () => {
    const asked = vi.spyOn(globalThis, 'fetch');
    const host = document.body.appendChild(document.createElement('div'));
    const page = document.body.appendChild(document.createElement('div'));
    try {
      expect(drawPreview(host, '/', window)).toBe(false);
      expect(host.childElementCount).toBe(0);
      act(() => {
        drawPreview(page, previewBase, window);
      });
      expect(await within(page).findByRole('heading', { level: 1 })).toBeTruthy();
      expect(page.querySelector('.ah-assistant')).toBeNull();
      expect(asked).not.toHaveBeenCalled();
    } finally {
      host.remove();
      page.remove();
    }
  });

  it('stops drawing the draft when the frame’s page goes, so the portal’s bridge reaches it no more', async () => {
    const handle = createAppPreviewBridge(draft());
    const gone: ((event: { persisted: boolean }) => void)[] = [];
    const framed = {
      location: { origin: 'https://portal.example' },
      parent: { location: { origin: 'https://portal.example' } },
      frameElement: { [appPreviewProperty]: handle.bridge },
      navigator: { languages: ['nb'] },
      addEventListener: (type: string, listener: (event: { persisted: boolean }) => void) => {
        if (type === 'pagehide') gone.push(listener);
      },
    } as unknown as Window;
    const page = document.body.appendChild(document.createElement('div'));
    try {
      act(() => {
        drawPreview(page, previewBase, framed);
      });
      await within(page).findByRole('button', { name: 'Kari Nordmann' });
      // Kept in the browser's back-forward cache, the page comes back as it was.
      act(() => gone.forEach((listener) => listener({ persisted: true })));
      expect(page.querySelector('.ah-assistant')).toBeTruthy();
      act(() => gone.forEach((listener) => listener({ persisted: false })));
      expect(page.childElementCount).toBe(0);
      const drawnBefore = handed.length;
      act(() => handle.show(draft({ person: 'Ola Nordmann' })));
      expect(page.childElementCount).toBe(0);
      expect(handed.length).toBe(drawnBefore);
    } finally {
      page.remove();
    }
  });
});

describe('feedback in the preview', () => {
  it('lets the feedback under an answer be tried in a draft, says what it would have sent, and sends nothing', async () => {
    const withFeedback = {
      ...layout,
      zones: { ...layout.zones, main: [{ block: 'chat', settings: { feedback: true } }] },
    } as unknown as AssistantLayout;
    // The api genki's host app sends feedback through; the preview must not.
    const sendFeedback = vi.fn(async () => undefined);
    const api: AssistantApi = Object.assign(fakeApi(), {
      sendFeedback,
      ask: async function* (): AsyncGenerator<StreamEvent, void> {
        yield { type: 'conversation', conversationId: 't-new' };
        yield { type: 'text', text: 'Ja, det trenger du.' };
        yield {
          type: 'done',
          answer: {
            id: 'a1',
            text: 'Ja, det trenger du.',
            sources: [],
            citations: [],
            noAnswer: false,
          },
        };
      },
    });
    const { bridge } = createAppPreviewBridge(draft({ layout: withFeedback, api }));
    render(<PreviewApp bridge={bridge} />);

    const field = await screen.findByRole('textbox', { name: /^(Still et spørsmål|Spør videre)/ });
    fireEvent.change(field, { target: { value: 'Trenger jeg søknad?' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
    });
    await screen.findByText('Ja, det trenger du.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Svaret var nyttig' }));
    });
    expect(await screen.findByText(/Ikke sendt i forhåndsvisningen/)).toBeTruthy();
    expect(sendFeedback).not.toHaveBeenCalled();
  });
});
