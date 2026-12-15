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

const recording = (withOwnRecipe = false) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { person: {} } },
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

const open = async (path: string, withOwnRecipe = false) => {
  const recorded = recording(withOwnRecipe);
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

describe('Katalog v3 overview', () => {
  it('keeps cards for a type with 12 items or fewer', async () => {
    await open('#/building-blocks?type=tool');
    const tools = await section('Verktøy');
    expect(within(tools).queryByRole('table')).toBeNull();
  });
});

describe('Katalog v3 detail', () => {
  it('says what a step does once, and which recipes use it', async () => {
    await open('#/building-blocks/step/retrieve%401');
    expect(await screen.findByRole('heading', { level: 1, name: 'Søk' })).toBeTruthy();
    expect(screen.getAllByText(/Planlegger søk og henter tekstbiter/)).toHaveLength(1);
    const used = await section('Brukes i teknikker');
    expect(within(used).getAllByRole('link').length).toBeGreaterThan(0);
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
    const { calls } = await open('#/building-blocks/step/documents%401', true);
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
    await open('#/building-blocks/technique/svar-med-kilder', true);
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
});

describe('«Bruk i en tjeneste»', () => {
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
