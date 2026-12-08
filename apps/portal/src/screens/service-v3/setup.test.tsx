// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CatalogModel } from '../../api/models';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari, renderLive } from '../../test-utils';
import { changedLines, headingsOf } from './setup-instructions';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';
import { withMainLanguage } from './setup-language';
import { exampleModels } from '../../mock';
import { formatKr } from '../../data/playground';
import { agentAnswerTokens, judgeTokensFor, listCostPerAnswer } from '../../model-cost';
import { catalogModelName, measuredByModel, modelRows, visibleRows } from './setup-models';

const v3On = { features: { flags: { tenant: { serviceV3: true as const } } } };

const model = (id: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
  id,
  residency: 'norway',
  capabilities: ['stream', 'tools'],
  available: true,
  ...extra,
});

const catalog: CatalogModel[] = [
  model('aivar/borealis-27b'),
  model('ai-gateway/borealis-27b', { name: 'Borealis 27B' }),
  model('foundry-openai/gpt-4.1', { name: 'GPT-4.1', residency: 'eu' }),
  model('foundry-openai/gpt-5', {
    name: 'GPT-5 (OpenAI)',
    residency: 'global',
    available: false,
    reason: 'not_allowed',
  }),
  model('foundry-openai/gpt-4.1-mini', {
    name: 'GPT-4.1 mini',
    residency: 'eu',
    available: false,
    reason: 'requires_approval',
  }),
];

const json = (body: unknown) => Response.json(body);

const withCatalog =
  (extra?: (url: string) => Response | undefined) => (url: string, method: string) =>
    method === 'GET' && /\/models\?all=true$/.test(url)
      ? json({ data: catalog })
      : method === 'GET' && /\/playground\/options$/.test(url)
        ? json({ models: [] })
        : extra?.(url);

const openSetup = async (
  hash = '#/services/rapportassistenten/setup',
  extra?: (url: string) => Response | undefined,
) => {
  await renderLive(hash, v3On, withCatalog(extra));
  return screen.findByRole('heading', { level: 2, name: 'Modell' }, { timeout: 15_000 });
};

const openPicker = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Bytt modell' }));
  return screen.findByRole('table');
};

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

describe('Oppsett in the v3 service page', { timeout: 20_000 }, () => {
  it("resetting the settings keeps the agent's way of working and instructions, and never calls it «Anbefalt oppsett»", async () => {
    await renderLive('#/services/rapportassistenten/setup?oppsett=a', v3On, withCatalog());
    await screen.findByRole(
      'heading',
      { level: 2, name: 'Endret fra teknikken Agenten søker selv i flere runder' },
      { timeout: 15_000 },
    );
    const instructions = () =>
      (
        document.querySelector(
          '#omrade-instructions textarea, .v3-setup textarea',
        ) as HTMLTextAreaElement
      ).value;
    const before = instructions();
    expect(before).not.toBe('');
    expect(screen.queryByText(/^Teknikk:/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tilbakestill innstillingene' }));
    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Som teknikken Agenten søker selv i flere runder',
      }),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Anbefalt oppsett' })).toBeNull();
    expect(instructions()).toBe(before);
    fireEvent.click(screen.getByRole('button', { name: 'Vis alle innstillinger' }));
    const how = (await screen.findByRole('heading', { level: 2, name: 'Teknikk' })).closest(
      'section',
    ) as HTMLElement;
    expect(within(how).getByText('Agent (søker selv)')).toBeTruthy();
  });

  it('orders the landing view as what the service does, its sources, how it works and its model', async () => {
    await openSetup();
    const order = ['Om tjenesten', 'Instruksjoner', 'Kunnskap og verktøy', 'Teknikk', 'Modell'];
    const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent ?? '');
    expect(titles.filter((title) => order.includes(title))).toEqual(order);
  });

  it('lists only models that can be used now under «Kan brukes nå» and a model that needs approval only under «Alle»', async () => {
    await openSetup();
    const table = await openPicker();
    await within(table).findByText('GPT-4.1');
    expect(within(table).queryByText('GPT-5 (OpenAI)')).toBeNull();
    expect(within(table).queryByText('GPT-4.1 mini')).toBeNull();
    expect(within(table).queryByText(/Krever godkjenning/)).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Alle' }));
    const approval = (await within(table).findByText('GPT-4.1 mini')).closest('tr') as HTMLElement;
    expect(within(approval).getByText(/Krever godkjenning/)).toBeTruthy();
    const row = (await within(table).findByText('GPT-5 (OpenAI)')).closest('tr') as HTMLElement;
    expect(within(row).getByText(/Ikke tillatt for dere/)).toBeTruthy();
    expect(
      within(row).getByRole('link', { name: 'Be om tilgang til GPT-5 (OpenAI)' }),
    ).toBeTruthy();
  });

  it('shows a model id and its gateway twin as one model', async () => {
    await openSetup();
    const table = await openPicker();
    await within(table).findByText('GPT-4.1');
    expect(within(table).getAllByText('Borealis 27B')).toHaveLength(1);
    expect(within(table).queryByText(/borealis-27b/)).toBeNull();
  });

  it('saves a picked model to the testutgave, so the header counts a change', async () => {
    await openSetup();
    const status = () => document.querySelector('.v3-status-text')?.textContent ?? '';
    await waitFor(() => expect(status()).not.toBe(''));
    const before = status();
    const table = await openPicker();
    fireEvent.click(await within(table).findByRole('radio', { name: 'Velg GPT-4.1' }));
    await waitFor(() => expect(status()).not.toBe(before));
    expect(status()).toMatch(/endring(er)? ikke publisert/);
    expect(
      (within(table).getByRole('radio', { name: 'Velg GPT-4.1' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('shows no editable controls in the I bruk view', async () => {
    await openSetup('#/services/rapportassistenten/setup?edition=in-use');
    await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' });
    const main = document.querySelector('.v3-setup') as HTMLElement;
    expect(within(main).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(main).queryAllByRole('radio')).toHaveLength(0);
    expect(within(main).queryAllByRole('checkbox')).toHaveLength(0);
    expect(within(main).queryByRole('button', { name: 'Bytt modell' })).toBeNull();
    expect(within(main).queryByRole('button', { name: /^Endre|^Fjern|Legg til/ })).toBeNull();
  });

  it('offers no paid «Forbedre» or «Spør» on the sections in the I bruk view', async () => {
    await openSetup('#/services/rapportassistenten/setup?edition=in-use');
    await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' });
    const main = document.querySelector('.v3-setup') as HTMLElement;
    expect(within(main).queryByRole('button', { name: /^Forbedre|^Spør om/ })).toBeNull();
  });

  it('does not turn on «Sammenlign med I bruk» when a model is picked', async () => {
    await openSetup();
    const table = await openPicker();
    fireEvent.click(await within(table).findByRole('radio', { name: 'Velg GPT-4.1' }));
    const compare = await screen.findByRole('switch', { name: 'Sammenlign med I bruk' });
    expect((compare as HTMLInputElement).checked).toBe(false);
  });

  it('says «Ikke målt» in the price cell of a model without its own measurement', async () => {
    await openSetup();
    const table = await openPicker();
    const row = (await within(table).findByText('GPT-4.1')).closest('tr') as HTMLElement;
    expect(within(row).getAllByText('Ikke målt')).toHaveLength(2);
  });

  it('keeps the knowledge sources out of the model card', async () => {
    await openSetup();
    const model = screen
      .getByRole('heading', { level: 2, name: 'Modell' })
      .closest('section') as HTMLElement;
    expect(within(model).queryByText(/^Kunnskap:/)).toBeNull();
  });

  it('every section offers the assistant with the same verb, «Spør»', async () => {
    await openSetup();
    await section('Teknikk');
    const button = screen.getByRole('button', { name: 'Spør om Instruksjoner' });
    expect(button.textContent).toBe('Spør');
    expect(screen.queryByRole('button', { name: /^Forbedre/ })).toBeNull();
  });

  it('with serviceV4 on, the model card puts «Bytt modell» below its text, like the other cards', async () => {
    await renderLive(
      '#/services/rapportassistenten/setup',
      { features: { flags: { tenant: { serviceV4: true as const } } } },
      withCatalog(),
    );
    const button = await screen.findByRole('button', { name: 'Bytt modell' }, { timeout: 15_000 });
    expect(button.closest('.v3-setting-foot')).not.toBeNull();
    expect(button.closest('.v3-setting-head')).toBeNull();
  });

  it('Oppsett shows Katalog open from the start, with what each collection holds', async () => {
    await openSetup();
    const box = (await screen.findByPlaceholderText('Søk i Katalog')).closest(
      '.v3-setup-catalog',
    ) as HTMLElement;
    const sets = await within(box).findByRole('list', { name: 'Dokumentsamlinger' });
    expect(
      within(sets).getAllByText(
        /Veiledere og rundskriv lastet opp|Alle offentlige sider|Rapporter fra statlige/,
      ),
    ).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Legg til fra Katalog' })).toBeNull();
    expect(screen.queryByText('Ingen kunnskap eller verktøy ennå.')).toBeNull();
  });

  it('names a Katalog tool by what it does, groups it apart and moves focus to the next item after «Legg til»', async () => {
    await openSetup();
    const search = await screen.findByPlaceholderText('Søk i Katalog');
    const box = search.closest('.v3-setup-catalog') as HTMLElement;
    const tools = await within(box).findByRole('list', { name: 'Verktøy' });
    expect(within(box).getByRole('list', { name: 'Dokumentsamlinger' })).toBeTruthy();
    const archive = within(tools).getByRole('button', { name: 'Legg til Søk i saksarkivet' });
    expect(within(tools).getByText('arkiv.sok')).toBeTruthy();
    fireEvent.click(archive);
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Legg til Hent ett dokument'),
    );
  });
});

describe('asking about a section of Oppsett', { timeout: 20_000 }, () => {
  it('sends nothing to the assistant and never puts the question into the instructions', async () => {
    const asked: string[] = [];
    await renderLive(
      '#/services/rapportassistenten/setup',
      v3On,
      withCatalog((url) => {
        if (url.includes('/assistant/turns')) asked.push(url);
        return undefined;
      }),
    );
    const instructions = await screen.findByRole(
      'textbox',
      { name: 'Instruksjoner' },
      { timeout: 15_000 },
    );
    const before = (instructions as HTMLTextAreaElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Spør om Kunnskap og verktøy' }));
    const composer = await screen.findByRole('textbox', { name: 'Spørsmål om tjenesten' });
    expect(composer.getAttribute('placeholder')).toBe(
      'Hvilken kunnskap eller hvilke verktøy mangler tjenesten?',
    );
    expect((composer as HTMLTextAreaElement).value).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked).toEqual([]);
    expect(
      (screen.getByRole('textbox', { name: 'Instruksjoner' }) as HTMLTextAreaElement).value,
    ).toBe(before);
    expect(before).not.toContain('mangler tjenesten');
  });

  it('describes the search tool by what it does, not by the collections it reaches', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    const row = (
      await screen.findByText('Søk i dokumentsamlingene', {}, { timeout: 15_000 })
    ).closest('.v3-setup-row') as HTMLElement;
    expect(row.textContent).toContain('Finner avsnitt i dokumentene og viser hvor de står.');
    expect(row.textContent).not.toContain('tilgang til');
  });

  it('gives rows without an icon no empty icon column', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    const about = (
      await screen.findByRole('heading', { level: 2, name: 'Om tjenesten' }, { timeout: 15_000 })
    ).closest('section') as HTMLElement;
    const rows = about.querySelectorAll('.v3-setup-row');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.querySelector('.v3-setup-row-icon')).toBeNull();
      expect(row.hasAttribute('data-plain')).toBe(true);
    }
  });
});

