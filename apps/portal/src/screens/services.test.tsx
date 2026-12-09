// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mockFetch } from '../mock';
import { expectAccessible, failingFetch, go, renderAt, renderLive } from '../test-utils';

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

interface Call {
  url: string;
  method: string;
  body: unknown;
  headers: Headers;
}

const recording = () => {
  const calls: Call[] = [];
  const base = mockFetch();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: new Headers(init?.headers),
    });
    return base(input, init);
  };
  return { calls, fetch };
};

const openBuilder = async (hash: string, name: string, fetch?: typeof globalThis.fetch) => {
  await renderAt(hash, fetch);
  await screen.findByRole('heading', { level: 1, name });
};

const navLink = (name: string) => screen.getAllByRole('tab', { name })[0] as HTMLElement;

const subLink = (tab: string, name: string) =>
  within(screen.getByRole('tablist', { name: tab })).getByRole('tab', {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  });

describe('service list', () => {
  it('lists services from the design and the live API, with filters and search', async () => {
    const { calls, fetch } = recording();
    await renderAt('#/services', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Tjenester' });
    expect(
      (await screen.findByRole('link', { name: 'Rapportassistenten' })).getAttribute('href'),
    ).toBe('#/services/rapportassistenten');
    expect(calls.some((c) => /\/tenants\/[^/]+\/definitions$/.test(c.url))).toBe(true);
    expect(screen.getByRole('link', { name: 'Postsortering' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ny tjeneste' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: /^I test/ }));
    expect(screen.queryByRole('link', { name: 'Rapportassistenten' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Søknadsuttrekk' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Søk i tjenester'), { target: { value: 'zzz' } });
    expect(screen.getByText('Ingen tjenester passer søket')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nullstill søk og filter' }));
    expect(screen.getByRole('link', { name: 'Rapportassistenten' })).toBeTruthy();
    expectAccessible();
  });

  it('names the model of each service in the list, from the service summary', async () => {
    const summary = {
      id: 'tolk',
      name: 'Tolk',
      purpose: 'Tolker tekst.',
      outputKind: 'answer',
      channels: [],
      model: { id: 'aivar/borealis-27b', residency: 'norway' },
      latestVersion: 1,
      status: 'active',
      statusReason: null,
      lifecycle: 'active',
      updatedAt: '2026-10-07T10:00:00Z',
      updatedBy: 'kari.nordmann@testetaten.example.no',
      warnings: [],
      runsThisWeek: 3,
    };
    await renderLive('#/services', {}, (url, method) =>
      method === 'GET' && /\/tenants\/[^/]+\/services$/.test(url)
        ? Response.json({ data: [summary] })
        : undefined,
    );

    const row = (await screen.findByRole('link', { name: 'Tolk' })).closest('li') as HTMLElement;
    const model = within(row).getByText('Modell', { selector: 'dt' }).nextElementSibling;
    expect(model?.textContent).toMatch(/borealis/i);
  });

  it('shows an error with retry when the list cannot be loaded', async () => {
    await renderAt('#/services', failingFetch(/\/definitions$/));
    expect(await screen.findByRole('button', { name: /Prøv igjen/ })).toBeTruthy();
  });
});

describe('the service page against the mock', () => {
  it('offers Mer with pause and archive, as users see it on the platform', async () => {
    await openBuilder('#/services/rapportassistenten', 'Rapportassistenten');

    fireEvent.click(await screen.findByRole('button', { name: /^Flere valg for/ }));
    expect(screen.getByRole('button', { name: 'Sett på pause', hidden: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Arkiver', hidden: true })).toBeTruthy();
  });
});

describe('builder', () => {
  it.each([
    ['/setup', 'Oppsett', undefined, /Oppsett/],
    ['/quality', 'Kvalitet', undefined, /Testsett/],
    ['/log', 'Logg', undefined, /Logg/],
    ['/advanced/channels', 'Avansert', undefined, /^Lag API-nøkkel$/],
  ])('deep-links %s inside the same page', async (path, label, sub, content) => {
    await openBuilder(`#/services/rapportassistenten${path}`, 'Rapportassistenten');
    expect(navLink(label).getAttribute('aria-selected')).toBe('true');
    if (sub) expect(subLink(label, sub).getAttribute('aria-selected')).toBe('true');
    expect((await screen.findAllByText(content)).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it.each([
    ['/how-it-works', '#/services/rapportassistenten/advanced/how'],
    ['/channels', '#/services/rapportassistenten/advanced/channels'],
    ['?tab=oppsett', '#/services/rapportassistenten/setup'],
    ['?tab=test', '#/services/rapportassistenten/setup'],
    ['?tab=yaml', '#/services/rapportassistenten/advanced/config'],
    ['/versions?view=yaml', '#/services/rapportassistenten/advanced/config'],
    ['?tab=versjoner', '#/services/rapportassistenten/log/changes'],
    ['/unknown', '#/services/rapportassistenten'],
  ])('redirects the old route %s', async (old, target) => {
    await openBuilder(`#/services/rapportassistenten${old}`, 'Rapportassistenten');
    await waitFor(() => expect(window.location.hash).toBe(target));
  });

  it.each([
    ['uttrekk-samtale', 'Oppsett'],
    ['uttrekk-inn-og-ut', 'Oppsett'],
    ['uttrekk-prove', 'Oppsett'],
    ['uttrekk-yaml', 'Avansert'],
  ])('reaches the %s tweak', async (tweak, tab) => {
    await renderAt(`#/services?visning=${tweak}`);
    await screen.findByRole('heading', { level: 1, name: 'Søknadsuttrekk' });
    await waitFor(() => expect(navLink(tab).getAttribute('aria-selected')).toBe('true'));
    expectAccessible();
  });

  it('reaches the list and new tweaks', async () => {
    await renderAt('#/services/rapportassistenten?visning=ny');
    expect(await screen.findByRole('heading', { level: 1, name: 'Ny tjeneste' })).toBeTruthy();
    go('#/services?visning=liste');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tjenester' })).toBeTruthy();
  });

  it('shows not found for an unknown service and an error when loading fails', async () => {
    await renderAt('#/services/finnes-ikke');
    expect(await screen.findByText('Fant ikke tjenesten')).toBeTruthy();
    cleanup();
    await renderAt(
      '#/services/rapportassistenten',
      failingFetch(/definitions\/services\/rapportassistenten/),
    );
    expect(await screen.findByRole('button', { name: /Prøv igjen/ })).toBeTruthy();
  });
});
