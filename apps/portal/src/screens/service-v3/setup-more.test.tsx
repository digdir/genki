// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari } from '../../test-utils';
import type { ServiceSpec } from '../../data/service-definition';
import { CopyServiceDialog } from '../service/ServiceLifecycle';
import { MemorySwitch } from '../services/MemorySwitch';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';

const v3On = { features: { flags: { tenant: {} } } };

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

const sectionOf = async (name: string) =>
  (await screen.findByRole('heading', { level: 2, name }, { timeout: 15_000 })).closest(
    'section',
  ) as HTMLElement;

const openService = async (
  id: string,
  strategy: string,
  {
    uploads,
    published = false,
    spec,
    moreDatasets = 0,
  }: {
    uploads?: Record<string, unknown>;
    published?: boolean;
    spec?: Record<string, unknown>;
    moreDatasets?: number;
  } = {},
) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
  const puts: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (init?.method === 'PUT' && url.endsWith(`/services/${id}/draft`))
      puts.push(String(init.body));
    const answer = await base(input, init);
    if (!moreDatasets || !/\/datasets$/.test(url) || (init?.method ?? 'GET') !== 'GET')
      return answer;
    const body = (await answer.json()) as { data: { id: string; name: string }[] };
    const extra = Array.from({ length: moreDatasets }, (_, i) => ({
      ...body.data[0],
      id: `ekstra-${i}`,
      name: `Ekstra samling ${i}`,
    }));
    return Response.json({ ...body, data: [...body.data, ...extra] });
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

