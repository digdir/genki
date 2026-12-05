// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exampleStepFlow, mockFetch } from '../../mock';
import { platformStepBlocks } from '../../mock/step-blocks';
import { expectAccessible, renderAt } from '../../test-utils';
import { translator } from '../../i18n';
import { loadAllTexts } from '../../i18n/areas';
import type { ServiceSpec } from '../../data/service-definition';
import { helpText } from './options';
import { undoProposal } from './test-edition';

type Call = { url: string; method: string; body: unknown };

const ownRecipe = {
  ...exampleStepFlow,
  id: 'svar-med-kilder',
  latest: {
    ...exampleStepFlow.latest,
    id: 'svar-med-kilder',
    version: 1,
    definition: {
      apiVersion: 'genai/v1',
      kind: 'StepFlow',
      metadata: { tenant: '999888777', id: 'svar-med-kilder', name: 'Svar med kilder', version: 1 },
      spec: {
        purpose: 'Svar med kilder',
        recipe: {
          title: { nb: 'Svar med kilder', en: 'Answer with sources' },
          summary: { nb: 'Søker og svarer.', en: 'Searches and answers.' },
        },
        steps: [{ id: 'retrieve', block: 'retrieve@1' }],
      },
    },
  },
};

const recording = (flagOn = true, withOwnRecipe = false) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { person: { serviceV3: flagOn } } },
    ...(withOwnRecipe ? { stepFlows: [exampleStepFlow, ownRecipe] } : {}),
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return inner(input, init);
  };
  return { calls, fetch };
};

const open = async (path: string, flagOn = true, withOwnRecipe = false) => {
  const recorded = recording(flagOn, withOwnRecipe);
  await renderAt(path, recorded.fetch);
  return recorded;
};

const section = async (name: string) =>
  (await screen.findByRole('heading', { level: 2, name })).closest('section') as HTMLElement;

const rail = () => screen.findByRole('dialog');

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => cleanup());

describe('Katalog without the serviceV3 flag', () => {
  it('stays the Katalog of today, with types and no recipe start', async () => {
    await open('#/building-blocks', false);
    expect(await screen.findByRole('heading', { level: 2, name: 'Typer' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Har sitt eget sted' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Start fra en teknikk' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Typer' })).toBeNull();
  });
});

describe('Katalog v3 overview', () => {
  it('opens with «Start fra en teknikk» before any other type', async () => {
    await open('#/building-blocks');
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map(
      (h) => h.textContent,
    );
    expect(headings[0]).toBe('Start fra en teknikk');
    expectAccessible();
  });

  it('counts every item under «Alle», never fewer than any one type', async () => {
    await open('#/building-blocks');
    const chips = within(await screen.findByRole('group', { name: 'Typer' })).getAllByRole(
      'button',
    );
    const counts = chips.map((c) => Number(/(\d+)$/.exec(c.textContent ?? '')?.[1]));
    const [all = 0, ...types] = counts;
    expect(all).toBe(types.reduce((a, b) => a + b, 0));
    expect(types.every((n) => n <= all)).toBe(true);
  });

  it('finds a tool by the name of the service that already uses it', async () => {
    await open('#/building-blocks?q=Vedtaksutkast');
    const tools = await section('Verktøy');
    expect(within(tools).getByRole('link', { name: 'Lovdata' })).toBeTruthy();
  });

  it('lists a type with more than 12 items as rows with the same fields', async () => {
    await open('#/building-blocks?type=step');
    const steps = await section('Steg');
    expect(within(steps).getByRole('table')).toBeTruthy();
    expect(within(steps).getAllByRole('row').length).toBeGreaterThan(13);
    const names = within(steps)
      .getAllByRole('link')
      .map((a) => a.textContent ?? '');
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'nb')));
  });

  it('counts only the hits of the chosen type', async () => {
    await open('#/building-blocks?type=step');
    await section('Steg');
    const rows = document.querySelectorAll('.cat-rows tbody tr').length;
    expect(screen.getByText(`${rows} treff`)).toBeTruthy();
  });

  it('keeps cards for a type with 12 items or fewer', async () => {
    await open('#/building-blocks?type=tool');
    const tools = await section('Verktøy');
    expect(within(tools).queryByRole('table')).toBeNull();
  });

  it('shows only what the organisation uses when «Bare det vi bruker» is on', async () => {
    await open('#/building-blocks?type=tool&mine=1');
    const tools = await section('Verktøy');
    expect(within(tools).queryByRole('link', { name: 'Skatteveilederen' })).toBeNull();
    expect(within(tools).getByRole('link', { name: 'Saksarkivet' })).toBeTruthy();
  });

  it('links Kjøringspunkter under «Har sitt eget sted» and lists no hook type', async () => {
    await open('#/building-blocks');
    const homes = await section('Har sitt eget sted');
    expect(within(homes).getByRole('link', { name: 'Kjøringspunkter' }).getAttribute('href')).toBe(
      '#/developer/hooks',
    );
    expect(screen.queryByRole('heading', { name: 'Kjøringspunkter' })).toBeNull();
  });
});

