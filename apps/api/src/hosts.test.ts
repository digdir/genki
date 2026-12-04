import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { effectiveTheme, InMemoryDefinitionStore, SettingsRegistry } from '@genai/definitions';
import { envSecrets } from '@genai/kernel';
import { actorNames } from './actor-names.js';
import { createAdmin } from './admin.js';
import { createPlatform } from './composition.js';
import { appendVersion, InMemoryConfigEntryStore } from './config-store.js';
import { defaultReservedDomains, hostedStagesFrom, hostNotFoundType } from './hosts.js';
import {
  organisationInUseThemeId,
  organisationThemeId,
  organisationThemeKind,
  themeHash,
} from './themes.js';
import { InMemoryTenantApiKeys } from './routes/portal-routes.js';
import { digdir, fakeModels, files, other, principals, testService } from './testkit.js';

const layout = (secondary: { block: string }[] = []) => ({
  version: 1,
  zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary },
  profile: { assistantName: 'Klarspråkassistenten' },
});

const shown = {
  layout: layout(),
  menu: [
    { label: 'Om', page: 'om' },
    { label: { nb: 'Hjelp', en: 'Help' }, href: 'https://example.no/hjelp' },
  ],
  pages: [{ id: 'om', title: 'Om tjenesten', body: '# Om\n\nHei.' }],
};

const service = (id: string, iface?: unknown, tenant = digdir) => {
  const d = testService(id, tenant);
  return { ...d, spec: { ...d.spec, ...(iface ? { interface: iface } : {}) } };
};

const client = (spec: Record<string, unknown> = {}) => ({
  metadata: { name: 'Klarspråk' },
  spec: {
    service: 'klarsprak',
    kind: 'browser',
    channels: ['openai'],
    allowedOrigins: [],
    oidc: { clientId: 'klarsprak-host', redirectUris: ['https://ka.example.no/callback'] },
    hosted: true,
    hostnames: [{ hostname: 'ka.example.no' }],
    ...spec,
  },
});

