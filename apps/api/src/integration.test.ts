import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { Hono } from 'hono';
import { createClient } from '@genai/client';
import { frontendContract } from '@genai/client/contract';
import { runContract } from '@genai/plugins';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, SettingsRegistry, type Definition } from '@genai/definitions';
import { defaultMessages } from '@genai/guardrails';
import { systemPrincipal } from '@genai/jobs';
import { apiKeyDigest } from '@genai/identity';
import { envSecrets, type PortContext } from '@genai/kernel';
import { InMemoryBlobStore } from '@genai/port-blob';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { createAdmin, type AuditEntry } from './admin.js';
import { resolveCatalog } from './catalogs.js';
import { confirmedAs } from './risk-confirmation.js';
import { InMemoryConfigEntryStore, type ConfigEntryStore } from './config-store.js';
import { serviceEnvironmentsKind } from './service-environments.js';
import { serviceLock } from './service-lock.js';
import { createPlatform, definitionSubject } from './composition.js';
import { seededKnowledge, seedOnMemory } from '@genai/composition/memory-seed.test-utils';

const tenant = '991825827';
const other = '974761076';
const config = join(import.meta.dirname, '..', 'config', 'local');
const yaml = (file: string) =>
  parseYaml(readFileSync(join(config, file), 'utf8')) as Record<string, unknown>;
const prompt = (file: string) => ({
  [`prompts/${file}`]: readFileSync(join(config, 'prompts', file), 'utf8'),
});

const fakes: FakeServer[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((s) => s.close()));
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise((resolve) => {
          s.closeAllConnections();
          s.close(resolve);
        }),
    ),
  );
});

type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
};
const sample = (schema: Schema): unknown => {
  if (schema.enum) return schema.enum[0];
  if (schema.type === 'object')
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([k, v]) => [k, sample(v)]),
    );
  if (schema.type === 'array') return [sample(schema.items ?? { type: 'string' })];
  if (schema.type === 'number' || schema.type === 'integer') return 1;
  if (schema.type === 'boolean') return true;
  return 'tildelingsbrev';
};

const completion = (content: string) => ({
  id: 'c1',
  object: 'chat.completion',
  created: 0,
  model: 'gpt-test',
  choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
});

