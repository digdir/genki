// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { mockAnsattporten } from '../auth';
import { strategyRoutes } from '../mock/strategies';
import { go, kari } from '../test-utils';

const zero = { inputTokens: 0, outputTokens: 0, requests: 0, costMicroNok: 0 };

const emptyPlatform: typeof fetch = async (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const path = url.replace(/^(\/api)+/, '').split('?')[0] ?? '';
  const body = (() => {
    const served = strategyRoutes(path);
    if (served) return served;
    if (path.endsWith('/overview'))
      return {
        services: [],
        recentTasks: [],
        usageThisMonth: zero,
        qualityWarnings: [],
        review: { pendingToolChanges: 0, failedTasksLastDay: 0 },
      };
    if (path.endsWith('/usage'))
      return {
        from: '',
        to: '',
        priced: true,
        totals: zero,
        daily: [],
        byService: [],
        byModel: [],
      };
    if (/^\/tenants\/[^/]+\/services$/.test(path)) return { data: [] };
    if (/^\/tenants\/[^/]+\/service-drafts$/.test(path)) return { data: [] };
    if (path.endsWith('/definitions')) return { data: [] };
    if (path.endsWith('/building-blocks')) return { data: [] };
    if (path.endsWith('/audit')) return { data: [] };
    if (path.endsWith('/access')) return { services: [], keys: [] };
    if (path.endsWith('/tasks')) return { data: [], total: 0 };
    if (path.endsWith('/clients'))
      return {
        clients: [],
        endpoints: { chat: ['POST /api/conversations'], mcp: ['/api/mcp'] },
        oidc: {},
      };
    if (path.endsWith('/api-keys')) return { keys: [] };
    if (path.endsWith('/integrations'))
      return { connections: [], traces: { enabled: false, content: false } };
    if (path === '/datasets') return { datasets: [] };
    if (/^\/tenants\/[^/]+\/datasets$/.test(path)) return { data: [] };
    if (path.endsWith('/catalog') || path.endsWith('/pipelines')) return { data: [] };
    if (path === '/settings') return { data: [] };
    if (path === '/models')
      return { data: [{ id: 'foundry-openai/gpt-4.1', residency: 'eu', capabilities: [] }] };
    if (path === '/shared-services') return { data: [] };
    if (path.endsWith('/playground/options'))
      return {
        services: [],
        models: [
          { id: 'foundry-openai/gpt-4.1', name: 'GPT-4.1', dataLocation: 'eu', status: 'allowed' },
        ],
        datasets: [],
        skills: [],
        blocks: [],
        testSets: [],
        quota: { usedPercent: 0 },
      };
    if (path.endsWith('/assistant/turns'))
      return {
        turnId: 'trn_live',
        status: 'completed',
        message: 'Jeg har lest beskrivelsen. Hva skal tjenesten svare på?',
        proposals: [],
        usage: { tokens: 120, budgetLeftToday: 199880, dailyBudget: 200000 },
      };
    return {};
  })();
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
};

const kaDefinition = {
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: '991825827', id: 'kunnskapsassistenten', name: 'Kunnskapsassistenten' },
  spec: {
    purpose: 'Svar med kilder fra offentlige rapporter i Kudos',
    audience: ['employees'],
    riskClass: 'limited',
    variants: [{ id: 'default', aliases: [{ name: 'ka' }] }],
    output: { kind: 'answer', withSources: true },
    strategy: {
      id: 'agent-loop',
      version: 1,
      config: { budget: { searches: 4, reads: 6, readChars: 12000 } },
    },
    knowledge: { datasets: [{ dataset: 'digdir/kudos' }] },
    model: { primary: 'foundry-openai/gpt-4o-2m-tps', residency: 'global' },
    exposure: { chat: true, mcp: true, openai: true, rest: true },
  },
};