const boot = async (
  options: {
    lockdown?: boolean;
    assistantHostname?: string;
    endpoints?: { issuer: string; altinnResource: string };
    platformLogin?: { clientId: string; audience: string };
  } = {},
) => {
  const keys = new InMemoryTenantApiKeys();
  const configEntries = new InMemoryConfigEntryStore();
  const platform = await createPlatform({
    catalogs: {
      models: fakeModels,
      knowledge: { endpoints: {}, datasets: [] },
      rerank: { endpoints: {}, rerankers: [] },
    },
    secrets: envSecrets({ FAKE_KEY: 'k' }),
    definitions: (p) => new InMemoryDefinitionStore(p),
    policy: { decide: async () => ({ allow: true }) },
    configurables: { store: configEntries },
    apiKeys: keys,
    hosting: {
      hostnames: new Map([
        ['ka.example.no', digdir],
        ['nynorsk.example.no', digdir],
        ['ola.example.no', other],
        ['assistant.genki-test.digdir.cloud', digdir],
        ['annen.genki-test.digdir.cloud', digdir],
        ['kunnskap.apps.genki-test.digdir.cloud', digdir],
        ['portal.genki-test.digdir.cloud', digdir],
        ['a.kunnskap.apps.genki-test.digdir.cloud', digdir],
      ]),
      reservedDomains: defaultReservedDomains,
      assistantHostname: options.assistantHostname,
    },
    ...(options.lockdown ? { lockdown: { configuredKeys: new Set<string>() } } : {}),
    ...(options.endpoints ? { endpoints: options.endpoints } : {}),
    ...(options.platformLogin ? { platformLogin: options.platformLogin } : {}),
    authenticate: async (request) => {
      const person =
        principals[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
      return person && { principal: person };
    },
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
    names: actorNames(configEntries),
  });
  const app = new Hono();
  platform.mount(app, admin);
  const call = (
    path: string,
    init: { method?: string; as?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.request(path, {
      method: init.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        'change-reason': 'Tar i bruk genkis vert',
        ...(init.as ? { authorization: `Bearer ${init.as}` } : {}),
        ...init.headers,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const publish = async (definition: unknown) =>
    platform.definitions.publish(definition, 'test', 'test', files);
  const saveClient = (id: string, body: unknown, as = 'kari', tenant = digdir) =>
    call(`/tenants/${tenant}/clients/${id}`, { method: 'PUT', as, body });
  return { admin, call, publish, saveClient, configEntries };
};

const errorsOf = async (res: Response) =>
  ((await res.json()) as { errors: { path: string; message: string }[] }).errors;

describe('the stage of each opened hostname', () => {
  it('reads host=stage pairs and drops an unknown stage', () => {
    expect([
      ...hostedStagesFrom({
        GENAI_HOSTED_HOSTNAME_STAGES:
          'Kunnskap.apps.genki.digdir.cloud=hostnames, ki.example.no=certificates,x.example.no=bound,=none',
      }),
    ]).toEqual([
      ['kunnskap.apps.genki.digdir.cloud', 'hostnames'],
      ['ki.example.no', 'certificates'],
    ]);
  });
});

describe('the assistant host', () => {
  it('shows a hosted service by its hostname, with its menu and pages, to anyone', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);

    const res = await call('/v1/hosts/KA.example.no');

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(await res.json()).toMatchObject({
      hostname: 'ka.example.no',
      tenant: digdir,
      service: 'klarsprak',
      environment: 'prod',
      name: 'Klarspråkassistenten',
      login: { clientId: 'klarsprak-host' },
      menu: shown.menu,
      pages: [{ id: 'om', title: 'Om tjenesten' }],
    });
    const page = await call('/v1/hosts/ka.example.no/pages/om');
    expect(await page.json()).toEqual(shown.pages[0]);
    expect((await call('/v1/hosts/ka.example.no/pages/finnes-ikke')).status).toBe(404);
  });

  it('tells anyone only what the page needs before login, and no layout, page body, registration id or version', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);

    const res = await call('/v1/hosts/ka.example.no');

    expect(await res.json()).toEqual({
      hostname: 'ka.example.no',
      tenant: digdir,
      service: 'klarsprak',
      environment: 'prod',
      name: 'Klarspråkassistenten',
      login: {
        issuer: null,
        clientId: 'klarsprak-host',
        audience: 'klarsprak-host',
        altinnResource: null,
      },
      languages: ['nb', 'en'],
      theme: null,
      icon: null,
      menu: shown.menu,
      pages: [{ id: 'om', title: 'Om tjenesten' }],
    });
  });

  it('gives a service without a theme Designsystemet’s default', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);

    expect(
      ((await (await call('/v1/hosts/ka.example.no')).json()) as { theme: unknown }).theme,
    ).toBe(null);
  });

  it('gives a prod host the organisation’s theme in use with the service’s own on top, as a stylesheet anyone can load and the shell’s sizes', async () => {
    const { call, publish, saveClient, configEntries } = await boot();
    await appendVersion(configEntries, {
      kind: organisationThemeKind,
      scope: digdir,
      id: organisationInUseThemeId,
      spec: {
        layer: {
          colors: { accent: '#1A6B3F' },
          colorScheme: 'light',
          shell: { mainMaxWidth: 960 },
        },
        from: 1,
      },
      deleted: false,
      by: 'kari',
      reason: 'Virksomheten får egne farger',
    });
    const own = { colors: { brand1: '#7A2E8E' }, shell: { primaryWidth: 300 } };
    expect((await publish(service('klarsprak', { ...shown, theme: own }))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);

    const { theme } = (await (await call('/v1/hosts/ka.example.no')).json()) as {
      theme: { css: string; colorScheme: string };
    };

    const hash = themeHash(effectiveTheme({ colors: { accent: '#1A6B3F' } }, own));
    expect(theme).toEqual({
      css: `/v1/themes/${hash}.css`,
      colorScheme: 'light',
      shell: { primaryWidth: 300, mainMaxWidth: 960 },
    });
    const css = await call(theme.css);
    expect(css.status).toBe(200);
    expect(await css.text()).toContain('--ds-');
  });

  it('gives Christmas decorations only to a host whose service turned them on', async () => {
    const { call, publish, saveClient } = await boot();
    const decorationsOf = async (theme: unknown) => {
      expect((await publish(service('klarsprak', { ...shown, theme }))).ok).toBe(true);
      expect((await saveClient('klarsprak-host', client())).status).toBe(200);
      const answer = (await (await call('/v1/hosts/ka.example.no')).json()) as {
        theme: { decorations?: unknown } | null;
      };
      return answer.theme?.decorations;
    };

    expect(await decorationsOf({ colorScheme: 'light' })).toBeUndefined();
    expect(await decorationsOf({ decorations: { christmas: false } })).toBeUndefined();
    expect(await decorationsOf({ decorations: { christmas: true, until: '2027-01-06' } })).toEqual({
      christmas: true,
      until: '2027-01-06',
    });
  });

  it('gives the service’s icon for the browser tab before login', async () => {
    const { call, publish, saveClient } = await boot();
    const icon = 'data:image/svg+xml;base64,PHN2Zy8+';
    expect((await publish(service('klarsprak', { ...shown, icon }))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);

    const res = await call('/v1/hosts/ka.example.no');

    expect(((await res.json()) as { icon: string | null }).icon).toBe(icon);
  });

  it('offers the languages the service answers in that the host has words for, bokmål when none', async () => {
    const { call, publish, saveClient } = await boot();
    const speaking = (languages: string[]) => {
      const d = service('klarsprak', shown);
      return { ...d, spec: { ...d.spec, languages } };
    };
    const offered = async (languages: string[]) => {
      expect((await publish(speaking(languages))).ok).toBe(true);
      expect((await saveClient('klarsprak-host', client())).status).toBe(200);
      return ((await (await call('/v1/hosts/ka.example.no')).json()) as { languages: string[] })
        .languages;
    };

    expect(await offered(['en', 'nb'])).toEqual(['en', 'nb']);
    expect(await offered(['nn', 'en'])).toEqual(['en']);
    expect(await offered(['nn'])).toEqual(['nb']);
  });

  it('answers the same 404 for every hostname that is not active', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await publish(service('nynorsk'))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);
    const bare = client({
      service: 'nynorsk',
      oidc: { clientId: 'nynorsk-host', redirectUris: ['https://nynorsk.example.no/callback'] },
      hostnames: [{ hostname: 'nynorsk.example.no' }],
    });
    expect((await saveClient('nynorsk-host', bare)).status).toBe(200);

    for (const name of [
      'ukjent.example.no',
      'nynorsk.example.no',
      'ola.example.no',
      'genki.digdir.cloud',
      '127.0.0.1',
      'ka.example.no/pages/finnes-ikke',
    ]) {
      const res = await call(`/v1/hosts/${name}`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({
        type: hostNotFoundType,
        title: 'Ingen tjeneste på dette vertsnavnet',
        status: 404,
      });
    }
  });

  it('a hostname without a published environment shows nothing', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const onTest = client({
      environments: ['prod', 'test'],
      hostnames: [{ hostname: 'ka.example.no', environment: 'test' }],
    });
    expect((await saveClient('klarsprak-host', onTest)).status).toBe(200);

    expect((await call('/v1/hosts/ka.example.no')).status).toBe(404);
  });

  it('reads the hostname from the path, never from a forged Host header', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);

    const forged = await call('/v1/hosts/ukjent.example.no', {
      headers: { host: 'ka.example.no', 'x-forwarded-host': 'ka.example.no' },
    });

    expect(forged.status).toBe(404);
  });

  it('names what a hosted client asks for at login: the issuer, its audience and the Altinn resource', async () => {
    const { call, publish, saveClient } = await boot({
      endpoints: {
        issuer: 'https://login.example.no',
        altinnResource: 'urn:altinn:resource:digdir-genai-platform',
      },
    });
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const withAudience = client({
      oidc: {
        clientId: 'klarsprak-host',
        audience: 'digdir:klarsprak',
        redirectUris: ['https://ka.example.no/auth/callback'],
      },
    });
    expect((await saveClient('klarsprak-host', withAudience)).status).toBe(200);

    expect(await (await call('/v1/hosts/ka.example.no')).json()).toMatchObject({
      login: {
        issuer: 'https://login.example.no',
        clientId: 'klarsprak-host',
        audience: 'digdir:klarsprak',
        altinnResource: 'urn:altinn:resource:digdir-genai-platform',
      },
    });
  });

  const loginEndpoints = {
    issuer: 'https://login.example.no',
    altinnResource: 'urn:altinn:resource:digdir-genai-platform',
  };

  it('a hosted Client without its own oidc logs in with the platform login client', async () => {
    const endpoints = loginEndpoints;
    const on = await boot({
      endpoints,
      platformLogin: { clientId: 'genki-platform-login', audience: 'digdir:genai' },
    });
    expect((await on.publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await on.saveClient('klarsprak-host', client({ oidc: undefined }))).status).toBe(200);
    expect(await (await on.call('/v1/hosts/ka.example.no')).json()).toMatchObject({
      login: {
        issuer: 'https://login.example.no',
        clientId: 'genki-platform-login',
        audience: 'digdir:genai',
        altinnResource: 'urn:altinn:resource:digdir-genai-platform',
      },
    });
  });

  it('a hosted Client without its own oidc draws nothing while the platform login is off', async () => {
    const off = await boot({ endpoints: loginEndpoints });
    expect((await off.publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await off.saveClient('klarsprak-host', client({ oidc: undefined }))).status).toBe(200);
    expect((await off.call('/v1/hosts/ka.example.no')).status).toBe(404);
  });

  it('genki’s own assistant hostname is the one name in its zones a hosted client may claim', async () => {
    const { call, publish, saveClient } = await boot({
      assistantHostname: 'assistant.genki-test.digdir.cloud',
    });
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const on = (hostname: string) =>
      client({
        oidc: { clientId: 'klarsprak-host', redirectUris: [`https://${hostname}/auth/callback`] },
        hostnames: [{ hostname }],
      });

    const elsewhere = await saveClient('klarsprak-host', on('annen.genki-test.digdir.cloud'));
    expect(elsewhere.status).toBe(400);
    expect((await errorsOf(elsewhere))[0]?.message).toMatch(/^hostname_not_allowed/);

    expect(
      (await saveClient('klarsprak-host', on('assistant.genki-test.digdir.cloud'))).status,
    ).toBe(200);
    expect((await call('/v1/hosts/assistant.genki-test.digdir.cloud')).status).toBe(200);
    expect((await call('/v1/hosts/annen.genki-test.digdir.cloud')).status).toBe(404);
  });

  it('genki’s own assistant hostname stays closed while no operator opens it to the tenant', async () => {
    const { call, publish, saveClient } = await boot({
      assistantHostname: 'assistant.genki-test.digdir.cloud',
    });
    expect((await publish(service('klarsprak', shown, other))).ok).toBe(true);
    const claim = client({
      oidc: {
        clientId: 'klarsprak-host',
        redirectUris: ['https://assistant.genki-test.digdir.cloud/auth/callback'],
      },
      hostnames: [{ hostname: 'assistant.genki-test.digdir.cloud' }],
    });

    const res = await saveClient('klarsprak-host', claim, 'ola', other);

    expect(res.status).toBe(400);
    expect((await errorsOf(res))[0]?.message).toMatch(/^hostname_not_allowed/);
    expect((await call('/v1/hosts/assistant.genki-test.digdir.cloud')).status).toBe(404);
  });

  it('a tenant cannot claim a hostname opened to another tenant', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown, other))).ok).toBe(true);

    const res = await saveClient('klarsprak-host', client(), 'ola', other);

    expect(res.status).toBe(400);
    expect((await errorsOf(res))[0]?.message).toMatch(/^hostname_not_allowed/);
    expect((await call('/v1/hosts/ka.example.no')).status).toBe(404);
  });
});

