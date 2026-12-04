// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '../../mock';
import { renderAt } from '../../test-utils';

type Call = { url: string; method: string; body: unknown; reason: string | undefined };

const recording = (flags: Record<string, boolean>) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { person: flags } },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      reason: headers.get('change-reason') ?? undefined,
    });
    return inner(input, init);
  };
  return { calls, fetch };
};

const open = async (path: string, flags: Record<string, boolean>) => {
  const recorded = recording(flags);
  await renderAt(path, recorded.fetch);
  return recorded;
};

const modelPath = `#/building-blocks/model/${encodeURIComponent('aivar/borealis-27b')}`;

beforeEach(() => {
  window.location.hash = '';
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('portal without the serviceV4 flag', () => {
  it('keeps the Katalog of today and leaves the old pages where they are', async () => {
    await open('#/building-blocks', {});
    await screen.findByRole('heading', { level: 1, name: 'Katalog' });
    expect(screen.queryByRole('heading', { name: 'Hva vil du gjøre?' })).toBeNull();

    window.location.hash = '#/datasets';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await waitFor(() => expect(window.location.hash).toBe('#/datasets'));
  });
});

describe('portal with serviceV4 against a real API', () => {
  it('sends the old knowledge and shared service pages to Katalog', async () => {
    await open('#/datasets', { serviceV4: true });
    await waitFor(() => expect(window.location.hash).toBe('#/building-blocks?goal=knowledge'));
  });

  it('leaves shared services on their own page until Katalog reads them from the API', async () => {
    await open('#/shared-services', { serviceV4: true });
    await screen.findAllByRole('heading', { level: 1 });
    expect(window.location.hash).toBe('#/shared-services');
  });

  it('keeps Delte tjenester in the menu while Katalog does not read them', async () => {
    await open('#/building-blocks', { serviceV4: true, techniques: true });
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    const menu = screen.getByRole('navigation', { name: 'Hovedmeny' });
    expect(within(menu).getByRole('link', { name: 'Delte tjenester' })).toBeTruthy();
    expect(within(menu).queryByRole('link', { name: 'Dokumentsamlinger' })).toBeNull();
  });

  it('offers no copy on the cards and no «Ny» for kinds without a create API', async () => {
    await open('#/building-blocks?view=all', { serviceV4: true });
    await screen.findByRole('heading', { level: 2, name: 'Modeller' });
    expect(screen.queryByRole('button', { name: 'Ny i Modeller' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ny i Regler' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ny i Kunnskap' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lag kopi', hidden: true })).toBeNull();
  });

  it('keeps the pages Katalog cannot replace yet', async () => {
    await open('#/developer/triggers', { serviceV4: true });
    await screen.findAllByRole('heading', { level: 1 });
    expect(window.location.hash).toBe('#/developer/triggers');
  });

  it('shows no techniques while the techniques flag is off', async () => {
    await open('#/building-blocks', { serviceV4: true });
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    expect(screen.queryByRole('link', { name: /Endre hvordan den jobber/ })).toBeNull();
  });

  it('lists the techniques from the API when the techniques flag is on', async () => {
    const { calls } = await open('#/building-blocks', { serviceV4: true, techniques: true });
    await screen.findByRole('link', { name: /Endre hvordan den jobber/ });
    expect(calls.some((c) => /\/techniques$/.test(c.url) && c.method === 'GET')).toBe(true);
  });

  it('saves a changed setting as a new version with the reason given', async () => {
    const { calls } = await open(modelPath, { serviceV4: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const card = screen
      .getByRole('button', { name: 'Lagre som ny versjon' })
      .closest('section') as HTMLElement;
    fireEvent.change(within(card).getByRole('textbox', { name: 'Temperatur' }), {
      target: { value: '0.5' },
    });
    fireEvent.change(within(card).getByRole('textbox', { name: 'Hva endret du?' }), {
      target: { value: 'Mer variasjon' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Lagre som ny versjon' }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/settings'));
      expect(decodeURIComponent(put?.reason ?? '')).toBe('Mer variasjon');
      expect(put?.body).toMatchObject({ settings: { temperature: 0.5 } });
    });
  });

  it('hides the actions the API does not have', async () => {
    await open(modelPath, { serviceV4: true });
    await screen.findByRole('button', { name: 'Endre Innstillinger' });
    expect(screen.queryByRole('button', { name: /Flere valg for/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lag kopi' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Endre Tilgang' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gå tilbake hit' })).toBeNull();
  });
});

describe('Katalog prototype in mock mode', () => {
  it('folds Delte tjenester into Katalog in the menu', async () => {
    vi.stubEnv('VITE_API', 'mock');
    await open('#/building-blocks', { serviceV4: true, techniques: true });
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    const menu = screen.getByRole('navigation', { name: 'Hovedmeny' });
    expect(within(menu).queryByRole('link', { name: 'Delte tjenester' })).toBeNull();
  });

  it('shows Digdir items read-only and offers a copy', async () => {
    vi.stubEnv('VITE_API', 'mock');
    await open(modelPath, { serviceV4: true, techniques: true });
    await screen.findByRole('heading', { level: 1, name: /Borealis/ });
    expect(screen.queryByRole('button', { name: /^Endre / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Flere valg for/ }));
    expect(await screen.findByRole('button', { name: 'Lag kopi', hidden: true })).toBeTruthy();
  });
});
