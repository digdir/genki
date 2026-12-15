// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BlockSummary } from '@genai/contracts/blocks';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../api';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { useClaudeAnswer } from './ClaudeHandoff';
import { useNewArrival } from './NewElement';
import { studioAt, withStudio } from './studio.test-utils';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

interface Sent {
  method: string;
  path: string;
  body: unknown;
  reason: string | null;
}

const recording = (
  answer?: (sent: Sent) => Response | undefined,
  base: typeof globalThis.fetch = mockFetch(),
) => {
  const sent: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    if (method !== 'GET') {
      const reason = new Headers(init?.headers).get('change-reason');
      const one = {
        method,
        path: new URL(url, 'http://mock').pathname,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        reason: reason === null ? null : decodeURIComponent(reason),
      };
      sent.push(one);
      const own = answer?.(one);
      if (own) return own;
    }
    return base(input, init);
  };
  return { fetch, sent };
};

const open = async (path: string, fetch?: typeof globalThis.fetch) => {
  await studioAt(`#/design/${path}`, fetch);
  return screen.findByRole('heading', { level: 1 }, { timeout: 5000 });
};

const panel = () => document.querySelector('.studio-panel') as HTMLElement;
const checked = (el: HTMLElement) => (el as HTMLInputElement).checked;
const liveFrame = () => document.querySelector('.studio-figure[data-live="true"] .studio-app');

const key = (k: string, extra: KeyboardEventInit = {}) =>
  fireEvent.keyDown(window, { key: k, ...extra });

const sourcesTitle = async () => {
  await waitFor(() => expect(liveFrame()?.querySelector('.uib-sources-title')).toBeTruthy());
  return liveFrame()?.querySelector('.uib-sources-title') as HTMLElement;
};

describe('task 1 and 10: an element in a service’s app, in dark mode', () => {
  it('shows the element in the chosen service’s app and in dark mode', async () => {
    expect((await open('999888777/kildeliste-kompakt')).textContent).toBe('Kildeliste kompakt');
    fireEvent.click(screen.getByRole('button', { name: /Vis i/ }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Vis i' })).getByRole('button', {
        name: /Rapportassistenten/,
      }),
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Mørkt' }));
    await waitFor(() => expect(liveFrame()?.getAttribute('data-color-scheme')).toBe('dark'));
    expect(liveFrame()?.textContent).toContain('Rapportassistenten');
  });

  it('does the same with the keyboard and the command palette', async () => {
    await open('999888777/kildeliste-kompakt');
    key('d');
    await waitFor(() => expect(liveFrame()?.getAttribute('data-color-scheme')).toBe('dark'));
    key('k', { metaKey: true });
    const palette = screen.getByRole('dialog', { name: 'Kommandoer' });
    const query = within(palette).getByRole('combobox');
    fireEvent.change(query, { target: { value: 'vis i rapport' } });
    fireEvent.keyDown(query, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'Kommandoer' })).toBeNull();
    expect(liveFrame()?.textContent).toContain('Rapportassistenten');
    key('2');
    expect(checked(screen.getByRole('radio', { name: /Tom/ }))).toBe(true);
  });
});

describe('the element being edited in the sample app', () => {
  it('opens Dokumentvisning with a sample document, so its parts can be pointed at', async () => {
    await open('991825827/document-view');
    await waitFor(
      () =>
        expect(
          within(liveFrame() as HTMLElement).getByRole('button', { name: 'Tilbake til svaret' }),
        ).toBeTruthy(),
      { timeout: 4000 },
    );
  });

  it('names the element it marks in the sample', async () => {
    await open('999888777/kildeliste');
    expect(liveFrame()?.querySelector('.studio-focus-name')?.textContent).toBe('Kildeliste');
  });
});