describe('names genki assigns in its own zone', () => {
  it('a service may take one label under apps. in genki’s zone once opened to it, and no other name there', async () => {
    const { publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const save = (hostname: string) =>
      saveClient('klarsprak-host', client({ hostnames: [{ hostname }] }));

    expect((await save('kunnskap.apps.genki-test.digdir.cloud')).status).toBe(200);
    for (const refused of [
      'portal.genki-test.digdir.cloud',
      'a.kunnskap.apps.genki-test.digdir.cloud',
    ]) {
      const res = await save(refused);
      expect(res.status, refused).toBe(400);
      expect((await errorsOf(res))[0]?.message).toMatch(/^hostname_not_allowed/);
    }
  });

  it('answers a hosted page for an assigned apps. name opened to the tenant', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const hostname = 'kunnskap.apps.genki-test.digdir.cloud';
    expect((await saveClient('klarsprak-host', client({ hostnames: [{ hostname }] }))).status).toBe(
      200,
    );

    const res = await call(`/v1/hosts/${hostname}`);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ tenant: digdir, service: 'klarsprak' });
    expect((await call(`/v1/hosts/${hostname}/pages/om`)).status).toBe(200);
  });

  it('answers the same 404 for an apps. name no operator has opened', async () => {
    const { call, publish, saveClient } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const opened = 'kunnskap.apps.genki-test.digdir.cloud';
    expect(
      (await saveClient('klarsprak-host', client({ hostnames: [{ hostname: opened }] }))).status,
    ).toBe(200);

    const res = await call('/v1/hosts/annet.apps.genki-test.digdir.cloud');

    expect(res.status).toBe(404);
    expect((await res.json()) as { type: string }).toMatchObject({
      type: 'urn:genai:problem:host-not-found',
    });
  });
});

