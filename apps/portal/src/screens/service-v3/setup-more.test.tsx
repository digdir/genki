// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari, renderLive } from '../../test-utils';
import type { ServiceSpec } from '../../data/service-definition';
import { CopyServiceDialog } from '../service/ServiceLifecycle';
import { MemorySwitch } from '../services/MemorySwitch';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';

const v3On = { features: { flags: { tenant: { serviceV3: true as const } } } };

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  forgetChosenEditions();
  forgetSetupNotices();
});

const moreSection = async () =>
  (
    await screen.findByRole(
      'heading',
      { level: 2, name: 'Flere innstillinger' },
      { timeout: 15_000 },
    )
  ).closest('section') as HTMLElement;

const rowOf = (section: HTMLElement, label: string) =>
  within(section)
    .getByText(label, { selector: '.v3-setup-row-label' })
    .closest('.v3-setup-row') as HTMLElement;

const openService = async (
  id: string,
  strategy: string,
  { uploads, published = false }: { uploads?: Record<string, unknown>; published?: boolean } = {},
) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
  const puts: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (init?.method === 'PUT' && url.endsWith(`/services/${id}/draft`))
      puts.push(String(init.body));
    return base(input, init);
  };
  const template = (
    (await (await base('/api/tenants/999888777/definitions/template?kind=Service')).json()) as {
      definition: { spec: Record<string, unknown> };
    }
  ).definition;
  const definition = {
    ...template,
    metadata: { tenant: '999888777', id, name: 'Flere innstillinger' },
    spec: {
      ...template.spec,
      strategy: { id: strategy, version: 1, config: {} },
      ...(uploads ? { uploads } : {}),
    },
  };
  const headers = {
    'content-type': 'application/json',
    'change-reason': encodeURIComponent('Ny tjeneste'),
  };
  if (published) {
    const answer = await base('/api/definitions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ definition, files: {} }),
    });
    expect(answer.status).toBe(201);
  }
  await base(`/api/tenants/999888777/services/${id}/draft`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ definition, files: {}, revision: 0 }),
  });
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `#/services/${id}/setup`;
  render(<App auth={auth} fetch={fetch} live />);
  return puts;
};

const lastSpec = (puts: string[]) =>
  (JSON.parse(puts.at(-1) ?? '{}') as { definition: { spec: Record<string, unknown> } }).definition
    .spec;