describe('task 2: change a built-in element’s look and text, and make an edition', () => {
  it('edits the heading in place, picks tighter spacing and makes v2 with the changes in the reason', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kilder-testetaten', fetch);
    const title = await sourcesTitle();
    fireEvent.click(title);
    const bar = screen.getByRole('toolbar', { name: 'Overskrift' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Luftig' }));
    fireEvent.doubleClick(title);
    const inline = document.getElementById('studio-inline') as HTMLInputElement;
    fireEvent.change(inline, { target: { value: 'Kildene bak svaret' } });
    fireEvent.keyDown(inline, { key: 'Enter' });
    expect(screen.getByText('2 endringer i utkastet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lag utgave v2' }));
    await waitFor(() => expect(sent.some((s) => s.path.endsWith('/definitions'))).toBe(true));
    const saved = sent.find((s) => s.path.endsWith('/definitions'));
    expect(saved?.body).toMatchObject({
      definition: {
        spec: {
          tier: 'built-in',
          builtIn: 'sources',
          look: { '--genai-sources-title-gap': 'size.4' },
          texts: { nb: { 'sources.title': 'Kildene bak svaret' } },
        },
      },
    });
    expect(saved?.reason).toBe('Utgave v2 fra Utforming: Luft, Tekst');
    expect(await screen.findByRole('button', { name: 'Bruk i tjeneste' })).toBeTruthy();
  });

  it('opens our own look, under its own id, from genki’s built-in element', async () => {
    await open('991825827/sources');
    fireEvent.click(screen.getByRole('button', { name: /^Utgaver/ }));
    expect(await screen.findByText('Eget utseende for Kilder')).toBeTruthy();
  });

  it('shows only look and texts for a built-in element, never props', async () => {
    await open('991825827/approach');
    expect(within(panel()).queryByText('Egenskaper')).toBeNull();
    expect(within(panel()).getByText(/Endre utseendet og tekstene/)).toBeTruthy();
  });

  it('undoes and redoes a change from the stage with the keyboard', async () => {
    await open('999888777/kilder-testetaten');
    fireEvent.click(await sourcesTitle());
    fireEvent.click(screen.getByRole('button', { name: 'Luftig' }));
    expect(screen.getByRole('button', { name: 'Lag utgave v2' })).toBeTruthy();
    key('z', { metaKey: true });
    expect(screen.queryByRole('button', { name: 'Lag utgave v2' })).toBeNull();
    key('z', { metaKey: true, shiftKey: true });
    expect(screen.getByRole('button', { name: 'Lag utgave v2' })).toBeTruthy();
  });
});

