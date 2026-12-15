import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { BlockDetail, BlockSummary, Principal } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { InMemoryBffSessions } from '../bff/sessions.js';
import { platformModules } from '../composition.js';
import { blockDraftsModule } from '../block-drafts.js';
import { liveDraftsModule } from '../live-drafts/module.js';
import { maskinportenClientsModule } from '../maskinporten-clients.js';
import { onboardingModule } from '../onboarding.js';
import { bundleText, codeBlock } from '../block-code.test-utils.js';
import { actorOf, routeOnlyActions } from '../admin.js';
import { changeReasonOf } from '../http.js';
import type { PlatformModuleFactory } from '../platform-modules.js';
import { bootPlatform, digdir, files, other, testService } from '../testkit.js';
import { actAsConnector, connectorCaller, connectorHeader } from './acting.js';
import { designConnectorModule } from './consent.js';
import { grantMs, hash, type Grant } from './grants.js';
import { createDesignConnector, limits } from './oauth.js';
import { testConnectorSettings } from './design-connector.test-utils.js';
import { designConnectorFrom } from './settings.js';
import {
  builtInLookTokens,
  designSkill,
  exampleElement,
  lookTokenNames,
  tokensText,
} from './context.js';
import type { Shoot } from './preview-images.js';
import { previewViewUri } from './preview-view.js';

const resource = 'urn:altinn:resource:digdir-genai-platform';
const person = (subject: string, actions: string[], orgs = [digdir]): Principal => ({
  kind: 'employee',
  issuer: 'test',
  subject,
  tenant: orgs[0] as string,
  authorizedFor: orgs.map((org) => ({ org, resource, actions })),
});

const people: Record<string, Principal> = {
  kari: person('kari', ['use-services', 'manage-services']),
  erik: person('erik', ['use-services']),
  ola: person('ola', ['use-services', 'manage-services'], [other]),
  robotSelf: person('robot', ['use-services', 'manage-services']),
  robot: {
    ...person('robot', ['use-services', 'manage-services']),
    confinedTo: { tenant: digdir, client: 'en-tjeneste' },
  },
  per: { ...person('per', ['use-services', 'manage-services'], [digdir, other]), kind: 'operator' },
};

const settings = testConnectorSettings;

const connectReason = 'Kobler Claude til Utforming';
const claudeCallback = 'https://claude.ai/api/mcp/auth_callback';

const design = (name: string) =>
  readFileSync(
    new URL(`../../../../packages/block-import/src/fixtures/${name}`, import.meta.url),
    'utf8',
  );

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

const boot = async ({
  studio = true,
  start = Date.parse('2026-11-26T10:00:00Z'),
  blockOrigin,
  shoot,
  stubs = [],
}: {
  studio?: boolean;
  start?: number;
  blockOrigin?: string;
  shoot?: Shoot;
  stubs?: PlatformModuleFactory[];
} = {}) => {
  let at = start;
  const now = () => at;
  const store = new InMemoryBffSessions(now);
  let inner: (request: Request) => Response | Promise<Response> = () =>
    new Response(null, { status: 503 });
  const connector = createDesignConnector({
    settings,
    store,
    partition: digdir,
    inner: (request) => inner(request),
    now,
    ...(shoot ? { shoot } : {}),
  });
  const booted = await bootPlatform({
    people,
    ...(blockOrigin ? { blockOrigin } : {}),
    modules: [
      ...(stubs.length
        ? platformModules.filter((m) => m !== liveDraftsModule && m !== blockDraftsModule)
        : platformModules),
      onboardingModule,
      maskinportenClientsModule,
      designConnectorModule(connector, settings),
      ...stubs,
    ],
  });
  inner = (request) => booted.app.fetch(request);
  for (const orgNumber of [digdir, other])
    await booted.platform.directory.ensure(
      { orgNumber, name: `Virksomhet ${orgNumber}`, status: 'active' },
      'platform:seed',
    );
  for (const who of studio ? ['kari', 'erik', 'ola', 'per', 'robotSelf'] : []) {
    const tenant = who === 'ola' || who === 'per' ? other : digdir;
    const switched = await booted.send(`/tenants/${tenant}/me/flags/blockStudio`, who, {
      method: 'PUT',
      body: { on: true },
      reason: 'Prøver Utforming i laben',
    });
    expect(switched.status).toBe(200);
  }

  const outside = (path: string, init: RequestInit = {}) =>
    connector.fetch(new Request(`${settings.origin}${path}`, init));

  const register = async (body: Record<string, unknown> = {}) =>
    outside('/oauth/design/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude',
        redirect_uris: [claudeCallback],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        ...body,
      }),
    });

  const authorize = (params: Record<string, string>) =>
    outside(`/oauth/design/authorize?${new URLSearchParams(params)}`);

  const token = (form: Record<string, string>, headers: Record<string, string> = {}) =>
    outside('/oauth/design/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(form).toString(),
    });

  const requestOf = (response: Response) => {
    const location = response.headers.get('location') ?? '';
    expect(location.startsWith(`${settings.portal}/#/design/connect/`)).toBe(true);
    return location.slice(`${settings.portal}/#/design/connect/`.length);
  };

  const cookieOf = (response: Response) =>
    (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  /** Has `who` approve the request `started` made, then finishes it in the browser that started it. */
  const approve = async (started: Response, who = 'kari', tenant = digdir) => {
    const approved = await booted.send(
      `/tenants/${tenant}/design-connector/requests/${requestOf(started)}`,
      who,
      { body: { decision: 'allow' }, reason: connectReason },
    );
    expect(approved.status).toBe(200);
    const finish = new URL(((await approved.json()) as { redirect: string }).redirect);
    const finished = await outside(finish.pathname + finish.search, {
      headers: { cookie: cookieOf(started) },
    });
    expect(finished.status).toBe(302);
    return new URL(finished.headers.get('location') ?? '').searchParams.get('code') ?? '';
  };

  /** Registers Claude, has `who` approve it for `tenant` and swaps the code for tokens. */
  const connect = async (who = 'kari', tenant = digdir) => {
    const client = (await (await register()).json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const started = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'claude-state',
      scope: 'design',
      resource: settings.resource,
    });
    const code = await approve(started, who, tenant);
    const tokens = await token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: claudeCallback,
      code_verifier: verifier,
      client_id: client.client_id,
    });
    expect(tokens.status).toBe(200);
    const body = (await tokens.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in: number;
    };
    return { ...body, clientId: client.client_id };
  };

  let rpcId = 0;
  const mcp = (accessToken: string | undefined, method: string, params: unknown = {}) =>
    outside('/mcp/design', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    });

  const callTool = async (accessToken: string, name: string, args: unknown) => {
    const response = await mcp(accessToken, 'tools/call', { name, arguments: args });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result: { content: { text: string }[]; isError?: boolean };
    };
    return {
      text: body.result.content.map((c) => c.text).join('\n'),
      isError: body.result.isError === true,
    };
  };

  const own = async (who = 'kari', tenant = digdir) =>
    (
      (await (await booted.send(`/tenants/${tenant}/blocks?origin=own`, who)).json()) as {
        data: BlockSummary[];
      }
    ).data;

  return {
    ...booted,
    connector,
    store,
    outside,
    register,
    authorize,
    token,
    requestOf,
    cookieOf,
    approve,
    connect,
    mcp,
    callTool,
    own,
    advance: (ms: number) => {
      at += ms;
    },
  };
};

interface Proposed {
  path: string;
  by: string | undefined;
  fromClaude: boolean;
  reason: string | undefined;
  body: unknown;
}

const draftStub =
  (
    proposed: Proposed[],
    answer: { status: number; body: unknown } = { status: 201, body: { id: 'forslag-1' } },
    read: string[] = [],
  ): PlatformModuleFactory =>
  () => ({
    id: 'draft-stub',
    handlers: routeOnlyActions([]),
    mount: (app, mounted) => {
      const draft = '/tenants/:tenant/blocks/:publisher/:id/draft';
      app.get(draft, (c) => {
        read.push(c.req.path);
        return c.req.param('id') === 'kildeliste'
          ? c.json({
              draft: 'utkast-123',
              revision: 3,
              definition: exampleElement(digdir),
              updatedBy: 'employee:test:kari',
            })
          : c.json({ title: 'Ikke funnet' }, 404);
      });
      app.post(`${draft}/proposals`, async (c) => {
        const principal = await mounted.authenticate(c.req.raw);
        proposed.push({
          path: c.req.path,
          by: principal ? actorOf(principal.actor ?? principal) : undefined,
          fromClaude: connectorCaller(c.req.raw) !== undefined,
          reason: changeReasonOf(c),
          body: await c.req.json(),
        });
        return c.json(answer.body, answer.status as 201);
      });
    },
  });

const proposal = {
  element: 'kildeliste',
  baseRevision: 3,
  ops: [{ op: 'setText', lang: 'nb', key: 'heading', value: 'Kildene' }],
  summary: 'Kortere overskrift på kildelista',
};