const boot = async ({
  auditFails = false,
  configStore,
  prices,
  now,
}: {
  auditFails?: boolean;
  configStore?: ConfigEntryStore;
  prices?: Record<string, { inputPerThousand: number; outputPerThousand: number }>;
  now?: () => number;
} = {}) => {
  const state: {
    answer: string;
    delayMs: number;
    usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
  } = { answer: 'Svar uten kilde.', delayMs: 0 };
  const model = await fakeHttp((body) => {
    if (!body.messages)
      return {
        status: 200,
        json: {
          data: [
            { id: 'gpt-4o-2M-tps', model: 'gpt-4o', status: 'succeeded' },
            { id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', status: 'succeeded' },
          ],
        },
      };
    const format = body.response_format as { json_schema?: { schema: Schema } } | undefined;
    if (body.stream)
      return {
        status: 200,
        delayMs: state.delayMs,
        sse: [
          {
            data: {
              id: 'c1',
              object: 'chat.completion.chunk',
              created: 0,
              model: 'gpt-test',
              choices: [{ index: 0, delta: { role: 'assistant', content: state.answer } }],
            },
          },
          {
            data: {
              id: 'c1',
              object: 'chat.completion.chunk',
              created: 0,
              model: 'gpt-test',
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            },
          },
          ...(state.usage
            ? [
                {
                  data: {
                    id: 'c1',
                    object: 'chat.completion.chunk',
                    created: 0,
                    model: 'gpt-test',
                    choices: [],
                    usage: state.usage,
                  },
                },
              ]
            : []),
          { data: '[DONE]' },
        ],
      };
    return {
      status: 200,
      delayMs: state.delayMs,
      json: completion(
        format?.json_schema ? JSON.stringify(sample(format.json_schema.schema)) : state.answer,
      ),
    };
  });
  const search = await seededKnowledge();
  fakes.push(model);
  const env = {
    FOUNDRY_OPENAI_BASE_URL: `${model.url}/v1`,
  };
  const blobs = new InMemoryBlobStore();
  const people: Record<string, Principal> = {
    kari: {
      kind: 'employee',
      issuer: 'test',
      subject: 'kari',
      tenant,
      authorizedFor: [{ org: tenant }],
    } as Principal,
    ops: { kind: 'operator', issuer: 'test', subject: 'ops' },
    per: {
      kind: 'employee',
      issuer: 'test',
      subject: 'per',
      tenant,
      authorizedFor: [{ org: tenant, actions: ['use-services'] }],
    } as Principal,
    lise: {
      kind: 'employee',
      issuer: 'test',
      subject: 'lise',
      tenant,
      authorizedFor: [{ org: tenant, actions: ['use-services', 'manage-services'] }],
    } as Principal,
    ola: {
      kind: 'employee',
      issuer: 'test',
      subject: 'ola',
      tenant: other,
      authorizedFor: [{ org: other }],
    } as Principal,
  };
  const audits: AuditEntry[] = [];
  const platform = await createPlatform({
    ...(configStore ? { configurables: { store: configStore } } : {}),
    ...(prices ? { prices } : {}),
    ...(now ? { now } : {}),
    audit: async (entry) => {
      if (auditFails) throw new Error('audit store down');
      audits.push(entry);
    },
    catalogs: {
      models: resolveCatalog(yaml('models.yaml'), 'models', env).catalog,
      knowledge: resolveCatalog(seedOnMemory(yaml('knowledge.yaml')), 'datasets', env).catalog,
      rerank: resolveCatalog(yaml('rerank.yaml'), 'rerankers', env).catalog,
    },
    secrets: envSecrets({ FOUNDRY_OPENAI_KEY: 'm' }),
    knowledgeEngines: [search.engine],
    definitions: (plugins) => new InMemoryDefinitionStore(plugins),
    policy: { decide: async () => ({ allow: true }) },
    authenticate: async (request) => {
      const who = /^Bearer (\w+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
      const principal = who ? people[who] : undefined;
      return principal ? { principal } : undefined;
    },
    blobStore: blobs,
    egress: { testOverride: { allowLoopback: true, allowHttp: true }, timeoutMs: 2000 },
    gates: new Map([
      [
        'pattern-no-regression',
        {
          id: 'pattern-no-regression',
          metric: 'answer-pattern',
          kind: 'no-regression',
          maxRegression: 0,
          perTag: false,
          split: 'validation',
        },
      ],
    ]),
  });
  const admin = createAdmin({
    store: platform.definitions,
    plugins: platform.plugins,
    settings: new SettingsRegistry([]),
    extensions: platform.extensions,
  });
  const app = new Hono();
  platform.mount(app, admin);
  return { platform, app, model, blobs, state, admin, audits };
};

const as = (who: string, extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${who}`,
  'content-type': 'application/json',
  ...extra,
});

const singleCall = (id: string, spec: Record<string, unknown> = {}) => ({
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant, id, name: id },
  spec: {
    purpose: 'Svar kort',
    audience: ['employees'],
    riskClass: 'limited',
    variants: [{ id: 'default' }],
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort på norsk.' } },
    model: { primary: 'foundry-openai/gpt-4o-2m-tps', residency: 'global' },
    exposure: { openai: true, mcp: true },
    ...spec,
  },
});

const shorter = {
  strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar svært kort.' } },
};

const evalRun = async (app: Hono, service: string, subject: string) => {
  const started = await app.request(`/tenants/${tenant}/eval-runs`, {
    method: 'POST',
    headers: as('kari'),
    body: JSON.stringify({
      capability: `${tenant}/${service}/default`,
      testSet: { id: 'mini' },
      evaluators: ['contract'],
      provenance: { commit: 'test', data: 'test' },
      service,
      subject,
    }),
  });
  const { task } = (await started.json()) as { task: string };
  for (let i = 0; i < 200; i += 1) {
    const status = (await (
      await app.request(`/eval-tasks/${task}`, { headers: as('kari') })
    ).json()) as { state: string };
    if (status.state !== 'running') {
      expect(status.state).toBe('completed');
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('eval did not finish');
};

const gatedService = async (
  platform: Awaited<ReturnType<typeof boot>>['platform'],
  service: string,
) => {
  const evaluation = { testSets: ['mini'], gates: ['pattern-no-regression'] };
  await platform.evalStores.testSets.put({
    apiVersion: 'genai/v1',
    kind: 'TestSet',
    metadata: { tenant, id: 'mini', name: 'Mini', version: 1 },
    spec: {
      service,
      cases: [
        {
          id: 'a',
          split: 'validation',
          input: 'status',
          expected: { answerPattern: '(?i)publisert' },
        },
      ],
    },
  } as Parameters<typeof platform.evalStores.testSets.put>[0]);
  const definition = (spec: Record<string, unknown>) =>
    singleCall(service, { evaluation, ...spec });
  return {
    definition,
    publish: (spec: Record<string, unknown>, files?: Record<string, string>) =>
      platform.definitions.publish(definition(spec), 'test', 'test', files),
    publishEvaluated: async (app: Hono, spec: Record<string, unknown>) => {
      const refused = await platform.definitions.publish(definition(spec), 'test', 'test');
      const subject =
        /subject (spec:[0-9a-f]+)/.exec(
          refused.ok ? '' : (refused.errors[0]?.message ?? ''),
        )?.[1] ?? '';
      await evalRun(app, service, subject);
      expect((await platform.definitions.publish(definition(spec), 'test', 'test')).ok).toBe(true);
    },
    subjectOfLatest: async () =>
      definitionSubject(
        (await platform.definitions.get('Service', tenant, service))?.definition.spec,
      ),
  };
};

const chat = async (app: Hono, model: string, content: string) => {
  const res = await app.request('/v1/chat/completions', {
    method: 'POST',
    headers: as('kari'),
    body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
  });
  return ((await res.json()) as { choices?: { message: { content: string } }[] }).choices?.[0]
    ?.message.content;
};

describe('the integrated platform', () => {
  it('runs a step-flow service over MCP under its public tool name', async () => {
    const { platform, app } = await boot();
    expect(
      (await platform.definitions.publish(yaml('flows/fact-checker.yaml'), 'test', 'test')).ok,
    ).toBe(true);
    expect(
      (await platform.definitions.publish(yaml('services/fact-checker.yaml'), 'test', 'test')).ok,
    ).toBe(true);

    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: as('kari', {
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'fact-checker__default',
      }),
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'fact-checker__default',
          arguments: { query: 'Digdir fikk nye mål i 2025' },
        },
      }),
    });
    const body = (await res.json()) as {
      result: { isError: boolean; content: { type: string }[] };
    };

    expect(body.result.isError).toBe(false);
    expect(body.result.content.length).toBeGreaterThan(0);
  });

  it('refuses a question with a national identity number before the model sees it', async () => {
    const { platform, app, model } = await boot();
    await platform.definitions.publish(
      singleCall('guarded', {
        guardrails: { 'pii-before-model': { categories: ['national-id'], action: 'refuse' } },
      }),
      'test',
      'test',
    );
    const before = model.seen.length;

    const answer = await chat(app, 'guarded__default', 'Hva er status for 15838510075?');

    expect(answer).toBe(defaultMessages.pii);
    expect(
      model.seen.slice(before).some((r) => JSON.stringify(r.body).includes('15838510075')),
    ).toBe(false);
  });

  it('replaces an answer without sources when the service requires them', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(
      singleCall('sourced', { guardrails: { 'require-sources': true } }),
      'test',
      'test',
    );

    expect(await chat(app, 'sourced__default', 'Hva sier tildelingsbrevet?')).toBe(
      defaultMessages.sources,
    );
  });

  it('rewrites a folder of letters as a batch job and writes a result file', async () => {
    const { platform, blobs } = await boot();
    const published = await platform.definitions.publish(
      yaml('services/klarsprak.yaml'),
      'test',
      'test',
      prompt('klarsprak.nb.md'),
    );
    expect(published.ok).toBe(true);
    for (const name of ['a.txt', 'b.txt'])
      await blobs.put(
        { tenant, path: `klarsprak/innboks/${name}` },
        new TextEncoder().encode('Vi viser til Deres henvendelse.'),
        'text/plain',
      );
    const batch = platform.registry.all().find((c) => c.descriptor.id.endsWith('.batch'));
    expect(batch).toBeDefined();

    const run = await platform.kernel.invoke(
      systemPrincipal()(tenant),
      batch?.descriptor.id ?? '',
      {
        data: { batchId: 'b1', folder: 'innboks' },
      },
    );
    await run.result;

    const results = await blobs.list(tenant, 'klarsprak/results/');
    expect(results.map((r) => r.path)).toEqual(
      expect.arrayContaining([expect.stringContaining('b1')]),
    );
  });

  it('refuses a private host at registration and calls an agency tool through the egress guard with its tenant secret', async () => {
    const { platform, app } = await boot();
    const seen: Record<string, unknown>[] = [];
    const headers: (string | undefined)[] = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        seen.push(body);
        headers.push(req.headers.authorization);
        const reply = (result: unknown) => {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
        };
        if (body.method === 'initialize')
          return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
        if (body.method === 'notifications/initialized') {
          res.writeHead(202);
          res.end();
          return;
        }
        if (body.method === 'tools/list')
          return reply({
            tools: [
              { name: 'search_cases', description: 'Søk i saker', inputSchema: { type: 'object' } },
            ],
          });
        if (body.method === 'tools/call')
          return reply({ content: [{ type: 'text', text: 'Fant 2 saker.' }] });
        res.writeHead(400);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    const privateHost = await app.request(`/tenants/${tenant}/tool-connections`, {
      method: 'POST',
      headers: as('kari', { 'change-reason': 'test av endringen' }),
      body: JSON.stringify({
        id: 'internt',
        name: 'Internt',
        endpoint: 'https://169.254.169.254/mcp',
        version: '1',
        allow: [{ host: '169.254.169.254' }],
        auth: { kind: 'bearer', secret: `secret://tenant/${tenant}/case-api` },
      }),
    });
    const secret = await app.request(`/tenants/${tenant}/secrets/case-api`, {
      method: 'PUT',
      headers: as('kari', { 'change-reason': 'test av endringen' }),
      body: JSON.stringify({ value: 'tool-token', allowedHosts: [`http://127.0.0.1:${port}`] }),
    });
    await platform.connections.save({
      connection: {
        id: 'saker',
        tenant,
        name: 'Saksarkiv',
        endpoint: `http://127.0.0.1:${port}/mcp`,
        version: '1',
        allow: [{ host: '127.0.0.1', port }],
        auth: { kind: 'bearer', secret: `secret://tenant/${tenant}/case-api` },
      },
      tools: [],
      pending: [],
    } as Parameters<typeof platform.connections.save>[0]);
    const sync = await app.request(`/tenants/${tenant}/tool-connections/saker/sync`, {
      method: 'POST',
      headers: as('kari', { 'change-reason': 'test av endringen' }),
    });
    const ctx: PortContext = {
      tenant,
      principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant },
      task: 't1',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };
    const tool = platform.mcp.resolve('saker.search_cases', '1', ctx, tenant);
    const result = await tool?.call({ q: 'tilskudd' });

    expect(privateHost.status).toBe(400);
    expect(secret.status).toBe(200);
    expect(JSON.stringify(await secret.json())).not.toContain('tool-token');
    expect(sync.status).toBe(200);
    expect(platform.plugins.tools.has('saker.search_cases@1')).toBe(true);
    expect(JSON.stringify(result?.parts)).toContain('Fant 2 saker.');
    expect(headers.at(-1)).toBe('Bearer tool-token');
  });

  it('keeps the last failed sync of a tool connection, with its error and how long it has failed, until a sync succeeds', async () => {
    const { platform, app } = await boot();
    let failing = true;
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        if (failing) {
          res.writeHead(503);
          res.end();
          return;
        }
        const reply = (result: unknown) => {
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
        };
        if (body.method === 'initialize')
          return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
        if (body.method === 'tools/list') return reply({ tools: [] });
        res.writeHead(202);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    await platform.connections.save({
      connection: {
        id: 'saker',
        tenant,
        name: 'Saksarkiv',
        endpoint: `http://127.0.0.1:${port}/mcp`,
        version: '1',
        allow: [{ host: '127.0.0.1', port }],
      },
      tools: [],
      pending: [],
    } as Parameters<typeof platform.connections.save>[0]);
    const sync = () =>
      app.request(`/tenants/${tenant}/tool-connections/saker/sync`, {
        method: 'POST',
        headers: as('kari', { 'change-reason': 'test av endringen' }),
      });
    const lastSync = async () =>
      (
        (await (
          await app.request(`/tenants/${tenant}/tool-connections`, { headers: as('kari') })
        ).json()) as { data: { lastSync?: { at: string; ok: boolean; code?: string } }[] }
      ).data[0]?.lastSync;

    expect((await sync()).status).toBe(400);
    const first = await lastSync();
    expect(first).toEqual({
      at: expect.any(String),
      ok: false,
      code: 'protocol_error',
      message: 'verktøytjeneren svarte på en måte plattformen ikke forstår',
      attempts: 1,
      failingSince: first?.at,
    });
    expect((await sync()).status).toBe(400);
    expect(await lastSync()).toMatchObject({ ok: false, attempts: 2, failingSince: first?.at });
    failing = false;
    expect((await sync()).status).toBe(200);
    expect(await lastSync()).toEqual({ at: expect.any(String), ok: true });
  });

  describe('approving and revoking the tools of a connection', () => {
    const toolServer = async (tools: () => { name: string; description: string }[]) => {
      const server = createServer((req, res) => {
        let raw = '';
        req.on('data', (c: Buffer) => (raw += c.toString()));
        req.on('end', () => {
          const body = JSON.parse(raw || '{}') as Record<string, unknown>;
          const reply = (result: unknown) => {
            res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' });
            res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
          };
          if (body.method === 'initialize')
            return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} } });
          if (body.method === 'tools/list')
            return reply({
              tools: tools().map((t) => ({ ...t, inputSchema: { type: 'object' } })),
            });
          res.writeHead(202);
          res.end();
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      servers.push(server);
      return (server.address() as AddressInfo).port;
    };
    const toolCtx: PortContext = {
      tenant,
      principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant },
      task: 't1',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };
    const connected = async () => {
      const booted = await boot();
      let tools = [{ name: 'search_cases', description: 'Søk i saker' }];
      const port = await toolServer(() => tools);
      await booted.platform.connections.save({
        connection: {
          id: 'saker',
          tenant,
          name: 'Saksarkiv',
          endpoint: `http://127.0.0.1:${port}/mcp`,
          version: '1',
          allow: [{ host: '127.0.0.1', port }],
        },
        tools: [],
        pending: [],
      } as Parameters<typeof booted.platform.connections.save>[0]);
      const post = (path: string, who = 'kari', body: unknown = {}) =>
        booted.app.request(`/tenants/${tenant}/tool-connections/saker${path}`, {
          method: 'POST',
          headers: as(who, { 'change-reason': 'test av endringen' }),
          body: JSON.stringify(body),
        });
      const details = async (who = 'kari') =>
        (
          (await (
            await booted.app.request(`/tenants/${tenant}/tool-connections`, { headers: as(who) })
          ).json()) as { data: { toolDetails: Record<string, unknown>[] }[] }
        ).data[0]?.toolDetails;
      await post('/sync');
      return {
        ...booted,
        post,
        details,
        offer: (next: typeof tools) => {
          tools = next;
        },
      };
    };

    it('lists every tool with its approval, and a new tool as pending since the sync found it', async () => {
      const { post, details, offer } = await connected();
      offer([
        { name: 'search_cases', description: 'Søk i saker' },
        { name: 'get_case', description: 'Hent en sak' },
      ]);
      await post('/sync');

      expect(await details()).toEqual([
        {
          name: 'saker.search_cases',
          description: 'Søk i saker',
          state: 'approved',
          since: expect.any(String),
          changes: false,
        },
        {
          name: 'saker.get_case',
          description: 'Hent en sak',
          state: 'pending',
          since: expect.any(String),
          changes: false,
        },
      ]);
    });

    it('records when a connection was registered', async () => {
      const { app } = await boot();

      const registered = await app.request(`/tenants/${tenant}/tool-connections`, {
        method: 'POST',
        headers: as('kari', { 'change-reason': 'test av endringen' }),
        body: JSON.stringify({
          id: 'arkiv',
          name: 'Arkiv',
          endpoint: 'https://arkiv.example.no/mcp',
          version: '1',
          allow: [{ host: 'arkiv.example.no' }],
        }),
      });
      const listed = (await (
        await app.request(`/tenants/${tenant}/tool-connections`, { headers: as('per') })
      ).json()) as { data: { id: string; connectedAt?: string; toolDetails: unknown[] }[] };

      expect(registered.status).toBe(200);
      expect(listed.data.find((c) => c.id === 'arkiv')).toMatchObject({
        connectedAt: expect.any(String),
        toolDetails: [],
      });
    });

    it('records who approved a tool and when', async () => {
      const { post, details, offer } = await connected();
      offer([
        { name: 'search_cases', description: 'Søk i saker' },
        { name: 'get_case', description: 'Hent en sak' },
      ]);
      await post('/sync');

      const approved = await post('/approve', 'kari', { tool: 'saker.get_case' });

      expect(approved.status).toBe(200);
      expect((await details())?.find((d) => d.name === 'saker.get_case')).toMatchObject({
        state: 'approved',
        since: expect.any(String),
        approvedBy: 'employee:test:kari',
      });
    });

    it('revokes an approved tool so services can no longer call it until it is approved again', async () => {
      const { post, details, platform, admin } = await connected();

      const revoked = await post('/revoke', 'kari', { tool: 'saker.search_cases' });

      expect(revoked.status).toBe(200);
      expect(await revoked.json()).toEqual({ revoked: 'saker.search_cases' });
      expect(platform.mcp.resolve('saker.search_cases', '1', toolCtx, tenant)).toBeUndefined();
      expect(await details()).toEqual([
        expect.objectContaining({ name: 'saker.search_cases', state: 'pending' }),
      ]);
      expect(await admin.audit(tenant)).toContainEqual(
        expect.objectContaining({ action: 'platform.tools.revoke', reason: 'test av endringen' }),
      );
      await post('/sync');
      expect(await details()).toEqual([
        expect.objectContaining({ name: 'saker.search_cases', state: 'pending' }),
      ]);
      expect((await post('/approve', 'kari', { tool: 'saker.search_cases' })).status).toBe(200);
      expect(platform.mcp.resolve('saker.search_cases', '1', toolCtx, tenant)).toBeDefined();
    });

    it('keeps a tool revoked when the revoke lands while a sync records how it went', async () => {
      const { post, details, platform } = await connected();
      const connections = platform.connections;
      const update = connections.update.bind(connections);
      let writes = 0;
      connections.update = async (...args) => {
        writes += 1;
        if (writes === 2) await post('/revoke', 'kari', { tool: 'saker.search_cases' });
        return update(...args);
      };

      await post('/sync');

      expect(await details()).toEqual([
        expect.objectContaining({ name: 'saker.search_cases', state: 'pending' }),
      ]);
      expect((await connections.get(tenant, 'saker'))?.lastSync).toMatchObject({ ok: true });
    });

    it('answers tool-not-found for a tool the connection has not approved or does not offer', async () => {
      const { post } = await connected();

      const unknown = await post('/revoke', 'kari', { tool: 'saker.slett_alt' });
      const notPending = await post('/approve', 'kari', { tool: 'saker.search_cases' });

      for (const res of [unknown, notPending]) {
        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ type: 'urn:genai:problem:tool-not-found' });
      }
    });

    it('lets only people with manage-services in the organisation revoke a tool, with a reason', async () => {
      const { post, platform, app } = await connected();

      const user = await post('/revoke', 'per', { tool: 'saker.search_cases' });
      const outsider = await post('/revoke', 'ola', { tool: 'saker.search_cases' });
      const noReason = await app.request(`/tenants/${tenant}/tool-connections/saker/revoke`, {
        method: 'POST',
        headers: as('kari'),
        body: JSON.stringify({ tool: 'saker.search_cases' }),
      });

      expect(user.status).toBe(403);
      expect(outsider.status).toBe(404);
      expect(noReason.status).toBe(400);
      expect(platform.mcp.resolve('saker.search_cases', '1', toolCtx, tenant)).toBeDefined();
    });
  });

  it('keeps no trace of a tool server error that echoes the secret, plain, base64-encoded or split, and gives every member only the code', async () => {
    const { platform, app, admin } = await boot();
    const secret = 'tool-token-7f3a';
    const encoded = Buffer.from(secret).toString('base64');
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString()));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            error: {
              code: -32000,
              message: `refused ${req.headers.authorization}, ${encoded}, tool- token- 7f3a`,
            },
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    await app.request(`/tenants/${tenant}/secrets/case-api`, {
      method: 'PUT',
      headers: as('kari', { 'change-reason': 'test av endringen' }),
      body: JSON.stringify({ value: secret, allowedHosts: [`http://127.0.0.1:${port}`] }),
    });
    await platform.connections.save({
      connection: {
        id: 'saker',
        tenant,
        name: 'Saksarkiv',
        endpoint: `http://127.0.0.1:${port}/mcp`,
        version: '1',
        allow: [{ host: '127.0.0.1', port }],
        auth: { kind: 'bearer', secret: `secret://tenant/${tenant}/case-api` },
      },
      tools: [],
      pending: [],
    } as Parameters<typeof platform.connections.save>[0]);

    const sync = await app.request(`/tenants/${tenant}/tool-connections/saker/sync`, {
      method: 'POST',
      headers: as('kari', { 'change-reason': 'test av endringen' }),
    });
    const listed = async (who: string) =>
      (await app.request(`/tenants/${tenant}/tool-connections`, { headers: as(who) })).text();
    const seen = [
      await sync.text(),
      JSON.stringify(await platform.connections.get(tenant, 'saker')),
      await listed('kari'),
      await listed('per'),
      JSON.stringify(await admin.audit(tenant)),
    ];

    expect(sync.status).toBe(400);
    for (const text of seen) {
      expect(text).not.toContain('7f3a');
      expect(text).not.toContain('token');
      expect(text).not.toContain(encoded);
      expect(text).not.toContain('refused');
    }
    expect(
      (await admin.audit(tenant)).filter((e) => e.action === 'platform.tools.sync'),
    ).toMatchObject([{ outcome: 'rejected' }]);
    expect(JSON.parse(await listed('per'))).toMatchObject({
      data: [{ lastSync: { ok: false, code: 'protocol_error' } }],
    });
  });

  it('records feedback on an answer through the KA-compatible route', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(singleCall('enkel'), 'test', 'test');
    const capability = platform.registry
      .all()
      .find((c) => c.descriptor.id === `${tenant}/enkel/default`);
    const run = await platform.kernel.invoke(
      { kind: 'employee', issuer: 'test', subject: 'kari', tenant },
      capability?.descriptor.id ?? '',
      { data: { query: 'hei' } },
    );
    await run.result;

    const res = await app.request('/api/feedback', {
      method: 'POST',
      headers: as('kari'),
      body: JSON.stringify({
        conversation_id: 'c1',
        rating: 'up',
        task: run.task,
        comment: 'Bra svar',
      }),
    });
    const listed = await app.request(`/tenants/${tenant}/feedback?service=enkel`, {
      headers: as('kari'),
    });

    expect(res.status).toBe(201);
    expect(((await listed.json()) as { data: unknown[] }).data).toEqual([
      {
        rating: 'up',
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as unknown,
        question: expect.any(String) as unknown,
        comment: 'Bra svar',
      },
    ]);
  });

  it('passes the frontend contract suite for a browser client with a token, feedback included', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(singleCall('enkel'), 'test', 'test');
    const client = createClient({
      baseUrl: 'http://platform.test',
      token: 'kari',
      fetch: ((url, init) => app.request(String(url), init)) as typeof fetch,
    });

    const result = await runContract(
      frontendContract,
      async () => ({
        subject: { client, service: 'enkel__default', question: 'hei', feedback: true },
      }),
      { timeoutMs: 30_000 },
    );

    expect(result.results.filter((r) => r.status === 'failed')).toEqual([]);
  });

  it('runs an evaluation and refuses to publish a version that scores worse', async () => {
    const { platform, app, state } = await boot();
    const evaluation = { testSets: ['mini'], gates: ['pattern-no-regression'] };
    const v1 = singleCall('gated', { evaluation });
    const v2 = singleCall('gated', {
      evaluation,
      strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar svært kort.' } },
    });
    const first = await platform.definitions.publish(v1, 'test', 'test');
    expect(first.ok).toBe(true);
    await platform.evalStores.testSets.put({
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant, id: 'mini', name: 'Mini', version: 1 },
      spec: {
        service: 'gated',
        cases: [
          {
            id: 'a',
            split: 'validation',
            input: 'status',
            expected: { answerPattern: '(?i)publisert' },
          },
          {
            id: 'b',
            split: 'validation',
            input: 'abonnement',
            expected: { answerPattern: '(?i)publisert' },
          },
        ],
      },
    } as Parameters<typeof platform.evalStores.testSets.put>[0]);
    const evaluate = async (subject: string) => {
      const started = await app.request(`/tenants/${tenant}/eval-runs`, {
        method: 'POST',
        headers: as('kari'),
        body: JSON.stringify({
          capability: `${tenant}/gated/default`,
          testSet: { id: 'mini' },
          evaluators: ['contract'],
          provenance: { commit: 'test', data: 'test' },
          service: 'gated',
          subject,
        }),
      });
      const { task } = (await started.json()) as { task: string };
      for (let i = 0; i < 200; i += 1) {
        const status = (await (
          await app.request(`/eval-tasks/${task}`, { headers: as('kari') })
        ).json()) as { state: string };
        if (status.state !== 'running') return status;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('eval did not finish');
    };

    const current = await platform.definitions.get('Service', tenant, 'gated');
    state.answer = 'Den er publisert.';
    expect((await evaluate(definitionSubject(current?.definition.spec))).state).toBe('completed');
    const unevaluated = await platform.definitions.publish(v2, 'test', 'test');
    const candidate =
      /subject (spec:[0-9a-f]+)/.exec(
        unevaluated.ok ? '' : (unevaluated.errors[0]?.message ?? ''),
      )?.[1] ?? '';
    expect(candidate).toMatch(/^spec:/);
    state.answer = 'Vet ikke.';
    await evaluate(candidate);
    const worse = await platform.definitions.publish(v2, 'test', 'test');
    state.answer = 'Den er publisert.';
    await evaluate(candidate);
    const better = await platform.definitions.publish(v2, 'test', 'test');

    expect(unevaluated.ok).toBe(false);
    expect(worse).toMatchObject({ ok: false, errors: [{ path: 'spec.evaluation' }] });
    expect(better.ok).toBe(true);
  });

  it('a KA change that holds back more answers than the version in use is refused at publish', async () => {
    const { platform, app, state } = await boot();
    const ka = yaml('techniques/ka-agent.yaml') as {
      spec: { technique: { testSets: string[]; gates: string[] } };
    };
    const simple = yaml('techniques/simple-answer.yaml') as {
      metadata: Record<string, unknown>;
      spec: { technique: Record<string, unknown> };
    };
    const technique = {
      ...simple,
      metadata: { ...simple.metadata, id: 'ka-like', name: 'KA-lik' },
      spec: {
        ...simple.spec,
        technique: {
          ...simple.spec.technique,
          purpose: 'write',
          testSets: ['mini-ka'],
          gates: ka.spec.technique.gates,
        },
      },
    };
    expect((await platform.definitions.publish(technique, 'test', 'test')).ok).toBe(true);
    const bound = (instructions?: string) =>
      singleCall('ka-gated', {
        strategy: {
          id: 'step-flow',
          version: 1,
          config: {
            flow: 'ka-like@1',
            ...(instructions ? { serviceInstructions: instructions } : {}),
          },
        },
        evaluation: { testSets: [], gates: [], fromTechnique: true },
      });
    expect((await platform.definitions.publish(bound(), 'test', 'test')).ok).toBe(true);
    await platform.evalStores.testSets.put({
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant, id: 'mini-ka', name: 'Mini KA', version: 1 },
      spec: {
        service: 'ka-gated',
        cases: ['status', 'abonnement'].map((input, i) => ({
          id: `k${i}`,
          split: 'validation',
          input,
          grounding: 'answer-only',
          expected: { referenceAnswer: 'Den er publisert.' },
        })),
      },
    } as Parameters<typeof platform.evalStores.testSets.put>[0]);
    const evaluate = async (service: string, subject: string) => {
      const started = await app.request(`/tenants/${tenant}/eval-runs`, {
        method: 'POST',
        headers: as('kari'),
        body: JSON.stringify({
          capability: `${tenant}/${service}/default`,
          testSet: { id: 'mini-ka' },
          evaluators: ['contract'],
          provenance: { commit: 'test', data: 'test' },
          service,
          subject,
        }),
      });
      const { task } = (await started.json()) as { task: string };
      for (let i = 0; i < 200; i += 1) {
        const status = (await (
          await app.request(`/eval-tasks/${task}`, { headers: as('kari') })
        ).json()) as { state: string };
        if (status.state !== 'running') return status.state;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('eval did not finish');
    };

    const current = await platform.definitions.get('Service', tenant, 'ka-gated');
    state.answer = 'Den er publisert.';
    expect(await evaluate('ka-gated', definitionSubject(current?.definition.spec))).toBe(
      'completed',
    );
    const unevaluated = await platform.definitions.publish(bound('Svar strengt.'), 'test', 'test');
    const candidate =
      /subject (spec:[0-9a-f]+)/.exec(
        unevaluated.ok ? '' : (unevaluated.errors[0]?.message ?? ''),
      )?.[1] ?? '';
    state.answer = 'Kildene i Kudos dekker ikke dette.';
    await evaluate('ka-gated', candidate);
    const heldBack = await platform.definitions.publish(bound('Svar strengt.'), 'test', 'test');
    state.answer = 'Den er publisert.';
    await evaluate('ka-gated', candidate);
    const answered = await platform.definitions.publish(bound('Svar strengt.'), 'test', 'test');

    expect(candidate).toMatch(/^spec:/);
    expect(heldBack).toMatchObject({ ok: false, errors: [{ path: 'spec.evaluation' }] });
    expect(heldBack.ok ? '' : heldBack.errors[0]?.message).toContain('answer-rate-no-decrease');
    expect(answered.ok).toBe(true);
  });

  it("a service on a technique is not gated by the technique's test sets unless it opts in", async () => {
    const { platform } = await boot();
    const simple = yaml('techniques/simple-answer.yaml') as {
      metadata: Record<string, unknown>;
      spec: { technique: Record<string, unknown> };
    };
    await platform.definitions.publish(
      {
        ...simple,
        metadata: { ...simple.metadata, id: 'gated-technique', name: 'Med krav' },
        spec: {
          ...simple.spec,
          technique: {
            ...simple.spec.technique,
            testSets: ['finnes-ikke'],
            gates: ['answer-rate-no-decrease'],
          },
        },
      },
      'test',
      'test',
    );
    const bound = (evaluation?: Record<string, unknown>) =>
      singleCall('arver', {
        strategy: { id: 'step-flow', version: 1, config: { flow: 'gated-technique@1' } },
        ...(evaluation ? { evaluation } : {}),
      });
    expect((await platform.definitions.publish(bound(), 'test', 'test')).ok).toBe(true);

    expect(await platform.definitions.publish(bound(), 'test', 'test')).toMatchObject({ ok: true });
    expect(
      await platform.definitions.publish(
        bound({ testSets: [], gates: [], fromTechnique: true }),
        'test',
        'test',
      ),
    ).toMatchObject({ ok: false, errors: [{ path: 'spec.evaluation' }] });
    expect(
      await platform.definitions.publish(
        bound({
          testSets: ['finnes-ikke'],
          gates: ['claim-support-no-decrease'],
          fromTechnique: true,
        }),
        'test',
        'test',
      ),
    ).toMatchObject({ ok: true });
  });

  it('needs a quality run for a channel change when the answers in use never passed today’s gates', async () => {
    const { platform } = await boot();
    const gated = await gatedService(platform, 'kanal-uten-maling');

    expect((await gated.publish({})).ok).toBe(true);
    expect(await gated.publish({ exposure: { openai: true, a2a: true } })).toMatchObject({
      ok: false,
      errors: [{ path: 'spec.evaluation' }],
    });
  });

  it('publishes a channel change without a new run when the same answers passed today’s gates, and audits the skip with the matched version and runs whatever route publishes it', async () => {
    const { platform, app, state, audits } = await boot();
    const gated = await gatedService(platform, 'kanal');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'kanal', await gated.subjectOfLatest());
    const [run] = await platform.evalStores.runs.list({ tenant, service: 'kanal' });

    const published = await gated.publish({ exposure: { openai: true, a2a: true } });

    expect(published.ok).toBe(true);
    expect(audits.find((a) => a.action === 'platform.service.publish.earlier-run')).toMatchObject({
      tenant,
      target: 'Service:kanal@2',
      reason: expect.stringContaining(`same answers as version 1; runs ${run?.run.id} (mini)`),
    });
  });

  it('needs a quality run to restore a version that never passed today’s gates', async () => {
    const { platform } = await boot();
    const service = (spec: Record<string, unknown>) =>
      platform.definitions.publish(singleCall('gjenopprett', spec), 'test', 'test');
    expect((await service({})).ok).toBe(true);
    expect((await service(shorter)).ok).toBe(true);
    const gated = await gatedService(platform, 'gjenopprett');

    expect(await gated.publish({})).toMatchObject({
      ok: false,
      errors: [{ path: 'spec.evaluation' }],
    });
  });

  it('needs a quality run to restore exactly a version that was rolled back, but not one that passed and stayed', async () => {
    const { platform, app, state } = await boot();
    const gated = await gatedService(platform, 'tilbake');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'tilbake', await gated.subjectOfLatest());
    const environments = `/tenants/${tenant}/services/tilbake/environments`;
    const change = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: as('kari', { 'change-reason': 'tester tilbakerulling' }),
        body: JSON.stringify(body),
      });
    expect((await change(environments, { name: 'test' })).status).toBe(201);
    await gated.publishEvaluated(app, shorter);
    expect((await change(`${environments}/prod/promote`, {})).status).toBe(200);
    expect((await change(`${environments}/prod/rollback`, {})).status).toBe(200);

    const rolledBack = await gated.publish(shorter);
    const stayed = await gated.publish({});

    expect(rolledBack).toMatchObject({ ok: false, errors: [{ path: 'spec.evaluation' }] });
    expect(stayed.ok).toBe(true);
  });

  it('needs a quality run to publish again the answers of a version a later publish went back from', async () => {
    const { platform, app, state } = await boot();
    const gated = await gatedService(platform, 'frem-og-tilbake');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'frem-og-tilbake', await gated.subjectOfLatest());
    await gated.publishEvaluated(app, shorter);
    expect((await gated.publish({})).ok).toBe(true);

    expect(await gated.publish(shorter)).toMatchObject({
      ok: false,
      errors: [{ path: 'spec.evaluation' }],
    });
  });

  it('needs a quality run to restore exactly a version whose answers a later version was rolled back from, though that later version passed on the earlier run', async () => {
    const { platform, app, state } = await boot();
    const gated = await gatedService(platform, 'samme-svar');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'samme-svar', await gated.subjectOfLatest());
    const environments = `/tenants/${tenant}/services/samme-svar/environments`;
    const change = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: as('kari', { 'change-reason': 'tester tilbakerulling' }),
        body: JSON.stringify(body),
      });
    expect((await change(environments, { name: 'test' })).status).toBe(201);
    await gated.publishEvaluated(app, shorter);
    expect((await change(`${environments}/prod/promote`, {})).status).toBe(200);
    expect((await gated.publish({ ...shorter, exposure: { openai: true, a2a: true } })).ok).toBe(
      true,
    );
    expect((await change(`${environments}/prod/promote`, {})).status).toBe(200);
    expect((await change(`${environments}/prod/rollback`, {})).status).toBe(200);

    expect(await gated.publish(shorter)).toMatchObject({
      ok: false,
      errors: [{ path: 'spec.evaluation' }],
    });
  });

  it('shows the spend of a service in the answer to a cost cap change only to a member who may see usage', async () => {
    const { platform, app } = await boot();
    expect((await platform.definitions.publish(singleCall('takvis'), 'test', 'test')).ok).toBe(
      true,
    );

    const set = await app.request(`/tenants/${tenant}/services/takvis/cost-cap`, {
      method: 'PUT',
      headers: as('lise', { 'change-reason': 'tester kostnadstak' }),
      body: JSON.stringify({ krPerMonth: 50 }),
    });

    expect(set.status).toBe(200);
    const body = (await set.json()) as Record<string, unknown>;
    expect(body.krPerMonth).toBe(50);
    expect(body).not.toHaveProperty('spentKr');
  });

  it('answers a refused cost cap change with a genki problem type', async () => {
    const { platform, app } = await boot();
    expect((await platform.definitions.publish(singleCall('taktype'), 'test', 'test')).ok).toBe(
      true,
    );
    const put = (id: string, krPerMonth: unknown) =>
      app.request(`/tenants/${tenant}/services/${id}/cost-cap`, {
        method: 'PUT',
        headers: as('kari', { 'change-reason': 'tester kostnadstak' }),
        body: JSON.stringify({ krPerMonth }),
      });

    expect(await (await put('taktype', -1)).json()).toMatchObject({
      type: 'urn:genai:problem:invalid-request',
    });
    expect(await (await put('finnes-ikke', 5)).json()).toMatchObject({
      type: 'urn:genai:problem:not-found',
    });
  });

  it('refuses a run of a service once it has spent its cost cap, set by its owner with a reason and audited', async () => {
    const { platform, app, audits, admin, state } = await boot({
      prices: { 'foundry-openai/gpt-4o-2m-tps': { inputPerThousand: 100, outputPerThousand: 100 } },
      now: () => Date.parse('2026-01-15T10:00:00Z'),
    });
    expect((await platform.definitions.publish(singleCall('tak'), 'test', 'test')).ok).toBe(true);
    const cap = (krPerMonth: unknown, headers: Record<string, string> = {}, who = 'kari') =>
      app.request(`/tenants/${tenant}/services/tak/cost-cap`, {
        method: 'PUT',
        headers: as(who, headers),
        body: JSON.stringify({ krPerMonth }),
      });

    expect((await cap(0.01)).status).toBe(400);
    expect((await cap(-1, { 'change-reason': 'tester kostnadstak' })).status).toBe(400);
    expect((await cap(0.004, { 'change-reason': 'tester kostnadstak' })).status).toBe(400);
    expect((await cap(1_000_001, { 'change-reason': 'tester kostnadstak' })).status).toBe(400);
    expect((await cap(0.01, { 'change-reason': 'tester kostnadstak' }, 'per')).status).toBe(403);
    const set = await cap(0.01, { 'change-reason': 'tester kostnadstak' });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual({
      krPerMonth: 0.01,
      spentKr: 0,
      since: '2026-01-01T00:00:00.000Z',
    });
    expect(
      (await admin.audit(tenant)).find(
        (a) => a.action === 'platform.service.cost-cap' && a.outcome === 'applied',
      ),
    ).toMatchObject({
      outcome: 'applied',
      reason: 'tester kostnadstak',
    });

    state.usage = { prompt_tokens: 1000, completion_tokens: 1000, total_tokens: 2000 };
    expect(await chat(app, 'tak__default', 'hei')).toBeTruthy();
    const refused = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: as('kari'),
      body: JSON.stringify({ model: 'tak__default', messages: [{ role: 'user', content: 'hei' }] }),
    });
    const shown = await app.request(`/tenants/${tenant}/services/tak/cost-cap`, {
      headers: as('kari'),
    });

    expect(refused.status).toBe(429);
    expect(JSON.stringify(await refused.json())).toContain('used its cost cap');
    expect(audits.find((a) => a.action === 'platform.service.cost-cap.refused')).toMatchObject({
      outcome: 'rejected',
      target: `service:${tenant}/tak`,
    });
    expect(((await shown.json()) as { spentKr: number }).spentKr).toBeGreaterThan(0);
    expect(
      await (
        await app.request(`/tenants/${tenant}/services/tak/cost-cap`, { headers: as('per') })
      ).json(),
    ).not.toHaveProperty('spentKr');
  });

  it('never counts a quality run on another model as the measurement for the model being published', async () => {
    const { platform, app, state } = await boot();
    const gated = await gatedService(platform, 'annen-modell');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'annen-modell', await gated.subjectOfLatest());
    const otherModel = { model: { primary: 'foundry-openai/gpt-5.6-terra', residency: 'global' } };
    const refused = await gated.publish(otherModel);
    const subject =
      /subject (spec:[0-9a-f]+)/.exec(refused.ok ? '' : (refused.errors[0]?.message ?? ''))?.[1] ??
      '';
    await evalRun(app, 'annen-modell', subject);

    expect(await gated.publish(otherModel)).toMatchObject({
      ok: false,
      errors: [{ path: 'spec.evaluation' }],
    });
  });

  it('a rollback waits for a publish of the same service to finish', async () => {
    const { platform, app } = await boot();
    expect((await platform.definitions.publish(singleCall('laas'), 'test', 'test')).ok).toBe(true);
    const environments = `/tenants/${tenant}/services/laas/environments`;
    const change = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: as('kari', { 'change-reason': 'tester laas' }),
        body: JSON.stringify(body),
      });
    expect((await change(environments, { name: 'test' })).status).toBe(201);
    expect(
      (await platform.definitions.publish(singleCall('laas', shorter), 'test', 'test')).ok,
    ).toBe(true);
    expect((await change(`${environments}/prod/promote`, {})).status).toBe(200);
    let release: () => void = () => undefined;
    const held = serviceLock(platform.configEntries)(
      tenant,
      'laas',
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    let settled = false;
    const rollback = Promise.resolve(change(`${environments}/prod/rollback`, {})).then((res) => {
      settled = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(settled).toBe(false);
    release();
    await held;
    expect((await rollback).status).toBe(200);
    expect(settled).toBe(true);
  });

  it('a publish waits while an environment change of the same service holds its lock', async () => {
    const { platform } = await boot();
    let release: () => void = () => undefined;
    const held = serviceLock(platform.configEntries)(
      tenant,
      'venter',
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    let settled = false;
    const publish = platform.definitions
      .publish(singleCall('venter'), 'test', 'test')
      .then((result) => {
        settled = true;
        return result;
      });
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(settled).toBe(false);
    release();
    await held;
    expect((await publish).ok).toBe(true);
  });

  const movingEnvironments = async (moves: (read: number) => boolean) => {
    const inner = new InMemoryConfigEntryStore();
    let armed = false;
    let reads = 0;
    const configStore: ConfigEntryStore = {
      append: (entry) => inner.append(entry),
      latest: (filter) => inner.latest(filter),
      history: async (kind, scope, id) => {
        const history = await inner.history(kind, scope, id);
        const last = history.at(-1);
        if (!armed || kind !== serviceEnvironmentsKind || !last) return history;
        reads += 1;
        if (!moves(reads)) return history;
        await inner.append({ ...last, version: last.version + 1 });
        return inner.history(kind, scope, id);
      },
    };
    const { platform, app } = await boot({ configStore });
    expect((await platform.definitions.publish(singleCall('flytter'), 'test', 'test')).ok).toBe(
      true,
    );
    expect(
      (
        await app.request(`/tenants/${tenant}/services/flytter/environments`, {
          method: 'POST',
          headers: as('kari', { 'change-reason': 'tester flytting' }),
          body: JSON.stringify({ name: 'test' }),
        })
      ).status,
    ).toBe(201);
    armed = true;
    return platform.definitions.publish(singleCall('flytter', shorter), 'test', 'test');
  };

  it('a publish is refused as stale when the environments of the service keep changing while it is checked', async () => {
    expect(await movingEnvironments(() => true)).toMatchObject({
      ok: false,
      stale: true,
    });
  });

  it('a publish checks again and goes through when the environments of the service changed once while it was checked', async () => {
    expect((await movingEnvironments((read) => read === 2)).ok).toBe(true);
  });

  it('needs a quality run to publish again the answers of a version an environment was promoted back from', async () => {
    const { platform, app, state } = await boot();
    const gated = await gatedService(platform, 'forfremmet-tilbake');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'forfremmet-tilbake', await gated.subjectOfLatest());
    const environments = `/tenants/${tenant}/services/forfremmet-tilbake/environments`;
    const change = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: as('kari', { 'change-reason': 'tester forfremming' }),
        body: JSON.stringify(body),
      });
    expect((await change(environments, { name: 'test' })).status).toBe(201);
    await gated.publishEvaluated(app, shorter);
    expect((await change(`${environments}/test/promote`, { from: 'prod' })).status).toBe(200);

    expect(await gated.publish(shorter)).toMatchObject({
      ok: false,
      errors: [{ path: 'spec.evaluation' }],
    });
  });

  it('keeps a publish that skipped the quality run when its audit cannot be written, so a retry cannot publish it twice', async () => {
    const { platform, app, state } = await boot({ auditFails: true });
    const gated = await gatedService(platform, 'uten-logg');
    expect((await gated.publish({})).ok).toBe(true);
    state.answer = 'Den er publisert.';
    await evalRun(app, 'uten-logg', await gated.subjectOfLatest());

    const published = await gated.publish({ exposure: { openai: true, a2a: true } });

    expect(published).toMatchObject({ ok: true, version: { version: 2 } });
  });

  describe('a service with prompt files', () => {
    const files = { 'prompts/stil.md': 'Svar kort.' };
    const fromFile = {
      strategy: { id: 'single-call', version: 1, config: { instructions: 'prompts/stil.md' } },
    };
    const channel = { ...fromFile, exposure: { openai: true, a2a: true } };
    const runOfPublished = async (app: Hono, service: string) => {
      const started = await app.request(`/tenants/${tenant}/services/${service}/eval-runs`, {
        method: 'POST',
        headers: as('kari'),
        body: JSON.stringify({ testSet: 'mini' }),
      });
      const { id } = (await started.json()) as { id: string };
      for (let i = 0; i < 200; i += 1) {
        const run = (await (
          await app.request(`/tenants/${tenant}/eval-runs/${id}`, { headers: as('kari') })
        ).json()) as { status: string };
        if (run.status !== 'queued' && run.status !== 'running') {
          expect(run.status).toBe('completed');
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('the test run did not finish');
    };

    it('needs a quality run when only the prompt files change', async () => {
      const { platform, app, state } = await boot();
      const gated = await gatedService(platform, 'nye-filer');
      expect((await gated.publish(fromFile, files)).ok).toBe(true);
      state.answer = 'Den er publisert.';
      await runOfPublished(app, 'nye-filer');

      expect(await gated.publish(fromFile, { 'prompts/stil.md': 'Svar langt.' })).toMatchObject({
        ok: false,
        errors: [{ path: 'spec.evaluation' }],
      });
    });

    it('publishes a channel change without a new run when a run recorded the same answers and files', async () => {
      const { platform, app, state } = await boot();
      const gated = await gatedService(platform, 'samme-filer');
      expect((await gated.publish(fromFile, files)).ok).toBe(true);
      state.answer = 'Den er publisert.';
      await runOfPublished(app, 'samme-filer');

      expect((await gated.publish(channel, files)).ok).toBe(true);
    });

    it('needs a quality run when the runs did not record which files they ran on', async () => {
      const { platform, app, state } = await boot();
      const gated = await gatedService(platform, 'ukjente-filer');
      expect((await gated.publish(fromFile, files)).ok).toBe(true);
      state.answer = 'Den er publisert.';
      await evalRun(app, 'ukjente-filer', await gated.subjectOfLatest());

      expect(await gated.publish(channel, files)).toMatchObject({
        ok: false,
        errors: [{ path: 'spec.evaluation' }],
      });
    });
  });

  it('lets a portal test run of the draft unlock a gated publish once publishing stamps the risk confirmation', async () => {
    const { platform, app, state } = await boot();
    const evaluation = { testSets: ['referanse'], gates: ['nynorsk-chrf'] };
    expect(
      (await platform.definitions.publish(singleCall('omset', { evaluation }), 'test', 'test')).ok,
    ).toBe(true);
    await platform.evalStores.testSets.put({
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant, id: 'referanse', name: 'Referanse', version: 1 },
      spec: {
        service: 'omset',
        cases: [
          {
            id: 'klage',
            split: 'validation',
            input: 'Hvis du er uenig i vedtaket, kan du klage.',
            expected: { referenceAnswer: 'Viss du er usamd i vedtaket, kan du klage.' },
            grounding: 'answer-only',
          },
        ],
      },
    } as Parameters<typeof platform.evalStores.testSets.put>[0]);
    const draft = singleCall('omset', {
      evaluation,
      strategy: { id: 'single-call', version: 1, config: { instructions: 'Omset til nynorsk.' } },
      riskConfirmation: { reasons: ['Ansatte får omsetjinga'], riskClass: 'limited' },
    });
    const publish = async () =>
      platform.definitions.publish(
        confirmedAs(draft as Definition, 'kari', new Date()),
        'kari',
        'ny instruks for nynorsk',
      );
    const beforeRun = await publish();
    await app.request(`/tenants/${tenant}/services/omset/draft`, {
      method: 'PUT',
      headers: as('kari', { 'change-reason': 'ny instruks' }),
      body: JSON.stringify({ definition: draft, files: {} }),
    });
    const testRun = async (answer: string) => {
      state.answer = answer;
      const started = await app.request(`/tenants/${tenant}/services/omset/eval-runs`, {
        method: 'POST',
        headers: as('kari'),
        body: JSON.stringify({ testSet: 'referanse', version: 'draft' }),
      });
      const { id } = (await started.json()) as { id: string };
      for (let i = 0; i < 200; i += 1) {
        const run = (await (
          await app.request(`/tenants/${tenant}/eval-runs/${id}`, { headers: as('kari') })
        ).json()) as { status: string };
        if (run.status !== 'queued' && run.status !== 'running') return run;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('the test run did not finish');
    };

    expect((await testRun('Noe helt annet.')).status).toBe('completed');
    const poorRun = await publish();
    await testRun('Viss du er usamd i vedtaket, kan du klage.');
    const goodRun = await publish();

    expect(beforeRun).toMatchObject({ ok: false, errors: [{ path: 'spec.evaluation' }] });
    expect(poorRun).toMatchObject({ ok: false, errors: [{ path: 'spec.evaluation' }] });
    expect(goodRun.ok).toBe(true);
  });

  it('serves the portal pages: overview, usage and an API key stored by digest until revoked', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(singleCall('pages'), 'test', 'test');
    await chat(app, 'pages__default', 'Hei');

    const overview = await app.request(`/tenants/${tenant}/overview`, { headers: as('kari') });
    const usage = await (
      await app.request(`/tenants/${tenant}/usage`, { headers: as('kari') })
    ).text();
    const created = await app.request(`/tenants/${tenant}/api-keys`, {
      method: 'POST',
      headers: as('kari', { 'change-reason': 'integrasjon for test' }),
      body: JSON.stringify({ name: 'Testnøkkel' }),
    });
    const { key, apiKey } = (await created.json()) as { key: string; apiKey: { id: string } };
    const stored = (await platform.apiKeys.list(tenant)).find((k) => k.id === apiKey.id);
    const revoked = await app.request(`/tenants/${tenant}/api-keys/${apiKey.id}/revoke`, {
      method: 'POST',
      headers: as('kari', { 'change-reason': 'ikke i bruk' }),
    });
    const keys = await platform.apiKeys.list(tenant);

    expect(overview.status).toBe(200);
    expect(usage).toContain('"requests"');
    expect(created.status).toBe(201);
    expect(stored?.digest).toBe(apiKeyDigest(key));
    expect(revoked.status).toBe(200);
    expect(keys.find((k) => k.id === apiKey.id)?.revokedAt).toBeDefined();
    expect(JSON.stringify(keys)).not.toContain(key);
  });

  it('serves the console pages: sharing a service and cancelling a running task', async () => {
    const { platform, app, state } = await boot();
    await platform.definitions.publish(singleCall('shared'), 'test', 'test');
    await chat(app, 'shared__default', 'Hei');

    const shared = await app.request(`/operator/shared-services/${tenant}/shared`, {
      method: 'PUT',
      headers: as('ops', { 'change-reason': 'tilby alle virksomheter' }),
      body: JSON.stringify({ availableTo: '*' }),
    });
    const finished = (await (
      await app.request(`/tenants/${tenant}/tasks`, { headers: as('kari') })
    ).json()) as { data: { id: string }[] };
    const cancelFinished = await app.request(`/operator/tasks/${finished.data[0]?.id}/cancel`, {
      method: 'POST',
      headers: as('ops', { 'change-reason': 'test av endringen' }),
    });
    state.delayMs = 1500;
    const slow = chat(app, 'shared__default', 'Ta deg tid').catch(() => undefined);
    let running: { task: string }[] = [];
    for (let i = 0; i < 40 && running.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      running = (
        (await (await app.request('/operator/running-tasks', { headers: as('ops') })).json()) as {
          data: { task: string }[];
        }
      ).data;
    }
    const cancelled = await app.request(`/operator/tasks/${running[0]?.task}/cancel`, {
      method: 'POST',
      headers: as('ops', { 'change-reason': 'avbryter test' }),
    });
    await slow;
    const refused = await app.request(`/operator/shared-services/${tenant}/shared`, {
      method: 'PUT',
      headers: as('kari', { 'change-reason': 'prøver på nytt nå' }),
      body: JSON.stringify({ availableTo: null }),
    });

    expect(shared.status).toBe(200);
    expect((await platform.definitions.get('Service', tenant, 'shared'))?.version).toBe(2);
    expect(cancelFinished.status).toBe(404);
    expect(running.length).toBe(1);
    expect(cancelled.status).toBe(200);
    expect(refused.status).toBe(403);
  });
});