describe('task 3: ask Claude through the connector and take part of the answer', () => {
  it('stores the request with the hand-off, waits, and puts only the picked change in the draft', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', fetch);
    const ask = screen.getByRole('textbox', { name: 'Be Claude om en endring' });
    fireEvent.change(ask, { target: { value: 'Mindre overskrift og mer luft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send til Claude' }));
    await waitFor(() =>
      expect(sent.some((s) => s.path.endsWith('/design-connector/request'))).toBe(true),
    );
    const handoff = sent.find((s) => s.path.endsWith('/design-connector/request'));
    expect(handoff?.method).toBe('PUT');
    expect(handoff?.body).toEqual({
      element: 'kildeliste',
      edition: 2,
      text: 'Mindre overskrift og mer luft',
    });
    const review = await within(panel()).findByRole(
      'heading',
      { name: 'Nytt fra Claude' },
      { timeout: 6000 },
    );
    expect(review).toBeTruthy();
    const boxes = within(panel()).getAllByRole('checkbox');
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[0] as HTMLElement);
    fireEvent.click(within(panel()).getByRole('button', { name: 'Legg 1 av 2 i utkastet' }));
    fireEvent.keyDown(window, { key: 'e', metaKey: true });
    const source = screen.getByRole('textbox', {
      name: 'Kilden til Kildeliste',
    }) as HTMLTextAreaElement;
    expect(source.value).toContain('padding: size.5');
    expect(source.value).not.toMatch(/size: sm\n\s+text:\n\s+t: title/);
    await waitFor(() => expect(sent.some((s) => s.method === 'DELETE')).toBe(true));
  });

  it('says how Claude picks the request up, shows it waiting, then done when Claude’s edit lands', async () => {
    const base = mockFetch();
    const held: (() => void)[] = [];
    let allowed = 0;
    const nextRead = () => {
      const read = held.shift();
      if (read) read();
      else allowed += 1;
    };
    await open('999888777/kildeliste', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const read =
        (init?.method ?? 'GET') === 'GET' &&
        new URL(url, 'http://mock').pathname.endsWith('/design-connector/request');
      if (read && allowed > 0) allowed -= 1;
      else if (read) await new Promise<void>((resolve) => held.push(resolve));
      return base(input, init);
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Be Claude om en endring' }), {
      target: { value: 'Mer luft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send til Claude' }));
    await within(panel()).findByRole('heading', { name: 'Forespørsel til Claude' });
    expect(within(panel()).getByText('Venter')).toBeTruthy();
    expect(within(panel()).getByText('Svar på Utforming-forespørselen min')).toBeTruthy();
    nextRead();
    expect(await within(panel()).findByText('Claude har hentet den')).toBeTruthy();
    expect(within(panel()).getByRole('button', { name: /Kopier/ })).toBeTruthy();
    nextRead();
    await within(panel()).findByRole('heading', { name: 'Nytt fra Claude' });
    expect(within(panel()).getByText('Ferdig')).toBeTruthy();
  });

  it('takes no answer meant for another request', async () => {
    vi.useFakeTimers();
    try {
      const api = {
        design: {
          openHandoff: async () => ({ id: 'other', answered: { edition: 3, at: '' } }),
          detail: vi.fn(),
        },
      } as unknown as ApiClient;
      const waiting = {
        phase: 'waiting' as const,
        id: 'mine',
        text: 'x',
        prompt: '',
        element: 'kildeliste',
        base: 2,
        selection: '',
        ids: [],
      };
      const answers: unknown[] = [];
      const Probe = () => {
        useClaudeAnswer(api, '999888777', waiting, (c) => answers.push(c), vi.fn());
        return null;
      };
      render(<Probe />);
      await act(() => vi.advanceTimersByTimeAsync(9000));
      expect(answers).toEqual([]);
      expect(api.design.detail).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reviews Claude’s first look for a genki element the organisation has not changed yet', async () => {
    const { fetch, sent } = recording();
    await open('991825827/chat', fetch);
    fireEvent.change(screen.getByRole('textbox', { name: 'Be Claude om en endring' }), {
      target: { value: 'Sterkere tekst' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send til Claude' }));
    await waitFor(() =>
      expect(sent.some((s) => s.path.endsWith('/design-connector/request'))).toBe(true),
    );
    expect(sent.find((s) => s.path.endsWith('/design-connector/request'))?.body).toMatchObject({
      element: 'chat',
      publisher: '991825827',
    });
    expect(
      await within(panel()).findByRole('heading', { name: 'Nytt fra Claude' }, { timeout: 6000 }),
    ).toBeTruthy();
    expect(within(panel()).getAllByRole('checkbox').length).toBeGreaterThan(0);
  });

  it('runs no model in the portal: the only Claude call is the hand-off', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', fetch);
    fireEvent.change(screen.getByRole('textbox', { name: 'Be Claude om en endring' }), {
      target: { value: 'Tettere' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send til Claude' }));
    await within(panel()).findByRole('heading', { name: 'Nytt fra Claude' }, { timeout: 6000 });
    expect(sent.map((s) => s.path).filter((p) => !p.includes('design-connector'))).toEqual([]);
  });
});

describe('task 4: every state, phone width and the contrast check', () => {
  it('shows each state in light and dark side by side', async () => {
    await open('999888777/kilder-testetaten');
    fireEvent.click(screen.getByRole('radio', { name: 'Alle' }));
    const captions = Array.from(document.querySelectorAll('.studio-cap strong')).map(
      (c) => c.textContent,
    );
    expect(captions).toEqual([
      'Innhold',
      'Innhold',
      'Tom',
      'Tom',
      'Laster',
      'Laster',
      'Feil',
      'Feil',
    ]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Åpne' })[3] as HTMLElement);
    expect(liveFrame()?.getAttribute('data-color-scheme')).toBe('dark');
  });

  it('draws the app at phone width', async () => {
    await open('999888777/kilder-testetaten');
    fireEvent.click(screen.getByRole('radio', { name: 'Mobil' }));
    expect(liveFrame()?.getAttribute('data-width')).toBe('mobile');
  });
});

describe('task 6: put an edition in use and go back', () => {
  it('puts the test edition in use, then goes back to another edition, each with a reason', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', fetch);
    fireEvent.click(screen.getByRole('button', { name: /I bruk/ }));
    const menu = screen.getByRole('dialog', { name: 'Bruk i tjeneste' });
    expect(within(menu).getByText('Testutgave v2 · I bruk v1')).toBeTruthy();
    fireEvent.click(within(menu).getByRole('button', { name: 'Ta v2 i bruk' }));
    await waitFor(() =>
      expect(
        sent.some((s) => s.path.endsWith('/environments/prod/blocks/999888777/kildeliste')),
      ).toBe(true),
    );
    const live = sent.find((s) =>
      s.path.endsWith('/environments/prod/blocks/999888777/kildeliste'),
    );
    expect(live).toMatchObject({ method: 'PUT', body: { version: 2 } });
    expect(live?.reason).toBe('Tok Kildeliste v2 i bruk i Rapportassistenten');
    const back = await within(menu).findByRole('button', { name: 'Gå tilbake til v1' });
    fireEvent.click(back);
    await waitFor(() => expect(sent.some((s) => s.path.endsWith('/rollback'))).toBe(true));
    const rollback = sent.find((s) => s.path.endsWith('/rollback'));
    expect(rollback).toMatchObject({ method: 'POST', body: { version: 1 } });
    expect(rollback?.reason).toBe('Gikk tilbake til Kildeliste v1 i Rapportassistenten');
  });

  it('goes back to any edition but the one in use, newer ones included', async () => {
    await open('999888777/kildeliste');
    fireEvent.click(screen.getByRole('button', { name: /I bruk/ }));
    const menu = screen.getByRole('dialog', { name: 'Bruk i tjeneste' });
    const pick = within(menu).getByRole('combobox', {
      name: 'Utgave å gå tilbake til i Rapportassistenten',
    });
    expect(
      within(pick)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['v2']);
    expect(within(menu).getByRole('button', { name: 'Gå tilbake til v2' })).toBeTruthy();
  });

  it('offers no test edition for a service without a test environment', async () => {
    const base = withStudio();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const response = await base(input, init);
      if (!new URL(url, 'http://mock').pathname.endsWith('/blocks/999888777/kildeliste'))
        return response;
      const detail = (await response.json()) as { usedIn: { hasTest?: boolean }[] };
      return Response.json({
        ...detail,
        usedIn: detail.usedIn.map((u) => ({ ...u, hasTest: false })),
      });
    };
    await open('999888777/kildeliste', fetch);
    fireEvent.click(screen.getByRole('button', { name: /I bruk/ }));
    const menu = screen.getByRole('dialog', { name: 'Bruk i tjeneste' });
    expect(within(menu).queryByRole('button', { name: /^Legg v\d+ i test$/ })).toBeNull();
    expect(within(menu).getByRole('button', { name: 'Ta v2 i bruk' })).toBeTruthy();
  });

  it('shows editions in use but offers no change without the right to manage services', async () => {
    const auth = mockAnsattporten({
      name: 'Ingrid Berg',
      organisations: [
        { orgNumber: '999888777', name: 'Testetaten', actions: ['use-services', 'view-usage'] },
      ],
    });
    await auth.login();
    window.location.hash = '#/design/999888777/kildeliste';
    render(<App auth={auth} fetch={withStudio()} />);
    await screen.findByRole('heading', { level: 1 }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: /I bruk/ }));
    const menu = screen.getByRole('dialog', { name: 'Bruk i tjeneste' });
    expect(within(menu).getByText('Testutgave v2 · I bruk v1')).toBeTruthy();
    expect(within(menu).queryAllByRole('button')).toEqual([]);
  });

  it('puts the edition in a new service’s draft and says so', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', async (input, init) => {
      const response = await fetch(input, init);
      return init?.method === 'PUT' && String(input).includes('/draft/blocks/')
        ? Response.json({ revision: 2 })
        : response;
    });
    fireEvent.click(screen.getByRole('button', { name: /^I bruk/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Legg v2 i en tjeneste' }));
    expect(await screen.findByText(/^v2 er lagt i utkastet til /)).toBeTruthy();
    const pinned = sent.find((x) => x.method === 'PUT' && x.path.includes('/draft/blocks/'));
    expect(pinned?.body).toMatchObject({ version: 2 });
    expect(pinned?.reason).toMatch(/^La Kildeliste v2 i utkastet til /);
  });

  it('puts a chosen edition in the test edition', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', fetch);
    fireEvent.click(screen.getByRole('button', { name: /I bruk/ }));
    const menu = screen.getByRole('dialog', { name: 'Bruk i tjeneste' });
    fireEvent.change(
      within(menu).getByRole('combobox', { name: 'Utgave til test i Rapportassistenten' }),
      {
        target: { value: '1' },
      },
    );
    fireEvent.click(within(menu).getByRole('button', { name: 'Legg v1 i test' }));
    await waitFor(() =>
      expect(sent.some((s) => s.path.includes('/environments/test/'))).toBe(true),
    );
    expect(sent.find((s) => s.path.includes('/environments/test/'))?.body).toEqual({ version: 1 });
  });
});