describe('settings that left Oppsett', { timeout: 30_000 }, () => {
  it('Oppsett has no «Flere innstillinger», Brukere, Risiko, file or kept-document rows, also for a published service', async () => {
    await openService('publisert-enkel', 'agent-loop', { published: true });
    const main = (await sectionOf('Modell')).closest('.v3-setup') as HTMLElement;
    expect(within(main).queryByRole('heading', { name: 'Flere innstillinger' })).toBeNull();
    for (const label of [
      'Brukere',
      'Risiko',
      'Husk brukeren',
      'Filer i samtalen',
      'Brukernes egne dokumenter',
      'Dokumenter i prosjekter',
    ])
      expect(
        within(main).queryByText(label, { selector: '.v3-setup-row-label' }),
        label,
      ).toBeNull();
  });

  it('Avansert › Minne turns on «Husk brukeren» and saves spec.memory in the testutgave', async () => {
    const puts = await openService('husk-meg', 'agent-loop');
    await sectionOf('Modell');
    window.location.hash = '#/services/husk-meg/advanced/memory';
    fireEvent.click(
      await screen.findByRole('switch', { name: /Husk brukeren/ }, { timeout: 15_000 }),
    );
    await waitFor(() => expect(lastSpec(puts).memory).toEqual({}));
  });

  it('«Brukeren sender» opens from the input chip on the Teknikk card and saves the input choice', async () => {
    const puts = await openService('inn-chip', 'agent-loop');
    const how = await sectionOf('Teknikk');
    fireEvent.click(within(how).getByRole('button', { name: 'Spørsmål' }));
    expect(within(how).getByRole('heading', { level: 3, name: 'Brukeren sender' })).toBeTruthy();
    fireEvent.click(within(how).getByRole('checkbox', { name: 'Filer (PDF, Word)' }));
    await waitFor(() =>
      expect((lastSpec(puts).input as { accepts: string[] }).accepts).toContain('application/pdf'),
    );
  });

  it('«Resultat» opens from the output chip on the Teknikk card and saves the output kind', async () => {
    const puts = await openService('ut-chip', 'agent-loop');
    const how = await sectionOf('Teknikk');
    fireEvent.click(within(how).getByRole('button', { name: 'Svar' }));
    expect(within(how).getByRole('heading', { level: 3, name: 'Resultat' })).toBeTruthy();
    fireEvent.click(within(how).getByRole('radio', { name: /^Dokument/ }));
    await waitFor(() => expect((lastSpec(puts).output as { kind: string }).kind).toBe('document'));
  });

  it('Reservemodell is a row under the Modell card’s details and saves spec.model.fallback', async () => {
    const puts = await openService('reserve', 'agent-loop', { published: true });
    const model = await sectionOf('Modell');
    fireEvent.click(within(model).getByRole('button', { name: 'Endre Reservemodell' }));
    const select = within(model).getByRole('combobox', { name: 'Reservemodell' });
    await waitFor(() => expect(select.querySelectorAll('option').length).toBeGreaterThan(1));
    const option = select.querySelectorAll('option')[1] as HTMLOptionElement;
    fireEvent.change(select, { target: { value: option.value } });
    await waitFor(() =>
      expect((lastSpec(puts).model as { fallback?: string }).fallback).toBe(option.value),
    );
  });

  it('the Modell card names variants with other models in one line that points to Avansert › Varianter', async () => {
    await openService('to-varianter', 'agent-loop', {
      published: true,
      spec: {
        variants: [
          { id: 'default', aliases: [], overrides: {} },
          { id: 'ny', aliases: [], overrides: {}, model: 'foundry-openai/gpt-4.1' },
        ],
      },
    });
    const model = await sectionOf('Modell');
    const link = await within(model).findByRole('link', { name: 'se Avansert › Varianter' });
    expect(link.getAttribute('href')).toBe('#/services/to-varianter/advanced/variants');
    expect(within(model).getByText(/^2 varianter bruker ulike modeller,/)).toBeTruthy();
    expect(within(model).queryByText(/^Gjelder /)).toBeNull();
  });

  it('examples of a good result are on Avansert › Instruksjoner for a technique that takes them', async () => {
    const puts = await openService('eksempler', 'single-call');
    await sectionOf('Modell');
    window.location.hash = '#/services/eksempler/advanced/instructions';
    fireEvent.click(
      await screen.findByRole('button', { name: 'Legg til eksempel' }, { timeout: 15_000 }),
    );
    await waitFor(() =>
      expect(
        (lastSpec(puts).strategy as { config: { examples?: unknown[] } }).config.examples,
      ).toHaveLength(1),
    );
  });

  it('a remote agent keeps the answer-language checkbox under Om tjenesten without main-language radios, and has no texts per language on Avansert › Instruksjoner', async () => {
    const puts = await openService('fjern-agent-sprak', 'remote-agent');
    const about = await aboutSection();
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
});

describe('the Katalog picker on Oppsett', { timeout: 30_000 }, () => {
  it('starts open under Kunnskap and Verktøy for an empty new service', async () => {
    await openService('tom-ny', 'agent-loop');
    const sources = await sectionOf('Kunnskap');
    expect(within(sources).getByPlaceholderText('Søk i Katalog')).toBeTruthy();
    const tools = await sectionOf('Verktøy');
    expect(within(tools).getByPlaceholderText('Søk i Katalog')).toBeTruthy();
  });

  it('starts closed under Kunnskap once the service has a source', async () => {
    await openService('med-kilde', 'agent-loop', {
      spec: { knowledge: { datasets: [{ dataset: 'veiledere' }], runtimeDocuments: false } },
    });
    const sources = await sectionOf('Kunnskap');
    expect(within(sources).queryByPlaceholderText('Søk i Katalog')).toBeNull();
    const add = within(sources).getByRole('button', { name: 'Legg til fra Katalog' });
    expect(add.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(add);
    expect(within(sources).getByPlaceholderText('Søk i Katalog')).toBeTruthy();
  });

  it('shows integration tools under Verktøy only when searching, one row per integration named by short tool names', async () => {
    await openService('verktoy-sok', 'agent-loop');
    const tools = await sectionOf('Verktøy');
    const box = within(tools)
      .getByPlaceholderText('Søk i Katalog')
      .closest('.v3-setup-catalog') as HTMLElement;
    await within(box).findByRole('list', { name: 'Plattformverktøy' });
    expect(within(box).queryByRole('list', { name: 'Dokumentsamlinger' })).toBeNull();
    expect(within(box).queryByText('Arkivsøk, 2 verktøy')).toBeNull();
    fireEvent.change(within(box).getByPlaceholderText('Søk i Katalog'), {
      target: { value: 'arkiv' },
    });
    const row = await within(box).findByText('Arkivsøk, 2 verktøy');
    expect(row).toBeTruthy();
    expect(within(box).getByText('arkiv.sok')).toBeTruthy();
    expect(within(box).queryByText('Søk i saksarkivet')).toBeNull();
  });
});

describe('searching the Katalog picker on Oppsett', { timeout: 30_000 }, () => {
  const knowledgeBox = async () => {
    await openService('kunnskap-sok', 'agent-loop');
    const sources = await sectionOf('Kunnskap');
    return within(sources)
      .getByPlaceholderText('Søk i Katalog')
      .closest('.v3-setup-catalog') as HTMLElement;
  };

  it('matches the description of a document collection as well as its name', async () => {
    const box = await knowledgeBox();
    await within(box).findByText('Kudos-rapporter');
    fireEvent.change(within(box).getByPlaceholderText('Søk i Katalog'), {
      target: { value: 'rapportarkivet' },
    });
    expect(within(box).getByText('Kudos-rapporter')).toBeTruthy();
    expect(within(box).queryByText('Veiledere og rundskriv')).toBeNull();
  });

  it('gives each document collection one meta line: owner when shared, documents, last update', async () => {
    const box = await knowledgeBox();
    const kudos = (await within(box).findByText('Kudos-rapporter')).closest('li') as HTMLElement;
    expect(
      within(kudos).getByText(/^Digitaliseringsdirektoratet · 48\s312 dokumenter$/),
    ).toBeTruthy();
    const own = within(box).getByText('Veiledere og rundskriv').closest('li') as HTMLElement;
    expect(within(own).getByText(/^6 dokumenter · oppdatert /)).toBeTruthy();
  });

  it('marks the part of the name or description the search matched', async () => {
    const box = await knowledgeBox();
    await within(box).findByText('Kudos-rapporter');
    fireEvent.change(within(box).getByPlaceholderText('Søk i Katalog'), {
      target: { value: 'Rapportarkivet' },
    });
    expect([...box.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['rapportarkivet']);
  });

  it('finds a collection by a compound of a word in its description, and marks that word', async () => {
    const box = await knowledgeBox();
    await within(box).findByText('Kudos-rapporter');
    fireEvent.change(within(box).getByPlaceholderText('Søk i Katalog'), {
      target: { value: 'årsrapport' },
    });
    expect(within(box).getByRole('button', { name: 'Legg til Kudos-rapporter' })).toBeTruthy();
    expect(
      within(box).queryByRole('button', { name: 'Legg til Veiledere og rundskriv' }),
    ).toBeNull();
    expect([...box.querySelectorAll('mark')].map((m) => m.textContent)).toEqual([
      'rapporter',
      'Rapporter',
    ]);
  });

  it('matches the owner of a shared collection', async () => {
    const box = await knowledgeBox();
    await within(box).findByText('Kudos-rapporter');
    fireEvent.change(within(box).getByPlaceholderText('Søk i Katalog'), {
      target: { value: 'digitaliseringsdirektoratet' },
    });
    expect(within(box).getByText('Kudos-rapporter')).toBeTruthy();
    expect(within(box).queryByText('Veiledere og rundskriv')).toBeNull();
  });
  it('shows the first five collections, then «Vis alle», and search looks through all', async () => {
    await openService('mange-kilder', 'agent-loop', { moreDatasets: 4 });
    const sources = await sectionOf('Kunnskap');
    const list = await within(sources).findByRole('list', { name: 'Dokumentsamlinger' });
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(5));
    fireEvent.change(within(sources).getByPlaceholderText('Søk i Katalog'), {
      target: { value: 'samling 3' },
    });
    expect(within(sources).getByRole('button', { name: 'Legg til Ekstra samling 3' })).toBeTruthy();
    fireEvent.change(within(sources).getByPlaceholderText('Søk i Katalog'), {
      target: { value: '' },
    });
    fireEvent.click(within(sources).getByRole('button', { name: 'Vis alle 7' }));
    expect(
      within(within(sources).getByRole('list', { name: 'Dokumentsamlinger' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(7);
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

const aboutSection = async () => {
  const about = (
    await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' }, { timeout: 15_000 })
  ).closest('section') as HTMLElement;
  const edit = within(about).queryByRole('button', { name: 'Endre Språk' });
  if (edit) fireEvent.click(edit);
  return about;
};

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
    await waitFor(
      () => {
        const row = screen
          .getByText('Språk', { selector: '.v3-setup-row-label' })
          .closest('.v3-setup-row') as HTMLElement;
        expect(row.textContent).toMatch(/English/);
        expect(row.textContent).not.toMatch(/Bokmål/);
      },
      { timeout: 15_000 },
    );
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