describe('sharing a pinned older version', () => {
  const pinnedVersionOne = async (app: Hono, id: string) => {
    const res = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: as('kari', { 'GenAI-Version': '1' }),
      body: JSON.stringify({
        model: `${id}__default`,
        messages: [{ role: 'user', content: 'Hei' }],
      }),
    });
    expect(res.headers.get('genai-service-version')).toBe('1');
    return `${tenant}/${id}/default@1`;
  };
  const ola: Principal = {
    kind: 'employee',
    issuer: 'test',
    subject: 'ola',
    tenant: other,
    authorizedFor: [{ org: other }],
  } as Principal;

  it('a pinned older version is shared with the organisations the latest version names', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(singleCall('delt', { availableTo: [other] }), 'test', 't');
    await platform.definitions.publish(singleCall('delt'), 'test', 't');
    await platform.definitions.publish(singleCall('ny'), 'test', 't');
    await platform.definitions.publish(singleCall('ny', { availableTo: [other] }), 'test', 't');
    const unshared = await pinnedVersionOne(app, 'delt');
    const shared = await pinnedVersionOne(app, 'ny');

    const seen = (await platform.kernel.describe(ola)).map((d) => d.id);

    expect(seen).not.toContain(unshared);
    expect(seen).toContain(shared);
    await expect(platform.kernel.invoke(ola, unshared, { parts: [] })).rejects.toThrow(
      'not available',
    );
  });

  it('an organisation unshared from a service cannot run a pinned older version through an eval run', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(singleCall('delt', { availableTo: [other] }), 'test', 't');
    await platform.definitions.publish(singleCall('delt'), 'test', 't');
    const unshared = await pinnedVersionOne(app, 'delt');
    await platform.evalStores.testSets.put({
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant: other, id: 'mini', name: 'Mini', version: 1 },
      spec: { cases: [{ id: 'a', split: 'validation', input: 'hei', expected: {} }] },
    } as Parameters<typeof platform.evalStores.testSets.put>[0]);
    const evaluate = (capability: string) =>
      app.request(`/tenants/${other}/eval-runs`, {
        method: 'POST',
        headers: as('ola'),
        body: JSON.stringify({
          capability,
          testSet: { id: 'mini' },
          evaluators: ['contract'],
          provenance: { commit: 'test', data: 'test' },
        }),
      });

    const pinned = await evaluate(unshared);
    const latest = await evaluate(`${tenant}/delt/default`);

    expect(pinned.status).toBe(404);
    expect(latest.status).toBe(404);
  });

  it('runs an eval run of a pinned older version of a service shared with the organisation', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(singleCall('delt'), 'test', 't');
    await platform.definitions.publish(singleCall('delt', { availableTo: [other] }), 'test', 't');
    const pinned = await pinnedVersionOne(app, 'delt');
    await platform.evalStores.testSets.put({
      apiVersion: 'genai/v1',
      kind: 'TestSet',
      metadata: { tenant: other, id: 'mini', name: 'Mini', version: 1 },
      spec: { cases: [{ id: 'a', split: 'validation', input: 'hei', expected: {} }] },
    } as Parameters<typeof platform.evalStores.testSets.put>[0]);

    const started = await app.request(`/tenants/${other}/eval-runs`, {
      method: 'POST',
      headers: as('ola'),
      body: JSON.stringify({
        capability: pinned,
        testSet: { id: 'mini' },
        evaluators: ['contract'],
        provenance: { commit: 'test', data: 'test' },
      }),
    });

    expect(started.status).toBe(202);
  });
});