describe('Katalog v3 detail', () => {
  it('shows ids only in the Fakta column', async () => {
    await open('#/building-blocks/tool/lovdata');
    const facts = (await screen.findByRole('heading', { name: 'Fakta' })).closest(
      'aside',
    ) as HTMLElement;
    expect(within(facts).getByText('lovdata')).toBeTruthy();
    const main = document.querySelector('.cat-detail-main') as HTMLElement;
    expect(main.textContent).not.toMatch(/\blovdata\b/);
  });

  it('says what a step does once, and which recipes use it', async () => {
    await open('#/building-blocks/step/retrieve%401');
    expect(await screen.findByRole('heading', { level: 1, name: 'Søk' })).toBeTruthy();
    expect(screen.getAllByText(/Planlegger søk og henter tekstbiter/)).toHaveLength(1);
    const used = await section('Brukes i teknikker');
    expect(within(used).getAllByRole('link').length).toBeGreaterThan(0);
  });

  it('says honestly that a tool from Digdir cannot be put in a service from here yet', async () => {
    const { calls } = await open('#/building-blocks/tool/lovdata');
    fireEvent.click(await screen.findByRole('button', { name: 'Bruk i en tjeneste' }));
    expect(
      await within(await rail()).findByText(/kan ikke legges i en tjeneste herfra ennå/),
    ).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});

describe('Katalog v3 recipe page', () => {
  it('an old recipe link opens the technique', async () => {
    await open('#/building-blocks/recipe/compare-documents?service=rapportassistenten');
    await waitFor(() =>
      expect(window.location.hash).toBe(
        '#/building-blocks/technique/compare-documents?service=rapportassistenten',
      ),
    );
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Sammenlign dokumenter' }),
    ).toBeTruthy();
  });

  it('an old link to the recipe list opens the technique list', async () => {
    await open('#/building-blocks?type=recipe');
    await waitFor(() => expect(window.location.hash).toBe('#/building-blocks?type=technique'));
  });

  it('has no tabs: what it does, its phases, where it is used and its editions are one page', async () => {
    await open('#/building-blocks/technique/compare-documents');
    await screen.findByRole('heading', { level: 1, name: 'Sammenlign dokumenter' });
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    for (const name of ['Hva den gjør', 'Slik jobber den', 'Innstillinger'])
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: /^Brukes i tjenester/ })).toBeTruthy();
    expect(document.querySelectorAll('.cat-phases > li')).toHaveLength(4);
    expectAccessible();
  });

  it('marks the recommended recipe «Anbefalt» on its card and its page', async () => {
    await open('#/building-blocks?type=technique');
    const recipes = await section('Start fra en teknikk');
    const tagged = within(recipes)
      .getAllByText('Anbefalt')
      .map((tag) => tag.closest('li')?.querySelector('h3 a') as HTMLAnchorElement);
    expect(tagged).toHaveLength(1);
    window.location.hash = tagged[0]?.getAttribute('href') ?? '';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    const title = await screen.findByRole('heading', {
      level: 1,
      name: tagged[0]?.textContent ?? '',
    });
    expect(within(title.parentElement as HTMLElement).getByText('Anbefalt')).toBeTruthy();
  });
});