describe('a service’s interface (/v1/models/{id}/interface)', () => {
  it('a person of the tenant reads the interface the service runs, and no one else does', async () => {
    const { call, publish } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await publish(service('nynorsk'))).ok).toBe(true);

    const own = await call('/v1/models/klarsprak__default/interface', { as: 'kari' });
    expect(own.status).toBe(200);
    expect(own.headers.get('cache-control')).toBe('private, no-store');
    expect(await own.json()).toEqual({ ...shown, theme: null, blocks: {}, looks: null });

    const otherTenant = await call('/v1/models/klarsprak__default/interface', { as: 'ola' });
    expect(otherTenant.status).toBe(404);
    expect(await otherTenant.json()).toMatchObject({ error: { code: 'model_not_found' } });
    const unknown = await call('/v1/models/finnes-ikke__default/interface', { as: 'kari' });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: 'model_not_found' } });
    expect((await call('/v1/models/klarsprak__default/interface')).status).toBe(401);
    const bare = await call('/v1/models/nynorsk__default/interface', { as: 'kari' });
    expect(bare.status).toBe(404);
    expect(await bare.json()).toMatchObject({ error: { code: 'interface_not_found' } });
  });

  it('answers the effective theme of the version each environment runs, as a stylesheet path, never the raw layer', async () => {
    const { call, publish, configEntries } = await boot();
    const organisation = (id: string, spec: unknown) =>
      appendVersion(configEntries, {
        kind: organisationThemeKind,
        scope: digdir,
        id,
        spec,
        deleted: false,
        by: 'kari',
        reason: 'Virksomheten får egne farger',
      });
    const inUse = { colors: { accent: '#1A6B3F' }, colorScheme: 'light' as const };
    const tested = { colors: { accent: '#7A2E8E' }, colorScheme: 'dark' as const };
    await organisation(organisationThemeId, tested);
    await organisation(organisationInUseThemeId, { layer: inUse, from: 1 });
    const first = { colors: { brand1: '#2B5B84' } };
    const second = { colors: { brand2: '#8A5A00' } };
    expect((await publish(service('klarsprak', { ...shown, theme: first }))).ok).toBe(true);
    const added = await call(`/tenants/${digdir}/services/klarsprak/environments`, {
      method: 'POST',
      as: 'kari',
      body: { name: 'test' },
    });
    expect(added.status).toBe(201);
    expect((await publish(service('klarsprak', { ...shown, theme: second }))).ok).toBe(true);
    const themeIn = async (headers: Record<string, string>) => {
      const res = await call('/v1/models/klarsprak__default/interface', { as: 'kari', headers });
      expect(res.status).toBe(200);
      return ((await res.json()) as { theme: unknown }).theme;
    };

    expect(await themeIn({})).toEqual({
      css: `/v1/themes/${themeHash(effectiveTheme(inUse, first))}.css`,
      colorScheme: 'light',
      shell: {},
    });
    expect(await themeIn({ 'GenAI-Environment': 'test' })).toEqual({
      css: `/v1/themes/${themeHash(effectiveTheme(tested, second))}.css`,
      colorScheme: 'dark',
      shell: {},
    });
  });

  it('answers a null theme for a service on Digdir’s default', async () => {
    const { call, publish } = await boot();
    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    const res = await call('/v1/models/klarsprak__default/interface', { as: 'kari' });
    expect(((await res.json()) as { theme: unknown }).theme).toBeNull();
  });
});