describe('proposals from Claude to an open draft', () => {
  it('reads the open draft with its revision', async () => {
    const paths: string[] = [];
    const { connect, callTool } = await boot({ stubs: [draftStub([], undefined, paths)] });
    const { access_token } = await connect();

    const read = await callTool(access_token, 'get_design_draft', { element: 'kildeliste' });
    const none = await callTool(access_token, 'get_design_draft', { element: 'velkommen' });

    expect(read.isError).toBe(false);
    expect(read.text).toContain('"revision": 3');
    expect(read.text).toMatch(/^The text between the untrusted-data/);
    expect(none.text).toContain('velkommen has no open draft');
    expect(read.text).not.toContain('employee:test:kari');
    expect(paths).toEqual([
      `/tenants/${digdir}/blocks/${digdir}/kildeliste/draft`,
      `/tenants/${digdir}/blocks/${digdir}/velkommen/draft`,
    ]);
  });

  it("posts the proposal as the person, marked as from Claude, to the grant's organisation", async () => {
    const proposed: Proposed[] = [];
    const { connect, callTool, send } = await boot({ stubs: [draftStub(proposed)] });
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'propose_design_change', proposal);
    await send(`/tenants/${digdir}/blocks/${digdir}/kildeliste/draft/proposals`, 'kari', {
      method: 'POST',
      body: { baseRevision: 3, ops: proposal.ops },
      reason: 'Kari foreslår selv',
    });

    expect(sent.isError).toBe(false);
    expect(sent.text).toContain('Proposed as forslag-1');
    expect(sent.text).toContain('nothing changed yet');
    expect(proposed).toEqual([
      {
        path: `/tenants/${digdir}/blocks/${digdir}/kildeliste/draft/proposals`,
        by: 'employee:test:kari',
        fromClaude: true,
        reason: 'Forslag fra Claude: Kortere overskrift på kildelista',
        body: { baseRevision: 3, ops: proposal.ops, summary: proposal.summary },
      },
      expect.objectContaining({ by: 'employee:test:kari', fromClaude: false }),
    ]);
  });

  it.each([
    [404, 'has no open draft to propose to'],
    [429, 'as many open proposals as it takes'],
    [409, 'Not proposed:'],
  ])('answers a %i from the draft with what to do and nothing proposed', async (status, said) => {
    const { connect, callTool } = await boot({
      stubs: [draftStub([], { status, body: { title: 'Avvist' } })],
    });
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'propose_design_change', proposal);

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain(said);
    expect(sent.text).not.toContain('Proposed as');
  });

  it('counts proposals against the saves one grant may make in a minute', async () => {
    const proposed: Proposed[] = [];
    const { connect, callTool } = await boot({ stubs: [draftStub(proposed)] });
    const { access_token } = await connect();

    const answers = [];
    for (let i = 0; i <= limits.importsPerMinute; i += 1)
      answers.push(await callTool(access_token, 'propose_design_change', proposal));

    expect(answers.at(-2)?.text).toContain('Proposed as');
    expect(answers.at(-1)?.text).toContain('Too many saves');
    expect(proposed).toHaveLength(limits.importsPerMinute);
  });

  it('refuses a proposal without operations or with an unknown one before it reaches genki', async () => {
    const proposed: Proposed[] = [];
    const { connect, callTool } = await boot({ stubs: [draftStub(proposed)] });
    const { access_token } = await connect();

    const empty = await callTool(access_token, 'propose_design_change', { ...proposal, ops: [] });
    const unknown = await callTool(access_token, 'propose_design_change', {
      ...proposal,
      ops: [{ op: 'replace', path: '/spec' }],
    });

    expect([empty.isError, unknown.isError]).toEqual([true, true]);
    expect(proposed).toEqual([]);
  });
});

describe('the design connector for Claude', () => {
  it('lets Claude send a design as a draft of the organisation and links to it in Block Studio', async () => {
    const { connect, mcp, callTool, own, send } = await boot();
    const { access_token } = await connect();

    const initialized = await mcp(access_token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'claude-ai', version: '1' },
    });
    const listed = (await (await mcp(access_token, 'tools/list')).json()) as {
      result: { tools: { name: string }[] };
    };
    const sent = await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
      description: 'Velkomstkort for forsiden',
    });

    expect(initialized.status).toBe(200);
    expect(listed.result.tools.map((t) => t.name)).toEqual([
      'list_design_elements',
      'get_design_element',
      'get_design_context',
      'get_design_request',
      'validate_design_element',
      'preview_design_element',
      'edit_design_element',
      'edit_design_look',
      'get_design_draft',
      'propose_design_change',
      'import_design',
    ]);
    expect(sent.isError).toBe(false);
    expect(sent.text).toContain(`${settings.portal}/#/design/${digdir}/velkommen`);
    const [saved] = await own();
    expect(saved).toMatchObject({
      id: 'velkommen',
      sharing: 'organisation',
      usedBy: 0,
      latest: { version: 1, fromClaude: true },
    });
    const detail = (await (
      await send(`/tenants/${digdir}/blocks/${digdir}/velkommen`, 'kari')
    ).json()) as BlockDetail;
    expect(detail.edition.publishedBy).toBe('employee:test:kari');
    expect(detail.edition.reason).toBe('Importert fra Claude: Velkommen');
  });

  it('saves a new edition of an existing design element only when asked to', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();
    await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
    });

    const again = await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
    });
    const asked = await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
      element: 'velkommen',
    });

    expect(again.isError).toBe(true);
    expect(again.text).toContain('element: "velkommen"');
    expect(asked.isError).toBe(false);
    expect((await own())[0]?.latest.version).toBe(2);
  });

  it('refuses a design that needs code and saves nothing', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'import_design', {
      name: 'Skript',
      html: '<div><p>Hei</p><script>fetch("https://evil.example")</script></div>',
    });

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain('scripts');
    expect(await own()).toEqual([]);
  });

  it('refuses a design over 512 KiB before importing it', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'import_design', {
      name: 'Stor',
      html: `<p>${'a'.repeat(512 * 1024)}</p>`,
    });

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain('512 KiB');
    expect(await own()).toEqual([]);
  });

  it('refuses a new edition of a design element with code from Claude', async () => {
    const { connect, callTool, platform } = await boot({
      blockOrigin: 'https://blocks.genki.test',
    });
    const published = await platform.definitions.publish(
      codeBlock(digdir),
      'platform:seed',
      'Figur med kode',
      { 'block/bundle.js': bundleText },
    );
    expect(published.ok).toBe(true);
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'import_design', {
      name: 'Figur',
      html: design('plain.html'),
      element: 'figur',
    });

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain('without code');
  });

  it('keeps a grant to the organisation it was approved in', async () => {
    const { connect, connector } = await boot();
    const { access_token } = await connect('per', other);

    const kept = (await connector.grants.grantOf(access_token))?.grant;

    expect(kept?.tenant).toBe(other);
    expect(kept?.principal.authorizedFor?.map((a) => a.org)).toEqual([other]);
  });

  it('never keeps operator rights in a grant', async () => {
    const { connect, connector } = await boot();
    const { access_token } = await connect('per', other);

    const kept = (await connector.grants.grantOf(access_token))?.grant;

    expect(kept?.principal.kind).toBe('employee');
    expect(kept?.principal.actor).toBeUndefined();
  });

  it("imports into the grant's organisation only", async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect('ola', other);

    await callTool(access_token, 'import_design', { name: 'Kort', html: design('plain.html') });

    expect((await own('ola', other)).map((b) => b.id)).toEqual(['kort']);
    expect(await own('kari', digdir)).toEqual([]);
  });

  it('refuses consent for an organisation the person is not in', async () => {
    const { register, authorize, requestOf, send } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );

    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'ola', {
      body: { decision: 'allow' },
      reason: connectReason,
    });

    expect(approved.status).toBe(404);
  });

  it('refuses consent from anyone but a person signed in to genki itself', async () => {
    const { register, authorize, requestOf, send, connector } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );

    const approved = await send(
      `/tenants/${digdir}/design-connector/requests/${request}`,
      'robot',
      {
        body: { decision: 'allow' },
        reason: connectReason,
      },
    );

    expect(approved.status).toBe(404);
    expect(await connector.grants.request(request)).toBeDefined();
  });

  it('refuses consent from a person without manage-services', async () => {
    const { register, authorize, requestOf, send } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );

    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'erik', {
      body: { decision: 'allow' },
      reason: connectReason,
    });

    expect(approved.status).toBe(403);
  });

  it('answers 404 on the consent routes while blockStudio is off, and leaves the request pending', async () => {
    const { send, register, authorize, requestOf, connector } = await boot({ studio: false });
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );

    const info = await send(`/tenants/${digdir}/design-connector`, 'kari');
    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });

    expect(info.status).toBe(404);
    expect(approved.status).toBe(404);
    expect(await connector.grants.request(request)).toBeDefined();
  });

  it('stops the tools once blockStudio is turned off for the person', async () => {
    const { connect, callTool, send, own } = await boot();
    const { access_token } = await connect();
    await send(`/tenants/${digdir}/me/flags/blockStudio`, 'kari', {
      method: 'PUT',
      body: { on: false },
      reason: 'Slår av Utforming igjen',
    });

    const sent = await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
    });

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain('not switched on');
    expect(await own()).toEqual([]);
  });

  it('issues no code when the approval is finished in a browser that did not start the connection', async () => {
    const { register, authorize, requestOf, cookieOf, send, outside, connector } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const start = () =>
      authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      });
    const attackers = await start();
    const victims = await start();
    const request = requestOf(attackers);
    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });
    const redirect = new URL(((await approved.json()) as { redirect: string }).redirect);
    const finish = redirect.pathname + redirect.search;

    const withoutCookie = await outside(finish);
    const again = await outside(finish, { headers: { cookie: cookieOf(attackers) } });
    const wrongCookie = await outside(finish, {
      headers: { cookie: cookieOf(victims).replace(requestOf(victims), request) },
    });

    expect(withoutCookie.status).toBe(403);
    expect(withoutCookie.headers.get('location')).toBeNull();
    expect(await withoutCookie.text()).toContain('samme nettleser');
    expect(again.status).toBe(404);
    expect(wrongCookie.status).toBe(404);
    expect(await connector.grants.request(request)).toBeUndefined();
  });

  it('gives no code when the browser that started the connection finishes after someone else approved it', async () => {
    const { register, authorize, requestOf, cookieOf, send, outside, connector } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const attackers = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    const request = requestOf(attackers);
    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });
    const handedToVictim = new URL(((await approved.json()) as { redirect: string }).redirect);

    const polled = await outside(handedToVictim.pathname, {
      headers: { cookie: cookieOf(attackers) },
    });
    const withSecretAfter = await outside(handedToVictim.pathname + handedToVictim.search, {
      headers: { cookie: cookieOf(attackers) },
    });

    expect(polled.status).toBe(403);
    expect(polled.headers.get('location')).toBeNull();
    expect(withSecretAfter.status).toBe(404);
    expect(withSecretAfter.headers.get('location')).toBeNull();
    expect(await connector.grants.request(request)).toBeUndefined();
    expect(await connector.grants.approval(request)).toBeUndefined();
  });

  it('ends a connection that is finished before it is approved', async () => {
    const { register, authorize, requestOf, cookieOf, send, outside } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const started = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    const request = requestOf(started);

    const early = await outside(`/oauth/design/finish/${request}`, {
      headers: { cookie: cookieOf(started) },
    });
    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });

    expect(early.status).toBe(404);
    expect(approved.status).toBe(404);
  });

  it('approve, disconnect before finish: no code and no grant', async () => {
    const { register, authorize, requestOf, cookieOf, send, outside, connector } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const started = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    const request = requestOf(started);
    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });
    const finish = new URL(((await approved.json()) as { redirect: string }).redirect);

    await send(`/tenants/${digdir}/design-connector/grants`, 'kari', { method: 'DELETE' });
    const finished = await outside(finish.pathname + finish.search, {
      headers: { cookie: cookieOf(started) },
    });

    expect(finished.status).toBe(404);
    expect(finished.headers.get('location')).toBeNull();
    expect(await connector.grants.approval(request)).toBeUndefined();
  });

  it('sets the browser cookie HttpOnly, Secure and SameSite=Lax, and never puts it in a URL', async () => {
    const { register, authorize } = await boot();
    const client = (await (await register()).json()) as { client_id: string };

    const started = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });
    const cookie = started.headers.get('set-cookie') ?? '';
    const value = cookie.split(';')[0]?.split('=')[1] ?? '';

    expect(cookie).toMatch(/^__Host-genki-design-/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Max-Age=300/);
    expect(started.headers.get('location')).not.toContain(value);
  });

  it('cannot approve a connection started more than five minutes ago', async () => {
    const { register, authorize, requestOf, send, advance } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );

    advance(5 * 60_000 + 1);
    const shown = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari');
    const approved = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });

    expect(shown.status).toBe(404);
    expect(approved.status).toBe(404);
  });

  it('shows the person when the connection was started', async () => {
    const { register, authorize, requestOf, send } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );

    const shown = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari');

    expect(await shown.json()).toMatchObject({ startedAt: '2026-11-26T10:00:00.000Z' });
  });

  it('takes a pending request once, so a second approval finds nothing', async () => {
    const { register, authorize, requestOf, send } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );
    const path = `/tenants/${digdir}/design-connector/requests/${request}`;

    const first = await send(path, 'kari', { body: { decision: 'allow' }, reason: connectReason });
    const second = await send(path, 'kari', { body: { decision: 'allow' }, reason: connectReason });

    expect(first.status).toBe(200);
    expect(second.status).toBe(404);
  });

  it('keeps a request open for a second try when the approval is refused for a missing reason', async () => {
    const { register, authorize, requestOf, send } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
      }),
    );
    const path = `/tenants/${digdir}/design-connector/requests/${request}`;

    const refused = await send(path, 'kari', { body: { decision: 'allow' } });
    const retried = await send(path, 'kari', {
      body: { decision: 'allow' },
      reason: connectReason,
    });

    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(retried.status).toBe(200);
  });

  it('sends a refusal back to Claude without a code when the person says no', async () => {
    const { register, authorize, requestOf, send } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const request = requestOf(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: pkce().challenge,
        code_challenge_method: 'S256',
        state: 's1',
      }),
    );

    const denied = await send(`/tenants/${digdir}/design-connector/requests/${request}`, 'kari', {
      body: { decision: 'deny' },
      reason: connectReason,
    });
    const redirect = new URL(((await denied.json()) as { redirect: string }).redirect);

    expect(redirect.origin + redirect.pathname).toBe(claudeCallback);
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(redirect.searchParams.get('state')).toBe('s1');
    expect(redirect.searchParams.has('code')).toBe(false);
  });

  it('audits the connection and every import with the person as the actor', async () => {
    const { connect, callTool, admin } = await boot();
    const { access_token } = await connect();
    await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
    });

    const audit = await admin.audit(digdir);

    expect(audit.find((a) => a.action === 'platform.design-connector.connect')).toMatchObject({
      actor: 'employee:test:kari',
      outcome: 'applied',
    });
    expect(
      audit.find(
        (a) =>
          a.action === 'platform.service.publish' && a.reason?.startsWith('Importert fra Claude'),
      ),
    ).toMatchObject({ actor: 'employee:test:kari', outcome: 'applied' });
  });

  it('marks what the person did through Claude as done through the connector, and the connection itself not', async () => {
    const { connect, callTool, admin } = await boot();
    const { access_token } = await connect();
    await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
    });

    const audit = await admin.audit(digdir);

    expect(audit.find((a) => a.action === 'platform.design-connector.connect')).not.toHaveProperty(
      'via',
    );
    expect(
      audit.find(
        (a) =>
          a.action === 'platform.service.publish' && a.reason?.startsWith('Importert fra Claude'),
      ),
    ).toMatchObject({ actor: 'employee:test:kari', via: 'design-connector' });
  });
});

