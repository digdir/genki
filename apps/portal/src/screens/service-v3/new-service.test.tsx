// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari } from '../../test-utils';
import { builderHandoff, handoffScope } from './builder-handoff';
import { newServiceStart } from './new-proposal';

interface SavedDraft {
  definition: {
    metadata: { name: string };
    spec: {
      purpose: string;
      model: { primary: string };
      strategy: { id: string; config: { flow?: string; settings?: Record<string, unknown> } };
      guardrails?: Record<string, unknown>;
      knowledge?: { datasets?: { dataset: string }[] };
      settings?: Record<string, unknown>;
    };
  };
}

const fillSelf = '#/services/new?fill=self';

const start = async (
  serviceV3: boolean,
  hash = fillSelf,
  before?: (base: typeof globalThis.fetch) => Promise<void>,
  flagsHeld?: Promise<void>,
) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { tenant: { serviceV3 } } },
  });
  await before?.(base);
  const saved: string[] = [];
  const writes: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') writes.push(`${method} ${url}`);
    if (/\/draft$/.test(url) && init?.method === 'PUT') saved.push(String(init.body));
    if (/\/me\/flags$/.test(url)) await flagsHeld;
    return base(input, init);
  };
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = hash;
  render(<App auth={auth} fetch={fetch} live />);
  return { saved, writes, fetch: base };
};

const form = () =>
  screen.findByRole('textbox', { name: 'Navn' }, { timeout: 10_000 }) as Promise<HTMLInputElement>;

const checkOnce = (name: RegExp) => {
  const box = screen.getByRole('checkbox', { name }) as HTMLInputElement;
  if (!box.checked) fireEvent.click(box);
};

const fillAndCreate = async () => {
  fireEvent.change(await form(), { target: { value: 'Rundskrivhjelpen' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Formål' }), {
    target: { value: 'Svarer ansatte om rundskrivene' },
  });
  checkOnce(/^Veiledere og rundskriv/);
  fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
};

const createdDraft = async () => {
  const run = await start(true);
  await fillAndCreate();
  await waitFor(() => expect(run.saved.length).toBeGreaterThan(0), { timeout: 4000 });
  return { ...run, draft: JSON.parse(run.saved[0] ?? '{}') as SavedDraft };
};

beforeEach(() => {
  window.location.hash = '';
  builderHandoff.clear();
  newServiceStart.clear();
});
afterEach(cleanup);

const setupHeading = (name: string) =>
  screen.findByRole('heading', { level: 2, name }, { timeout: 8000 });

const todaysCard = async () => {
  await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/), {
    timeout: 6000,
  });
  window.location.hash = `${window.location.hash}?oppsett=a`;
};