describe('task 7: the theme belongs to the theme page', () => {
  it('opens the theme from the palette', async () => {
    await open('999888777/kildeliste');
    key('k', { metaKey: true });
    const query = within(screen.getByRole('dialog', { name: 'Kommandoer' })).getByRole('combobox');
    fireEvent.change(query, { target: { value: 'tema' } });
    fireEvent.keyDown(query, { key: 'Enter' });
    await waitFor(() => expect(window.location.hash).toBe('#/design/theme'));
  });
});

describe('task 8: a new variant in the code', () => {
  it('keeps the stage in sync with valid code and keeps the last valid draft on an error', async () => {
    await open('999888777/kildeliste');
    key('e', { metaKey: true });
    const source = screen.getByRole('textbox', {
      name: 'Kilden til Kildeliste',
    }) as HTMLTextAreaElement;
    expect(screen.getByText('Gyldig · synket med scenen')).toBeTruthy();
    fireEvent.change(source, {
      target: {
        value: source.value.replace(
          'values:\n          - vanlig\n          - tonet',
          'values:\n          - vanlig\n          - tonet\n          - dempet',
        ),
      },
    });
    expect(within(panel()).getByRole('radio', { name: 'Dempet' })).toBeTruthy();
    fireEvent.change(source, {
      target: { value: source.value.replace('padding: size.4', 'padding: 8px') },
    });
    expect(screen.getByText(/Scenen viser siste gyldige utkast/)).toBeTruthy();
    expect(within(panel()).getByRole('radio', { name: 'Dempet' })).toBeTruthy();
  });

  it('tags the default variant and says only which axis changes nothing', async () => {
    await open('999888777/kildeliste');
    key('e', { metaKey: true });
    expect(within(panel()).getByRole('radio', { name: 'Tonet standard' })).toBeTruthy();
    expect(within(panel()).getByRole('radio', { name: 'Vanlig' })).toBeTruthy();
    const hints = within(panel()).getAllByText('Endrer ingenting ennå');
    expect(hints).toHaveLength(1);
    expect(hints[0]?.closest('.studio-fld')?.textContent).toMatch(/^Tetthet/);
  });

  it('picks a variant default from the matrix', async () => {
    await open('999888777/kildeliste');
    key('e', { metaKey: true });
    fireEvent.click(screen.getByRole('button', { name: 'Variantmatrise' }));
    fireEvent.click(screen.getByRole('button', { name: /Uthevning: Vanlig · Tetthet: Tett/ }));
    expect(checked(within(panel()).getByRole('radio', { name: /^Vanlig/ }))).toBe(true);
    expect(checked(within(panel()).getByRole('radio', { name: /^Tett/ }))).toBe(true);
  });
});