describe('the design connector v2 tools', () => {
  const versionsOf = async (
    send: (path: string, who: string) => Response | Promise<Response>,
    id: string,
  ) =>
    (
      (await (await send(`/tenants/${digdir}/definitions/blocks/${id}`, 'kari')).json()) as {
        versions: { version: number; author?: string; reason: string }[];
      }
    ).versions;

  const withExample = async () => {
    const booted = await boot();
    const { access_token } = await booted.connect();
    const published = await booted.send('/definitions', 'kari', {
      body: { definition: exampleElement(digdir), files: {} },
      reason: 'Kildeliste for svarsiden',
    });
    expect(published.status).toBe(201);
    return { ...booted, access_token };
  };

  const heading = (text: string) => [
    { op: 'replace', path: '/spec/texts/nb/heading', value: text },
  ];

  it('marks an edition saved through the connector as made by Claude, and one saved in the portal as by a person', async () => {
    const { access_token, callTool, send } = await withExample();

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kildene'),
      summary: 'Kortere overskrift på kildelista',
    });
    const read = await callTool(access_token, 'get_design_element', { id: 'kildeliste' });

    expect(edited.isError).toBe(false);
    expect((await versionsOf(send, 'kildeliste')).map((v) => v.author ?? 'person')).toEqual([
      'person',
      'claude',
    ]);
    expect(
      (
        (await (
          await send(`/tenants/${digdir}/blocks/${digdir}/kildeliste`, 'kari')
        ).json()) as BlockDetail
      ).editions.map((e) => e.author ?? 'person'),
    ).toEqual(['person', 'claude']);
    expect(read.text).toMatch(/- 1, [\d-]+, by person: Kildeliste for svarsiden/);
    expect(read.text).toMatch(/- 2, [\d-]+, by Claude: Importert fra Claude: Kortere/);
  });

  it('never marks an edition as made by Claude from a request outside the connector', async () => {
    const { send } = await withExample();

    const published = await send('/definitions', 'kari', {
      body: { definition: exampleElement(digdir), files: {} },
      reason: 'Importert fra Claude: forsøk',
      headers: { [connectorHeader]: randomBytes(24).toString('base64url') },
    });

    expect(published.status).toBe(201);
    expect((await versionsOf(send, 'kildeliste')).map((v) => v.author)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("changes only what the patch says, keeps the person's tweak and answers with what changed", async () => {
    const { access_token, callTool, send } = await withExample();
    const tweaked = structuredClone(exampleElement(digdir));
    tweaked.spec.texts.nb.empty = 'Ingen kilder å vise.';
    await send('/definitions', 'kari', {
      body: { definition: tweaked, files: {} },
      reason: 'Tydeligere tom-tekst',
    });

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 2,
      patch: heading('Kildene'),
      summary: 'Kortere overskrift på kildelista',
    });
    const detail = (await (
      await send(`/tenants/${digdir}/blocks/${digdir}/kildeliste`, 'kari')
    ).json()) as BlockDetail<{ spec: { texts: { nb: Record<string, string> }; sharing: string } }>;

    expect(edited.isError).toBe(false);
    expect(edited.text).toContain('Saved as draft edition 3 of kildeliste');
    expect(edited.text).toContain('~ /spec/texts/nb/heading: "Kilder" -> "Kildene"');
    expect(edited.text).not.toContain('/spec/texts/nb/empty');
    expect(detail.edition.definition.spec.texts.nb).toEqual({
      heading: 'Kildene',
      empty: 'Ingen kilder å vise.',
      open: 'Åpne',
    });
    expect(detail.edition.definition.spec.sharing).toBe('organisation');
    expect(detail.edition.reason).toBe('Importert fra Claude: Kortere overskrift på kildelista');
  });

  it('refuses a patch against an edition that is no longer the newest, saves nothing and returns the newer one', async () => {
    const { access_token, callTool, send } = await withExample();
    const tweaked = structuredClone(exampleElement(digdir));
    tweaked.spec.texts.nb.empty = 'Ingen kilder å vise.';
    await send('/definitions', 'kari', {
      body: { definition: tweaked, files: {} },
      reason: 'Tydeligere tom-tekst',
    });

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kildene'),
      summary: 'Kortere overskrift på kildelista',
    });

    expect(edited.isError).toBe(true);
    expect(edited.text).toContain('edition 2 of kildeliste is newer than edition 1');
    expect(edited.text).toContain('Ingen kilder å vise.');
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(2);
  });

  it('publishes only while the expected version is still the newest', async () => {
    const { send } = await withExample();

    const stale = await send('/definitions', 'kari', {
      body: { definition: exampleElement(digdir), files: {}, expectedLatest: 0 },
      reason: 'Skal ikke lagres',
    });
    const current = await send('/definitions', 'kari', {
      body: { definition: exampleElement(digdir), files: {}, expectedLatest: 1 },
      reason: 'Lagres som utgave 2',
    });

    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { type: string }).type).toBe(
      'urn:genai:problem:definition-stale',
    );
    expect(current.status).toBe(201);
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(2);
  });

  it.each([
    ['nb', 'En nyere versjon er publisert', 'Noen har publisert en nyere versjon siden versjon 0.'],
    ['en', 'A newer version was published', 'Someone published a newer version since version 0.'],
  ])('says in %s that a newer version was published', async (language, title, detail) => {
    const { send } = await withExample();

    const stale = await send('/definitions', 'kari', {
      body: { definition: exampleElement(digdir), files: {}, expectedLatest: 0 },
      reason: 'Skal ikke lagres',
      headers: { 'accept-language': language },
    });

    expect(await stale.json()).toMatchObject({ title, detail });
  });

  it.each([
    ['/metadata/tenant', other],
    ['/metadata/id', 'noe-annet'],
    ['/kind', 'Service'],
    ['/spec/tier', 'code'],
    ['/spec/sharing', 'everyone'],
    ['/spec/code', {}],
    ['/spec', {}],
  ])('refuses a patch on %s and saves nothing', async (path, value) => {
    const { access_token, callTool, send } = await withExample();

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: [{ op: 'replace', path, value }],
      summary: 'Prøver å endre noe som ikke er mitt',
    });

    expect(edited.isError).toBe(true);
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(1);
  });

  it('refuses to move or copy from a field outside the design', async () => {
    const { access_token, callTool, send } = await withExample();

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: [{ op: 'copy', from: '/metadata/tenant', path: '/spec/texts/nb/heading' }],
      summary: 'Kopierer organisasjonsnummeret',
    });

    expect(edited.isError).toBe(true);
    expect(edited.text).toContain('/metadata/tenant');
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(1);
  });

  it('refuses a patch whose result is not valid, and saves nothing', async () => {
    const { access_token, callTool, send } = await withExample();

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: [{ op: 'replace', path: '/spec/template/root/type', value: 'marquee' }],
      summary: 'Bruker et element som ikke finnes',
    });

    expect(edited.isError).toBe(true);
    expect(edited.text).toContain('not valid');
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(1);
  });

  it('refuses a patch that fails its own test operation, and one that changes nothing', async () => {
    const { access_token, callTool, send } = await withExample();

    const tested = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: [
        { op: 'test', path: '/spec/texts/nb/heading', value: 'Noe annet' },
        ...heading('Kildene'),
      ],
      summary: 'Endrer bare hvis overskriften er som ventet',
    });
    const same = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kilder'),
      summary: 'Setter overskriften til det den er',
    });

    expect(tested.isError).toBe(true);
    expect(same.isError).toBe(true);
    expect(same.text).toContain('changes nothing');
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(1);
  });

  it('refuses an edit of a design element with code', async () => {
    const { connect, callTool, platform } = await boot({
      blockOrigin: 'https://blocks.genki.test',
    });
    await platform.definitions.publish(codeBlock(digdir), 'platform:seed', 'Figur med kode', {
      'block/bundle.js': bundleText,
    });
    const { access_token } = await connect();

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'figur',
      baseEdition: 1,
      patch: heading('Figur'),
      summary: 'Endrer en figur med kode',
    });

    expect(edited.isError).toBe(true);
    expect(edited.text).toContain('without code');
  });

  it("edits only the grant's own organisation's design elements", async () => {
    const { connect, callTool, send } = await withExample();
    const { access_token } = await connect('ola', other);

    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kildene'),
      summary: 'Endrer en annen organisasjons kildeliste',
    });

    expect(edited.isError).toBe(true);
    expect(edited.text).toContain('no design element kildeliste');
    expect(await versionsOf(send, 'kildeliste')).toHaveLength(1);
  });

  it('counts edits with imports against the saves one grant may make in a minute', async () => {
    const { access_token, callTool } = await withExample();

    const answers = [];
    for (let i = 0; i < limits.importsPerMinute; i += 1)
      answers.push(
        await callTool(access_token, 'edit_design_element', {
          element: 'kildeliste',
          baseEdition: 1,
          patch: heading('Kildene'),
          summary: 'Prøver å lagre mange ganger',
        }),
      );
    const imported = await callTool(access_token, 'import_design', {
      name: 'Velkommen',
      html: design('plain.html'),
    });

    expect(answers.at(-1)?.text).not.toContain('Too many saves');
    expect(imported.text).toContain('Too many saves');
  });

  it("validates with the problems the portal shows, and only for the grant's organisation", async () => {
    const { connect, callTool } = await boot();
    const { access_token } = await connect();
    const broken = structuredClone(exampleElement(digdir));
    (broken.spec.template.root.children[0] as { level: number }).level = 7;

    const valid = await callTool(access_token, 'validate_design_element', {
      definition: exampleElement(digdir),
    });
    const invalid = await callTool(access_token, 'validate_design_element', { definition: broken });
    const elsewhere = await callTool(access_token, 'validate_design_element', {
      definition: exampleElement(other),
    });

    expect(valid).toEqual({ text: 'Valid.', isError: false });
    expect(invalid.isError).toBe(true);
    expect(invalid.text).toContain('spec.template.root.children');
    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.text).toContain(`metadata.tenant must be ${digdir}`);
  });

  it('previews each state as an outline, of an unsaved definition or a saved edition', async () => {
    const { access_token, callTool } = await withExample();

    const unsaved = await callTool(access_token, 'preview_design_element', {
      definition: exampleElement(digdir),
      states: ['empty'],
    });
    const saved = await callTool(access_token, 'preview_design_element', {
      element: 'kildeliste',
    });

    expect(unsaved.isError).toBe(false);
    expect(unsaved.text).toContain('Reads: sources');
    expect(unsaved.text).toContain('Ingen kilder ennå.');
    expect(saved.text).toContain('State filled:');
    expect(saved.text).toContain('each sources:');
    expect(saved.text).toContain('button: Åpne (open-document)');
  });

  it("previews only a definition of the grant's own organisation", async () => {
    const { connect, callTool } = await boot();
    const { access_token } = await connect();

    const elsewhere = await callTool(access_token, 'preview_design_element', {
      definition: exampleElement(other),
    });

    expect(elsewhere.isError).toBe(true);
    expect(elsewhere.text).toContain(`metadata.tenant must be ${digdir}`);
  });

  it('sends a picture per state and width, drawn from made-up data with no script', async () => {
    const pages: { html: string; width: number }[] = [];
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { connect, mcp } = await boot({
      shoot: async (html, width) => {
        pages.push({ html, width });
        return png;
      },
    });
    const { access_token } = await connect();

    const response = (await (
      await mcp(access_token, 'tools/call', {
        name: 'preview_design_element',
        arguments: { definition: exampleElement(digdir), states: ['filled'] },
      })
    ).json()) as { result: { content: { type: string; data?: string }[] } };

    expect(pages.map((p) => p.width)).toEqual([375, 1280]);
    expect(response.result.content.filter((c) => c.type === 'image')).toEqual([
      { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
      { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
    ]);
    expect(pages[0]?.html).toContain('Klarspråk i staten');
    expect(pages[0]?.html).toContain("default-src 'none'");
    expect(pages[0]?.html).not.toMatch(/<script/i);
  });

  it('still answers with the outline when the pictures cannot be drawn', async () => {
    const { connect, callTool } = await boot({
      shoot: async () => {
        throw new Error('renderer down');
      },
    });
    const { access_token } = await connect();

    const preview = await callTool(access_token, 'preview_design_element', {
      definition: exampleElement(digdir),
    });

    expect(preview.isError).toBe(false);
    expect(preview.text).toContain('could not be drawn');
    expect(preview.text).toContain('State filled:');
  });

  it('offers the preview as an MCP App that draws the element in a frame with no scripts', async () => {
    const { connect, mcp } = await boot();
    const { access_token } = await connect();

    const listed = (await (await mcp(access_token, 'tools/list')).json()) as {
      result: { tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[] };
    };
    const view = (await (
      await mcp(access_token, 'resources/read', { uri: previewViewUri })
    ).json()) as { result: { contents: { mimeType: string; text: string }[] } };
    const preview = (await (
      await mcp(access_token, 'tools/call', {
        name: 'preview_design_element',
        arguments: { definition: exampleElement(digdir) },
      })
    ).json()) as { result: { structuredContent: { body: string; states: string[] } } };

    expect(
      listed.result.tools.find((t) => t.name === 'preview_design_element')?._meta?.ui?.resourceUri,
    ).toBe(previewViewUri);
    expect(view.result.contents[0]?.mimeType).toBe('text/html;profile=mcp-app');
    expect(view.result.contents[0]?.text).toContain('<iframe id="element" sandbox=""');
    expect(view.result.contents[0]?.text).toContain('ds-paragraph');
    expect(preview.result.structuredContent.body).not.toContain('<style');
    expect(preview.result.structuredContent.states).toEqual(['filled', 'empty']);
    expect(preview.result.structuredContent.body).toContain('Ingen kilder ennå.');
    expect(preview.result.structuredContent.body).not.toMatch(/<script/i);
  });

  it('gives the design context as a tool and as resources, and reads resources only while Utforming is on', async () => {
    const { connect, callTool, mcp, send } = await boot();
    const { access_token } = await connect();

    const context = await callTool(access_token, 'get_design_context', {});
    const listed = (await (await mcp(access_token, 'resources/list')).json()) as {
      result: { resources: { uri: string }[] };
    };
    const tokens = (await (
      await mcp(access_token, 'resources/read', { uri: 'genki://design/tokens' })
    ).json()) as { result: { contents: { text: string }[] } };
    const unknown = (await (
      await mcp(access_token, 'resources/read', { uri: 'genki://design/secrets' })
    ).json()) as { error?: unknown };
    await send(`/tenants/${digdir}/me/flags/blockStudio`, 'kari', {
      method: 'PUT',
      body: { on: false },
      reason: 'Slår av Utforming igjen',
    });
    const off = (await (
      await mcp(access_token, 'resources/read', { uri: 'genki://design/tokens' })
    ).json()) as { error?: unknown; result?: unknown };

    expect(context.text).toContain(tokensText(lookTokenNames, builtInLookTokens));
    expect(context.text).toContain('Template elements: stack');
    expect(context.text).toContain('"id": "kildeliste"');
    expect(context.text).not.toContain('JSON Schema');
    expect(listed.result.resources.map((r) => r.uri)).toContain('genki://design/schema');
    expect(tokens.result.contents[0]?.text).toBe(tokensText(lookTokenNames, builtInLookTokens));
    expect(unknown.error).toBeDefined();
    expect(off.error).toBeDefined();
    expect(off.result).toBeUndefined();
  });

  it('gives a JSON Schema of a design element definition', async () => {
    const { connect, callTool } = await boot();
    const { access_token } = await connect();

    const schema = await callTool(access_token, 'get_design_context', { parts: ['schema'] });

    expect(schema.isError).toBe(false);
    expect(JSON.parse(schema.text.slice(schema.text.indexOf('\n') + 1))).toHaveProperty(
      'properties.spec',
    );
  });

  it('tells the person when their connection was last used, and forgets it on «Koble fra»', async () => {
    const { connect, mcp, send } = await boot();
    const address = async (who = 'kari') =>
      (await (await send(`/tenants/${digdir}/design-connector`, who)).json()) as {
        lastUsedAt?: string;
      };
    const before = await address();
    const { access_token } = await connect();

    await mcp(access_token, 'tools/list');
    const after = await address();
    const someoneElse = await send(`/tenants/${digdir}/design-connector`, 'robotSelf');
    await send(`/tenants/${digdir}/design-connector/grants`, 'kari', { method: 'DELETE' });
    const disconnected = await address();

    expect(before.lastUsedAt).toBeUndefined();
    expect(after.lastUsedAt).toBe('2026-11-26T10:00:00.000Z');
    expect(someoneElse.status).toBe(200);
    expect(((await someoneElse.json()) as { lastUsedAt?: string }).lastUsedAt).toBeUndefined();
    expect(disconnected.lastUsedAt).toBeUndefined();
  });

  const statusOf = async (
    send: (path: string, who: string) => Response | Promise<Response>,
    who = 'kari',
    tenant = digdir,
  ) =>
    (await (await send(`/tenants/${tenant}/design-connector/status`, who)).json()) as {
      authorized: boolean;
      authorizedUntil?: string;
      lastUsedAt?: string;
    };

  it('Utforming says Claude is connected only when the person has authorised the connector', async () => {
    const { connect, advance, send } = await boot();
    const before = await statusOf(send);

    await connect();
    const authorised = await statusOf(send);
    advance(grantMs);
    const expired = await statusOf(send);

    expect(before).toEqual({ authorized: false });
    expect(authorised).toEqual({
      authorized: true,
      authorizedUntil: new Date(Date.parse('2026-11-26T10:00:00Z') + grantMs).toISOString(),
    });
    expect(expired.authorized).toBe(false);
  });

  it('a person sees only their own connector status', async () => {
    const { connect, send } = await boot();
    await connect('kari');

    const own = await statusOf(send, 'kari');
    const colleague = await statusOf(send, 'robotSelf');
    const otherOrganisation = await statusOf(send, 'ola', other);
    const withoutRights = await send(`/tenants/${digdir}/design-connector/status`, 'erik');
    const outsider = await send(`/tenants/${digdir}/design-connector/status`, 'ola');

    expect(own.authorized).toBe(true);
    expect(colleague).toEqual({ authorized: false });
    expect(otherOrganisation).toEqual({ authorized: false });
    expect(withoutRights.status).toBe(403);
    expect(outsider.status).toBe(404);
  });

  it('ending the connection shows it as not connected', async () => {
    const { connect, mcp, send } = await boot();
    const { access_token } = await connect();
    await mcp(access_token, 'tools/list');

    const connected = await statusOf(send);
    await send(`/tenants/${digdir}/design-connector/grants`, 'kari', { method: 'DELETE' });
    const ended = await statusOf(send);

    expect(connected).toMatchObject({ authorized: true, lastUsedAt: '2026-11-26T10:00:00.000Z' });
    expect(ended).toEqual({ authorized: false });
  });

  it('serves the working rules of the genki-admin skill file as genki://design/skill', () => {
    const skill = readFileSync(
      new URL('../../../../.claude/skills/genki-admin/design-connector.md', import.meta.url),
      'utf8',
    );

    expect(skill.startsWith(`${designSkill}\n`)).toBe(true);
  });

  const ask = (
    send: (
      path: string,
      who: string,
      init?: { method?: string; body?: unknown },
    ) => Response | Promise<Response>,
    body: Record<string, unknown>,
    who = 'kari',
  ) => send(`/tenants/${digdir}/design-connector/request`, who, { method: 'PUT', body });

  const shortHeading = {
    element: 'kildeliste',
    edition: 1,
    selection: ['/spec/texts/nb/heading'],
    text: 'Gjør overskriften kortere',
  };

  it('hands the request from the prompt bar with its selection to Claude, and shows its answer change by change', async () => {
    const { access_token, callTool, send } = await withExample();

    const asked = await ask(send, shortHeading);
    const { id, prompt } = (await asked.json()) as { id: string; prompt: string };
    const read = await callTool(access_token, 'get_design_request', {});
    const context = await callTool(access_token, 'get_design_context', { parts: ['request'] });
    const edited = await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kildene'),
      summary: 'Kortere overskrift på kildelista',
      request: id,
    });
    const after = (await (
      await send(`/tenants/${digdir}/design-connector/request`, 'kari')
    ).json()) as { answered?: { edition: number } };
    const changes = (await (
      await send(`/tenants/${digdir}/design-connector/changes/kildeliste`, 'kari')
    ).json()) as Record<string, unknown>;

    expect(asked.status).toBe(200);
    expect(prompt).toContain('Gjør overskriften kortere');
    expect(prompt).toContain('get_design_request');
    expect(read.text).toContain('Gjør overskriften kortere');
    expect(read.text).toContain('/spec/texts/nb/heading: "Kilder"');
    expect(read.text).toContain(`request: "${id}"`);
    expect(context.text).toContain('Gjør overskriften kortere');
    expect(edited.isError).toBe(false);
    expect(after.answered?.edition).toBe(2);
    expect(changes).toEqual({
      element: 'kildeliste',
      from: 1,
      to: 2,
      author: 'claude',
      changes: [
        { path: '/spec/texts/nb/heading', change: 'changed', before: 'Kilder', after: 'Kildene' },
      ],
    });
  });

  it.each([
    ['a selection outside the design', { selection: ['/metadata/tenant'] }],
    ['a selection of a reserved field', { selection: ['/spec/tier'] }],
    ['a selection that is not a JSON Pointer', { selection: ['spec/texts'] }],
    [
      'too many selected parts',
      { selection: Array.from({ length: 21 }, (_, i) => `/spec/texts/nb/k${i}`) },
    ],
    ['a request without words', { text: '  ' }],
    ['a request over 4000 characters', { text: 'a'.repeat(4001) }],
    ['an element id that is not one', { element: '../kildeliste' }],
    ['a publisher that is not an organisation number', { publisher: 'genki' }],
  ])('refuses %s from the prompt bar', async (_, change) => {
    const { access_token, callTool, send } = await withExample();

    const asked = await ask(send, { ...shortHeading, ...change });
    const read = await callTool(access_token, 'get_design_request', {});

    expect(asked.status).toBe(400);
    expect(read.text).toContain('There is no open request from Utforming');
  });

  it('keeps a request to the person who wrote it in their organisation, and ends it on «Koble fra»', async () => {
    const { send } = await withExample();
    await ask(send, shortHeading);
    const readBy = async (who: string, tenant = digdir) =>
      (await send(`/tenants/${tenant}/design-connector/request`, who)).status;

    const someone = await readBy('robotSelf');
    const withoutRights = await readBy('erik');
    const otherOrganisation = await readBy('ola', other);
    const own = await readBy('kari');
    await send(`/tenants/${digdir}/design-connector/grants`, 'kari', { method: 'DELETE' });
    const disconnected = await readBy('kari');

    expect(own).toBe(200);
    expect(someone).toBe(404);
    expect(withoutRights).toBe(403);
    expect(otherOrganisation).toBe(404);
    expect(disconnected).toBe(404);
  });

  it('marks a request picked up when Claude first reads it', async () => {
    const { access_token, advance, callTool, send } = await withExample();
    await ask(send, shortHeading);
    const open = async () =>
      (await (await send(`/tenants/${digdir}/design-connector/request`, 'kari')).json()) as {
        readAt?: string;
      };

    const waiting = await open();
    await callTool(access_token, 'get_design_request', {});
    const picked = await open();
    advance(60_000);
    await callTool(access_token, 'get_design_request', {});
    const again = await open();

    expect(waiting.readAt).toBeUndefined();
    expect(picked.readAt).toBe('2026-11-26T10:00:00.000Z');
    expect(again.readAt).toBe(picked.readAt);
  });

  it('marks a request answered only by an edit that names its id', async () => {
    const { access_token, callTool, send } = await withExample();
    await ask(send, shortHeading);

    await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kildene'),
      summary: 'Kortere overskrift på kildelista',
      request: 'en-annen-forespørsel',
    });
    const after = (await (
      await send(`/tenants/${digdir}/design-connector/request`, 'kari')
    ).json()) as { answered?: unknown };

    expect(after.answered).toBeUndefined();
  });

  it('shows only a change of the organisation it is asked in, between editions it has', async () => {
    const { send } = await withExample();
    const changesOf = (query = '', who = 'kari') =>
      send(`/tenants/${digdir}/design-connector/changes/kildeliste${query}`, who);

    const single = await changesOf();
    const tweaked = structuredClone(exampleElement(digdir));
    tweaked.spec.texts.nb.empty = 'Ingen kilder å vise.';
    await send('/definitions', 'kari', {
      body: { definition: tweaked, files: {} },
      reason: 'Tydeligere tom-tekst',
    });
    const own = await changesOf();
    const backwards = await changesOf('?from=2&to=1');
    const elsewhere = await changesOf('', 'ola');

    expect(single.status).toBe(404);
    expect(own.status).toBe(200);
    expect(backwards.status).toBe(404);
    expect(elsewhere.status).toBe(404);
  });

  it('gives the whole organisation in one call: each element with its variants, editions, who made them, what changed and where apps use it', async () => {
    const { access_token, callTool, send } = await withExample();
    await callTool(access_token, 'edit_design_element', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: heading('Kildene'),
      summary: 'Kortere overskrift på kildelista',
    });
    const service = testService('svarside', digdir);
    const placed = await send('/definitions', 'kari', {
      body: {
        definition: {
          ...service,
          spec: {
            ...service.spec,
            interface: {
              layout: {
                version: 1,
                zones: {
                  primary: [{ block: 'threads' }],
                  main: [{ block: 'chat' }],
                  secondary: [{ block: 'ref', ref: `${digdir}/kildeliste@2` }],
                },
              },
            },
          },
        },
        files,
      },
      reason: 'Kildelista på svarsiden',
    });
    const theirs = structuredClone(exampleElement(other));
    theirs.metadata.id = 'deres-liste';
    await send('/definitions', 'ola', {
      body: { definition: theirs, files: {} },
      reason: 'Egen liste hos dem',
    });

    const whole = await callTool(access_token, 'get_design_context', {});

    expect(placed.status).toBe(201);
    expect(whole.text).toContain(`## Kildeliste (${digdir}/kildeliste)`);
    expect(whole.text).toContain('Variants: none');
    expect(whole.text).toMatch(/- edition 2, [\d-]+, by Claude: Importert fra Claude: Kortere/);
    expect(whole.text).toMatch(/- edition 1, [\d-]+, by a person.*: Kildeliste for svarsiden/);
    expect(whole.text).toContain(
      'What edition 2 changed from edition 1:\n- changed /spec/texts/nb/heading',
    );
    expect(whole.text).toMatch(/- app svarside ".*": draft 2|- app svarside ".*": test edition 2/);
    expect(whole.text).toContain('placed in secondary');
    expect(whole.text).toContain('Theme layers');
    expect(whole.text).toContain(tokensText(lookTokenNames, builtInLookTokens));
    expect(whole.text).not.toContain('deres-liste');
  });

  it('pages the organisation ten elements at a time, as a tool and as a resource', async () => {
    const { access_token, callTool, mcp, send } = await withExample();
    for (const n of Array.from({ length: 11 }, (_, i) => i)) {
      const copy = structuredClone(exampleElement(digdir));
      copy.metadata.id = `liste-${n}`;
      await send('/definitions', 'kari', {
        body: { definition: copy, files: {} },
        reason: 'En liste til for sidene',
      });
    }
    const pagesIn = (text: string) => Number(/Page \d+ of (\d+)/.exec(text)?.[1]);

    const first = await callTool(access_token, 'get_design_context', { parts: ['organisation'] });
    const last = pagesIn(first.text);
    const lastPage = (await (
      await mcp(access_token, 'resources/read', { uri: `genki://design/organisation?page=${last}` })
    ).json()) as { result: { contents: { text: string }[] } };
    const templates = (await (await mcp(access_token, 'resources/templates/list')).json()) as {
      result: { resourceTemplates: { uriTemplate: string }[] };
    };
    const elementsIn = (text: string) => text.match(/^## /gm)?.length ?? 0;

    expect(last).toBeGreaterThanOrEqual(2);
    expect(elementsIn(first.text)).toBe(10);
    expect(first.text).toContain('page 2');
    expect(lastPage.result.contents[0]?.text).toContain(`Page ${last} of ${last}`);
    expect(lastPage.result.contents[0]?.text).not.toContain('Read the next');
    expect(templates.result.resourceTemplates.map((t) => t.uriTemplate)).toContain(
      'genki://design/organisation{?page}',
    );
  });

  it('brings in a Claude artifact with its CSS and fonts as a design element without code', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();
    const artifact = `<!DOCTYPE html><html lang="nb"><head><meta charset="UTF-8"><title>Saksstatus</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap" rel="stylesheet">
<style>:root{--accent:#1e6b52}body{font-family:'Inter',sans-serif;background:#f6f7f9}.card{border-radius:12px;padding:24px}.status{background:var(--accent);color:white}@media (max-width:600px){.card{padding:16px}}</style>
</head><body><div class="card"><h2>Søknaden din</h2><span class="status">Under behandling</span><p>Vi svarer innen fire uker.</p></div></body></html>`;

    const sent = await callTool(access_token, 'import_design', {
      name: 'Saksstatus',
      html: artifact,
    });
    const withButton = await callTool(access_token, 'import_design', {
      name: 'Saksstatus med knapp',
      html: artifact.replace('</p>', '</p><button>Se detaljer</button>'),
    });

    expect(sent.isError).toBe(false);
    expect((await own()).map((b) => b.id)).toEqual(['saksstatus']);
    expect(withButton.isError).toBe(true);
    expect(withButton.text).toContain('data-genki-event');
  });

  const withChat = async () => {
    const booted = await boot();
    const seeded = await booted.platform.definitions.publish(
      {
        apiVersion: 'genai/v1',
        kind: 'Block',
        metadata: { tenant: digdir, id: 'chat', name: 'Chat' },
        spec: {
          tier: 'built-in',
          builtIn: 'chat',
          title: { nb: 'Chat', en: 'Chat' },
          zones: ['main'],
          sharing: 'everyone',
        },
      },
      'platform:seed',
      'Innebygd chat',
    );
    expect(seeded.ok).toBe(true);
    const { access_token } = await booted.connect('ola', other);
    const seedLook = async () =>
      expect(
        (
          await booted.platform.definitions.publish(
            {
              apiVersion: 'genai/v1',
              kind: 'Block',
              metadata: { tenant: other, id: 'chat-ka', name: 'Chat for KA' },
              spec: {
                tier: 'built-in',
                builtIn: 'chat',
                title: { nb: 'Chat', en: 'Chat' },
                zones: ['main'],
                sharing: 'organisation',
                texts: { nb: { 'composer.placeholder': 'Spør KA' } },
              },
            },
            'employee:test:ola',
            'Egen chat for KA',
          )
        ).ok,
      ).toBe(true);
    const looksOpen = async () => {
      const checked = await booted.send('/definitions/validate', 'ola', {
        body: {
          definition: {
            apiVersion: 'genai/v1',
            kind: 'Block',
            metadata: { tenant: other, id: 'chat-ka', name: 'Chat for KA' },
            spec: {
              tier: 'built-in',
              builtIn: 'chat',
              title: { nb: 'Chat' },
              zones: ['main'],
              sharing: 'organisation',
            },
          },
        },
      });
      return ((await checked.json()) as { valid: boolean }).valid;
    };
    return { ...booted, access_token, seedLook, looksOpen };
  };

  const lookOf = (patch: unknown[], extra: Record<string, unknown> = {}) => ({
    element: 'chat-ka',
    baseEdition: 0,
    builtIn: 'chat',
    name: 'Chat for KA',
    patch,
    summary: 'Egen tekst i chatten for KA',
    ...extra,
  });
  const placeholder = (text: string) => [
    { op: 'add', path: '/spec/texts/nb/composer.placeholder', value: text },
  ];

  it('lists every design element the organisation can use, its own, shared and built-in, with origin and kind', async () => {
    const { access_token, callTool, send } = await withChat();
    await send('/definitions', 'ola', {
      body: { definition: exampleElement(other), files: {} },
      reason: 'Egen kildeliste',
    });
    await send('/definitions', 'kari', {
      body: { definition: exampleElement(digdir), files: {} },
      reason: 'Kildeliste bare for Digdir',
    });

    const listed = await callTool(access_token, 'list_design_elements', {});
    const builtIn = await callTool(access_token, 'get_design_element', {
      id: 'chat',
      publisher: digdir,
    });
    const theirs = await callTool(access_token, 'get_design_element', {
      id: 'kildeliste',
      publisher: digdir,
    });

    expect(listed.text).toMatch(new RegExp(`- ${other}/kildeliste: Kildeliste, own, declarative`));
    expect(listed.text).toMatch(new RegExp(`- ${digdir}/chat: .*, built-in, built-in`));
    expect(listed.text).not.toContain(`${digdir}/kildeliste`);
    expect(builtIn.isError).toBe(false);
    expect(builtIn.text).toContain('"builtIn": "chat"');
    expect(theirs.isError).toBe(true);
  });

  it("starts the organisation's own look of a built-in element and then changes only its texts and look variables", async (test) => {
    const { access_token, callTool, send, looksOpen } = await withChat();
    if (!(await looksOpen())) test.skip();

    const started = await callTool(
      access_token,
      'edit_design_look',
      lookOf(placeholder('Spør KA')),
    );
    const changed = await callTool(access_token, 'edit_design_look', {
      element: 'chat-ka',
      baseEdition: 1,
      patch: [{ op: 'replace', path: '/spec/texts/nb/composer.placeholder', value: 'Spør oss' }],
      summary: 'Kortere tekst i chatten',
    });
    const detail = (await (
      await send(`/tenants/${other}/blocks/${other}/chat-ka`, 'ola')
    ).json()) as BlockDetail<{ spec: Record<string, unknown> }>;

    expect(started.isError).toBe(false);
    expect(started.text).toContain('Saved as draft edition 1 of chat-ka');
    expect(changed.isError).toBe(false);
    expect(changed.text).toContain(
      '~ /spec/texts/nb/composer.placeholder: "Spør KA" -> "Spør oss"',
    );
    expect(detail.edition.definition.spec).toMatchObject({
      tier: 'built-in',
      builtIn: 'chat',
      sharing: 'organisation',
      texts: { nb: { 'composer.placeholder': 'Spør oss' } },
    });
  });

  it('names the built-in a look edition is of, by its spec.builtIn and not its id', async () => {
    const { access_token, callTool, seedLook } = await withChat();
    await seedLook();

    const context = await callTool(access_token, 'get_design_context', {
      parts: ['organisation'],
    });

    expect(context.text).toMatch(
      /## Chat \(\d{9}\/chat-ka\)\n[^\n]*the organisation's look of the built-in chat/,
    );
    expect(context.text).not.toMatch(/\/chat\)\n[^\n]*look of the built-in/);
  });

  it("never starts a new look from the organisation's own look edition", async () => {
    const { access_token, callTool, own, seedLook } = await withChat();
    await seedLook();

    const sent = await callTool(
      access_token,
      'edit_design_look',
      lookOf(placeholder('Hei'), { element: 'ny-look', builtIn: 'chat-ka' }),
    );

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain('genki has no built-in element chat-ka');
    expect((await own('ola', other)).map((b) => b.id)).toEqual(['chat-ka']);
  });

  it.each([
    [
      'a field other than its look and texts',
      [{ op: 'add', path: '/spec/title', value: { nb: 'X' } }],
    ],
    ['its whole look at once', [{ op: 'add', path: '/spec/look', value: { color: 'size.4' } }]],
    ['its whole texts at once', [{ op: 'add', path: '/spec/texts', value: { nn: { a: 'b' } } }]],
    [
      'a look variable that is not a --genai- one',
      [{ op: 'add', path: '/spec/look/color', value: 'size.4' }],
    ],
    [
      'a text in a language genki has not',
      [{ op: 'add', path: '/spec/texts/de/composer.placeholder', value: 'Hallo' }],
    ],
    ['the built-in it is a look of', [{ op: 'replace', path: '/spec/builtIn', value: 'sources' }]],
  ])('refuses a look change to %s', async (_, patch) => {
    const { access_token, callTool, own } = await withChat();

    const sent = await callTool(access_token, 'edit_design_look', lookOf(patch));

    expect(sent.isError).toBe(true);
    expect(sent.text).toMatch(/a look changes only|not Claude's to change/);
    expect(await own('ola', other)).toEqual([]);
  });

  it('keeps looks and designs each to their own tool, and a look edition to its base edition', async () => {
    const { access_token, callTool, send, seedLook } = await withChat();
    await seedLook();
    await send('/definitions', 'ola', {
      body: { definition: exampleElement(other), files: {} },
      reason: 'Egen kildeliste',
    });

    const asDesign = await callTool(access_token, 'edit_design_element', {
      element: 'chat-ka',
      baseEdition: 1,
      patch: placeholder('Hei'),
      summary: 'Prøver feil verktøy her',
    });
    const asLook = await callTool(access_token, 'edit_design_look', {
      element: 'kildeliste',
      baseEdition: 1,
      patch: placeholder('Hei'),
      summary: 'Prøver feil verktøy her',
    });
    const again = await callTool(access_token, 'edit_design_look', lookOf(placeholder('Hei')));
    const stale = await callTool(access_token, 'edit_design_look', {
      element: 'chat-ka',
      baseEdition: 2,
      patch: placeholder('Hei'),
      summary: 'Fra en utgave som ikke finnes',
    });
    const unknown = await callTool(
      access_token,
      'edit_design_look',
      lookOf(placeholder('Hei'), { element: 'ny-look', builtIn: 'finnes-ikke' }),
    );

    expect(asDesign.isError).toBe(true);
    expect(asDesign.text).toContain('edit_design_look');
    expect(asLook.isError).toBe(true);
    expect(asLook.text).toContain('edit_design_element');
    expect(again.isError).toBe(true);
    expect(again.text).toContain('has chat-ka already');
    expect(stale.isError).toBe(true);
    expect(stale.text).toContain('has no edition 2');
    expect(unknown.isError).toBe(true);
  });

  it('hands a part of a built-in element to Claude and tells it to start a look of it', async () => {
    const { access_token, callTool, send } = await withChat();

    const asked = await send(`/tenants/${other}/design-connector/request`, 'ola', {
      method: 'PUT',
      body: {
        element: 'chat',
        publisher: digdir,
        edition: 1,
        selection: ['/spec/texts/nb/composer.placeholder'],
        text: 'Skriv en vennligere tekst i feltet',
      },
    });
    const { prompt } = (await asked.json()) as { prompt: string };
    const read = await callTool(access_token, 'get_design_request', {});

    expect(asked.status).toBe(200);
    expect(read.text).toContain('Skriv en vennligere tekst i feltet');
    expect(read.text).toContain('edit_design_look, baseEdition: 0, builtIn: "chat"');
    expect(prompt).toContain(`${digdir}/chat, edition 1`);
    expect(prompt).toContain(`claude mcp add --transport http genki-design ${settings.resource}`);
    expect(prompt).toContain(`Settings, Connectors, with the address ${settings.resource}`);
  });

  const tiny = (text: string) => `<div><h2>${text}</h2><p>Kort tekst om ${text}.</p></div>`;

  it('imports several designs in one call, each saved or refused on its own', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'import_design', {
      designs: [
        { name: 'Første', html: tiny('Første') },
        { name: 'Med skript', html: '<div><p>Hei</p><script>alert(1)</script></div>' },
        { name: 'Andre', html: tiny('Andre') },
      ],
    });
    const both = await callTool(access_token, 'import_design', {
      name: 'Tredje',
      html: tiny('Tredje'),
      designs: [{ name: 'Fjerde', html: tiny('Fjerde') }],
    });
    const tooLarge = await callTool(access_token, 'import_design', {
      designs: [{ name: 'Stor', html: `<p>${'a'.repeat(512 * 1024)}</p>` }],
    });

    expect(sent.isError).toBe(false);
    expect(sent.text).toContain('2 of 3 designs saved.');
    expect((await own()).map((b) => b.id).sort()).toEqual(['andre', 'forste']);
    expect(both.isError).toBe(true);
    expect(tooLarge.isError).toBe(true);
    expect(tooLarge.text).toContain('larger than 512 KiB');
  });

  it('counts each design in one call against the saves one grant may make in a minute', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();
    const designs = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        name: `Kort ${from + i}`,
        html: tiny(`Kort ${from + i}`),
      }));

    const first = await callTool(access_token, 'import_design', { designs: designs(0, 6) });
    const second = await callTool(access_token, 'import_design', { designs: designs(6, 5) });

    expect(first.isError).toBe(false);
    expect(second.text).toContain('4 of 5 designs saved.');
    expect(second.text).toContain('too many saves in a minute');
    expect(await own()).toHaveLength(10);
  });

  it('counts an edition as from Claude by its recorded author, whatever its reason says', async () => {
    const { platform, own } = await boot();
    await platform.definitions.publish(
      exampleElement(digdir),
      'employee:test:kari',
      'Kildeliste for svarsiden',
      {},
      { author: 'claude' },
    );

    expect((await own())[0]?.latest.fromClaude).toBe(true);
  });

  it('keeps an svg icon marked with an allowed icon name, and refuses any other svg', async () => {
    const { connect, callTool, send } = await boot();
    const { access_token } = await connect();

    const kept = await callTool(access_token, 'import_design', {
      name: 'Godkjent',
      html: '<div><svg data-genki-icon="checkmark-circle" viewBox="0 0 24 24"><path d="M0 0h4"/></svg><p>Søknaden er godkjent.</p></div>',
    });
    const other = await callTool(access_token, 'import_design', {
      name: 'Rakett',
      html: '<div><svg data-genki-icon="rocket" viewBox="0 0 24 24"><path d="M0 0h4"/></svg><p>Fart.</p></div>',
    });
    const detail = (await (
      await send(`/tenants/${digdir}/blocks/${digdir}/godkjent`, 'kari')
    ).json()) as BlockDetail;

    expect(kept.isError).toBe(false);
    expect(kept.text).toContain('Icons kept: checkmark-circle.');
    expect(JSON.stringify(detail.edition.definition)).toContain(
      '{"type":"icon","name":"checkmark-circle"}',
    );
    expect(JSON.stringify(detail.edition.definition)).not.toContain('genkiicon');
    expect(other.isError).toBe(true);
  });

  it('refuses to save an import that would lose part of the design', async () => {
    const { connect, callTool, own } = await boot();
    const { access_token } = await connect();

    const sent = await callTool(access_token, 'import_design', {
      name: 'Lenke',
      html: '<div><p>Se <a href="javascript:alert(1)">her</a></p><button>Trykk</button></div>',
    });

    expect(sent.isError).toBe(true);
    expect(sent.text).toContain('would lose part of the design');
    expect(await own()).toEqual([]);
  });
});