const fromRecommendedRecipe = async () => {
  const id = 'ny-fra-anbefalt';
  const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
  const template = (
    (await (await base('/api/tenants/999888777/definitions/template?kind=Service')).json()) as {
      definition: { spec: Record<string, unknown> };
    }
  ).definition;
  await base(`/api/tenants/999888777/services/${id}/draft`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'change-reason': encodeURIComponent('Ny tjeneste'),
    },
    body: JSON.stringify({
      definition: {
        ...template,
        metadata: { tenant: '999888777', id, name: 'Fra anbefalt' },
        spec: {
          ...template.spec,
          strategy: {
            id: 'step-flow',
            version: 1,
            config: { flow: 'answer-briefly-with-sources@1' },
          },
        },
      },
      files: {},
      revision: 0,
    }),
  });
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `#/services/${id}/setup?from-recipe=answer-briefly-with-sources`;
  render(<App auth={auth} fetch={base} live />);
  await waitFor(() => expect(window.location.hash).toBe(`#/services/${id}/setup`), {
    timeout: 10_000,
  });
};

const section = async (name: string) =>
  (await screen.findByRole('heading', { level: 2, name }, { timeout: 15_000 })).closest(
    'section',
  ) as HTMLElement;

const markerOf = (el: HTMLElement) => el.querySelector('.v3-setup-marker')?.textContent ?? '';
const wayCardTag = (el: HTMLElement) => el.querySelector('.v3-setup-way-tag')?.textContent ?? '';