describe('task 9: compare editions and bring one part back', () => {
  it('says which editions Claude made and for whom', async () => {
    await open('999888777/kildeliste');
    fireEvent.click(screen.getByRole('button', { name: 'Utgaver · v2' }));
    const menu = await screen.findByRole('dialog', { name: 'Utgaver' });
    const rows = within(menu)
      .getAllByText(/Kari Nordmann/)
      .map((n) => n.textContent ?? '');
    expect(rows.some((r) => r.startsWith('Claude for Kari Nordmann'))).toBe(true);
    expect(rows.some((r) => r.startsWith('Kari Nordmann'))).toBe(true);
  });

  it('keeps today’s sharing when starting from an older edition', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', async (input, init) => {
      const response = await fetch(input, init);
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes('/blocks/999888777/kildeliste') || !response.ok) return response;
      const detail = (await response.json()) as {
        edition?: { version: number; definition: { spec: Record<string, unknown> } };
      };
      if (detail.edition?.version === 1) detail.edition.definition.spec.sharing = 'everyone';
      return Response.json(detail);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Utgaver · v2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start herfra' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lag utgave v3' }));
    await waitFor(() => expect(sent.some((x) => x.path.endsWith('/definitions'))).toBe(true));
    const body = sent.find((x) => x.path.endsWith('/definitions'))?.body as {
      definition: { spec: { sharing?: string } };
    };
    expect(body.definition.spec.sharing).toBe('organisation');
  });

  it('compares with v1 and brings the variants back from it', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', fetch);
    fireEvent.click(screen.getByRole('button', { name: 'Utgaver · v2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sammenlign' }));
    await within(panel()).findByRole('heading', { name: 'Forskjeller fra v1' });
    fireEvent.click(within(panel()).getByRole('button', { name: 'Hent fra v1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ferdig' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lag utgave v3' }));
    await waitFor(() => expect(sent.some((s) => s.path.endsWith('/definitions'))).toBe(true));
    expect(sent.find((s) => s.path.endsWith('/definitions'))?.body).toMatchObject({
      definition: { spec: { template: { variants: { uthevning: { default: 'vanlig' } } } } },
    });
  });
});