describe('Ny tjeneste in v3', { timeout: 20_000 }, () => {
  it('create asks only for name, purpose and documents', async () => {
    await start(true);
    await form();
    const main = document.querySelector('.v3-new') as HTMLElement;
    expect(within(main).getAllByRole('textbox')).toHaveLength(2);
    expect(within(main).getByRole('textbox', { name: 'Formål' })).toBeTruthy();
    expect(within(main).getByRole('group', { name: /^Slår opp i/ })).toBeTruthy();
    expect(within(main).queryAllByRole('combobox')).toHaveLength(0);
    expect(within(main).queryAllByRole('spinbutton')).toHaveLength(0);
    expect(within(main).queryAllByRole('radio')).toHaveLength(0);
    expect(within(main).queryAllByRole('switch')).toHaveLength(0);
  });

  it('offers the recipes on the page with the recommended one picked, and saves nothing before Opprett', async () => {
    const { saved } = await start(true);
    await form();
    expect(screen.getByRole('heading', { name: 'Start fra en oppskrift' })).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Valgt: Svar kort med kilder' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.getByRole('button', { name: 'Velg Sammenlign dokumenter' })).toBeTruthy();
    expect(screen.getByText('Anbefalt')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Eller start tomt' })).toBeNull();
    expect(saved).toEqual([]);
  });

  it('saves nothing when the flags arrive after Ny tjeneste opens', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { saved } = await start(true, fillSelf, undefined, held);
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await form();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(saved).toEqual([]);
  });

  it('refuses to create without a name, a purpose and a document collection', async () => {
    const { saved } = await start(true);
    await form();
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    expect(await screen.findByText('Skriv et navn.')).toBeTruthy();
    expect(screen.getByText('Skriv formålet.')).toBeTruthy();
    expect(screen.getByText('Velg minst én dokumentsamling.')).toBeTruthy();
    expect(saved).toEqual([]);
  });

  it('a new service is complete and valid with the recommended values', async () => {
    const { draft, fetch } = await createdDraft();
    const template = (await (
      await fetch('/api/tenants/999888777/definitions/template?kind=Service')
    ).json()) as { definition: { spec: { model: { primary: string } } } };
    const { spec, metadata } = draft.definition;
    expect(metadata.name).toBe('Rundskrivhjelpen');
    expect(spec.purpose).toBe('Svarer ansatte om rundskrivene');
    expect(spec.model.primary).toBe(template.definition.spec.model.primary);
    expect(spec.strategy).toMatchObject({
      id: 'step-flow',
      config: {
        flow: 'answer-briefly-with-sources@1',
        settings: { answerLength: 'short', maxSources: 6 },
      },
    });
    expect(spec.guardrails?.['require-sources']).toBe(true);
    expect(spec.guardrails?.['pii-before-model']).toBeDefined();
    expect(spec.knowledge?.datasets).toEqual([{ dataset: '999888777/veiledere' }]);
    expect(spec.settings).toBeUndefined();
    const validated = await fetch('/api/definitions/validate', {
      method: 'POST',
      body: JSON.stringify({ definition: draft.definition }),
    });
    expect(validated.status).toBe(200);
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/));
  });

  it('a recipe picked instead of the recommended one becomes the way of working', async () => {
    const { saved } = await start(true);
    await form();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Velg Søk i bestemte dokumenttyper i rekkefølge, så svar',
      }),
    );
    await fillAndCreate();
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    const draft = JSON.parse(saved[0] ?? '{}') as SavedDraft;
    expect(draft.definition.spec.strategy.config.flow).toBe('ordered-sources-answer@1');
  });

  it('marks the chosen recipe card «Valgt» as a pressed state, not a primary action, and counts no steps', async () => {
    await start(true);
    await form();
    const chosen = screen.getByRole('button', { name: 'Valgt: Svar kort med kilder' });
    expect(chosen.textContent).toBe('Valgt');
    expect(chosen.className).not.toMatch(/primary/);
    const other = screen.getByRole('button', { name: 'Velg Sammenlign dokumenter' });
    expect(other.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText(/faste steg/)).toBeNull();
  });

  it('says «Som oppskriften», not «Anbefalt oppsett», for a recipe that is not the recommended one', async () => {
    const { saved } = await start(true);
    await form();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Velg Søk i bestemte dokumenttyper i rekkefølge, så svar',
      }),
    );
    await fillAndCreate();
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    await todaysCard();
    expect(
      await setupHeading('Som oppskriften Søk i bestemte dokumenttyper i rekkefølge, så svar'),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Anbefalt oppsett' })).toBeNull();
  });

  it('shows the model on the setup card, and «Bytt modell» opens the picker without all settings', async () => {
    await createdDraft();
    await todaysCard();
    await setupHeading('Anbefalt oppsett');
    expect(screen.getByText(/^Modell: /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bytt modell' }));
    expect(await screen.findByRole('table')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Kildekrav' })).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Vis alle innstillinger' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(
      screen.getByRole('button', { name: 'Skjul innstillinger' }).getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('offers no Katalog link, since Katalog lists no recipes', async () => {
    await start(true);
    await form();
    expect(screen.queryByRole('link', { name: 'Se alle i Katalog' })).toBeNull();
  });

  it('Oppsett shows the instructions drafted from Formål and counts no changes on a fresh start', async () => {
    await createdDraft();
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/));
    const drafted = /Du hjelper ansatte med spørsmål om rundskrivene\./;
    await waitFor(
      () =>
        expect(
          screen.queryAllByText(drafted).length + screen.queryAllByDisplayValue(drafted).length,
        ).toBeGreaterThan(0),
      { timeout: 6000 },
    );
    expect(screen.queryByText(/endret fra oppskriften/)).toBeNull();
    expect(screen.queryByText('Fast arbeidsflyt')).toBeNull();
  });

  it('saves a blank testutgave at once from the ?start=blank address', async () => {
    const { saved } = await start(true, '#/services/new?start=blank');
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
  });

  it('saves a blank testutgave at once without the flag', async () => {
    const { saved } = await start(false);
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(screen.queryByRole('heading', { name: 'Start fra en oppskrift' })).toBeNull();
  });

  const turnOffSourceRequirement = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Vis alle innstillinger' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Krav om kilde' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Krav om kilde' }));
  };

  it('Oppsett shows «Anbefalt oppsett» until something changes', async () => {
    await createdDraft();
    await todaysCard();
    expect(await setupHeading('Anbefalt oppsett')).toBeTruthy();
    expect(screen.getByText('Svar kort med kilder')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Modell' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'Kildekrav' })).toBeNull();
    await turnOffSourceRequirement();
    expect(await setupHeading('Endret fra anbefalt oppsett')).toBeTruthy();
    expect(screen.getByText('Kildekrav: av (anbefalt: på)')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Anbefalt oppsett' })).toBeNull();
  });

  it('Tilbakestill til anbefalt restores the recommended values', async () => {
    await createdDraft();
    await todaysCard();
    await setupHeading('Anbefalt oppsett');
    await turnOffSourceRequirement();
    fireEvent.click(await screen.findByRole('button', { name: 'Tilbakestill til anbefalt' }));
    expect(await setupHeading('Anbefalt oppsett')).toBeTruthy();
    expect(
      (screen.getByRole('switch', { name: 'Krav om kilde' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByRole('button', { name: 'Tilbakestill til anbefalt' })).toBeNull();
  });

  it('a service Katalog started from a recipe gets the recommended values it lacks, keeps what Katalog set and loses the from-recipe query', async () => {
    const id = 'utkast-fra-katalog';
    const { saved } = await start(
      true,
      `#/services/${id}/setup?from-recipe=answer-briefly-with-sources`,
      async (base) => {
        const template = (
          (await (
            await base('/api/tenants/999888777/definitions/template?kind=Service')
          ).json()) as { definition: { spec: Record<string, unknown> } }
        ).definition;
        const definition = {
          ...template,
          metadata: { tenant: '999888777', id: 'ny-tjeneste', name: 'Fra Katalog' },
          spec: {
            ...template.spec,
            purpose: '',
            strategy: {
              id: 'step-flow',
              version: 1,
              config: { flow: 'answer-briefly-with-sources@1', settings: { answerLength: 'long' } },
            },
          },
        };
        await base(`/api/tenants/999888777/services/${id}/draft`, {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            'change-reason': encodeURIComponent('Ny tjeneste fra Katalog'),
          },
          body: JSON.stringify({ definition, files: {}, revision: 0 }),
        });
      },
    );
    await waitFor(() => expect(window.location.hash).toBe(`#/services/${id}/setup`), {
      timeout: 8000,
    });
    await waitFor(() => expect(saved.length).toBeGreaterThan(0), { timeout: 8000 });
    const draft = JSON.parse(saved.at(-1) ?? '{}') as SavedDraft;
    expect(draft.definition.spec.guardrails?.['require-sources']).toBe(true);
    expect(draft.definition.spec.purpose).not.toBe('');
    expect(draft.definition.spec.strategy.config).toMatchObject({
      flow: 'answer-briefly-with-sources@1',
      settings: { answerLength: 'long', maxSources: 6 },
    });
    expect(draft.definition.metadata.name).toBe('Fra Katalog');
  });

  it('leaves a published service as it is when the address carries from-recipe, and drops the query', async () => {
    const { saved } = await start(
      true,
      '#/services/rapportassistenten/setup?from-recipe=answer-briefly-with-sources',
    );
    await waitFor(() => expect(window.location.hash).toBe('#/services/rapportassistenten/setup'), {
      timeout: 8000,
    });
    await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' }, { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(saved).toHaveLength(0);
  });
});

const describeIt = async (text: string) => {
  const field = await screen.findByRole('textbox', { name: 'Formål' }, { timeout: 10_000 });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Få forslag fra assistenten' }));
  return screen.findByText('Forslag fra assistenten', undefined, { timeout: 4000 });
};

const serviceId = () => window.location.hash.split('/')[2] ?? '';

const card = () => document.querySelector('.v3-new-proposal') as HTMLElement;

const specOf = (raw: string | undefined) => (JSON.parse(raw ?? '{}') as SavedDraft).definition;

describe('Ny tjeneste with the builder assistant', { timeout: 30_000 }, () => {
  it('«Få forslag fra assistenten» saves nothing until «Opprett testutgaven»', async () => {
    const run = await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(within(card()).getByText('Spørsmål om evalueringsrapporter')).toBeTruthy();
    expect(await screen.findByText('svar på spørsmål om evalueringsrapporter')).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(run.writes).toEqual([]);
    expect(window.location.hash).toBe('#/services/new');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(run.saved).toHaveLength(1), { timeout: 4000 });
    expect(run.writes).toHaveLength(1);
  });

  it('the same description gives the same proposal', async () => {
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    const first = card().textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Start på nytt' }));
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(card().textContent).toBe(first);
    expect(first).toContain('Svar kort med kilder');
    expect(first).toContain('Kudos-rapporter');
  });

  it('each line of the proposal can be changed before creating', async () => {
    const run = await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    fireEvent.click(screen.getByRole('button', { name: 'Endre Navn' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Navn' }), {
      target: { value: 'Evalueringshjelpen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Endre Formål' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Formål' }), {
      target: { value: 'Svarer om evalueringer' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Endre Arbeidsmåte' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Arbeidsmåte' }), {
      target: { value: 'ordered-sources-answer@1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Endre Slår opp i' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Veiledere og rundskriv' }));
    fireEvent.click(screen.getByRole('button', { name: 'Endre Instruksjoner' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Instruksjoner' }), {
      target: { value: 'Svar kort.' },
    });
    fireEvent.click(within(card()).getByRole('switch', { name: 'Krav om kilde' }));
    expect(within(card()).getByText('Ikke påkrevd')).toBeTruthy();
    expect(run.writes).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(run.saved).toHaveLength(1), { timeout: 4000 });
    const definition = specOf(run.saved[0]);
    expect(definition.metadata.name).toBe('Evalueringshjelpen');
    expect(definition.spec.purpose).toBe('Svarer om evalueringer');
    expect(definition.spec.strategy.config.flow).toBe('ordered-sources-answer@1');
    expect(definition.spec.knowledge?.datasets).toEqual([
      { dataset: 'digdir/kudos' },
      { dataset: '999888777/veiledere' },
    ]);
    expect(definition.spec.strategy.config).toMatchObject({
      languageInstructions: { nb: 'Svar kort.' },
    });
    expect(definition.spec.guardrails?.['require-sources']).toBeUndefined();
    const validated = await run.fetch('/api/definitions/validate', {
      method: 'POST',
      body: JSON.stringify({ definition }),
    });
    expect(validated.status).toBe(200);
  });

  it('after creating, Oppsett opens with Prøv showing three suggested test questions and Spør keeping the conversation', async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    onTestFinished(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    });
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/), {
      timeout: 6000,
    });
    const chips = await screen.findAllByRole(
      'button',
      { name: /^Prøv forslag: / },
      { timeout: 8000 },
    );
    const rail = screen.getByRole('complementary', { name: 'Prøv og Spør' });
    expect(chips.every((chip) => rail.contains(chip))).toBe(true);
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'Gi en kort oppsummering av evalueringsrapportene.',
      'Hva er hovedfunnene i evalueringsrapportene?',
      'Hvilke anbefalinger gis i evalueringsrapportene?',
    ]);
    fireEvent.click(within(rail).getByRole('tab', { name: 'Byggeassistent' }));
    expect(await within(rail).findByText('svar på spørsmål om evalueringsrapporter')).toBeTruthy();
    expect(within(rail).getByText(/^Testutgaven er opprettet\./)).toBeTruthy();
  });

  it('both paths start equal: «Fyll ut selv» drafts the same instructions and suggested questions from Formål', async () => {
    const assisted = await start(true, '#/services/new');
    await describeIt('svar ansatte på spørsmål om rundskrivene');
    const name = within(card()).getByText('Spørsmål om rundskrivene').textContent ?? '';
    const purpose = 'Svar ansatte på spørsmål om rundskrivene.';
    expect(within(card()).getByText(purpose)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(assisted.saved).toHaveLength(1), { timeout: 4000 });
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/));
    const assistedQuestions = builderHandoff.read(handoffScope('999888777', serviceId())).questions;
    cleanup();
    window.location.hash = '';
    const filled = await start(true, fillSelf);
    fireEvent.change(await form(), { target: { value: name } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Formål' }), {
      target: { value: purpose },
    });
    checkOnce(/^Veiledere og rundskriv/);
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(filled.saved).toHaveLength(1), { timeout: 4000 });
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/));
    const filledQuestions = builderHandoff.read(handoffScope('999888777', serviceId())).questions;
    const fromAssistant = specOf(assisted.saved[0]);
    const fromForm = specOf(filled.saved[0]);
    expect(fromAssistant.spec.strategy.config).toMatchObject({
      languageInstructions: { nb: expect.stringContaining('rundskrivene') },
    });
    expect(fromForm.spec).toEqual(fromAssistant.spec);
    expect(fromForm.metadata.name).toBe(fromAssistant.metadata.name);
    expect(assistedQuestions).toHaveLength(3);
    expect(filledQuestions).toEqual(assistedQuestions);
  });

  it('the proposal gets a service name, a formål saying who it helps, and natural questions, the same every time', async () => {
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    const text = card().textContent ?? '';
    expect(text).toContain('Spørsmål om evalueringsrapporter');
    expect(text).toContain('Svar på spørsmål om evalueringsrapporter.');
    expect(text).not.toContain('raske');
    expect(text).toContain('Du hjelper brukerne med spørsmål om evalueringsrapporter.');
    fireEvent.click(screen.getByRole('button', { name: 'Start på nytt' }));
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(card().textContent).toBe(text);
  });

  it('the proposal names the way of working as the recipe with one why line, «Krav om kilde» once, and the model with its cost per answer', async () => {
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(within(card()).getByText('Anbefalt for svar fra dokumentsamlinger.')).toBeTruthy();
    expect(within(card()).queryByText(/Velg denne/)).toBeNull();
    expect(within(card()).getAllByText(/Krav om kilde|påstand/)).toHaveLength(1);
    expect(within(card()).getByText('Oppskriften «Svar kort med kilder»')).toBeTruthy();
    expect(within(card()).getByText('Arbeidsmåte')).toBeTruthy();
    expect(within(card()).getByText(/^Borealis.* · ca\. \d+,\d{2} kr per svar$/)).toBeTruthy();
  });

  it('both paths label the collections «Slår opp i», say what each holds, and create with «Opprett testutgaven»', async () => {
    await start(true, '#/services/new');
    const group = await screen.findByRole('group', { name: /^Slår opp i/ }, { timeout: 10_000 });
    expect(within(group).getByText(/^Rapporter fra statlige virksomheter/)).toBeTruthy();
    expect(screen.queryByText('Dokumentsamlinger (valgfritt)')).toBeNull();
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(screen.getByRole('button', { name: 'Opprett testutgaven' })).toBeTruthy();
    cleanup();
    window.location.hash = '';
    await start(true, fillSelf);
    await form();
    const own = screen.getByRole('group', { name: /^Slår opp i/ });
    expect(within(own).getByText(/^Veiledere og rundskriv lastet opp.*6 dokumenter$/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Opprett testutgaven' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Opprett tjeneste' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Formål' }).getAttribute('placeholder')).toBe(
      'For eksempel: svare på spørsmål om evalueringsrapporter',
    );
  });

  it('suggested questions sit under «Forslag», apart from the saved test questions, with the full text on hover', async () => {
    const width = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    onTestFinished(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    });
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/), {
      timeout: 6000,
    });
    const chips = await screen.findAllByRole(
      'button',
      { name: /^Prøv forslag: / },
      { timeout: 8000 },
    );
    const rail = screen.getByRole('complementary', { name: 'Prøv og Spør' });
    expect(chips.every((chip) => rail.contains(chip))).toBe(true);
    const block = chips[0]?.closest('.v3-new-suggestions') as HTMLElement;
    expect(within(block).getByText('Forslag')).toBeTruthy();
    expect(chips[0]?.closest('.v3-try-chips')?.parentElement).toBe(block);
    for (const chip of chips) expect(chip.getAttribute('title')).toBe(chip.textContent);
  });
  it('the purpose field is «Formål» asking «Hva skal tjenesten gjøre?» on both paths', async () => {
    await start(true, '#/services/new');
    const first = await screen.findByRole('textbox', { name: 'Formål' }, { timeout: 10_000 });
    expect(first.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Hva skal tjenesten gjøre?')).toBeTruthy();
    cleanup();
    window.location.hash = '';
    await start(true, fillSelf);
    await form();
    expect(screen.getByRole('textbox', { name: 'Formål' })).toBeTruthy();
    expect(screen.getByText('Hva skal tjenesten gjøre?')).toBeTruthy();
  });

  it('a model changed in the proposal becomes the model of the testutgave', async () => {
    const run = await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    fireEvent.click(screen.getByRole('button', { name: 'Endre Modell' }));
    const picker = screen.getByRole('combobox', { name: 'Modell' }) as HTMLSelectElement;
    const other = [...picker.options].find((o) => !o.selected);
    expect(other).toBeDefined();
    fireEvent.change(picker, { target: { value: other?.value } });
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(run.saved).toHaveLength(1), { timeout: 4000 });
    expect(specOf(run.saved[0]).spec.model.primary).toBe(other?.value);
  });

  it('Prøv is not offered before the service exists', async () => {
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    const rail = screen.getByRole('complementary', { name: 'Prøv og Spør' });
    expect(within(rail).queryByRole('tab', { name: 'Prøv tjenesten' })).toBeNull();
    expect(within(rail).getByRole('tab', { name: 'Byggeassistent' })).toBeTruthy();
  });
  it('suggested questions take only the topic and drop trailing qualifiers like «med kilder»', async () => {
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter, med kilder');
    const text = card().textContent ?? '';
    expect(text).toContain('Spørsmål om evalueringsrapporter');
    expect(text).not.toContain('kilder?');
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/]+\/setup$/), {
      timeout: 6000,
    });
    expect(builderHandoff.read(handoffScope('999888777', serviceId())).questions).toContain(
      'Hva er hovedfunnene i evalueringsrapportene?',
    );
  });

  it('every step of Ny tjeneste offers «Avbryt» back to the services list', async () => {
    await start(true, '#/services/new');
    await screen.findByRole('textbox', { name: 'Formål' }, { timeout: 10_000 });
    expect(screen.getByRole('link', { name: 'Avbryt' }).getAttribute('href')).toBe('#/services');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(screen.getByRole('link', { name: 'Avbryt' }).getAttribute('href')).toBe('#/services');
    cleanup();
    window.location.hash = '';
    await start(true, fillSelf);
    await form();
    expect(screen.getByRole('link', { name: 'Avbryt' }).getAttribute('href')).toBe('#/services');
  });

  it('recipe cards say what each recipe is for in one line, without a «Velg denne når» opener', async () => {
    await start(true, fillSelf);
    await form();
    expect(screen.queryByText(/^Velg denne når/)).toBeNull();
    expect(
      screen.getByText('Svaret skal være kort og hver påstand skal ha en kilde.'),
    ).toBeTruthy();
    expect(screen.getByText('Noen dokumenter skal veie tyngst.')).toBeTruthy();
  });

  it('«Start på nytt» and «Avbryt» look the same, and so do «Fyll ut selv» and «Avbryt»', async () => {
    await start(true, '#/services/new');
    await screen.findByRole('textbox', { name: 'Formål' }, { timeout: 10_000 });
    expect(screen.getByRole('link', { name: 'Fyll ut selv' }).className).toBe(
      screen.getByRole('link', { name: 'Avbryt' }).className,
    );
    await describeIt('svar på spørsmål om evalueringsrapporter');
    const again = screen.getByRole('button', { name: 'Start på nytt' });
    const cancel = screen.getByRole('link', { name: 'Avbryt' });
    expect(cancel.className).toBe(again.className);
    expect(cancel.getAttribute('data-variant')).toBe(again.getAttribute('data-variant'));
  });

  it('the assistant reply quotes the proposed name', async () => {
    await start(true, '#/services/new');
    await describeIt('svar på spørsmål om evalueringsrapporter');
    expect(
      screen.getByText(/^Her er et forslag til «Spørsmål om evalueringsrapporter»\. /),
    ).toBeTruthy();
  });

  it('«Fyll ut selv» keeps the Formål and collections from the assistant screen, and back', async () => {
    await start(true, '#/services/new');
    const field = await screen.findByRole('textbox', { name: 'Formål' }, { timeout: 10_000 });
    fireEvent.change(field, { target: { value: 'svar på spørsmål om nettsidene' } });
    checkOnce(/^Veiledere og rundskriv/);
    cleanup();
    window.location.hash = '';
    await start(true, fillSelf);
    await form();
    const purpose = screen.getByRole('textbox', { name: 'Formål' }) as HTMLTextAreaElement;
    expect(purpose.value).toBe('svar på spørsmål om nettsidene');
    const box = (name: RegExp) =>
      (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked;
    expect(box(/^Veiledere og rundskriv/)).toBe(true);
    fireEvent.change(purpose, { target: { value: 'svar på spørsmål om rundskrivene' } });
    cleanup();
    window.location.hash = '';
    await start(true, '#/services/new');
    expect(
      (
        (await screen.findByRole(
          'textbox',
          { name: 'Formål' },
          { timeout: 10_000 },
        )) as HTMLTextAreaElement
      ).value,
    ).toBe('svar på spørsmål om rundskrivene');
  });

  it('«Slår opp i» says one is needed and preselects only a single collection matching the purpose', async () => {
    await start(true, fillSelf);
    await form();
    const group = screen.getByRole('group', { name: /^Slår opp i/ });
    expect(within(group).getByText('Velg minst én.')).toBeTruthy();
    const checked = () =>
      within(group)
        .getAllByRole('checkbox')
        .filter((box) => (box as HTMLInputElement).checked).length;
    expect(checked()).toBe(0);
    fireEvent.change(screen.getByRole('textbox', { name: 'Formål' }), {
      target: { value: 'svar på spørsmål om rundskrivene' },
    });
    expect(
      (within(group).getByRole('checkbox', { name: /^Veiledere og rundskriv/ }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(checked()).toBe(1);
    fireEvent.change(screen.getByRole('textbox', { name: 'Formål' }), {
      target: { value: 'svar på spørsmål om rundskriv og nettsidene' },
    });
    expect(checked()).toBe(0);
  });

  it('«Fyll ut selv» shows the model and the drafted instructions with «Endre», and saves the changes', async () => {
    const run = await start(true, fillSelf);
    fireEvent.change(await form(), { target: { value: 'Rundskrivhjelpen' } });
    expect(screen.getByText('Skrives ut fra formålet.')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Formål' }), {
      target: { value: 'Svarer ansatte om rundskrivene' },
    });
    expect(screen.getByText(/^Du hjelper ansatte med spørsmål om rundskrivene\./)).toBeTruthy();
    expect(screen.getByText(/^Borealis 27B · /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Endre Modell' }));
    const picker = screen.getByRole('combobox', { name: 'Modell' }) as HTMLSelectElement;
    const other = [...picker.options].find((o) => !o.selected);
    fireEvent.change(picker, { target: { value: other?.value } });
    fireEvent.click(screen.getByRole('button', { name: 'Endre Instruksjoner' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Instruksjoner' }), {
      target: { value: 'Svar kort.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Opprett testutgaven' }));
    await waitFor(() => expect(run.saved).toHaveLength(1), { timeout: 4000 });
    const definition = specOf(run.saved[0]);
    expect(definition.spec.model.primary).toBe(other?.value);
    expect(definition.spec.strategy.config).toMatchObject({
      languageInstructions: { nb: 'Svar kort.' },
    });
  });
});