describe('the section layout of Oppsett', { timeout: 30_000 }, () => {
  it("?oppsett=a keeps today's Oppsett and the default is the section layout", async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    await section('Teknikk');
    expect(screen.queryByRole('button', { name: 'Vis alle innstillinger' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: /^Endret fra teknikken/ })).toBeNull();
    cleanup();
    await renderLive('#/services/rapportassistenten/setup?oppsett=a', v3On, withCatalog());
    expect(
      await screen.findByRole(
        'heading',
        { level: 2, name: 'Endret fra teknikken Agenten søker selv i flere runder' },
        { timeout: 15_000 },
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Vis alle innstillinger' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 2, name: 'Kildekrav' })).toBeNull();
    expect(document.querySelector('.v3-setup-marker')).toBeNull();
  });

  it('every section of a new service from the recommended recipe says «Anbefalt», Teknikk on its card', async () => {
    await fromRecommendedRecipe();
    const model = await section('Modell');
    await waitFor(() => expect(markerOf(model)).toBe('Anbefalt'));
    const how = await section('Teknikk');
    await waitFor(() => expect(wayCardTag(how)).toBe('Anbefalt'));
    expect(markerOf(how)).toBe('');
    for (const name of ['Instruksjoner', 'Kunnskap og verktøy', 'Om tjenesten'])
      expect(markerOf(await section(name))).toBe('');
    expect(screen.queryByText('Endret fra anbefalt')).toBeNull();
  });

  it('a changed section says «Endret fra anbefalt» and Tilbakestill resets only that section', async () => {
    await openRecipeService('annen-modell', {}, 'foundry-openai/gpt-4.1');
    const model = await section('Modell');
    const how = await section('Teknikk');
    await waitFor(() => expect(markerOf(model)).toMatch(/^Endret fra anbefalt/));
    const instructions = (await section('Instruksjoner')).textContent;
    fireEvent.click(within(model).getByRole('button', { name: /^Tilbakestill Modell til / }));
    await waitFor(() => expect(markerOf(model)).toBe('Anbefalt'));
    expect(wayCardTag(how)).toBe('Anbefalt');
    expect((await section('Instruksjoner')).textContent).toBe(instructions);
  });
  it('Modell shows name, region and the price with what it rests on', async () => {
    await renderLive(
      '#/services/rapportassistenten/setup',
      v3On,
      withCatalog((url) =>
        /\/eval-runs$/.test(url)
          ? json({
              data: [
                {
                  id: 'r1',
                  status: 'completed',
                  testSet: 's',
                  version: 'draft',
                  startedAt: '2026-12-02T09:00:00Z',
                  endedAt: '2026-12-02T10:00:00Z',
                  model: 'aivar/borealis-27b',
                  score: 0.8,
                  total: 42,
                  cost: 4_200_000,
                },
              ],
            })
          : undefined,
      ),
    );
    const model = await section('Modell');
    const card = model.querySelector('.v3-setting') as HTMLElement;
    await within(card).findByText(
      /^ca\. 0,10\skr per svar, målt 2\. des\. 2026 på 42 testspørsmål$/,
    );
    expect(within(card).getByText('Borealis 27B')).toBeTruthy();
    expect(within(card).getByText('Behandles i Norge')).toBeTruthy();
  });

  it('says «Ikke målt» on the model card when the service has no measurement of its model', async () => {
    await renderLive(
      '#/services/rapportassistenten/setup',
      v3On,
      withCatalog((url) => (/\/eval-runs$/.test(url) ? json({ data: [] }) : undefined)),
    );
    const card = (await section('Modell')).querySelector('.v3-setting') as HTMLElement;
    expect(await within(card).findByText('Ikke målt')).toBeTruthy();
  });

  it('Endre opens one row at a time', async () => {
    await openSetup();
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Brukere' }));
    expect(screen.getByRole('button', { name: 'Skjul Brukere' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Endre Navn' }));
    expect(screen.getByRole('button', { name: 'Skjul Navn' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.queryByRole('button', { name: 'Skjul Brukere' })).toBeNull();
    const main = document.querySelector('.v3-setup') as HTMLElement;
    expect(main.querySelectorAll('[aria-expanded="true"]')).toHaveLength(1);
  });
  it('shows no expert settings on Oppsett', async () => {
    await openSetup();
    await section('Teknikk');
    const main = document.querySelector('.v3-setup') as HTMLElement;
    expect(within(main).queryByText(/tokens/i)).toBeNull();
    expect(within(main).queryByText('Lengde på svar')).toBeNull();
    expect(within(main).queryAllByRole('spinbutton')).toHaveLength(0);
    expect(within(main).queryAllByRole('combobox')).toHaveLength(0);
  });

  it('picking a model does not open the Prøv rail by itself', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    const rail = await screen.findByRole(
      'complementary',
      { name: 'Prøv og Spør' },
      { timeout: 15_000 },
    );
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    const model = await section('Modell');
    const table = await openPicker();
    fireEvent.click(await within(table).findByRole('radio', { name: /GPT-4\.1/ }));
    expect(await within(model).findByText('Lagret i testutgaven')).toBeTruthy();
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
  });

  it('the rail is docked open beside Oppsett from 1280 px, with Prøv tjenesten and Byggeassistent', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    const rail = await screen.findByRole(
      'complementary',
      { name: 'Prøv og Spør' },
      { timeout: 15_000 },
    );
    expect(rail.closest('.v3-sheet')).toBeNull();
    expect(within(rail).getByRole('tab', { name: 'Prøv tjenesten' })).toBeTruthy();
    expect(within(rail).getByRole('tab', { name: 'Byggeassistent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Prøv og spør' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    cleanup();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1279 });
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    await section('Modell');
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
  });

  it('a section’s «Spør» opens Byggeassistent with that section as a chip in the input', async () => {
    await openSetup();
    const rail = await screen.findByRole(
      'complementary',
      { name: 'Prøv og Spør' },
      { timeout: 15_000 },
    );
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Spør om Instruksjoner' }));
    const opened = await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    expect(
      within(opened).getByRole('tab', { name: 'Byggeassistent', selected: true }),
    ).toBeTruthy();
    const composer = await within(opened).findByRole('textbox', { name: 'Spørsmål om tjenesten' });
    const form = composer.closest('form') as HTMLElement;
    expect(within(form).getByText('Om: Instruksjoner')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(composer));
  });

  it('closing the docked rail is remembered on the next visit', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    const rail = await screen.findByRole(
      'complementary',
      { name: 'Prøv og Spør' },
      { timeout: 15_000 },
    );
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    cleanup();
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    await section('Modell');
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv og spør' }));
    expect(await screen.findByRole('complementary', { name: 'Prøv og Spør' })).toBeTruthy();
    cleanup();
    await renderLive('#/services/rapportassistenten/setup', v3On, withCatalog());
    expect(
      await screen.findByRole('complementary', { name: 'Prøv og Spør' }, { timeout: 15_000 }),
    ).toBeTruthy();
  });
});

describe('Oppsett helpers', () => {
  it('prefers the catalogue name and the chosen id when twins collapse', () => {
    const rows = modelRows(catalog, 'aivar/borealis-27b');
    const borealis = rows.filter((r) => r.key === 'borealis-27b');
    expect(borealis).toEqual([
      expect.objectContaining({ id: 'aivar/borealis-27b', name: 'Borealis 27B' }),
    ]);
  });

  it('counts a measurement only for runs that say which model they used', () => {
    const measured = measuredByModel([
      {
        id: 'a',
        status: 'completed',
        testSet: 's',
        version: 'draft',
        startedAt: '2026-11-28T10:00:00Z',
        model: 'ai-gateway/borealis-27b',
        score: 0.8,
        total: 4,
        cost: 400_000,
      },
      {
        id: 'b',
        status: 'completed',
        testSet: 's',
        version: 'draft',
        startedAt: '2026-11-29T10:00:00Z',
        score: 0.5,
        total: 4,
      },
    ]);
    expect([...measured.keys()]).toEqual(['borealis-27b']);
    expect(measured.get('borealis-27b')).toMatchObject({
      score: 0.8,
      costPerAnswer: 0.1,
      cases: 4,
    });
  });

  it("labels a model with the edition Kvalitet shows, testutgave before I bruk, on Kvalitet's test set", () => {
    const run = (id: string, version: 'draft' | number, score: number, testSet = 's') => ({
      id,
      status: 'completed',
      testSet,
      version,
      startedAt: '2026-11-28T10:00:00Z',
      model: 'aivar/borealis-27b',
      score,
      total: 42,
    });
    const measured = measuredByModel(
      [run('live', 7, 0.86), run('draft', 'draft', 0.9), run('other', 'draft', 0.5, 'x')],
      7,
    );
    expect(measured.get('borealis-27b')).toMatchObject({
      score: 0.9,
      edition: 'draft',
      inUseScore: 0.86,
    });
    const inUseOnly = measuredByModel([run('live', 7, 0.86), run('old', 5, 0.7)], 7);
    expect(inUseOnly.get('borealis-27b')).toMatchObject({ score: 0.86, edition: 'inUse' });
  });

  it('lists a model the playground gate refuses as not usable, even when the catalogue says available', () => {
    const rows = modelRows(
      catalog,
      'aivar/borealis-27b',
      new Map([['gpt-4.1', 'not_allowed' as const]]),
    );
    expect(rows.find((r) => r.key === 'gpt-4.1')).toMatchObject({
      available: false,
      reason: 'not_allowed',
    });
    expect(visibleRows(rows, false, 'aivar/borealis-27b').map((r) => r.key)).not.toContain(
      'gpt-4.1',
    );
  });

  it('counts only non-empty lines in the change against I bruk', () => {
    expect(changedLines('Kort.', 'Kort.\n\nLengre.\n')).toEqual({ added: 1, removed: 0 });
  });

  it('builds the editor outline from the instruction’s own headings', () => {
    expect(headingsOf('## Rolle\nDu er …\n\n## Tone\nKort.')).toEqual([
      { title: 'Rolle', line: 0 },
      { title: 'Tone', line: 3 },
    ]);
  });
});

const openRecipeService = async (id: string, config: Record<string, unknown>, model?: string) => {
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
  await base(`/api/tenants/999888777/services/${id}/draft`, {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'change-reason': encodeURIComponent('Ny tjeneste'),
    },
    body: JSON.stringify({
      definition: {
        ...template,
        metadata: { tenant: '999888777', id, name: 'Med teknikk' },
        spec: {
          ...template.spec,
          ...(model
            ? { model: { ...(template.spec.model as Record<string, unknown>), primary: model } }
            : {}),
          strategy: {
            id: 'step-flow',
            version: 1,
            config: { flow: 'answer-briefly-with-sources@1', ...config },
          },
        },
      },
      files: {},
      revision: 0,
    }),
  });
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `#/services/${id}/setup`;
  render(<App auth={auth} fetch={fetch} live />);
  return puts;
};

const savedInstruction = (puts: string[]) =>
  puts
    .map(
      (body) =>
        (
          JSON.parse(body) as {
            definition: { spec: { strategy: { config: Record<string, unknown> } } };
          }
        ).definition.spec.strategy.config.languageInstructions,
    )
    .at(-1);

describe('Instruksjoner for a recipe service', { timeout: 30_000 }, () => {
  it('a recipe service shows and edits its own instruction text on Oppsett', async () => {
    const puts = await openRecipeService('egen-tekst', {
      languageInstructions: { nb: 'Svar kort om avfall.' },
    });
    const found = await section('Instruksjoner');
    const box = (await within(found).findByRole('textbox', {
      name: /^Egne instruksjoner/,
    })) as HTMLTextAreaElement;
    expect(box.value).toBe('Svar kort om avfall.');
    fireEvent.change(box, { target: { value: 'Svar kort om avfall og gjenvinning.' } });
    await waitFor(
      () => expect(savedInstruction(puts)).toEqual({ nb: 'Svar kort om avfall og gjenvinning.' }),
      { timeout: 10_000 },
    );
  });
  it('a recipe service without own text offers an empty field for its own', async () => {
    const puts = await openRecipeService('uten-tekst', {});
    const found = await section('Instruksjoner');
    const box = (await within(found).findByRole('textbox', {
      name: /^Egne instruksjoner/,
    })) as HTMLTextAreaElement;
    expect(box.value).toBe('');
    fireEvent.change(box, { target: { value: 'Bruk enkelt språk.' } });
    await waitFor(() => expect(savedInstruction(puts)).toEqual({ nb: 'Bruk enkelt språk.' }), {
      timeout: 10_000,
    });
  });
  it('a recipe service on Oppsett points to Avansert › Instruksjoner when another language has a text of its own', async () => {
    await openRecipeService('flere-tekster', {
      languageInstructions: { nb: 'Svar kort.', en: 'Answer briefly.' },
    });
    const found = await section('Instruksjoner');
    expect(await within(found).findByText(/^Tjenesten har egne tekster per språk\./)).toBeTruthy();
    expect(
      within(found).getByRole('link', { name: 'Se Avansert, Instruksjoner' }).getAttribute('href'),
    ).toBe('#/services/flere-tekster/advanced/instructions');
  });
  it('a recipe service with text only in its main language has no pointer to Avansert on Oppsett', async () => {
    await openRecipeService('bare-hovedspraak', { languageInstructions: { nb: 'Svar kort.' } });
    const found = await section('Instruksjoner');
    await within(found).findByRole('textbox', { name: /^Egne instruksjoner/ });
    expect(within(found).queryByRole('link', { name: 'Se Avansert, Instruksjoner' })).toBeNull();
  });
  it('?oppsett=a keeps the steps line for a recipe service', async () => {
    await openRecipeService('kort-oppsett', { languageInstructions: { nb: 'Svar kort.' } });
    window.location.hash = '#/services/kort-oppsett/setup?oppsett=a';
    const found = await section('Instruksjoner');
    expect(
      await within(found).findByText('Følger instruksjonene i stegene i «Svar kort med kilder».'),
    ).toBeTruthy();
    expect(within(found).queryByRole('textbox')).toBeNull();
  });
});

const borealisRun = {
  id: 'r1',
  status: 'completed',
  testSet: 's',
  version: 'draft',
  startedAt: '2026-12-02T09:00:00Z',
  endedAt: '2026-12-02T10:00:00Z',
  model: 'aivar/borealis-27b',
  score: 0.8,
  total: 42,
  cost: 4_200_000,
};

describe('Oppsett after the blind walkthroughs', { timeout: 30_000 }, () => {
  it('says «målt på 42 av 46» on the model card when the run covered fewer than the test set', async () => {
    await renderLive(
      '#/services/rapportassistenten/setup',
      v3On,
      withCatalog((url) =>
        /\/eval-runs$/.test(url)
          ? json({ data: [borealisRun] })
          : /\/test-sets$/.test(url)
            ? json({ data: [{ id: 's', name: 'Testsett', cases: 46 }] })
            : undefined,
      ),
    );
    const card = (await section('Modell')).querySelector('.v3-setting') as HTMLElement;
    expect(
      await within(card).findByText(
        /^ca\. 0,10\skr per svar, målt 2\. des\. 2026 på 42 av 46 testspørsmål$/,
      ),
    ).toBeTruthy();
  });

  it('gives every model «ca. X kr per svar», estimated from the list price when not measured', async () => {
    const priced = catalog.map((m) =>
      m.id === 'foundry-openai/gpt-4.1'
        ? { ...m, price: { inputPerThousand: 0.0184, outputPerThousand: 0.0736 } }
        : m.id === 'aivar/borealis-27b'
          ? { ...m, price: { inputPerThousand: 0.0119, outputPerThousand: 0.0952 } }
          : m,
    );
    await renderLive('#/services/rapportassistenten/setup', v3On, (url, method) =>
      method === 'GET' && /\/models\?all=true$/.test(url)
        ? json({ data: priced })
        : method === 'GET' && /\/playground\/options$/.test(url)
          ? json({ models: [] })
          : /\/eval-runs$/.test(url)
            ? json({ data: [borealisRun] })
            : undefined,
    );
    await section('Modell');
    const table = await openPicker();
    const row = (await within(table).findByText('GPT-4.1')).closest('tr') as HTMLElement;
    const cost = row.querySelectorAll('td')[3] as HTMLElement;
    expect(cost.textContent).toMatch(/^0,18\skrberegnet$/);
    expect(table.textContent).not.toMatch(/per 1000 tokens/);
  });

  it('gives every column of the model table a visible header', async () => {
    await openSetup();
    const table = await openPicker();
    const headers = within(table)
      .getAllByRole('columnheader')
      .slice(1)
      .map((th) => th.textContent);
    expect(headers).toEqual(['Modell', 'Data', 'Per svar', 'Kvalitet', 'Status']);
  });

  it('names the I bruk model as «I bruk: …» and keeps «Endret fra» for the recommendation', async () => {
    await openSetup();
    const model = await section('Modell');
    const table = await openPicker();
    fireEvent.click(await within(table).findByRole('radio', { name: 'Velg GPT-4.1' }));
    fireEvent.click(within(model).getByRole('button', { name: 'Lukk' }));
    expect(await within(model).findByText('I bruk: Borealis 27B')).toBeTruthy();
    expect(within(model).queryByText(/^Endret fra Borealis/)).toBeNull();
  });

  it('shows the recommendation marker on Modell for a service that is not from the recommended recipe', async () => {
    await openSetup();
    const model = await section('Modell');
    await waitFor(() => expect(markerOf(model)).not.toBe(''));
  });

  it('Tilbakestill names the value it resets to', async () => {
    await openRecipeService('annen-modell', {}, 'foundry-openai/gpt-4.1');
    const model = await section('Modell');
    const button = await within(model).findByRole('button', {
      name: /^Tilbakestill Modell til /,
    });
    const value = (button.getAttribute('aria-label') ?? '').replace('Tilbakestill Modell til ', '');
    expect(value).not.toBe('');
    expect(button.textContent).toBe(`Tilbakestill til ${value}`);
  });
  it('hides «Endre i Avansert» in the I bruk view', async () => {
    await openSetup('#/services/rapportassistenten/setup?edition=in-use');
    await section('Teknikk');
    const main = document.querySelector('.v3-setup') as HTMLElement;
    expect(within(main).queryByRole('link', { name: 'Endre i Avansert' })).toBeNull();
  });

  it('says the instruction change in lines since I bruk, in words', async () => {
    await openSetup();
    const found = await section('Instruksjoner');
    const box = within(found).getByRole('textbox', {
      name: 'Instruksjoner',
    }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: `${box.value}\nEn ny linje.` } });
    expect(await within(found).findByText(/^1 linje lagt til siden I bruk$/)).toBeTruthy();
    expect(within(found).queryByText(/^\+\d/)).toBeNull();
  });

  it('the header lists how many instruction lines changed', async () => {
    await openSetup();
    const found = await section('Instruksjoner');
    const box = within(found).getByRole('textbox', {
      name: 'Instruksjoner',
    }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: `${box.value}\nEn ny linje.` } });
    const trigger = await waitFor(() => {
      const el = document.querySelector('.v3-status-button');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    fireEvent.click(trigger);
    expect(await screen.findByText(/^Instruksjonene er endret: 1 linje lagt til/)).toBeTruthy();
  });

  it('an agent service shows no recipe change count on Teknikk', async () => {
    await openSetup();
    const how = await section('Teknikk');
    expect(within(how).queryByText(/innstillinger? endret/)).toBeNull();
  });

  it('a recipe service lists the changed settings by name and offers «Tilbakestill til teknikkens standard»', async () => {
    await openRecipeService('endret-oppskrift', { settings: { answerLength: 'long' } });
    const how = await section('Teknikk');
    expect(
      await within(how).findByText('Endret fra teknikken: Lengde på svaret', undefined, {
        timeout: 10_000,
      }),
    ).toBeTruthy();
    const reset = await within(how).findByRole('button', {
      name: 'Tilbakestill Teknikk til teknikkens standard',
    });
    fireEvent.click(reset);
    await waitFor(() => expect(within(how).queryByText(/^Endret fra teknikken:/)).toBeNull());
  });

  it('names recipe steps in Norwegian from the step blocks', async () => {
    await openRecipeService('norske-steg', {});
    const how = await section('Teknikk');
    const steps = await waitFor(() => {
      const row = [...how.querySelectorAll('.v3-setting-dl-tech dt')].find(
        (dt) => dt.textContent === 'Steg',
      );
      expect(row?.nextElementSibling?.textContent).toMatch(/Søk/);
      return row?.nextElementSibling as HTMLElement;
    });
    expect(steps.textContent).not.toMatch(/retrieve|rerank|synthesize/);
  });
});

describe('Oppsett names models and saves a pick in the testutgave', { timeout: 30_000 }, () => {
  it('names a model by its catalogue display name, also when a run gives a short label', () => {
    const models = [{ id: 'aivar/qwen3-8', name: 'Qwen3 8B' }];
    expect(catalogModelName('aivar/qwen3-8', models)).toBe('Qwen3 8B');
    expect(catalogModelName('Qwen3 8B', models)).toBe('Qwen3 8B');
  });

  it('every model in the mock catalogue has a display name and a list price', () => {
    for (const m of exampleModels) {
      expect(m.name, m.id).toBeTruthy();
      expect(m.name).not.toContain('/');
      expect(m.price, m.id).toBeTruthy();
    }
  });

  it('never says «Valgt» in the model table; the radio says which model is chosen', async () => {
    await openSetup();
    const table = await openPicker();
    await within(table).findByText('GPT-4.1');
    expect(within(table).queryByText('Valgt')).toBeNull();
    const group = screen.getByRole('radio', { name: 'Kan brukes nå' }).closest('.ds-toggle-group');
    expect(group?.getAttribute('data-variant')).not.toBe('secondary');
  });

  it('picking a model says it is saved in the testutgave, offers only «Angre» for it, and «Angre» puts the old model back', async () => {
    await openSetup();
    const model = await section('Modell');
    const table = await openPicker();
    fireEvent.click(await within(table).findByRole('radio', { name: 'Velg GPT-4.1' }));
    expect(await within(model).findByText('Lagret i testutgaven')).toBeTruthy();
    expect(within(model).queryByRole('button', { name: /^Tilbakestill/ })).toBeNull();
    fireEvent.click(within(model).getByRole('button', { name: 'Angre' }));
    await waitFor(() =>
      expect(
        (within(table).getByRole('radio', { name: 'Velg Borealis 27B' }) as HTMLInputElement)
          .checked,
      ).toBe(true),
    );
    expect(within(model).queryByText('Lagret i testutgaven')).toBeNull();
  });

  it('Tilbakestill moves focus to the section heading, announces it and offers «Angre»', async () => {
    await openRecipeService('annen-modell', {}, 'foundry-openai/gpt-4.1');
    const model = await section('Modell');
    const button = await within(model).findByRole('button', { name: /^Tilbakestill Modell til / });
    const value = (button.getAttribute('aria-label') ?? '').replace('Tilbakestill Modell til ', '');
    fireEvent.click(button);
    await waitFor(() => expect(markerOf(model)).toBe('Anbefalt'));
    expect(document.activeElement).toBe(within(model).getByRole('heading', { level: 2 }));
    expect(document.querySelector('.v3-setup [aria-live="polite"]')?.textContent).toBe(
      `Tilbakestilt til ${value}`,
    );
    fireEvent.click(within(model).getByRole('button', { name: 'Angre' }));
    await waitFor(() => expect(markerOf(model)).toMatch(/^Endret fra anbefalt/));
  });
  it('a changed row in the testutgave says what I bruk has', async () => {
    await openSetup();
    const about = await section('Om tjenesten');
    const row = within(about).getByText('Navn').closest('.v3-setup-row') as HTMLElement;
    expect(within(row).queryByText(/^I bruk: /)).toBeNull();
    fireEvent.click(within(about).getByRole('button', { name: 'Endre Navn' }));
    fireEvent.change(within(row).getByRole('textbox'), { target: { value: 'Rapporthjelpen' } });
    await waitFor(() =>
      expect(within(row).getByText(/^I bruk: /).textContent).toBe('I bruk: Rapportassistenten'),
    );
  });
  it('the instruction change count opens the text with the changed lines marked', async () => {
    await openSetup();
    const found = await section('Instruksjoner');
    const box = within(found).getByRole('textbox', {
      name: 'Instruksjoner',
    }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: `${box.value}\nEn ny linje.` } });
    fireEvent.click(await within(found).findByRole('button', { name: /lagt til siden I bruk$/ }));
    expect(found.querySelector('.diff-lines li.add')?.textContent).toContain('En ny linje.');
  });

  it('an agent service shows its way and phases in the agreed words, and Teknikk is never counted as changed for it', async () => {
    await openSetup();
    const how = await section('Teknikk');
    expect(within(how).getByText('Agenten søker selv i flere runder')).toBeTruthy();
    const steps = [...how.querySelectorAll('.v3-setting-dl-tech dt')].find(
      (dt) => dt.textContent === 'Steg',
    );
    expect(steps?.nextElementSibling?.textContent).toBeTruthy();
    expect(steps?.closest('details')?.open).toBe(false);
    expect(markerOf(how)).toBe('');
    expect(within(how).queryByRole('button', { name: /^Tilbakestill/ })).toBeNull();
    expect(how.querySelector('.v3-setup-row-icon')).toBeNull();
  });
  it("«Bytt teknikk» opens Katalog's recipes for this service, and Grundighet stays on Oppsett", async () => {
    await openSetup();
    const how = await section('Teknikk');
    const change = within(how).getByRole('link', { name: 'Bytt teknikk' });
    expect(change.getAttribute('href')).toBe(
      '#/building-blocks?type=technique&service=rapportassistenten',
    );
    expect(within(how).getByRole('link', { name: 'Åpne i Katalog' })).toBeTruthy();
    expect(await section('Grundighet')).toBeTruthy();
    expect(within(how).queryByText('Fremgangsmåte')).toBeNull();
    expect(within(how).queryByText('Faser')).toBeNull();

    window.location.hash = change.getAttribute('href') ?? '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(
      await screen.findByText(/Du velger teknikk for Rapportassistenten/, undefined, {
        timeout: 10_000,
      }),
    ).toBeTruthy();
  });

  it('Oppsett never shows the fallback model and answer variation', async () => {
    await openSetup();
    await section('Teknikk');
    const main = document.querySelector('.v3-setup') as HTMLElement;
    expect(within(main).queryByText('Reservemodell og variasjon i svarene')).toBeNull();
  });
});