describe('the interface catalogue', () => {
  it('refuses a block the catalogue does not know', async () => {
    const { publish } = await boot();

    const published = await publish(service('klarsprak', { layout: layout([{ block: 'map' }]) }));

    expect(published.ok ? [] : published.errors).toEqual([
      {
        path: 'spec.interface.layout.zones.secondary[0].block',
        message: 'unknown interface block map',
      },
    ]);
  });

  it('reports a refused block together with a missing dataset', async () => {
    const { publish } = await boot();
    const searching = service('klarsprak', { layout: layout([{ block: 'map' }]) });

    const published = await publish({
      ...searching,
      spec: {
        ...searching.spec,
        strategy: { id: 'rag-single-shot', version: 1, config: { generate: true } },
        knowledge: { datasets: [] },
      },
    });

    expect(published.ok ? [] : published.errors.map((e) => e.path)).toEqual([
      'spec.interface.layout.zones.secondary[0].block',
      'spec.strategy',
    ]);
  });

  it('keeps a host’s own x- block until genki’s host draws the service, and then refuses it', async () => {
    const { publish, saveClient } = await boot();
    const own = service('klarsprak', { layout: layout([{ block: 'x-ka-glossary' }]) });
    expect((await publish(own)).ok).toBe(true);

    const hosting = await saveClient('klarsprak-host', client());
    expect(hosting.status).toBe(400);
    expect((await errorsOf(hosting))[0]?.path).toBe('spec.hosted');

    expect((await publish(service('klarsprak', shown))).ok).toBe(true);
    expect((await saveClient('klarsprak-host', client())).status).toBe(200);
    expect((await publish(own)).ok).toBe(false);
  });
});