const kaPlatform: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  if (/\/(share|address)-requests$/.test(url.split('?')[0] ?? ''))
    return json({ availableTo: '*', operatorOnly: false, data: [] });
  if (/\/tenants\/[^/]+\/services$/.test(url.split('?')[0] ?? ''))
    return json({
      data: [
        {
          id: 'kunnskapsassistenten',
          name: 'Kunnskapsassistenten',
          purpose: 'Svar med kilder fra offentlige rapporter i Kudos',
          outputKind: 'answer',
          channels: ['chatOwn', 'api', 'mcp'],
          latestVersion: 1,
          status: 'active',
          statusReason: null,
          updatedAt: '2026-10-07T07:35:43.346Z',
          updatedBy: 'platform:seed',
          runsThisWeek: 3,
        },
      ],
    });
  if (url.endsWith('/definitions'))
    return json({ data: [{ kind: 'Service', id: 'kunnskapsassistenten', latestVersion: 1 }] });
  if (url.endsWith('/definitions/services/kunnskapsassistenten')) {
    const latest = {
      kind: 'Service',
      id: 'kunnskapsassistenten',
      version: 1,
      publishedBy: 'platform:seed',
      publishedAt: '2026-10-07T07:35:43.346Z',
      reason: 'local configuration',
      definition: kaDefinition,
    };
    return json({ latest, versions: [latest] });
  }
  if (url.endsWith('/services/kunnskapsassistenten/environments'))
    return json({
      latestVersion: 1,
      environments: [{ name: 'prod', version: 1, followsPublishes: true, previousVersion: null }],
    });
  return emptyPlatform(input, init);
};

/** The empty platform with service drafts kept, which answers 404 for a service never published. */
const withDrafts = (): typeof fetch => {
  const drafts = new Map<string, { definition: unknown; files: unknown; revision: number }>();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.replace(/^(\/api)+/, '').split('?')[0] ?? '';
    const draft = /^\/tenants\/[^/]+\/services\/([^/]+)\/draft$/.exec(path)?.[1];
    if (draft && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { definition: unknown; files: unknown };
      const saved = { ...body, revision: (drafts.get(draft)?.revision ?? 0) + 1 };
      drafts.set(draft, saved);
      return json(saved);
    }
    if (draft) return json(drafts.get(draft) ?? null);
    const published = /^\/tenants\/[^/]+\/definitions\/services\/([^/]+)$/.exec(path)?.[1];
    if (published && drafts.has(published)) return json({ status: 404, title: 'Not found' }, 404);
    return emptyPlatform(input, init);
  };
};

const renderLive = async (path: string, fetch: typeof globalThis.fetch = emptyPlatform) => {
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = path;
  return render(<App auth={auth} fetch={fetch} live />);
};

beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

