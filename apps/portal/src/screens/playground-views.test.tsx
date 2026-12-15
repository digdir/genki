// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { mockAnsattporten } from '../auth';
import { mockFetch } from '../mock';
import { expectAccessible, kari } from '../test-utils';
import type { Organisation } from '../types';

document.getAnimations ??= () => [];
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
afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

interface Call {
  url: string;
  method: string;
  body: unknown;
}

const useOnly: Organisation[] = [
  { orgNumber: '999888777', name: 'Testetaten', actions: ['use-services', 'view-usage'] },
];

/** The portal on the mock API, recording calls; calls matching `failing` fail. */
const open = async (
  hash: string,
  {
    live = true,
    organisations,
    failing,
  }: { live?: boolean; organisations?: Organisation[]; failing?: RegExp } = {},
) => {
  const calls: Call[] = [];
  const state = { failing };
  const base = mockFetch();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    if (state.failing?.test(`${method} ${url}`))
      return new Response(JSON.stringify({ title: 'Feil', status: 503 }), {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
      });
    return base(input, init);
  };
  const auth = mockAnsattporten(organisations ? { name: 'Ingrid Berg', organisations } : kari);
  await auth.login();
  window.location.hash = hash;
  const { container } = render(<App auth={auth} fetch={fetch} live={live} />);
  return { calls, state, container };
};

const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });

const preview = () => screen.findByRole('heading', { name: 'Forhåndsvisning av tjenesten' });
const makeService = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Lag en tjeneste av dette' }));

const draftPut = /\/services\/(utkast-[0-9a-f]{8})\/draft$/;
const draftPuts = (calls: Call[]) =>
  calls.filter((c) => c.method === 'PUT' && draftPut.test(c.url));

const notice = async () =>
  (
    await screen.findByRole(
      'heading',
      { name: 'Tjenesten er laget fra prøveområdet' },
      { timeout: 10_000 },
    )
  ).parentElement as HTMLElement;
const items = (list: HTMLElement | undefined) =>
  within(list as HTMLElement)
    .getAllByRole('listitem')
    .map((li) => li.textContent);

describe('Frontend in Prøveområde', () => {
  it('tries the interface in Frontend with the building blocks and no builder assistant', async () => {
    await open('#/playground/frontend');
    const switcher = await screen.findByRole('group', { name: 'Designelementer og struktur' });
    expect(within(switcher).getByRole('radio', { name: 'Designelementer' })).toBeTruthy();
    expect(within(switcher).getByRole('radio', { name: 'Struktur' })).toBeTruthy();
    expect(within(switcher).queryByRole('radio', { name: 'Samtale' })).toBeNull();
  });

  it('draws Frontend with one main heading and no accessibility problems', async () => {
    const { container } = await open('#/playground/frontend');
    await preview();
    await waitFor(() => expectAccessible(container));
  });
});

describe('Lag en tjeneste av dette', () => {
  it('gives two services made in a row different ids', { timeout: 15_000 }, async () => {
    vi.spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce('1a2b3c4d-0000-4000-8000-000000000001')
      .mockReturnValueOnce('5e6f7a8b-0000-4000-8000-000000000002');
    const { calls } = await open('#/playground/frontend');
    await preview();
    makeService();
    await notice();
    go('#/playground/frontend');
    await preview();
    makeService();
    await waitFor(() => expect(draftPuts(calls)).toHaveLength(2));
    const ids = draftPuts(calls).map(
      (c) => (c.body as { definition: { metadata: { id: string } } }).definition.metadata.id,
    );
    expect(ids).toEqual(['ny-tjeneste-fra-proveomradet-3c4d', 'ny-tjeneste-fra-proveomradet-7a8b']);
  });

  it('saves one draft when the button is pressed twice while it saves', async () => {
    const { calls } = await open('#/playground/frontend');
    await preview();
    makeService();
    makeService();
    await notice();
    expect(draftPuts(calls)).toHaveLength(1);
  });

  it('carries only the blocks from Frontend', async () => {
    const { calls } = await open('#/playground/frontend');
    await preview();
    makeService();
    const lists = within(await notice()).getAllByRole('list');
    expect(lists).toHaveLength(1);
    expect(items(lists[0])).toEqual(['utformingen fra Frontend']);
    expect(draftPuts(calls)).toHaveLength(1);
  });

  it('says it could not make the service when the draft is refused, and stays in the playground', async () => {
    const { state } = await open('#/playground/frontend');
    await preview();
    state.failing = /^PUT .*\/services\/utkast-[0-9a-f]{8}\/draft$/;
    makeService();
    const failed = await screen.findByText('Vi kunne ikke lage tjenesten. Prøv igjen om litt.');
    expect(failed.closest('[role="alert"]')).toBeTruthy();
    expect(window.location.hash).toBe('#/playground/frontend');
  });

  it('is locked with the reason, and saves nothing, without the right to manage services', async () => {
    const { calls } = await open('#/playground/frontend', { organisations: useOnly });
    await preview();
    const button = screen.getByRole('button', { name: 'Lag en tjeneste av dette' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/Du trenger rettigheten/)).toBeTruthy();
    fireEvent.click(button);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      calls.filter((c) => c.method !== 'GET' || c.url.includes('/definitions/template')),
    ).toEqual([]);
  });

  it('is not offered with the example data, where a new draft cannot be opened', async () => {
    await open('#/playground/frontend', { live: false });
    await preview();
    expect(screen.queryByRole('button', { name: 'Lag en tjeneste av dette' })).toBeNull();
  });
});
