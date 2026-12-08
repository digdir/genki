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
  {
    uploads,
    published = false,
    spec,
  }: {
    uploads?: Record<string, unknown>;
    published?: boolean;
    spec?: Record<string, unknown>;
  } = {},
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
      ...spec,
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

  it('a remote agent keeps the answer-language checkbox under Om tjenesten without main-language radios, and has no texts per language on Avansert › Instruksjoner', async () => {
    const puts = await openService('fjern-agent-sprak', 'remote-agent');
    await moreSection();
    const about = (await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' })).closest(
      'section',
    ) as HTMLElement;
    expect(within(about).queryByRole('group', { name: /^Språk/ })).toBeNull();
    expect(within(about).queryAllByRole('radio')).toHaveLength(0);
    fireEvent.click(
      within(about).getByRole('checkbox', { name: /^Svar på språket brukeren skriver på/ }),
    );
    await waitFor(() =>
      expect((lastSpec(puts).guardrails as { language?: unknown }).language).toEqual({
        mode: 'same',
      }),
    );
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

const aboutSection = async () =>
  (
    await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' }, { timeout: 15_000 })
  ).closest('section') as HTMLElement;

const followBox = (about: HTMLElement) =>
  within(about).getByRole('checkbox', {
    name: /^Svar på språket brukeren skriver på/,
  }) as HTMLInputElement;

const radioChecked = (about: HTMLElement, name: string) =>
  (within(about).getByRole('radio', { name }) as HTMLInputElement).checked;

const guardrailsOf = (puts: string[]) =>
  lastSpec(puts).guardrails as { language?: unknown } | undefined;

const otherGuards = { 'pii-out-of-log': { categories: ['email'] } };

describe('the answer language on Oppsett', { timeout: 30_000 }, () => {
  it('a service without an answer-language guard keeps none after the checkbox is toggled back', async () => {
    const puts = await openService('uten-sprakvakt', 'agent-loop', {
      published: true,
      spec: { guardrails: otherGuards },
    });
    const about = await aboutSection();
    fireEvent.click(followBox(about));
    await waitFor(() => expect(guardrailsOf(puts)?.language).toEqual({ mode: 'same' }));
    fireEvent.click(followBox(about));
    await waitFor(() => expect(guardrailsOf(puts)).toEqual(otherGuards));
  });

  it('the checkbox does not claim same-language answers for a service that follows Målform', async () => {
    const puts = await openService('folger-malform', 'agent-loop', {
      published: true,
      spec: { guardrails: otherGuards },
    });
    const about = await aboutSection();
    expect(followBox(about).checked).toBe(false);
    expect(within(about).getByText('Nå følger svaret innstillingen Målform i svar.')).toBeTruthy();
    fireEvent.click(within(about).getByRole('radio', { name: 'English' }));
    await waitFor(() => expect(lastSpec(puts).languages).toEqual(['en', 'nb']));
    expect(guardrailsOf(puts)).toEqual(otherGuards);
    window.location.hash = '#/services/folger-malform/setup?edition=in-use';
    expect(
      await screen.findByText('Bokmål, svaret følger Målform i svar', undefined, {
        timeout: 15_000,
      }),
    ).toBeTruthy();
  });

  it('a fixed answer language other than the main language shows as the chosen language, also in I bruk', async () => {
    await openService('fast-engelsk', 'agent-loop', {
      published: true,
      spec: { languages: ['nb'], guardrails: { language: { mode: 'en' } } },
    });
    const about = await aboutSection();
    expect(radioChecked(about, 'English')).toBe(true);
    expect(radioChecked(about, 'Bokmål')).toBe(false);
    expect(followBox(about).checked).toBe(false);
    window.location.hash = '#/services/fast-engelsk/setup?edition=in-use';
    const row = (
      await screen.findByText('Språk', { selector: '.v3-setup-row-label' }, { timeout: 15_000 })
    ).closest('.v3-setup-row') as HTMLElement;
    expect(row.textContent).toMatch(/English/);
    expect(row.textContent).not.toMatch(/Bokmål/);
  });

  it('ticking and unticking the checkbox keeps the rest of the language guard', async () => {
    const puts = await openService('skriv-ikke-om', 'agent-loop', {
      published: true,
      spec: { guardrails: { language: { mode: 'nb', rewrite: false } } },
    });
    const about = await aboutSection();
    fireEvent.click(followBox(about));
    await waitFor(() =>
      expect(guardrailsOf(puts)?.language).toEqual({ mode: 'same', rewrite: false }),
    );
    fireEvent.click(followBox(about));
    await waitFor(() =>
      expect(guardrailsOf(puts)?.language).toEqual({ mode: 'nb', rewrite: false }),
    );
  });

  it('choosing a main language while answers keep to one language makes answers keep to the new one', async () => {
    const puts = await openService('fast-sprak', 'agent-loop', {
      spec: { guardrails: { language: { mode: 'nb', rewrite: false } } },
    });
    const about = await aboutSection();
    fireEvent.click(within(about).getByRole('radio', { name: 'English' }));
    await waitFor(() => {
      expect((lastSpec(puts).languages as string[] | undefined)?.[0]).toBe('en');
      expect(guardrailsOf(puts)?.language).toEqual({ mode: 'en', rewrite: false });
    });
  });
});

describe('writing rules on Avansert › Instruksjoner', { timeout: 30_000 }, () => {
  it('Avansert › Instruksjoner shows the writing rules per language read-only, with the service’s own override marked', async () => {
    await openService('egne-skriveregler', 'single-call', {
      spec: { settings: { 'answers.languageInstructions.en': 'Use plain English.' } },
    });
    await aboutSection();
    window.location.hash = '#/services/egne-skriveregler/advanced/instructions';
    const found = (
      await screen.findByRole('group', { name: 'Instruksjoner per språk' }, { timeout: 15_000 })
    ).closest('section') as HTMLElement;
    expect(within(found).getByText('Skriveregler')).toBeTruthy();
    fireEvent.click(within(found).getByRole('radio', { name: 'English' }));
    expect(within(found).getByText('Overstyrt for tjenesten')).toBeTruthy();
    expect(within(found).getByTestId('house-style-en').textContent).toBe('Use plain English.');
    expect(within(found).queryByRole('button', { name: 'Overstyr' })).toBeNull();
    expect(within(found).queryByRole('textbox', { name: /Skriveregler/ })).toBeNull();
  });
});