describe('live mode shows only platform data', () => {
  it('keeps example ingestions and changes off Oversikt on a fresh platform', async () => {
    await renderLive('#/overview');

    await screen.findByRole('heading', { level: 1, name: 'Oversikt' });
    expect(await screen.findByText('0 av 4 steg er gjort')).toBeTruthy();
    expect(screen.queryByText('Nettsidene til Testetaten')).toBeNull();
    expect(screen.queryByText('Ola Nordmann')).toBeNull();
  });

  it('lists no example services on a fresh platform', async () => {
    await renderLive('#/services');

    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText('Rapportassistenten')).toBeNull();
    expect(screen.queryByText('Søknadsuttrekk')).toBeNull();
  });

  it('shows no example people, groups or dataset access under Tilgang', async () => {
    await renderLive('#/access');

    await screen.findByRole('tab', { name: 'Tjenester' });
    for (const name of ['Mona Hauge', 'Per Hansen', 'Ahmed Ali'])
      expect(screen.queryByText(name)).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Dokumentsamlinger' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Grupper' })).toBeNull();
  });

  it('Tilgang shows no person count in live mode when Altinn has not answered with people', async () => {
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const withService: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = url.split('?')[0] ?? '';
      if (path.endsWith('/access/people'))
        return json(
          { title: 'Altinn did not answer', status: 503, code: 'altinn_unavailable' },
          503,
        );
      if (path.endsWith('/access/services')) return json({ services: [] });
      if (/\/tenants\/[^/]+\/services$/.test(path))
        return json({
          data: [
            {
              id: 'svar',
              name: 'Svartjenesten',
              purpose: '',
              outputKind: 'answer',
              channels: [],
              latestVersion: 1,
              status: 'active',
              statusReason: null,
              lifecycle: 'active',
              updatedAt: null,
              updatedBy: null,
              runsThisWeek: 0,
            },
          ],
        });
      return emptyPlatform(input, init);
    };
    await renderLive('#/access/services', withService);

    const list = await screen.findByRole('list', { name: 'Tjenester' });
    const row = await within(list).findByText('Svartjenesten');
    expect(row.closest('li')?.textContent).toContain('Alle med «Bruke tjenester»');
    expect(screen.queryByText(/\d+ personer?\b/)).toBeNull();
  });

  it('Tilgang lists active services first with their own names, and archived ones last and marked', async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    const summary = (id: string, name: string, lifecycle: string) => ({
      id,
      name,
      purpose: '',
      outputKind: 'answer',
      channels: [],
      latestVersion: 1,
      status: 'active',
      statusReason: null,
      lifecycle,
      updatedAt: null,
      updatedBy: null,
      runsThisWeek: 0,
    });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = url.split('?')[0] ?? '';
      if (path.endsWith('/access'))
        return json({
          services: [
            {
              id: 'gammel',
              name: 'Gammel agent (faithful)',
              publicName: 'gammel',
              requirement: {},
            },
            { id: 'svar', name: 'Svartjenesten (faithful)', publicName: 'svar', requirement: {} },
          ],
          keys: [],
        });
      if (path.endsWith('/access/services')) return json({ services: [] });
      if (path.endsWith('/services'))
        return json({
          data: [
            summary('gammel', 'Gammel agent', 'archived'),
            summary('svar', 'Svartjenesten', 'active'),
          ],
        });
      return emptyPlatform(input, init);
    };
    await renderLive('#/access/services', fetch);

    const list = await screen.findByRole('list', { name: 'Tjenester' });
    await within(list).findByText('Svartjenesten');
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.querySelector('.service-access-name')?.textContent)).toEqual([
      'Svartjenesten',
      'Gammel agent',
    ]);
    expect(within(rows[1] as HTMLElement).getByText('Arkivert')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).queryByText('Arkivert')).toBeNull();
    expect(screen.queryByText(/faithful/)).toBeNull();
  });

  it('shows no service limit column in live mode, since limits cannot be stored', async () => {
    const used = { inputTokens: 100, outputTokens: 50, requests: 2, costMicroNok: 1000 };
    const withUsage: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.split('?')[0]?.endsWith('/usage')
        ? new Response(
            JSON.stringify({
              from: '2026-12-01',
              to: '2026-12-02',
              priced: true,
              totals: used,
              daily: [
                {
                  date: '2026-12-01',
                  usage: used,
                  byService: { svar: used },
                  byModel: {},
                },
              ],
              byService: [{ service: 'svar', title: 'Svartjenesten', usage: used }],
              byModel: [],
            }),
            { headers: { 'content-type': 'application/json' } },
          )
        : emptyPlatform(input, init);
    };
    await renderLive('#/usage', withUsage);

    const row = (await screen.findByRole('rowheader', { name: /Svartjenesten/ })).closest(
      'tr',
    ) as HTMLElement;
    expect(within(row).queryByText('Kan ikke settes ennå')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: /Grense/ })).toBeNull();
  });

  it('does not show the example no-access page in live mode', async () => {
    await renderLive('#/access?view=no-access');

    await screen.findByRole('tab', { name: 'Tjenester' });
    expect(screen.queryByText(/Erik Strand/)).toBeNull();
  });

  it('shows no example systems or frontends', async () => {
    await renderLive('#/developer/systems');

    await screen.findByRole('heading', { level: 1, name: 'Integrasjoner' });
    expect(screen.queryByText('Saksbehandlingssystemet')).toBeNull();
    go('#/developer/frontends');
    expect(await screen.findByText('Ingen egne løsninger er registrert')).toBeTruthy();
  });

  it('reads the change log from the audit log instead of showing example entries', async () => {
    await renderLive('#/log?tab=changes');

    expect(await screen.findByText('Ingen endringer ennå')).toBeTruthy();
    expect(screen.queryByText('Ola Nordmann')).toBeNull();
  });

  it('shows the empty state for workflows and document collections', async () => {
    await renderLive('#/developer/step-flows');
    expect(await screen.findByText('Ingen arbeidsflyter ennå')).toBeTruthy();
    cleanup();

    await renderLive('#/datasets');
    expect(await screen.findByText('Ingen dokumentsamlinger ennå')).toBeTruthy();
  });

  it('exports from the platform and offers no example targets in settings', async () => {
    await renderLive('#/developer/settings');

    expect(await screen.findByText('0 definisjoner, 0 innstillinger')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Tjeneste' })).toBeNull();
  });

  it('live mode opens the builder with the assistant', async () => {
    await renderLive('#/services/new', withDrafts());

    await screen.findByRole('heading', { level: 2, name: 'Grunnleggende' });
    const panel = screen.getByRole('complementary', { name: 'Byggeassistent' });
    fireEvent.change(within(panel).getByLabelText('Skriv til assistenten'), {
      target: { value: 'Svar på spørsmål om permisjon' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'Send' }));
    expect(await within(panel).findByText('Svar på spørsmål om permisjon')).toBeTruthy();
    expect(
      await within(panel.querySelector('.assistant-log') as HTMLElement).findByText(
        /Hva skal tjenesten svare på\?/,
        {},
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Da setter jeg opp/)).toBeNull();
    expect(screen.getByRole('region', { name: 'Formål og målgruppe' })).toBeTruthy();
  });

  it('opens Avansert of a published service at its address', async () => {
    await renderLive('#/services/kunnskapsassistenten/advanced/yaml', kaPlatform);

    expect(await screen.findByRole('textbox', { name: 'Oppsettet som YAML' })).toBeTruthy();
    expect(window.location.hash).toBe('#/services/kunnskapsassistenten/advanced/yaml');
  });

  it('lists Kunnskapsassistenten from the platform definitions', async () => {
    await renderLive('#/services', kaPlatform);

    expect(await screen.findByText('Kunnskapsassistenten')).toBeTruthy();
    expect(screen.getByText('Svar med kilder fra offentlige rapporter i Kudos')).toBeTruthy();
    expect(screen.queryByText('Rapportassistenten')).toBeNull();
  });

  it('shows the real model, knowledge and how Kunnskapsassistenten is exposed', async () => {
    await renderLive('#/services/kunnskapsassistenten/channels', kaPlatform);

    expect((await screen.findAllByText('/api/mcp')).length).toBeGreaterThan(0);
    expect(window.location.hash).toBe('#/services/kunnskapsassistenten/advanced/channels');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'API-nøkler og kanaler' }),
    ).toBeTruthy();
    expect(screen.getByLabelText('Offentlig navn')).toBeTruthy();
    go('#/services/kunnskapsassistenten');
    expect(await screen.findByRole('heading', { level: 2, name: 'I bruk' })).toBeTruthy();
    expect((await screen.findAllByText(/gpt-4o-2m-tps/)).length).toBeGreaterThan(0);
    expect(await screen.findByText(/digdir\/kudos/)).toBeTruthy();
    expect(screen.queryByText(/Qwen|Borealis/)).toBeNull();
  });
});