describe('what you can do from a Katalog page', () => {
  const published = (calls: Call[]) =>
    calls.filter((c) => c.method === 'POST' && c.url.endsWith('/definitions'));

  it("a Digdir step's page offers a way to use it in a recipe", async () => {
    const { calls } = await open('#/building-blocks/step/documents%401');
    expect(await screen.findByText(/Steget kan ikke endres/)).toBeTruthy();
    const [use] = await screen.findAllByRole('button', { name: 'Bruk i en teknikk' });
    fireEvent.click(use as HTMLElement);
    const panel = await rail();
    fireEvent.click(within(panel).getByRole('radio', { name: 'Ny teknikk' }));
    fireEvent.change(within(panel).getByRole('textbox', { name: 'Navn' }), {
      target: { value: 'Finn og svar' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Legg til steget' }));
    const options = await within(panel).findByRole('link', { name: 'Sett valgene' });
    expect(options.getAttribute('href')).toBe('#/developer/step-flows/finn-og-svar');
    expect(published(calls)).toHaveLength(1);
    expect(published(calls)[0]?.body).toMatchObject({
      definition: {
        kind: 'StepFlow',
        metadata: { id: 'finn-og-svar' },
        spec: { steps: [{ id: 'documents', block: 'documents@1' }] },
      },
    });
  });

  it('adds a step last to an own recipe and keeps the steps it had', async () => {
    const { calls } = await open('#/building-blocks/step/documents%401', true, true);
    const [use] = await screen.findAllByRole('button', { name: 'Bruk i en teknikk' });
    fireEvent.click(use as HTMLElement);
    const panel = await rail();
    fireEvent.click(within(panel).getByRole('radio', { name: 'Svar med kilder' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Legg til steget' }));
    await within(panel).findByText('Finn dokumenter er lagt i Svar med kilder.');
    expect(published(calls)[0]?.body).toMatchObject({
      definition: {
        metadata: { id: 'svar-med-kilder' },
        spec: {
          steps: [
            { id: 'retrieve', block: 'retrieve@1' },
            { id: 'documents', block: 'documents@1' },
          ],
        },
      },
    });
  });

  it('each option of a step shows what it does and its default', async () => {
    await open('#/building-blocks/step/documents%401');
    const options = await section('Valg i steget');
    expect(within(options).getByText(/Settes i steget/)).toBeTruthy();
    const row = within(options).getByRole('rowheader', { name: 'Flest dokumenter' })
      .parentElement as HTMLElement;
    const cells = within(row)
      .getAllByRole('cell')
      .map((c) => c.textContent);
    expect(cells).toEqual(['Hvor mange dokumenter steget henter.', '50', '1 til 1\u00a0000']);
    for (const header of within(options).getAllByRole('rowheader')) {
      const what = within(header.parentElement as HTMLElement).getAllByRole('cell')[0];
      expect(what?.textContent, header.textContent ?? '').not.toBe('');
    }
  });

  it('has a one-line explanation for every option of every built-in step', async () => {
    await loadAllTexts();
    const [nb, en] = [translator('nb'), translator('en')];
    const missing = platformStepBlocks.flatMap((b) =>
      Object.entries(b.params.properties ?? {})
        .filter(([key, schema]) => !helpText(nb, key, schema) || !helpText(en, key, schema))
        .map(([key]) => `${b.ref}.${key}`),
    );
    expect(missing).toEqual([]);
  });

  it("an organisation's own recipe can be edited from its page", async () => {
    await open('#/building-blocks/technique/svar-med-kilder', true, true);
    const edit = await screen.findByRole('link', { name: 'Endre' });
    expect(edit.getAttribute('href')).toBe('#/developer/step-flows/svar-med-kilder');
    expect(screen.getByText(/Dere kan endre den/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lag din egen kopi' })).toBeNull();
  });

  it('a Digdir recipe cannot be edited, but can be copied into an own recipe with its steps', async () => {
    const { calls } = await open('#/building-blocks/technique/compare-documents');
    await screen.findByText(/Kan ikke endres/);
    expect(screen.queryByRole('link', { name: 'Endre' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lag din egen kopi' }));
    const panel = await rail();
    fireEvent.click(within(panel).getByRole('button', { name: 'Lagre teknikk' }));
    await within(await rail()).findByText(/er lagret/);
    const body = published(calls)[0]?.body as {
      definition: { metadata: { id: string }; spec: { steps: unknown[] } };
    };
    expect(body.definition.metadata.id).toBe('sammenlign-dokumenter-kopi');
    expect(body.definition.spec.steps).toHaveLength(4);
  });

  it('an empty «Brukes i» offers the next step instead of only saying none', async () => {
    await open('#/building-blocks/model/foundry-openai%2Fgpt-4.1');
    const used = await section('Brukes i tjenester (0)');
    expect(within(used).getByRole('button', { name: 'Bruk i en tjeneste' })).toBeTruthy();
  });
});

describe('Katalog opened for one service (?service=)', () => {
  it("choosing a recipe applies it to that service's testutgave only, and Angre puts the old way back", async () => {
    const { calls } = await open(
      '#/building-blocks/technique/compare-documents?service=rapportassistenten',
    );
    expect(screen.queryByRole('button', { name: 'Lag tjeneste fra denne' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Velg denne teknikken' }));
    const panel = await rail();
    expect(within(panel).queryByRole('radio')).toBeNull();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Legg i testutgaven' }));
    await within(panel).findByRole('link', { name: 'Gå til tjenesten' });
    const drafts = () =>
      calls.filter(
        (c) => c.method === 'PUT' && c.url.endsWith('/services/rapportassistenten/draft'),
      );
    const strategyOf = (call: Call | undefined) =>
      (call?.body as { definition: { spec: { strategy: Record<string, unknown> } } }).definition
        .spec.strategy;
    expect(drafts()).toHaveLength(1);
    expect(strategyOf(drafts()[0])).toMatchObject({ config: { flow: 'compare-documents@1' } });
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/definitions'))).toBe(false);

    fireEvent.click(within(panel).getByRole('button', { name: 'Angre' }));
    await within(panel).findByText(/^Angret\./);
    expect(drafts()).toHaveLength(2);
    expect(strategyOf(drafts()[1])).not.toMatchObject({ id: 'step-flow' });
  });

  it('says which service the choice is for and keeps ?service= on the recipe links', async () => {
    await open('#/building-blocks?type=technique&service=rapportassistenten');
    expect(await screen.findByText(/Du velger teknikk for Rapportassistenten/)).toBeTruthy();
    const recipes = await section('Start fra en teknikk');
    const link = within(recipes).getByRole('link', { name: 'Sammenlign dokumenter' });
    expect(link.getAttribute('href')).toBe(
      '#/building-blocks/technique/compare-documents?service=rapportassistenten',
    );
  });
});

describe('«Bruk i en tjeneste»', () => {
  it('writes nothing until the proposal is put in the test edition, then only the draft', async () => {
    const { calls } = await open('#/building-blocks/tool/arkiv');
    fireEvent.click(await screen.findByRole('button', { name: 'Bruk i en tjeneste' }));
    const panel = await rail();
    fireEvent.click(await within(panel).findByRole('radio', { name: 'Rapportassistenten' }));
    await within(panel).findByText('+ Søk i saksarkivet (arkiv.sok@1.2)');
    expect(calls.some((c) => c.method === 'PUT' || c.method === 'POST')).toBe(false);

    fireEvent.click(within(panel).getByRole('button', { name: 'Legg i testutgaven' }));
    const link = await within(panel).findByRole('link', { name: 'Gå til tjenesten' });
    expect(link.getAttribute('href')).toBe('#/services/rapportassistenten/setup');
    const saved = calls.find(
      (c) => c.method === 'PUT' && c.url.endsWith('/services/rapportassistenten/draft'),
    );
    const tools = (saved?.body as { definition: { spec: { tools: string[] } } }).definition.spec
      .tools;
    expect(tools).toEqual(expect.arrayContaining(['rag@1', 'arkiv.sok@1.2', 'arkiv.hent@1.2']));
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/definitions'))).toBe(false);
  });

  it('replaces the way of working with the recipe when a recipe is used in a service', async () => {
    const { calls } = await open('#/building-blocks/technique/compare-documents');
    fireEvent.click(
      (await screen.findAllByRole('button', { name: 'Bruk i en tjeneste' }))[0] as HTMLElement,
    );
    const panel = await rail();
    fireEvent.click(await within(panel).findByRole('radio', { name: 'Rapportassistenten' }));
    fireEvent.click(await within(panel).findByRole('button', { name: 'Legg i testutgaven' }));
    await within(panel).findByRole('link', { name: 'Gå til tjenesten' });
    const saved = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/draft'));
    const strategy = (
      saved?.body as { definition: { spec: { strategy: Record<string, unknown> } } }
    ).definition.spec.strategy;
    expect(strategy).toMatchObject({ id: 'step-flow', config: { flow: 'compare-documents@1' } });
  });
});

describe('recipes', () => {
  it('makes a new service from a recipe as a test edition with the recipe as its way of working', async () => {
    const { calls } = await open('#/building-blocks/technique/compare-documents');
    fireEvent.click(await screen.findByRole('button', { name: 'Lag tjeneste fra denne' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lag tjenesten' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/utkast-[^/]+\/setup/));
    const saved = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/draft'));
    const definition = (
      saved?.body as {
        definition: { metadata: { name: string }; spec: { strategy: Record<string, unknown> } };
      }
    ).definition;
    expect(definition.metadata.name).toBe('Sammenlign dokumenter');
    expect(definition.spec.strategy).toMatchObject({ config: { flow: 'compare-documents@1' } });
  });

  it('says when the steps a service names cannot be found, and saves nothing', async () => {
    const { calls } = await open('#/building-blocks/technique/new?service=postsortering');
    expect(await screen.findByText(/Fant ikke stegene Postsortering bruker/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('saves a recipe for our own organisation only under an id still free, and says sharing with everyone is asked of Digdir, not sent', async () => {
    const { calls } = await open('#/building-blocks/technique/compare-documents');
    fireEvent.click(
      (await screen.findAllByRole('button', { name: 'Bruk i en tjeneste' }))[0] as HTMLElement,
    );
    const panel = await rail();
    fireEvent.click(await within(panel).findByRole('radio', { name: 'Rapportassistenten' }));
    fireEvent.click(await within(panel).findByRole('button', { name: 'Legg i testutgaven' }));
    await within(panel).findByRole('link', { name: 'Gå til tjenesten' });
    window.location.hash = '#/building-blocks/technique/new?service=rapportassistenten';
    window.dispatchEvent(new HashChangeEvent('hashchange'));

    const name = await screen.findByRole('textbox', { name: 'Navn' });
    fireEvent.change(name, { target: { value: 'Sammenlign og svar' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Alle virksomheter' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre teknikk' }));

    const saved = await within(await rail()).findByText(
      'Sammenlign og svar er lagret. Dere kan bruke den nå.',
    );
    expect(saved).toBeTruthy();
    expect(screen.getByText(/Det kan ikke bestilles her ennå/)).toBeTruthy();
    const published = calls.find((c) => c.method === 'POST' && c.url.endsWith('/definitions'));
    expect(published?.body).toMatchObject({
      expectedLatest: 0,
      definition: {
        kind: 'StepFlow',
        metadata: { id: 'sammenlign-og-svar' },
        spec: { recipe: { title: { nb: 'Sammenlign og svar' } } },
      },
    });
    expect(calls.some((c) => c.url.includes('/operator/'))).toBe(false);
    const recipes = await section('Start fra en teknikk');
    const card = within(recipes)
      .getByRole('link', { name: 'Sammenlign og svar' })
      .closest('li') as HTMLElement;
    expect(within(card).getByText('Fra oss')).toBeTruthy();
  });
});

describe('Angre in Katalog', () => {
  const spec = (over: Partial<ServiceSpec>): ServiceSpec =>
    ({
      purpose: 'Svar',
      strategy: { id: 'rag', version: 1, config: {} },
      model: { primary: 'aivar/borealis-27b' },
      ...over,
    }) as ServiceSpec;

  it('removes only the tool it added and keeps one a colleague added since', () => {
    const before = spec({ tools: ['a@1'] });
    const undo = undoProposal(before, { kind: 'tools', refs: ['x@1'], labels: ['X'] });
    expect(undo(spec({ tools: ['a@1', 'x@1', 'y@1'] }))).toEqual({ tools: ['a@1', 'y@1'] });
  });

  it('puts the model back only while the model is still the one it chose', () => {
    const undo = undoProposal(spec({}), { kind: 'model', to: 'aivar/nora-70b' });
    expect(undo(spec({ model: { primary: 'aivar/nora-70b' } }))).toEqual({
      model: { primary: 'aivar/borealis-27b' },
    });
    expect(undo(spec({ model: { primary: 'openai/gpt-4.1' } }))).toEqual({});
  });

  it('removes only the source it added and keeps the rest of the knowledge settings', () => {
    const undo = undoProposal(spec({}), { kind: 'dataset', dataset: 'kudos' });
    const now = spec({
      knowledge: { datasets: [{ dataset: 'kudos' }, { dataset: 'lovdata' }], reranker: 'r' },
    });
    expect(undo(now)).toEqual({ knowledge: { datasets: [{ dataset: 'lovdata' }], reranker: 'r' } });
  });
});
