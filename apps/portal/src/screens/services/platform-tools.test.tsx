// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { exampleDatasets, mockFetch, serviceTemplate } from '../../mock';
import { kari } from '../../test-utils';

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
  window.localStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});
afterEach(cleanup);

interface Start {
  strategy?: string;
  datasets?: string[];
  tools?: string[];
  flags?: Record<string, true>;
  english?: true;
  /** The tool listing answers 404, as an API from before the listing does during a deploy. */
  noListing?: true;
}

/** A mock API whose new-service template uses the strategy, datasets and tools given. */
const platform = ({
  strategy = 'single-call',
  datasets = [],
  tools = [],
  flags,
  english,
  noListing,
}: Start) => {
  const drafts: { tools: string[] }[] = [];
  const base = mockFetch(undefined, undefined, undefined, exampleDatasets, {
    features: {
      ...(flags ? { flags: { tenant: flags } } : {}),
      ...(english ? { preferences: { language: 'en' as const } } : {}),
    },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    // No recipe, so the new service page starts from the template and its strategy.
    if (flags && /\/step-flows\/techniques$/.test(url)) return Response.json({ recipes: [] });
    if (noListing && /\/definitions\/tools$/.test(url))
      return Response.json({ error: 'not found' }, { status: 404 });
    const template = /\/tenants\/([^/]+)\/definitions\/template\?kind=Service$/.exec(url);
    if (template) {
      const definition = serviceTemplate(decodeURIComponent(template[1] ?? ''));
      definition.spec.strategy = {
        id: strategy,
        version: 1,
        config: strategy === 'agent-loop' ? { instructions: 'Svar kort.' } : { instructions: '' },
      };
      definition.spec.knowledge.datasets = datasets.map((dataset) => ({ dataset })) as never;
      definition.spec.tools = tools as never;
      return Response.json({ definition });
    }
    if ((init?.method ?? 'GET') === 'PUT' && /\/draft$/.test(url) && init?.body)
      drafts.push(
        (JSON.parse(String(init.body)) as { definition: { spec: { tools: string[] } } }).definition
          .spec,
      );
    return base(input, init);
  };
  return { fetch, drafts };
};

const login = async () => {
  const auth = mockAnsattporten(kari);
  await auth.login();
  return auth;
};

/** The Verktøy section of Oppsett, where the tool pickers live. */
const toolsSection = async () =>
  (await screen.findByRole('heading', { level: 2, name: 'Verktøy' }, { timeout: 40_000 })).closest(
    'section',
  ) as HTMLElement;

/** Starts a new service on the new service page and opens Katalog under Verktøy. */
const openV3 = async (fetch: typeof globalThis.fetch) => {
  const auth = await login();
  window.location.hash = '#/services/new';
  render(<App auth={auth} fetch={fetch} live />);
  const tools = await toolsSection();
  const add = within(tools).queryByRole('button', { name: 'Legg til fra Katalog' });
  if (add?.getAttribute('aria-expanded') === 'false') fireEvent.click(add);
  await within(tools).findByPlaceholderText('Søk i Katalog');
  return tools;
};

const names = [
  'Fakta om kildene',
  'Fakta om tjenesten',
  'Statens organisasjon',
  'Statsregnskapet',
  'Stortinget',
];

describe('platform tools in the builder', { timeout: 90_000 }, () => {
  it('offers the platform tools in the Verktøy picker on the new service page', async () => {
    const { fetch, drafts } = platform({ strategy: 'agent-loop', flags: {} });
    const auth = await login();
    window.location.hash = '#/services/new';
    render(<App auth={auth} fetch={fetch} live />);
    const box = (
      await within(await toolsSection()).findByPlaceholderText('Søk i Katalog', undefined, {
        timeout: 40_000,
      })
    ).closest('.v3-setup-catalog') as HTMLElement;
    const group = await within(box).findByRole('list', { name: 'Plattformverktøy' });

    const sourceFacts = within(group).getByRole('button', { name: 'Legg til Fakta om kildene' });
    expect(sourceFacts.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.getElementById(sourceFacts.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('Legg til en dokumentsamling under Kunnskap først.');
    fireEvent.click(within(group).getByRole('button', { name: 'Legg til Statens organisasjon' }));
    await waitFor(() => expect(drafts.at(-1)?.tools).toEqual(['state-organisation@1']));
    expect(await screen.findByRole('button', { name: 'Fjern Statens organisasjon' })).toBeTruthy();
  });

  it.each([
    ['single-call', 'state-organisation@1', 'Statens organisasjon', 'Brukes ikke av Ett steg'],
    [
      'agent-loop',
      'source-facts@1',
      'Fakta om kildene',
      'Legg til en dokumentsamling under Kunnskap først.',
    ],
  ])(
    'shows why a chosen platform tool cannot be used on the new service page (%s, %s)',
    async (strategy, ref, name, reason) => {
      const { fetch } = platform({ strategy, tools: [ref], flags: {} });
      await openV3(fetch);

      const row = (await screen.findByRole('button', { name: `Fjern ${name}` })).closest(
        '.v3-setup-row',
      ) as HTMLElement;
      expect(within(row).getByText(reason)).toBeTruthy();
    },
  );

  it('names a platform tool by its name under Avansert › Verktøy on the new service page', async () => {
    const { fetch } = platform({
      strategy: 'agent-loop',
      tools: ['state-organisation@1'],
      flags: {},
    });
    await openV3(fetch);
    window.location.hash = window.location.hash.replace(/\/setup.*$/, '/advanced/tools');
    // Oppsett has a Verktøy heading too, so wait for Avansert first.
    await screen.findByRole('navigation', { name: 'Avanserte innstillinger' });
    await screen.findByRole('heading', { level: 2, name: 'Verktøy' });

    const remove = await screen.findByRole(
      'button',
      { name: 'Fjern Statens organisasjon' },
      { timeout: 20_000 },
    );
    expect(remove.closest('li')?.textContent).toContain('Enhetene under eller over');
    expect(window.location.hash).toMatch(/\/advanced\/tools$/);
  });

  it('points source facts at Kunnskap in the tool editor on the new service page', async () => {
    const { fetch } = platform({
      strategy: 'agent-loop',
      tools: ['source-facts@1'],
      flags: {},
    });
    await openV3(fetch);
    window.location.hash = window.location.hash.replace(/\/setup.*$/, '/advanced/tools');
    // Oppsett has a Verktøy heading too, so wait for Avansert first.
    await screen.findByRole('navigation', { name: 'Avanserte innstillinger' });
    await screen.findByRole('heading', { level: 2, name: 'Verktøy' });
    fireEvent.click(screen.getByRole('button', { name: 'Legg til verktøy' }));

    const editorRow = (
      await screen.findByRole('button', { name: 'Fjern verktøyet Fakta om kildene' })
    ).closest('.item-row') as HTMLElement;
    expect(
      within(editorRow).getByText('Legg til en dokumentsamling under Kunnskap først.'),
    ).toBeTruthy();
  });

  it("does not offer a platform tool in the new service page's picker on a strategy that cannot use it", async () => {
    const { fetch } = platform({ strategy: 'single-call', flags: {} });
    const tools = await openV3(fetch);
    const search = await within(tools).findByPlaceholderText('Søk i Katalog');
    const box = search.closest('.v3-setup-catalog') as HTMLElement;
    expect(within(box).queryByRole('list', { name: 'Plattformverktøy' })).toBeNull();
    for (const name of names)
      expect(within(box).queryByRole('button', { name: `Legg til ${name}` })).toBeNull();

    fireEvent.change(search, { target: { value: '.' } });
    expect(await within(box).findByRole('list', { name: 'Verktøy' })).toBeTruthy();
  });
});