const serviceWith = (strategy: Record<string, unknown>): typeof fetch => {
  const definition = { ...kaDefinition, spec: { ...kaDefinition.spec, strategy } };
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith('/definitions/services/kunnskapsassistenten')) {
      const latest = {
        kind: 'Service',
        id: 'kunnskapsassistenten',
        version: 1,
        publishedBy: 'platform:seed',
        publishedAt: '2026-10-07T07:35:43.346Z',
        reason: 'local configuration',
        definition,
      };
      return new Response(JSON.stringify({ latest, versions: [latest] }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    return kaPlatform(input, init);
  };
};

describe('live service page', () => {
  it('shows Kunnskapsassistenten as an agent with its budget, not as a step flow', async () => {
    await renderLive('#/services/kunnskapsassistenten/how-it-works', kaPlatform);

    fireEvent.click(await screen.findByRole('button', { name: 'Bytt arbeidsmåte' }));
    expect(
      await screen.findByRole('heading', { level: 3, name: 'Agent (søker selv)' }),
    ).toBeTruthy();
    fireEvent.click(await screen.findByLabelText('Vis avanserte innstillinger'));
    expect((screen.getByLabelText(/Flest søk/) as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText(/Flest dokumenter som leses/) as HTMLInputElement).value).toBe(
      '6',
    );
    expect((screen.getByLabelText(/Flest tegn som leses/) as HTMLInputElement).value).toBe('12000');
    expect(screen.queryByText(/Fast arbeidsflyt/, { selector: 'h3' })).toBeNull();
    expect(screen.queryByText(/Ukjent stegtype/)).toBeNull();
  });

  it.each([
    [
      { id: 'single-call', version: 1, config: { instructions: 'Svar kort.', temperature: 0.2 } },
      'Ett steg',
      'Temperatur',
      '0,2',
    ],
    [
      { id: 'rag-single-shot', version: 1, config: { generate: false, topK: 12 } },
      'Ett søk og ett svar',
      'Treff når den bare søker',
      '12',
    ],
    [
      { id: 'agent-loop', version: 1, config: { maxIterations: 5 } },
      'Agent (søker selv)',
      'Flest runder',
      '5',
    ],
    [
      { id: 'step-flow', version: 1, config: { flow: 'fact-checker@1' } },
      'Fast arbeidsflyt',
      'Arbeidsflyt',
      'fact-checker@1 (ikke publisert hos virksomheten)',
    ],
    [
      {
        id: 'remote-agent',
        version: 1,
        config: { endpoint: { url: 'https://motor.example.no/turn', residency: 'eu' } },
      },
      'Egen motor',
      'Adresse',
      'https://motor.example.no/turn',
    ],
  ])('maps strategy %#: %s', async (strategy, name, field, value) => {
    await renderLive('#/services/kunnskapsassistenten/advanced/how', serviceWith(strategy));

    fireEvent.click(
      await screen.findByRole('button', { name: /^Bytt (arbeidsmåte|arbeidsflyt)$/ }),
    );
    expect(await screen.findByRole('heading', { level: 3, name })).toBeTruthy();
    expect(screen.queryByText(`${strategy.id}@1`)).toBeNull();
    expect(
      ((await screen.findByLabelText(new RegExp(`^${field}`))) as HTMLInputElement).value,
    ).toBe(value);
  });

  it('says in the service builder that the chosen model ignores temperature', async () => {
    const strategy = { id: 'single-call', version: 1, config: { temperature: 0.2 } };
    const base = serviceWith(strategy);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return new URL(url, 'http://x').pathname.endsWith('/models')
        ? new Response(
            JSON.stringify({
              data: [
                {
                  id: 'foundry-openai/gpt-4o-2m-tps',
                  residency: 'global',
                  capabilities: [],
                  parameters: { temperature: { mode: 'unsupported' } },
                },
              ],
            }),
            { headers: { 'content-type': 'application/json' } },
          )
        : base(input, init);
    };
    await renderLive('#/services/kunnskapsassistenten/setup/how', fetch);

    fireEvent.click(await screen.findByRole('button', { name: 'Bytt arbeidsmåte' }));
    expect(await screen.findByText(/støtter ikke temperatur/)).toBeTruthy();
  });

  it.each(['', '/channels', '/versions', '/log'])(
    'has no assistant or dead panel at %s',
    async (path) => {
      await renderLive(`#/services/kunnskapsassistenten${path}`, kaPlatform);

      await screen.findByRole('tablist', { name: /^Faner for/ });
      expect(screen.queryByRole('complementary', { name: 'Byggeassistent' })).toBeNull();
      expect(screen.queryByText(/KI-assistenten som setter opp tjenesten/)).toBeNull();
      expect(screen.queryByText(/Prøvekjøring fra portalen er ikke koblet til/)).toBeNull();
      expect(screen.queryByRole('link', { name: 'Slik fungerer tjenesten' })).toBeNull();
    },
  );
});