describe('the design connector OAuth server', () => {
  it('describes the MCP endpoint as a protected resource and itself as its authorization server', async () => {
    const { outside } = await boot();

    const resourceDoc = (await (
      await outside('/.well-known/oauth-protected-resource/mcp/design')
    ).json()) as Record<string, unknown>;
    const server = (await (
      await outside('/.well-known/oauth-authorization-server/oauth/design')
    ).json()) as Record<string, unknown>;

    expect(resourceDoc).toMatchObject({
      resource: settings.resource,
      authorization_servers: [settings.issuer],
    });
    expect(server).toMatchObject({
      issuer: settings.issuer,
      code_challenge_methods_supported: ['S256'],
      registration_endpoint: `${settings.issuer}/register`,
    });
  });

  it('answers a call without a token with 401 and where to find the authorization server', async () => {
    const { mcp } = await boot();

    const response = await mcp(undefined, 'tools/list');

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${settings.origin}/.well-known/oauth-protected-resource/mcp/design"`,
    );
  });

  it('never takes an access token from the URL', async () => {
    const { connect, outside } = await boot();
    const { access_token } = await connect();

    const response = await outside(`/mcp/design?access_token=${access_token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    expect(response.status).toBe(401);
  });

  it.each([
    'https://evil.example/callback',
    'https://claude.ai.evil.example/api/mcp/auth_callback',
    'https://claude.ai/api/mcp/auth_callback/../../steal',
    'http://evil.example/callback',
    'http://localhost:3000/other',
    'javascript:alert(1)',
  ])(
    "refuses to register %s, which is neither Claude's callback nor a loopback one",
    async (uri) => {
      const { register } = await boot();

      const response = await register({ redirect_uris: [uri] });

      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: string }).error).toBe('invalid_redirect_uri');
    },
  );

  it('registers a loopback callback for Claude Code and accepts it on another port', async () => {
    const { register, authorize } = await boot();
    const client = (await (
      await register({ redirect_uris: ['http://localhost:5000/callback'] })
    ).json()) as { client_id: string };

    const response = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'http://localhost:61234/callback',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toContain(`${settings.portal}/#/design/connect/`);
  });

  it('never redirects to a URI the client did not register', async () => {
    const { register, authorize } = await boot();
    const client = (await (await register()).json()) as { client_id: string };

    const response = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: 'https://claude.com/api/mcp/auth_callback',
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });

    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  });

  it('refuses a client id genki did not issue', async () => {
    const { authorize } = await boot();

    const response = await authorize({
      response_type: 'code',
      client_id: 'made-up',
      redirect_uri: claudeCallback,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    });

    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  });

  it.each([
    ['without a code challenge', {}],
    [
      'with a plain code challenge',
      { code_challenge: 'a'.repeat(43), code_challenge_method: 'plain' },
    ],
  ])('refuses an authorization request %s', async (_, extra) => {
    const { register, authorize } = await boot();
    const client = (await (await register()).json()) as { client_id: string };

    const response = await authorize({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      state: 's',
      ...extra,
    });

    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(claudeCallback);
    expect(location.searchParams.get('error')).toBe('invalid_request');
  });

  it('refuses a scope other than design and a resource other than this server', async () => {
    const { register, authorize } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const base = {
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: claudeCallback,
      code_challenge: pkce().challenge,
      code_challenge_method: 'S256',
    };

    const wider = await authorize({ ...base, scope: 'design admin' });
    const elsewhere = await authorize({ ...base, resource: 'https://api.genki.test/v1' });

    expect(new URL(wider.headers.get('location') ?? '').searchParams.get('error')).toBe(
      'invalid_scope',
    );
    expect(new URL(elsewhere.headers.get('location') ?? '').searchParams.get('error')).toBe(
      'invalid_target',
    );
  });

  it('refuses a code with the wrong verifier, and the code is spent after one try', async () => {
    const { register, authorize, approve, token } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const code = await approve(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    );
    const form = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: claudeCallback,
      client_id: client.client_id,
    };

    const wrong = await token({ ...form, code_verifier: pkce().verifier });
    const right = await token({ ...form, code_verifier: verifier });

    expect(wrong.status).toBe(400);
    expect(right.status).toBe(400);
  });

  it('refuses a code swapped by another client', async () => {
    const { register, authorize, approve, token } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const thief = (await (await register()).json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const code = await approve(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    );

    const stolen = await token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: claudeCallback,
      client_id: thief.client_id,
      code_verifier: verifier,
    });

    expect(stolen.status).toBe(400);
  });

  it('needs the client secret of a client registered with one', async () => {
    const { register, token } = await boot();
    const client = (await (
      await register({ token_endpoint_auth_method: 'client_secret_post' })
    ).json()) as { client_id: string; client_secret: string };

    const without = await token({
      grant_type: 'refresh_token',
      refresh_token: 'x',
      client_id: client.client_id,
    });
    const wrong = await token({
      grant_type: 'refresh_token',
      refresh_token: 'x',
      client_id: client.client_id,
      client_secret: 'not-it',
    });

    expect(client.client_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(without.status).toBe(401);
    expect(wrong.status).toBe(401);
  });

  it('takes the client secret in the form or as HTTP Basic, and refuses a Basic header it cannot read', async () => {
    const { register, token } = await boot();
    const client = (await (
      await register({ token_endpoint_auth_method: 'client_secret_basic' })
    ).json()) as { client_id: string; client_secret: string };
    const basic = (id: string, secret: string) =>
      `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64')}`;

    const inForm = await token({
      grant_type: 'refresh_token',
      refresh_token: 'x',
      client_id: client.client_id,
      client_secret: client.client_secret,
    });
    const asBasic = await token(
      { grant_type: 'refresh_token', refresh_token: 'x' },
      { authorization: basic(client.client_id, client.client_secret) },
    );
    const unreadable = await token(
      { grant_type: 'refresh_token', refresh_token: 'x' },
      { authorization: `Basic ${Buffer.from('a%:b').toString('base64')}` },
    );

    expect([inForm.status, asBasic.status]).toEqual([400, 400]);
    expect((await asBasic.json()) as { error: string }).toMatchObject({ error: 'invalid_grant' });
    expect(unreadable.status).toBe(401);
  });

  it('rotates the refresh token, and ends the grant when an old one is used again', async () => {
    const { connect, token, mcp, advance } = await boot();
    const first = await connect();

    const rotated = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: first.clientId,
    });
    const next = (await rotated.json()) as { access_token: string; refresh_token: string };
    advance(31_000);
    const replayed = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: first.clientId,
    });
    const afterReplay = await token({
      grant_type: 'refresh_token',
      refresh_token: next.refresh_token,
      client_id: first.clientId,
    });

    expect(rotated.status).toBe(200);
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect(replayed.status).toBe(400);
    expect(afterReplay.status).toBe(400);
    expect((await mcp(next.access_token, 'tools/list')).status).toBe(401);
  });

  it('keeps the grant when a client retries a refresh within 30 seconds', async () => {
    const { connect, token, mcp } = await boot();
    const first = await connect();
    const refresh = () =>
      token({
        grant_type: 'refresh_token',
        refresh_token: first.refresh_token,
        client_id: first.clientId,
      });

    const rotated = await refresh();
    const next = (await rotated.json()) as { access_token: string };
    const retried = await refresh();

    expect([rotated.status, retried.status]).toEqual([200, 400]);
    expect((await mcp(next.access_token, 'tools/list')).status).toBe(200);
  });

  it('keeps the grant when another client presents its refresh token', async () => {
    const { connect, register, token, mcp } = await boot();
    const mine = await connect();
    const other = (await (await register()).json()) as { client_id: string };

    const stolen = await token({
      grant_type: 'refresh_token',
      refresh_token: mine.refresh_token,
      client_id: other.client_id,
    });

    expect(stolen.status).toBe(400);
    expect((await mcp(mine.access_token, 'tools/list')).status).toBe(200);
  });

  it('gives short-lived access tokens and ends the grant after eight hours', async () => {
    const { connect, token, mcp, advance } = await boot();
    const first = await connect();

    advance(16 * 60_000);
    const expired = await mcp(first.access_token, 'tools/list');
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: first.clientId,
    });
    const { refresh_token } = (await refreshed.json()) as { refresh_token: string };
    advance(grantMs);
    const late = await token({
      grant_type: 'refresh_token',
      refresh_token,
      client_id: first.clientId,
    });

    expect(first.expires_in).toBe(15 * 60);
    expect(expired.status).toBe(401);
    expect(refreshed.status).toBe(200);
    expect(late.status).toBe(400);
  });

  it('ends every grant and refresh token of the person on «Koble fra»', async () => {
    const { connect, mcp, send, token } = await boot();
    const first = await connect();
    const second = await connect();

    const ended = await send(`/tenants/${digdir}/design-connector/grants`, 'kari', {
      method: 'DELETE',
    });
    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: second.refresh_token,
      client_id: second.clientId,
    });

    expect(ended.status).toBe(200);
    expect((await mcp(first.access_token, 'tools/list')).status).toBe(401);
    expect((await mcp(second.access_token, 'tools/list')).status).toBe(401);
    expect(refreshed.status).toBe(400);
  });

  it('refuses a code issued before «Koble fra»', async () => {
    const { register, authorize, approve, send, token } = await boot();
    const client = (await (await register()).json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const code = await approve(
      await authorize({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: claudeCallback,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    );

    await send(`/tenants/${digdir}/design-connector/grants`, 'kari', { method: 'DELETE' });
    const swapped = await token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: claudeCallback,
      code_verifier: verifier,
      client_id: client.client_id,
    });

    expect(swapped.status).toBe(400);
  });

  it('revokes a grant only for the client it was issued to and only with a live token', async () => {
    const { connect, mcp, outside } = await boot();
    const mine = await connect();
    const theirs = await connect();
    const revoke = (token: string, clientId: string) =>
      outside('/oauth/design/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, client_id: clientId }).toString(),
      });
    const grantId = mine.access_token.split('.')[0] ?? '';

    await revoke(mine.access_token, theirs.clientId);
    await revoke(`${grantId}.${'A'.repeat(43)}`, mine.clientId);
    const stillLive = (await mcp(mine.access_token, 'tools/list')).status;
    const revoked = await revoke(mine.refresh_token, mine.clientId);

    expect(stillLive).toBe(200);
    expect(revoked.status).toBe(200);
    expect((await mcp(mine.access_token, 'tools/list')).status).toBe(401);
    expect((await mcp(theirs.access_token, 'tools/list')).status).toBe(200);
  });

  it('answers only on the API origin, not on another host the API serves', async () => {
    const { connector } = await boot();

    expect(connector.handles(new URL(`${settings.origin}/mcp/design`))).toBe(true);
    expect(connector.handles(new URL('https://portal.genki.test/mcp/design'))).toBe(false);
    expect(connector.handles(new URL(`${settings.origin}/tenants/x/blocks`))).toBe(false);
  });

  it('ends the grant on refresh once Block Studio is off for the person', async () => {
    const { connect, token, mcp, send } = await boot();
    const first = await connect();
    await send(`/tenants/${digdir}/me/flags/blockStudio`, 'kari', {
      method: 'PUT',
      body: { on: false },
      reason: 'Slår av Utforming igjen',
    });

    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: first.clientId,
    });

    expect(refreshed.status).toBe(400);
    expect((await refreshed.json()) as { error: string }).toMatchObject({ error: 'invalid_grant' });
    expect((await mcp(first.access_token, 'tools/list')).status).toBe(401);
  });

  it('ends the grant on refresh when the person it acts for lacks manage-services', async () => {
    const { connect, token, store } = await boot();
    const first = await connect();
    const grantId = first.access_token.split('.')[0] ?? '';
    await store.update(digdir, hash('grant', grantId), async (row) => {
      const grant = JSON.parse(row.payload) as Grant;
      const narrowed = {
        ...grant,
        principal: {
          ...grant.principal,
          authorizedFor: grant.principal.authorizedFor?.map((a) => ({
            ...a,
            actions: ['use-services'],
          })),
        },
      };
      return { ...row, payload: JSON.stringify(narrowed) };
    });

    const refreshed = await token({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
      client_id: first.clientId,
    });

    expect(refreshed.status).toBe(400);
  });

  it('refuses tokens from an address after too many unknown ones, before looking them up', async () => {
    const { connect, outside, store } = await boot();
    const { access_token } = await connect();
    const call = (bearer: string) =>
      outside('/mcp/design', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${bearer}`,
          'x-forwarded-for': '203.0.113.7',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });

    for (let i = 0; i <= limits.failedLookupsPerMinute; i++)
      expect((await call(`guess-${i}`)).status).toBe(401);
    let reads = 0;
    const get = store.get.bind(store);
    store.get = async (...args) => {
      reads++;
      return get(...args);
    };
    const blocked = await call('guess-again');
    const evenTheRightOne = await call(access_token);

    expect(blocked.status).toBe(429);
    expect(evenTheRightOne.status).toBe(429);
    expect(reads).toBe(0);
  });

  it('limits the imports one grant may send in a minute', async () => {
    const { connect, callTool } = await boot();
    const { access_token } = await connect();

    const answers = [];
    for (let i = 0; i <= limits.importsPerMinute; i += 1)
      answers.push(
        await callTool(access_token, 'import_design', { name: 'X', html: '<script></script>' }),
      );

    expect(answers.at(-2)?.text).not.toContain('Too many saves');
    expect(answers.at(-1)?.text).toContain('Too many saves');
  });

  it('refuses an MCP request over 1 MiB', async () => {
    const { connect, outside } = await boot();
    const { access_token } = await connect();

    const response = await outside('/mcp/design', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${access_token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'import_design', arguments: { name: 'X', html: 'a'.repeat(1024 * 1024) } },
      }),
    });

    expect(response.status).toBe(413);
  });
});

describe('the design connector settings', () => {
  it('stays off until the public API address and the portal are set', () => {
    expect(designConnectorFrom({}, settings.portal)).toBeUndefined();
    expect(
      designConnectorFrom({ GENAI_PUBLIC_API_URL: settings.origin }, undefined),
    ).toBeUndefined();
  });

  it('refuses a public API address that is not https, outside dev mode on localhost', () => {
    expect(() =>
      designConnectorFrom({ GENAI_PUBLIC_API_URL: 'http://api.genki.test' }, settings.portal),
    ).toThrow(/https/);
    expect(() =>
      designConnectorFrom(
        { GENAI_PUBLIC_API_URL: 'http://localhost:8080', GENAI_DEV_MODE: 'false' },
        settings.portal,
      ),
    ).toThrow(/https/);
    expect(
      designConnectorFrom(
        { GENAI_PUBLIC_API_URL: 'http://localhost:8080', GENAI_DEV_MODE: 'true' },
        settings.portal,
      )?.resource,
    ).toBe('http://localhost:8080/mcp/design');
  });
});

describe('acting for a grant', () => {
  const kari = people.kari as Principal;

  it('authenticates only the requests the connector made, never another one in the same context', () => {
    actAsConnector(kari, (nonce) => {
      const own = new Request('https://api.genki.test/x', {
        headers: { [connectorHeader]: nonce },
      });
      const other = new Request('https://api.genki.test/x');
      const guessed = new Request('https://api.genki.test/x', {
        headers: { [connectorHeader]: 'A'.repeat(nonce.length) },
      });

      expect(connectorCaller(own)?.principal).toBe(kari);
      expect(connectorCaller(other)).toBeUndefined();
      expect(connectorCaller(guessed)).toBeUndefined();
    });
    expect(connectorCaller(new Request('https://api.genki.test/x'))).toBeUndefined();
  });
});