describe('«Flere innstillinger» on Oppsett', { timeout: 30_000 }, () => {
  it('shows memory, files, input, result and fallback model with their current value, and leaves the answer language to Om tjenesten', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    const more = await moreSection();
    for (const label of [
      'Husk brukeren',
      'Filer i samtalen',
      'Brukeren sender',
      'Resultat',
      'Reservemodell',
    ])
      expect(rowOf(more, label)).toBeTruthy();
    expect(within(more).queryByText('Språk på svaret')).toBeNull();
  });

  it('a new draft shows each setting with its value and opens it without «Endre»', async () => {
    await openService('nytt-utkast', 'agent-loop');
    const more = await moreSection();
    expect(within(more).getByText('Husk brukeren: Av')).toBeTruthy();
    expect(within(more).queryAllByRole('button', { name: /^Endre/ })).toHaveLength(0);
  });

  it('turning on «Husk brukeren» saves spec.memory in the testutgave', async () => {
    const puts = await openService('husk-meg', 'agent-loop');
    const more = await moreSection();
    fireEvent.click(within(more).getByText('Husk brukeren: Av'));
    fireEvent.click(within(more).getByRole('switch', { name: /Husk brukeren/ }));
    await waitFor(() => expect(lastSpec(puts).memory).toEqual({}));
    expect(within(more).getByText(/^Husk brukeren: På/)).toBeTruthy();
  });

  it('offers files in the conversation for an agent service and saves uploads.conversation', async () => {
    const puts = await openService('agent-filer', 'agent-loop');
    const more = await moreSection();
    fireEvent.click(within(more).getByText('Filer i samtalen: Av'));
    fireEvent.click(within(more).getByRole('switch', { name: /Filer i samtalen/ }));
    await waitFor(() =>
      expect((lastSpec(puts).uploads as { conversation?: boolean }).conversation).toBe(true),
    );
  });

  it('says why a remote agent cannot take files in the conversation, with nothing to change', async () => {
    await openService('fjern-agent', 'remote-agent');
    const more = await moreSection();
    expect(within(more).getByText(/Ikke mulig: tjenesten svarer fra et annet system/)).toBeTruthy();
    expect(within(more).queryByRole('switch', { name: /Filer i samtalen/ })).toBeNull();
  });

  it('a remote agent has no Språk under Om tjenesten and no texts per language on Avansert › Instruksjoner', async () => {
    await openService('fjern-agent-sprak', 'remote-agent');
    await moreSection();
    const about = (await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' })).closest(
      'section',
    ) as HTMLElement;
    expect(within(about).queryByRole('group', { name: /^Språk/ })).toBeNull();
    window.location.hash = '#/services/fjern-agent-sprak/advanced/instructions';
    expect(
      await screen.findByText(
        'Agenten har sine egne instruksjoner. Tjenesten har ingen tekster per språk.',
        undefined,
        { timeout: 15_000 },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Instruksjoner per språk' })).toBeNull();
  });

  it('Oppsett’s «Flere innstillinger» shows both switches beside «Filer i samtalen»', async () => {
    await openService('egne-dok', 'agent-loop');
    const more = await moreSection();
    expect(within(more).getByText('Filer i samtalen: Av')).toBeTruthy();
    expect(within(more).getByText('Brukernes egne dokumenter: Av')).toBeTruthy();
    expect(within(more).getByText('Dokumenter i prosjekter: Av')).toBeTruthy();
  });

  it('either switch writes both fields and never keptTurns, in Oppsett', async () => {
    const puts = await openService('prosjekt-dok', 'agent-loop', {
      uploads: { keptTurns: 'visible' },
    });
    const more = await moreSection();
    fireEvent.click(within(more).getByText('Dokumenter i prosjekter: Av'));
    fireEvent.click(within(more).getByRole('switch', { name: /Dokumenter i prosjekter/ }));
    await waitFor(() =>
      expect(lastSpec(puts).uploads).toMatchObject({ kept: false, projectDocuments: true }),
    );
    expect(lastSpec(puts).uploads).toMatchObject({ keptTurns: 'visible' });
    fireEvent.click(within(more).getByText('Brukernes egne dokumenter: Av'));
    fireEvent.click(within(more).getByRole('switch', { name: /Brukernes egne dokumenter/ }));
    await waitFor(() =>
      expect(lastSpec(puts).uploads).toMatchObject({
        kept: true,
        projectDocuments: true,
        keptTurns: 'visible',
      }),
    );
  });

  it('Oppsett’s «I bruk» says the documents are off where the technique does not search', async () => {
    await openService('enkelt-i-bruk', 'single-call', {
      uploads: { kept: true, projectDocuments: true },
      published: true,
    });
    const more = await moreSection();
    for (const label of ['Brukernes egne dokumenter', 'Dokumenter i prosjekter']) {
      const row = rowOf(more, label);
      expect(row.textContent, label).toMatch(/^.+Av.*teknikken søker ikke/);
      expect(within(row).queryByText(/^I bruk: /), label).toBeNull();
    }
  });

  it('says why a service that does not search cannot keep documents, with nothing to change', async () => {
    await openService('enkelt-kall', 'single-call');
    const more = await moreSection();
    expect(within(more).getByText(/Brukernes egne dokumenter: Av/)).toBeTruthy();
    expect(within(more).queryByRole('switch', { name: /Brukernes egne dokumenter/ })).toBeNull();
    expect(within(more).queryByRole('switch', { name: /Dokumenter i prosjekter/ })).toBeNull();
  });

  it('a chosen fallback model is saved as spec.model.fallback', async () => {
    const puts = await openService('reserve', 'agent-loop');
    const more = await moreSection();
    fireEvent.click(within(more).getByText(/^Reservemodell:/));
    const select = within(more).getByRole('combobox', { name: 'Reservemodell' });
    await waitFor(() => expect(select.querySelectorAll('option').length).toBeGreaterThan(1));
    const option = select.querySelectorAll('option')[1] as HTMLOptionElement;
    fireEvent.change(select, { target: { value: option.value } });
    await waitFor(() =>
      expect((lastSpec(puts).model as { fallback?: string }).fallback).toBe(option.value),
    );
  });
});

describe('«Husk brukeren»', () => {
  const address = 'https://kunnskap.apps.example.test/';

  it('links to «Om deg» in the app while the service remembers the user', () => {
    const spec = { memory: { retentionDays: 180 } } as unknown as ServiceSpec;
    render(<MemorySwitch spec={spec} patch={() => {}} appAddress={address} />);
    expect(screen.getByRole('link', { name: 'Se «Om deg» i appen' }).getAttribute('href')).toBe(
      `${address}#innstillinger`,
    );
  });

  it('has no «Om deg» link when memory is off or the app has no address', () => {
    render(<MemorySwitch spec={{} as ServiceSpec} patch={() => {}} appAddress={address} />);
    expect(screen.queryByRole('link', { name: 'Se «Om deg» i appen' })).toBeNull();
    cleanup();
    const spec = { memory: {} } as unknown as ServiceSpec;
    render(<MemorySwitch spec={spec} patch={() => {}} />);
    expect(screen.queryByRole('link', { name: 'Se «Om deg» i appen' })).toBeNull();
  });
});

describe('«Lag en kopi»', () => {
  it('asks for the name of the copy before it is made, starting from «Kopi av …»', () => {
    const onCopy = vi.fn();
    render(<CopyServiceDialog name="Svarhjelp" onCopy={onCopy} onClose={() => {}} />);
    const field = screen.getByRole('textbox', { name: 'Navn på kopien' }) as HTMLInputElement;
    expect(field.value).toBe('Kopi av Svarhjelp');
    fireEvent.change(field, { target: { value: 'Svarhjelp for skole' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lag kopien' }));
    expect(onCopy).toHaveBeenCalledWith('Svarhjelp for skole');
  });

  it('refuses an empty name', () => {
    const onCopy = vi.fn();
    render(<CopyServiceDialog name="Svarhjelp" onCopy={onCopy} onClose={() => {}} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Navn på kopien' }), {
      target: { value: '  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lag kopien' }));
    expect(onCopy).not.toHaveBeenCalled();
    expect(screen.getByText('Skriv et navn.')).toBeTruthy();
  });
});