describe('a member without rights in live mode', () => {
  const rightless = {
    name: 'Erik Strand',
    organisations: [{ orgNumber: '999888777', name: 'Testetaten', actions: [] }],
  };
  const withMe =
    (me: Record<string, unknown>): typeof fetch =>
    async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.replace(/^(\/api)+/, '').split('?')[0] === '/me'
        ? new Response(JSON.stringify(me), { headers: { 'content-type': 'application/json' } })
        : emptyPlatform(input, init);
    };
  const renderRightless = async (path: string, fetch: typeof globalThis.fetch = emptyPlatform) => {
    const auth = mockAnsattporten(rightless);
    await auth.login();
    window.location.hash = path;
    return render(<App auth={auth} fetch={fetch} live />);
  };

  it('sends a member without rights from Profil to what to ask for and how, not to giving a colleague access', async () => {
    await renderRightless('#/profile');
    const ask = await screen.findByRole('link', { name: 'Slik ber du om tilgang' });
    expect(ask.getAttribute('href')).toBe('#/access');
    window.location.hash = '#/access';
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Du har ikke tilgang ennå' }),
    ).toBeTruthy();
    expect(screen.getByText('Legge til i katalogen')).toBeTruthy();
    expect(screen.getByText(/bruke virksomhetens hemmeligheter/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gi en kollega tilgang' })).toBeNull();
  });

  it('names who adds people to the Entra ID group when the platform knows it', async () => {
    await renderRightless(
      '#/access',
      withMe({ rightsFrom: 'entra-groups', accessContact: 'Plattformteamet i Digdir' }),
    );
    expect(
      await screen.findByText(
        'Du får tilgang når du legges til i en gruppe i Entra ID. Be Plattformteamet i Digdir om å legge deg til.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Altinn/)).toBeNull();
  });

  it('points to Kontakt Digdir when no one is named for the Entra ID group', async () => {
    await renderRightless('#/access', withMe({ rightsFrom: 'entra-groups' }));
    const contact = await screen.findByRole('link', { name: 'Kontakt Digdir' });
    expect(contact.getAttribute('href')).toBe('#/contact');
    expect(screen.queryByText(/Altinn/)).toBeNull();
  });
});