describe('the header list of unpublished changes', { timeout: 30_000 }, () => {
  it('links a quality-gate change to «Krav før publisering» in Kvalitet and drops the line about where the testutgave shows', async () => {
    await renderLive('#/services/rapportassistenten/setup', {
      features: { ...v3On.features, quality: { example: true } },
    });
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: /endring(er)? ikke publisert/ },
        { timeout: 12000 },
      ),
    );
    const popover = document.querySelector('.v3-status-pop') as HTMLElement;
    expect(popover.textContent).not.toMatch(/Du kan prøve testutgaven/);
    const gates = within(popover).getAllByText(/^Krav før publisering: /);
    expect(gates.length).toBeGreaterThan(0);
    for (const gate of gates)
      expect(gate.closest('a')?.getAttribute('href')).toBe(
        '#/services/rapportassistenten/quality/krav',
      );
  });
});

const withQuality = { features: { ...v3On.features, quality: { example: true } } };

describe('the I bruk view says what the testutgave changed', { timeout: 30_000 }, () => {
  it('Avansert names the agent way once, in the decided words, beside its actions', async () => {
    await renderLive('#/services/rapportassistenten/advanced/how', v3On, withCatalog());
    const heading = await screen.findByRole(
      'heading',
      { level: 2, name: /^Teknikk/ },
      { timeout: 15_000 },
    );
    const section = heading.closest('section') as HTMLElement;
    const named = (section.textContent ?? '').split('Agenten søker selv i flere runder').length - 1;
    expect(named).toBe(1);
    expect(within(section).getByRole('button', { name: 'Lagre som teknikk' })).toBeTruthy();
    expect(section.querySelector('.v3-rec')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Agent \(søker selv\)/);
  });

  it('Kvalitet prices a run of the test set from the list price per answer and its judge calls', async () => {
    await renderLive('#/services/rapportassistenten/quality', withQuality);
    const run = await screen.findByRole('button', { name: /^Kjør \(ca\./ }, { timeout: 15_000 });
    const price = exampleModels.find((m) => m.name === 'Borealis 27B' && m.price)?.price;
    const judge = exampleModels.find((m) => m.id === 'aivar/nora-70b')?.price;
    if (!price || !judge) throw new Error('Borealis 27B or Nora 70B has no list price');
    const cases = Number(/(\d+) testspørsmål/.exec(document.body.textContent ?? '')?.[1]);
    const perCase =
      listCostPerAnswer(price, agentAnswerTokens) +
      listCostPerAnswer(judge, judgeTokensFor(agentAnswerTokens));
    const expected = formatKr(perCase * cases);
    expect(run.textContent).toBe(`Kjør (ca. ${expected})`);
  });

  it('the model table measures quality as «Kvalitet» and filters with the edition switch style', async () => {
    await openSetup();
    const table = await openPicker();
    expect(within(table).getByRole('columnheader', { name: 'Kvalitet' })).toBeTruthy();
    expect(within(table).queryByRole('columnheader', { name: 'Bestått' })).toBeNull();
    const filter = screen.getByLabelText('Vis modeller');
    expect(filter.getAttribute('data-color')).toBe('accent');
  });
});

describe('the model picker and Kvalitet name figures in plain words', { timeout: 30_000 }, () => {
  it('the model table names each choice «Velg …» and marks models processed outside EU/EØS as not allowed', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await screen.findByRole('heading', { level: 2, name: 'Modell' }, { timeout: 15_000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Bytt modell' }));
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Velg' })).toBeTruthy();
    expect(within(table).getByRole('radio', { name: 'Velg Borealis 27B' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Alle' }));
    const row = (await within(table).findByText('GPT-4o')).closest('tr') as HTMLElement;
    expect(row.textContent).toMatch(/Ikke tillatt for dere/);
  });

  it('the picker foot names when figures were measured and how estimates are made, in one line each', async () => {
    await renderLive('#/services/rapportassistenten/setup', withQuality);
    await screen.findByRole('heading', { level: 2, name: 'Modell' }, { timeout: 15_000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Bytt modell' }));
    const foot = await waitFor(() => {
      const el = document.querySelector('.v3-setup-picker-foot');
      expect(el?.textContent).toMatch(/^Målt: /);
      return el as HTMLElement;
    });
    expect(foot.textContent).toMatch(
      /Beregnet: listepris med like mange modellkall som denne tjenesten\./,
    );
  });

  it('a link to the requirements before publishing lands on that section in Kvalitet, focused', async () => {
    await renderLive('#/services/rapportassistenten/quality/krav', withQuality);
    const heading = await screen.findByRole(
      'heading',
      { level: 2, name: 'Krav før publisering' },
      { timeout: 15_000 },
    );
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('Kvalitet calls its time measure «Tid per svar på testspørsmålene»', async () => {
    await renderLive('#/services/rapportassistenten/quality', withQuality);
    expect(
      await screen.findByText('Tid per svar på testspørsmålene', undefined, { timeout: 15_000 }),
    ).toBeTruthy();
  });

  it('Oppsett has no row for fallback model and variation; that stays in Avansert', async () => {
    await openSetup();
    expect(screen.queryByText('Reservemodell og variasjon i svarene')).toBeNull();
  });
});

describe('prices and source rules are named per edition', { timeout: 30_000 }, () => {
  it('the I bruk view shows a measured price or none on the model card, never an estimate', async () => {
    await renderLive('#/services/rapportassistenten/setup?edition=in-use', withQuality);
    const model = await section('Modell');
    const card = model.querySelector('.v3-setting') as HTMLElement;
    await waitFor(() => expect(card.textContent).toMatch(/per svar, målt|Ikke målt/));
    expect(card.textContent).not.toMatch(/beregnet/);
  });

  it('the picker prices a model as beregnet once the draft changed after its run, marks the in-use model «Brukes nå», and each edition’s quality on its own line', async () => {
    await renderLive('#/services/rapportassistenten/setup', withQuality);
    await section('Modell');
    fireEvent.click(await screen.findByRole('button', { name: 'Bytt modell' }));
    const table = await screen.findByRole('table');
    const row = (await within(table).findByRole('radio', { name: 'Velg Borealis 27B' })).closest(
      'tr',
    ) as HTMLElement;
    await waitFor(() => expect(row.querySelectorAll('td')[3]?.textContent).toMatch(/beregnet$/));
    const lines = [
      ...(row.querySelectorAll('td')[4]?.querySelectorAll('.v3-setup-score-line') ?? []),
    ];
    expect(lines.map((l) => l.textContent)).toEqual([
      expect.stringMatching(/^Testutgave \d+\s%$/),
      expect.stringMatching(/^I bruk \d+\s%$/),
    ]);
    expect(within(row).getByText('Brukes nå')).toBeTruthy();
    const other = within(table).getByRole('radio', { name: 'Velg Nora 70B' }).closest('tr');
    expect(other?.querySelectorAll('td')[3]?.textContent).toMatch(/beregnet$/);
  });

  it('Avansert › Teknikk sets «Når kildene ikke dekker», since Oppsett has no Kildekrav', async () => {
    await renderLive('#/services/rapportassistenten/advanced/how', v3On, withCatalog());
    expect(
      await screen.findByLabelText(/Svar når kildene ikke dekker/, undefined, { timeout: 15_000 }),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Når kildene ikke dekker/ })).toBeNull();
  });
  it('«Angre» stays after a tab switch until the setup changes again', async () => {
    await openSetup();
    const table = await openPicker();
    fireEvent.click(await within(table).findByRole('radio', { name: 'Velg GPT-4.1' }));
    expect(await within(await section('Modell')).findByText('Lagret i testutgaven')).toBeTruthy();
    window.location.hash = '#/services/rapportassistenten/quality';
    await screen.findByRole(
      'heading',
      { level: 2, name: 'I bruk mot testutgaven' },
      { timeout: 15_000 },
    );
    window.location.hash = '#/services/rapportassistenten/setup';
    const model = await section('Modell');
    expect(await within(model).findByRole('button', { name: 'Angre' })).toBeTruthy();
  });

  it('a section’s «Spør» button comes after its content in the focus order', async () => {
    await openSetup();
    const model = await section('Modell');
    const ask = within(model).getByRole('button', { name: 'Spør om Modell' });
    expect(model.lastElementChild).toBe(ask);
  });
});

const draftPuts = () => {
  const puts: { definition: { spec: { strategy: { config: Record<string, unknown> } } } }[] = [];
  const override = (url: string, method: string, init?: RequestInit) => {
    if (method === 'PUT' && url.endsWith('/services/rapportassistenten/draft'))
      puts.push(JSON.parse(String(init?.body)) as (typeof puts)[number]);
    return undefined;
  };
  return { puts, override };
};

interface LanguageSpec {
  languages?: string[];
  guardrails?: { language?: { mode?: string } };
}
const specOf = (put: unknown) =>
  ((put as { definition?: { spec?: LanguageSpec } } | undefined)?.definition?.spec ??
    {}) as LanguageSpec;

describe('testutgave and languages on the new service page', { timeout: 30_000 }, () => {
  it('a service without a testutgave can create one from the new service page', async () => {
    const { puts, override } = draftPuts();
    await renderLive('#/services/rapportassistenten/setup', v3On, override);
    expect(await screen.findByRole('radio', { name: 'Testutgave' })).toBeTruthy();
    expect(await screen.findByText('Alt er publisert')).toBeTruthy();
    const found = await section('Instruksjoner');
    const box = within(found).getByRole('textbox', { name: 'Instruksjoner' });
    fireEvent.change(box, { target: { value: 'Svar kort og vennlig.' } });
    await waitFor(() => expect(puts.length).toBeGreaterThan(0), { timeout: 10_000 });
    expect(puts.at(-1)?.definition.spec.strategy.config.instructions).toBe('Svar kort og vennlig.');
  });

  it('choosing a main language replaces the old one first in spec.languages and keeps the other languages', async () => {
    const { puts, override } = draftPuts();
    await renderLive('#/services/rapportassistenten/setup', v3On, override);
    const about = await section('Om tjenesten');
    const language = within(about).getByRole('group', { name: /^Språk/ });
    expect(
      (within(language).getByRole('radio', { name: 'Bokmål' }) as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(within(language).getByRole('radio', { name: 'English' }));
    await waitFor(() => expect(specOf(puts.at(-1)).languages).toEqual(['en', 'nb']), {
      timeout: 10_000,
    });
    fireEvent.click(within(language).getByRole('radio', { name: 'Nynorsk' }));
    await waitFor(() => expect(specOf(puts.at(-1)).languages).toEqual(['nn', 'nb']), {
      timeout: 10_000,
    });
  });

  it('choosing another main language and then the first one again returns spec.languages to the start', async () => {
    const { puts, override } = draftPuts();
    await renderLive('#/services/rapportassistenten/setup', v3On, override);
    const language = within(await section('Om tjenesten')).getByRole('group', { name: /^Språk/ });
    fireEvent.click(within(language).getByRole('radio', { name: 'Nynorsk' }));
    await waitFor(() => expect(specOf(puts.at(-1)).languages).toEqual(['nn', 'en']), {
      timeout: 10_000,
    });
    fireEvent.click(within(language).getByRole('radio', { name: 'Bokmål' }));
    await waitFor(() => expect(specOf(puts.at(-1)).languages).toEqual(['nb', 'en']), {
      timeout: 10_000,
    });
  });

  it('a main language swaps places with the old one when listed, and replaces it when not', () => {
    expect(withMainLanguage(['nb', 'nn', 'en'], 'en')).toEqual(['en', 'nn', 'nb']);
    expect(withMainLanguage(['nb', 'en'], 'nn')).toEqual(['nn', 'en']);
    expect(withMainLanguage(['nb'], 'en')).toEqual(['en']);
    expect(withMainLanguage(['nb', 'en'], 'nb')).toEqual(['nb', 'en']);
    expect(withMainLanguage(withMainLanguage(['nb', 'nn', 'en'], 'en'), 'nb')).toEqual([
      'nb',
      'nn',
      'en',
    ]);
  });

  it('«Svar på språket brukeren skriver på» sets the answer language to same, and unchecked to the main language', async () => {
    const { puts, override } = draftPuts();
    await renderLive('#/services/rapportassistenten/setup', v3On, override);
    const about = await section('Om tjenesten');
    const follow = within(about).getByRole('checkbox', {
      name: /^Svar på språket brukeren skriver på/,
    }) as HTMLInputElement;
    if (!follow.checked) {
      fireEvent.click(follow);
      await waitFor(() => expect(specOf(puts.at(-1)).guardrails?.language?.mode).toBe('same'), {
        timeout: 10_000,
      });
    }
    fireEvent.click(follow);
    await waitFor(() => expect(specOf(puts.at(-1)).guardrails?.language?.mode).toBe('nb'), {
      timeout: 10_000,
    });
    fireEvent.click(follow);
    await waitFor(() => expect(specOf(puts.at(-1)).guardrails?.language?.mode).toBe('same'), {
      timeout: 10_000,
    });
  });

  it('choosing a main language while answers keep to one language makes answers keep to the new one', async () => {
    const { puts, override } = draftPuts();
    await renderLive('#/services/rapportassistenten/setup', v3On, override);
    const about = await section('Om tjenesten');
    const follow = within(about).getByRole('checkbox', {
      name: /^Svar på språket brukeren skriver på/,
    }) as HTMLInputElement;
    if (follow.checked) fireEvent.click(follow);
    fireEvent.click(
      within(within(about).getByRole('group', { name: /^Språk/ })).getByRole('radio', {
        name: 'English',
      }),
    );
    await waitFor(
      () => {
        const spec = specOf(puts.at(-1));
        expect(spec.languages?.[0]).toBe('en');
        expect(spec.guardrails?.language?.mode).toBe('en');
      },
      { timeout: 10_000 },
    );
  });

  it('the I bruk view names the main language under Om tjenesten as text, with no radios', async () => {
    await renderLive('#/services/rapportassistenten/setup?edition=in-use', v3On);
    const about = await section('Om tjenesten');
    expect(within(about).queryByRole('group', { name: /^Språk/ })).toBeNull();
    const row = within(about)
      .getByText('Språk', { selector: '.v3-setup-row-label' })
      .closest('.v3-setup-row') as HTMLElement;
    expect(row.textContent).toMatch(/Bokmål/);
  });

  it('Avansert › Instruksjoner edits the text for every language the service has', async () => {
    const { puts, override } = draftPuts();
    await renderLive('#/services/rapportassistenten/advanced/instructions', v3On, override);
    const found = await section('Instruksjoner');
    const switcher = within(found).getByRole('group', { name: 'Instruksjoner per språk' });
    expect(
      within(switcher)
        .getAllByRole('radio')
        .map((r) => r.parentElement?.textContent),
    ).toEqual(['Bokmål', 'English']);
    fireEvent.change(
      within(found).getByRole('textbox', { name: /^Tekst for tjenesten på dette språket/ }),
      { target: { value: 'Bruk «virksomhet».' } },
    );
    fireEvent.click(within(switcher).getByRole('radio', { name: 'English' }));
    expect(within(found).getByTestId('language-panel-en')).toBeTruthy();
    fireEvent.change(
      within(found).getByRole('textbox', { name: /^Tekst for tjenesten på dette språket/ }),
      { target: { value: 'Say «agency».' } },
    );
    expect(within(found).queryByRole('button', { name: 'Overstyr' })).toBeNull();
    await waitFor(
      () =>
        expect(puts.at(-1)?.definition.spec.strategy.config.languageInstructions).toEqual({
          nb: 'Bruk «virksomhet».',
          en: 'Say «agency».',
        }),
      { timeout: 10_000 },
    );
  });

  it('Oppsett has no language switch, no text per language and no writing rules in Instruksjoner', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    const found = await section('Instruksjoner');
    expect(within(found).getByRole('textbox', { name: 'Instruksjoner' })).toBeTruthy();
    expect(within(found).queryByRole('group', { name: 'Instruksjoner per språk' })).toBeNull();
    expect(
      within(found).queryByRole('textbox', { name: /^Tekst for tjenesten på dette språket/ }),
    ).toBeNull();
    expect(within(found).queryByText('Skriveregler')).toBeNull();
    expect(within(found).queryByRole('link', { name: 'Se Avansert, Instruksjoner' })).toBeNull();
  });

  it('Oppsett points to Avansert › Instruksjoner once a language has a text of its own', async () => {
    await renderLive('#/services/rapportassistenten/advanced/instructions', v3On);
    const texts = await section('Instruksjoner');
    fireEvent.change(
      within(texts).getByRole('textbox', { name: /^Tekst for tjenesten på dette språket/ }),
      { target: { value: 'Bruk «virksomhet».' } },
    );
    window.location.hash = '#/services/rapportassistenten/setup';
    await section('Om tjenesten');
    const found = await section('Instruksjoner');
    expect(await within(found).findByText(/^Tjenesten har egne tekster per språk\./)).toBeTruthy();
    expect(
      within(found).getByRole('link', { name: 'Se Avansert, Instruksjoner' }).getAttribute('href'),
    ).toBe('#/services/rapportassistenten/advanced/instructions');
  });

  it('the I bruk view of Avansert › Instruksjoner shows every language’s texts one after another, headed, with no textbox and no language switch', async () => {
    await renderLive('#/services/rapportassistenten/advanced/instructions?edition=in-use', v3On);
    const found = await section('Instruksjoner');
    const languages = found.querySelector('.v3-setup-languages') as HTMLElement;
    expect(
      within(languages)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Bokmål', 'English']);
    expect(within(languages).getByTestId('language-panel-nb')).toBeTruthy();
    expect(within(languages).getByTestId('language-panel-en')).toBeTruthy();
    expect(within(found).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(found).queryByRole('group', { name: 'Instruksjoner per språk' })).toBeNull();
    expect(within(found).queryAllByRole('radio')).toHaveLength(0);
  });

  it('with a full prompt per language from Avansert, Oppsett says the shared instructions are not used and points to Avansert', async () => {
    await renderLive('#/services/rapportassistenten/advanced/instructions', v3On);
    const texts = await section('Instruksjoner');
    fireEvent.click(
      within(texts).getByRole('button', { name: 'Skriv en egen instruksjon per språk' }),
    );
    window.location.hash = '#/services/rapportassistenten/setup';
    await section('Om tjenesten');
    const found = await section('Instruksjoner');
    expect(
      await within(found).findByText(
        'Tjenesten har en hel instruksjon per språk. Denne felles teksten brukes ikke før du velger felles instruksjoner igjen.',
      ),
    ).toBeTruthy();
    expect(within(found).queryByRole('textbox', { name: 'Instruksjoner' })).toBeNull();
    expect(within(found).getByRole('link', { name: 'Se Avansert, Instruksjoner' })).toBeTruthy();
  });
});