describe('needs code', () => {
  it('opens a prefilled GitHub issue with the request and the changes', async () => {
    await open('999888777/kilder-testetaten');
    fireEvent.click(await sourcesTitle());
    fireEvent.click(screen.getByRole('button', { name: 'Luftig' }));
    fireEvent.click(screen.getByText('Mer'));
    fireEvent.click(within(panel()).getByRole('button', { name: 'Trenger kode' }));
    const link = screen.getByRole('link', { name: 'Åpne i GitHub' });
    const url = new URL(link.getAttribute('href') ?? '');
    expect(url.origin + url.pathname).toBe('https://github.com/digdir/genki/issues/new');
    expect(url.searchParams.get('title')).toBe('Kilder trenger kode');
    expect(url.searchParams.get('body')).toMatch(/\+\s+--genai-sources-title-gap: size\.4/);
  });
});

describe('a code element', () => {
  it('shows the element and offers a new bundle as the next edition', async () => {
    await open('999888777/figur-i-svaret');
    fireEvent.click(screen.getByText('Mer'));
    expect(within(panel()).getByRole('button', { name: 'Lag utgave v2' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Kode' })).toBeNull();
  });
});

describe('a new design element', () => {
  it('hands the screenshot prompt to Claude', async () => {
    URL.createObjectURL ??= () => 'blob:shot';
    await studioAt('#/design/new');
    await screen.findByRole('dialog', { name: 'Nytt designelement' });
    await screen.findAllByRole('link', { name: /Kildeliste/ });
    const sheet = () => screen.getByRole('dialog', { name: 'Nytt designelement' });
    const make = () => within(sheet()).getByRole('button', { name: '✦ Lag i Claude' });
    expect(make().getAttribute('aria-disabled')).toBe('true');
    expect(
      within(sheet()).getByRole('link', { name: 'Lim inn svaret fra Claude' }).getAttribute('href'),
    ).toBe('#/design/import');
    fireEvent.change(within(sheet()).getByLabelText('Velg skjermbilde', { selector: 'input' }), {
      target: { files: [new File(['x'], 'skjerm.png', { type: 'image/png' })] },
    });
    fireEvent.change(within(sheet()).getByRole('textbox', { name: 'Hva skal det gjøre?' }), {
      target: { value: 'forslag til spørsmål' },
    });
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'Høyre panel' }));
    fireEvent.click(make());
    const link = await within(sheet()).findByRole('link', { name: /Åpne Claude/ });
    expect(new URL(link.getAttribute('href') ?? '').searchParams.get('q')).toBe(
      'Lag et nytt designelement i genki gjennom designkoblingen. Plassering: Høyre panel. Det skal: forslag til spørsmål. Bruk skjermbildet jeg legger ved.',
    );
  });

  it('makes an element from a description alone, and names no tool to the person', async () => {
    await studioAt('#/design/new');
    await screen.findAllByRole('link', { name: /Kildeliste/ });
    const sheet = screen.getByRole('dialog', { name: 'Nytt designelement' });
    const make = () => within(sheet).getByRole('button', { name: '✦ Lag i Claude' });
    expect(make().getAttribute('aria-disabled')).toBe('true');
    expect(sheet.textContent).not.toContain('import_design');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Hva skal det gjøre?' }), {
      target: { value: 'en boks med tre lenker' },
    });
    expect(make().getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(make());
    expect(await within(sheet).findByText('Venter')).toBeTruthy();
    expect(sheet.textContent).not.toContain('import_design');
  });

  it('keeps the HTML field hidden until the person asks for it, and says why it cannot start only when tried', async () => {
    await studioAt('#/design/new');
    await screen.findAllByRole('link', { name: /Kildeliste/ });
    const sheet = screen.getByRole('dialog', { name: 'Nytt designelement' });
    const html = () =>
      within(sheet).queryByRole('textbox', { name: 'HTML eller lenke til en Claude-artefakt' });

    expect(html()).toBeNull();
    expect(within(sheet).queryByText('Beskriv det eller legg ved et skjermbilde.')).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: '✦ Lag i Claude' }));
    expect(within(sheet).getByText('Beskriv det eller legg ved et skjermbilde.')).toBeTruthy();
    fireEvent.click(within(sheet).getByText('Har du HTML eller en lenke?'));
    expect(
      await within(sheet).findByRole('textbox', {
        name: 'HTML eller lenke til en Claude-artefakt',
      }),
    ).toBeTruthy();
  });

  it('makes an element from pasted HTML alone', async () => {
    await studioAt('#/design/new');
    await screen.findAllByRole('link', { name: /Kildeliste/ });
    const sheet = screen.getByRole('dialog', { name: 'Nytt designelement' });
    fireEvent.click(within(sheet).getByText('Har du HTML eller en lenke?'));
    fireEvent.change(
      await within(sheet).findByRole('textbox', {
        name: 'HTML eller lenke til en Claude-artefakt',
      }),
      { target: { value: '<div class="border">Hei</div>' } },
    );
    fireEvent.click(within(sheet).getByRole('button', { name: '✦ Lag i Claude' }));
    const link = await within(sheet).findByRole('link', { name: /Åpne Claude/ });
    expect(new URL(link.getAttribute('href') ?? '').searchParams.get('q')).toContain(
      '<div class="border">Hei</div>',
    );
  });

  it('closing the HTML field leaves its text out of what goes to Claude', async () => {
    await studioAt('#/design/new');
    await screen.findAllByRole('link', { name: /Kildeliste/ });
    const sheet = screen.getByRole('dialog', { name: 'Nytt designelement' });
    const toggle = within(sheet).getByText('Har du HTML eller en lenke?');
    fireEvent.click(toggle);
    fireEvent.change(
      await within(sheet).findByRole('textbox', {
        name: 'HTML eller lenke til en Claude-artefakt',
      }),
      { target: { value: '<div class="hidden">Skjult</div>' } },
    );
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(
        within(sheet).queryByRole('textbox', { name: 'HTML eller lenke til en Claude-artefakt' }),
      ).toBeNull(),
    );
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Hva skal det gjøre?' }), {
      target: { value: 'en boks med tre lenker' },
    });
    fireEvent.click(within(sheet).getByRole('button', { name: '✦ Lag i Claude' }));
    const link = await within(sheet).findByRole('link', { name: /Åpne Claude/ });
    expect(new URL(link.getAttribute('href') ?? '').searchParams.get('q')).not.toContain('Skjult');
  });

  it('opens the element that arrives while it waits, not one that was there before', async () => {
    vi.useFakeTimers();
    try {
      const summary = (id: string) => ({ publisher: '999888777', id }) as BlockSummary;
      const answers = [[summary('a')], [summary('a')], [summary('forslag'), summary('a')]];
      const api = {
        design: { list: async () => answers.shift() ?? [] },
      } as unknown as ApiClient;
      const arrived: string[] = [];
      const Probe = () => {
        useNewArrival(api, '999888777', true, (publisher, id) =>
          arrived.push(`${publisher}/${id}`),
        );
        return null;
      };
      render(<Probe />);
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(arrived).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(arrived).toEqual(['999888777/forslag']);
    } finally {
      vi.useRealTimers();
    }
  });
});