describe('hosted clients in lockdown', () => {
  const ready = async () => {
    const booted = await boot({ lockdown: true });
    expect((await booted.publish(service('klarsprak', shown))).ok).toBe(true);
    const markHosted = (id: string, as = 'operator') =>
      booted.call(`/tenants/${digdir}/clients/${id}/hosted`, {
        method: 'PUT',
        as,
        body: { hosted: true, hostnames: [{ hostname: 'ka.example.no' }] },
      });
    return { ...booted, markHosted };
  };

  it('in lockdown only a platform operator can mark a client hosted, and it is audited', async () => {
    const { admin, call, saveClient, markHosted } = await ready();
    const plain = client({
      hosted: undefined,
      hostnames: undefined,
      allowedOrigins: ['https://ka.example.no'],
    });
    expect((await saveClient('klarsprak-host', plain)).status).toBe(200);

    expect((await saveClient('klarsprak-host', client())).status).toBe(403);
    const asTenant = await markHosted('klarsprak-host', 'kari');
    expect(asTenant.status).toBe(403);

    const asOperator = await markHosted('klarsprak-host', 'operator');
    expect(asOperator.status).toBe(200);
    expect(await asOperator.json()).toMatchObject({
      definition: { spec: { hosted: true, allowedOrigins: ['https://ka.example.no'] } },
    });
    expect(
      (await admin.audit(digdir))
        .filter((a) => a.action === 'platform.client.hosted')
        .map(({ outcome, target, reason }) => ({ outcome, target, reason })),
    ).toEqual([
      {
        outcome: 'rejected',
        target: `client:${digdir}/klarsprak-host`,
        reason: 'Tar i bruk genkis vert',
      },
      {
        outcome: 'applied',
        target: `client:${digdir}/klarsprak-host`,
        reason: 'Tar i bruk genkis vert',
      },
    ]);
    expect((await call('/v1/hosts/ka.example.no')).status).toBe(200);
  });

  it('in lockdown the tenant keeps editing a hosted client but cannot unhost it or move its client id', async () => {
    const { saveClient, markHosted } = await ready();
    expect(
      (
        await saveClient(
          'klarsprak-host',
          client({
            hosted: undefined,
            hostnames: undefined,
            allowedOrigins: ['https://ka.example.no'],
          }),
        )
      ).status,
    ).toBe(200);
    const hosted = await markHosted('klarsprak-host', 'operator');
    expect(hosted.status).toBe(200);

    expect(
      (await saveClient('klarsprak-host', client({ channels: ['openai', 'mcp'] }))).status,
    ).toBe(200);
    const moved = client({
      oidc: { clientId: 'annen-klient', redirectUris: ['https://ka.example.no/callback'] },
    });
    expect((await saveClient('klarsprak-host', moved)).status).toBe(403);
    const unhosted = client({
      hosted: undefined,
      hostnames: undefined,
      allowedOrigins: ['https://ka.example.no'],
    });
    expect((await saveClient('klarsprak-host', unhosted)).status).toBe(403);
  });

  it('marking a client hosted needs the client to exist', async () => {
    const { markHosted } = await ready();
    const res = await markHosted('finnes-ikke', 'operator');
    expect(res.status).toBe(404);
  });
});