const withStatus = (authorized: boolean) => {
  const base = mockFetch();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url, 'http://mock').pathname.endsWith('/design-connector/status'))
      return Response.json(
        authorized ? { authorized, authorizedUntil: '2099-01-01T00:00:00.000Z' } : { authorized },
      );
    return base(input, init);
  };
  return fetch;
};

describe('Claude Code', () => {
  it('shows the connector address and the command from the Claude menu, and ends every connection', async () => {
    await open('999888777/kildeliste');
    fireEvent.click(await screen.findByRole('button', { name: 'Claude · koblet til' }));
    fireEvent.click(screen.getByRole('button', { name: 'Koble til Claude Code' }));
    expect(await screen.findByText('http://localhost:8080/mcp/design')).toBeTruthy();
    expect(
      screen.getByText(
        'claude mcp add --transport http genki-design http://localhost:8080/mcp/design',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Koble fra Claude' }));
    expect(await screen.findByText('Koblingen er avsluttet')).toBeTruthy();
  });

  it('Utforming says Claude is connected only when the person has authorised the connector', async () => {
    await open('999888777/kildeliste', withStatus(false));
    fireEvent.click(await screen.findByRole('button', { name: 'Claude · ikke koblet til' }));
    expect(screen.getByText('Claude er ikke koblet til ennå')).toBeTruthy();
    expect(screen.queryByText(/Claude er koblet til/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Koble til' }));
    expect(await screen.findByText('http://localhost:8080/mcp/design')).toBeTruthy();
    cleanup();

    await open('999888777/kildeliste', withStatus(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Claude · koblet til' }));
    expect(screen.getByText('Claude er koblet til')).toBeTruthy();
  });

  it('ending the connection shows it as not connected', async () => {
    await open('999888777/kildeliste');
    fireEvent.click(await screen.findByRole('button', { name: 'Claude · koblet til' }));
    expect(screen.getByText(/^Claude er koblet til · sist brukt /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Koble til Claude Code' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Koble fra Claude' }));
    expect(await screen.findByText('Koblingen er avsluttet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Claude · ikke koblet til' })).toBeTruthy();
  });

  it('says Claude cannot connect yet where the API has no connector', async () => {
    const base = mockFetch();
    await open('999888777/kildeliste', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (/\/design-connector(\/status)?$/.test(new URL(url, 'http://mock').pathname))
        return Response.json({ title: 'Not found', status: 404 }, { status: 404 });
      return base(input, init);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Claude' }));
    fireEvent.click(screen.getByRole('button', { name: 'Koble til Claude Code' }));
    expect(await screen.findByText(/Claude kan ikke kobles til her ennå/)).toBeTruthy();
  });
});

describe('saved cases', () => {
  it('saves a real answer as a case with edited question, shows personal data on its field, and shows the case on the stage', async () => {
    const { fetch, sent } = recording();
    await open('999888777/kildeliste', fetch);
    fireEvent.click(screen.getByRole('button', { name: 'Eksempeldata' }));
    fireEvent.click(screen.getByRole('button', { name: /Ekte svar fra Rapportassistenten/ }));
    fireEvent.click(screen.getByRole('button', { name: /Ekte svar fra Rapportassistenten/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lagre som tilfelle' }));
    const dialog = screen.getByRole('dialog', { name: 'Lagre som tilfelle' });
    expect(
      within(dialog).getByText('Bytt ut navn på personer med oppdiktede navn før du lagrer.'),
    ).toBeTruthy();
    const question = within(dialog).getByRole('textbox', {
      name: 'Spørsmål',
    }) as HTMLTextAreaElement;
    expect(question.value).not.toBe('');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Navn på tilfellet' }), {
      target: { value: 'Mange kilder' },
    });
    fireEvent.change(question, { target: { value: 'Hva sa 12345678901 om loven?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lagre' }));
    expect(
      await within(dialog).findByText('Dette ser ut som personopplysninger. Bytt det ut.'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Lagre som tilfelle' })).toBeTruthy();
    fireEvent.change(question, { target: { value: 'Hva sa Ola om loven?' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lagre' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Lagre som tilfelle' })).toBeNull(),
    );
    const saved = sent.filter((x) => x.path.endsWith('/cases/mange-kilder')).at(-1);
    expect(saved?.method).toBe('PUT');
    expect(saved?.path).toBe(
      '/api/tenants/999888777/blocks/999888777/kildeliste/cases/mange-kilder',
    );
    expect(saved?.body).toMatchObject({
      name: 'Mange kilder',
      state: 'filled',
      data: { question: { text: 'Hva sa Ola om loven?' } },
    });
    expect(saved?.reason).toBe('Lagret tilfellet Mange kilder fra et ekte svar');
    expect(await screen.findByRole('button', { name: 'Mange kilder' })).toBeTruthy();
  });

  it('offers no case saving on another publisher’s element', async () => {
    const base = withStudio();
    await open('991825827/kudos-dokumentkort', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const response = await base(input, init);
      if (!new URL(url, 'http://mock').pathname.endsWith('/blocks/991825827/kudos-dokumentkort'))
        return response;
      const detail = (await response.json()) as object;
      return Response.json({
        ...detail,
        usedIn: [{ service: 'rapportassistenten', name: 'Rapportassistenten', test: 1, inUse: 1 }],
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Eksempeldata' }));
    fireEvent.click(screen.getByRole('button', { name: /Ekte svar fra/ }));
    fireEvent.click(screen.getByRole('button', { name: /Ekte svar fra/ }));
    await screen.findByRole('dialog', { name: 'Data' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('button', { name: 'Lagre som tilfelle' })).toBeNull();
  });
});
