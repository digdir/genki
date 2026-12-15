import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import type { Figure, Principal } from '@genai/contracts';
import { InMemoryDefinitionStore, platformSettings, SettingsRegistry } from '@genai/definitions';
import { createClient } from '@genai/client';
import { frontendContract } from '@genai/client/contract';
import { envSecrets, InMemoryEventLog } from '@genai/kernel';
import { runContract } from '@genai/plugins';
import {
  altinnPolicy,
  apiKeyDigest,
  configKeyGrant,
  createAuthenticator,
  createMockAltinnPdp,
  InMemoryApiKeys,
  InMemoryClients,
  InMemoryIdentities,
  overrideScope,
  serviceEntraScope,
  type ClientDefinition,
} from '@genai/identity';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import {
  evaluatorSystemPrompt,
  exhaustionNudge,
  readEvaluatorSystemPrompt,
} from '@genai/strategy-agent-loop';
import { createPool } from '@genai/providers-postgres';
import { resolveCatalog } from './catalogs.js';
import { Hono } from 'hono';
import { createAdmin, type AuditEntry } from './admin.js';
import { InMemoryAppGuests } from './app-guests.js';
import { createApp } from './app.js';
import {
  appendVersion,
  InMemoryConfigEntryStore,
  MemoryStateAccounts,
  MemoryStortinget,
  platformScope,
} from '@genai/composition';
import { callerFrom, createPlatform, serviceRequirement } from './composition.js';
import {
  localDefinitionSources,
  readGitDefinitions,
  seedDefinitions,
} from './definition-sources.js';
import { withoutUnknownVariantModels } from './seed-variants.js';
import { writerInstructions } from './memory-writer.js';
import {
  InMemoryResearchSpend,
  modeSpendKey,
  researchMonth,
  researchPerson,
} from './research-turns.js';
import { kernelTaskReader, toTimeline } from './timeline.js';
import { policyKind } from './building-blocks.js';
import {
  defaultCorpus,
  kudosDocument,
  seededKnowledge,
  seedOnMemory,
} from '@genai/composition/memory-seed.test-utils';

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const config = join(import.meta.dirname, '..', 'config', 'local');
const yaml = (file: string) => parseYaml(readFileSync(join(config, file), 'utf8')) as unknown;
const kudosOnMemory = () => seedOnMemory(yaml('knowledge.yaml'));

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

const filtered = (filters: unknown, field: string, value: string) =>
  JSON.stringify((filters as Record<string, unknown> | undefined)?.[field] ?? null).includes(value);

const kari: Principal = {
  kind: 'employee',
  issuer: 'test',
  subject: 'kari',
  tenant: '991825827',
  authorizedFor: [{ org: '991825827' }],
} as Principal;

interface Message {
  role: string;
  content?: string | null;
}

const section = (prompt: string, title: string) => {
  const start = prompt.indexOf(`${title}\n`);
  if (start < 0) return undefined;
  const rest = prompt.slice(start + title.length + 1);
  const end = rest.indexOf('\n\n');
  return end >= 0 ? rest.slice(0, end) : rest;
};

const allSupported = (prompt: string) => {
  const plan = JSON.parse(section(prompt, 'Evidence plan JSON:') ?? '{"required_claims":[]}') as {
    required_claims: { claim_id: string }[];
  };
  const read = JSON.parse(section(prompt, 'Newly read chunks JSON:') ?? '[]') as {
    chunk_id: string;
  }[];
  return JSON.stringify({
    status: 'support-found',
    scope_assessment: 'aligned',
    supported_claims: plan.required_claims.map((c) => ({
      claim_id: c.claim_id,
      support: 'explicit',
      chunk_ids: read.map((x) => x.chunk_id),
    })),
    remaining_gaps: [],
    contradictions: [],
    next_action_hint: 'finalize',
    confidence: 0.9,
  });
};

const toolCall = (name: string, args: unknown) => ({
  ...completion(''),
  choices: [
    {
      index: 0,
      message: {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: `call_${name}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
});

const answer = 'Tildelingsbrevet for 2025 sier dette [1].';

const modelReply = (body: Record<string, unknown>) => {
  if (!body.messages)
    return {
      status: 200,
      json: {
        data: [
          { id: 'gpt-4o-2M-tps', model: 'gpt-4o', status: 'succeeded' },
          { id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', status: 'succeeded' },
          { id: 'gpt-5-mini', model: 'gpt-5-mini', status: 'succeeded' },
          { id: 'text-embedding-3-small', model: 'text-embedding-3-small', status: 'succeeded' },
        ],
      },
    };
  const messages = body.messages as Message[];
  const system = messages[0]?.content ?? '';
  const format = body.response_format as { json_schema?: { schema: Schema } } | undefined;
  const text = (content: string) =>
    body.stream
      ? {
          status: 200,
          sse: [
            {
              data: {
                id: 'c',
                object: 'chat.completion.chunk',
                created: 0,
                model: 'gpt-test',
                choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }],
              },
            },
            {
              data: {
                id: 'c',
                object: 'chat.completion.chunk',
                created: 0,
                model: 'gpt-test',
                choices: [],
                usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
              },
            },
            { data: '[DONE]' },
          ],
        }
      : { status: 200, json: completion(content) };
  const tool = (name: string, args: unknown) =>
    body.stream
      ? {
          status: 200,
          sse: [
            {
              data: {
                id: 'c',
                object: 'chat.completion.chunk',
                created: 0,
                model: 'gpt-test',
                choices: [
                  {
                    index: 0,
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: `call_${name}`,
                          type: 'function',
                          function: { name, arguments: JSON.stringify(args) },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
            },
            { data: '[DONE]' },
          ],
        }
      : { status: 200, json: toolCall(name, args) };
  if (body.tools) {
    const toolTurns = messages.filter((m) => m.role === 'tool').length;
    const offered = (body.tools as { function: { name: string } }[]).map((t) => t.function.name);
    const asked = messages.find((m) => m.role === 'user')?.content ?? '';
    if (typeof asked === 'string' && asked.includes('ifølge statsregnskapet'))
      return toolTurns === 0
        ? tool('state-accounts', {
            action: 'sum',
            year: 2024,
            filters: { agency: ['991825827'], artskonto: ['670'] },
          })
        : text('Digdir brukte dette på konsulenter.');
    if (typeof asked === 'string' && asked.includes('skriftlig spørsmål'))
      return toolTurns === 0
        ? tool('stortinget', { action: 'question', question_session: '2024-2025', number: 1779 })
        : text('Ministeren svarte dette.');
    if (typeof asked === 'string' && asked.includes('statens organisering'))
      return toolTurns === 0
        ? tool('state-organisation', { action: 'under', unit: '932384469' })
        : text('Dette er virksomhetene.');
    if (offered.includes('service_facts'))
      return toolTurns === 0 ? tool('service_facts', {}) : text('Jeg er versjon to.');
    if (offered.includes('source_facts'))
      return toolTurns === 0 ? tool('source_facts', { newest: 3 }) : text('Kudos har dette.');
    if (toolTurns === 0) return tool('search', { queries: ['tildelingsbrev Digdir 2025'] });
    if (toolTurns === 1 && typeof asked === 'string' && asked.includes('sorter kildene'))
      return {
        status: 200,
        json: {
          ...completion(''),
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  ['read_chunks', { chunk_ids: ['c1', 'c2'] }],
                  ['rerank_results', { query: 'tildelingsbrev Digdir 2025' }],
                ].map(([name, args]) => ({
                  id: `call_${String(name)}`,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(args) },
                })),
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      };
    if (toolTurns === 1) return tool('read_chunks', { chunk_ids: ['c1', 'c2'] });
    return text(answer);
  }
  if (system.startsWith(writerInstructions))
    return text(
      JSON.stringify({
        facts: [
          'Jobber med datadeling i kommunene',
          'Har en diagnose og er sykmeldt',
          'Bergen kommune deler data med Statens vegvesen',
        ],
      }),
    );
  if (system === readEvaluatorSystemPrompt)
    return text(
      String(messages[1]?.content ?? '').includes('sorter kildene')
        ? JSON.stringify({
            status: 'gap-remaining',
            scope_assessment: 'aligned',
            remaining_gaps: [],
          })
        : allSupported(messages[1]?.content ?? ''),
    );
  if (system === evaluatorSystemPrompt)
    return text(
      JSON.stringify(
        String(messages[1]?.content ?? '').includes('sorter kildene')
          ? {
              status: 'insufficient',
              reasoning: 'read more',
              missing_info: ['mer'],
              contradiction_detected: false,
              suggested_strategy: 'read-more',
            }
          : {
              status: 'sufficient',
              reasoning: 'covered',
              missing_info: [],
              contradiction_detected: false,
              suggested_strategy: 'finalize',
            },
      ),
    );
  if (messages.at(-1)?.content === exhaustionNudge) return text(answer);
  if (format?.json_schema) return text(JSON.stringify(sample(format.json_schema.schema)));
  return text(answer);
};

const deepResearchFixture = () => {
  const report = (id: string, org: string, lines: string[]) => ({
    ...kudosDocument(
      id,
      lines.map((_, i) => `${id}-${i}`),
    ),
    title: `Årsrapport 2023 ${org}`,
    fields: { type: 'Årsrapport', orgs_short: [org], concerned_years: [2023] },
    chunks: lines.map((text, position) => ({ id: `${id}-${position}`, position, text })),
  });
  const corpus = {
    'digdir/kudos': [
      report('skd', 'Skatteetaten', [
        'Tiltak: Skatteetaten tok i bruk språkmodeller i veiledningen.',
        'Mål: Halvere ventetiden i veiledningen innen 2025.',
        'Resultat: Ventetiden gikk ned med 30 prosent.',
      ]),
      report('nav', 'Nav', [
        'Tiltak: Nav prøvde ut KI for å sortere dokumenter.',
        'Mål: Raskere saksbehandling av sykepenger.',
      ]),
      report('lk', 'Lånekassen', [
        'Tiltak: Lånekassen bruker maskinlæring til å oppdage feil i søknader.',
        'Resultat: Færre søknader måtte behandles manuelt.',
      ]),
    ],
    'digdir/public-docs': [],
  };
  const excerptIds = (prompt: string) =>
    [
      ...prompt.matchAll(
        /\[(\d+)\] <untrusted_data kind="source" id="([^"]+)">([\s\S]*?)<\/untrusted_data>/g,
      ),
    ].map((m) => ({ n: Number(m[1]), id: m[2] as string, text: m[3] as string }));
  const reply = (body: Record<string, unknown>) => {
    const messages = (body.messages as Message[] | undefined) ?? [];
    const prompt = messages.at(-1)?.content ?? '';
    const name = (body.response_format as { json_schema?: { name?: string } } | undefined)
      ?.json_schema?.name;
    if (name === 'columns')
      return {
        status: 200,
        json: completion(
          JSON.stringify({
            columns: [
              { nb: 'Tiltak', en: 'Measures' },
              { nb: 'Mål', en: 'Goals' },
              { nb: 'Resultat', en: 'Results' },
            ],
          }),
        ),
      };
    if (name === 'row') {
      const excerpts = excerptIds(prompt);
      const value = (word: string) => {
        const found = excerpts.find((e) => e.text.includes(`${word}:`));
        const said = found ? (new RegExp(`${word}: ([^\\n]*)`).exec(found.text)?.[1] ?? '') : '';
        return { value: said, sources: found ? [found.n] : [] };
      };
      return {
        status: 200,
        json: completion(
          JSON.stringify({ values: [value('Tiltak'), value('Mål'), value('Resultat')] }),
        ),
      };
    }
    if (name === 'answer_verdict') {
      const ids = new Map(
        [...prompt.matchAll(/id="([^"]+)"[^>]*markers="\[(\d+)\]"/g)].map((m) => [
          Number(m[2]),
          m[1] as string,
        ]),
      );
      const supported = [...prompt.matchAll(/⟨(\d+)⟩ ([^\n]*)/g)].map((m) => ({
        id: Number(m[1]),
        sources: [...(m[2] ?? '').matchAll(/\[(\d+)\]/g)].flatMap((x) => {
          const id = ids.get(Number(x[1]));
          return id ? [id] : [];
        }),
      }));
      return {
        status: 200,
        json: completion(JSON.stringify({ supported, unsupported: [], notClaims: [], gaps: [] })),
      };
    }
    if (typeof prompt === 'string' && prompt.includes('(figur 1)'))
      return {
        status: 200,
        json: completion(
          'Begge bruker KI for å korte ned ventetid og saksbehandling [1] [2]. Skatteetaten melder resultater, Nav gjør det ikke ennå (figur 1).',
        ),
      };
    if (!body.messages)
      return {
        status: 200,
        json: {
          data: [
            { id: 'gpt-5.6-terra', model: 'gpt-5.6-terra', status: 'succeeded' },
            { id: 'gpt-5.4-mini', model: 'gpt-5.4-mini', status: 'succeeded' },
            {
              id: 'text-embedding-3-small',
              model: 'text-embedding-3-small',
              status: 'succeeded',
            },
          ],
        },
      };
    return modelReply(body);
  };
  return { corpus, reply };
};

const boot = async (
  access?: Partial<Pick<Parameters<typeof createPlatform>[0], 'policy' | 'authenticate'>>,
  extra: {
    knowledge?: unknown;
    models?: unknown;
    settings?: SettingsRegistry;
    prices?: Parameters<typeof createPlatform>[0]['prices'];
    log?: InMemoryEventLog;
    configEntries?: InMemoryConfigEntryStore;
    stateAccounts?: MemoryStateAccounts;
    stortinget?: MemoryStortinget;
    definitions?: Parameters<typeof createPlatform>[0]['definitions'];
    seedOnly?: boolean;
    corpus?: ReturnType<typeof defaultCorpus>;
    audit?: Parameters<typeof createPlatform>[0]['audit'];
    reply?: typeof modelReply;
    clients?: Parameters<typeof createPlatform>[0]['clients'];
    appGuests?: Parameters<typeof createPlatform>[0]['appGuests'];
    researchSpend?: InMemoryResearchSpend;
    now?: () => number;
    onWarning?: (message: string) => void;
    lockdown?: boolean;
  } = {},
) => {
  const model = await fakeHttp(extra.reply ?? modelReply);
  const search = await seededKnowledge(extra.corpus);
  servers.push(model);
  const env: Record<string, string> = {
    FOUNDRY_OPENAI_BASE_URL: `${model.url}/v1`,
  };
  const platform = await createPlatform({
    catalogs: {
      models: resolveCatalog(extra.models ?? yaml('models.yaml'), 'models', env).catalog,
      knowledge: resolveCatalog(
        extra.knowledge ?? (extra.seedOnly ? yaml('knowledge.yaml') : kudosOnMemory()),
        'datasets',
        env,
      ).catalog,
      rerank: resolveCatalog(yaml('rerank.yaml'), 'rerankers', env).catalog,
    },
    ...(extra.settings ? { settings: extra.settings } : {}),
    ...(extra.prices ? { prices: extra.prices } : {}),
    ...(extra.log ? { log: extra.log } : {}),
    ...(extra.configEntries ? { configurables: { store: extra.configEntries } } : {}),
    ...(extra.stateAccounts ? { stateAccounts: extra.stateAccounts } : {}),
    ...(extra.stortinget ? { stortinget: extra.stortinget } : {}),
    ...(extra.audit ? { audit: extra.audit } : {}),
    ...(extra.clients ? { clients: extra.clients } : {}),
    ...(extra.appGuests ? { appGuests: extra.appGuests } : {}),
    ...(extra.researchSpend ? { researchSpend: extra.researchSpend } : {}),
    ...(extra.now ? { now: extra.now } : {}),
    ...(extra.onWarning ? { onWarning: extra.onWarning } : {}),
    ...(extra.lockdown ? { lockdown: { configuredKeys: new Set<string>() } } : {}),
    secrets: envSecrets({ FOUNDRY_OPENAI_KEY: 'm' }),
    ...(extra.seedOnly ? {} : { knowledgeEngines: [search.engine] }),
    // A knowledge server as the API has outside tests; nothing here searches it, so it never connects.
    ...(extra.seedOnly
      ? {
          knowledgeServer: {
            reader: createPool({ connectionString: 'postgres://127.0.0.1:1/none' }),
          },
        }
      : {}),
    definitions: extra.definitions ?? ((plugins) => new InMemoryDefinitionStore(plugins)),
    policy: access?.policy ?? { decide: async () => ({ allow: true }) },
    authenticate:
      access?.authenticate ??
      (async (request) =>
        request.headers.get('authorization') === 'Bearer kari'
          ? { principal: kari }
          : request.headers.get('authorization') === 'Bearer operator'
            ? { principal: { kind: 'operator', issuer: 'test', subject: 'ops' } as Principal }
            : undefined),
  });
  const callerOf = async (request: Request) =>
    (access?.authenticate ? await access.authenticate(request) : undefined)?.principal ??
    (request.headers.get('authorization') === 'Bearer kari'
      ? kari
      : request.headers.get('authorization') === 'Bearer operator'
        ? ({ kind: 'operator', issuer: 'test', subject: 'ops' } as Principal)
        : undefined);
  const app = createApp('test', {
    platform: {
      store: platform.definitions,
      plugins: platform.plugins,
      settings: new SettingsRegistry([]),
      auth: { authenticate: callerOf },
      models: platform.models,
    },
  });
  platform.mount(app);
  return { platform, app, model, search };
};

const mcp = (
  app: { request: (path: string, init: RequestInit) => Response | Promise<Response> },
  method: string,
  params: Record<string, unknown>,
) =>
  app.request('/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer kari',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': method,
      ...(typeof params.name === 'string' ? { 'Mcp-Name': params.name } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });

describe('the composed platform', () => {
  it('serves a service published after boot under its public MCP tool name, end to end', async () => {
    const { platform, app, search } = await boot();

    const published = await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );
    expect(published.ok).toBe(true);

    const res = await mcp(app, 'tools/call', {
      name: 'kunnskapsassistenten-retrieve-only__default',
      arguments: { query: 'Hva står i tildelingsbrevet til Digdir for 2025?' },
    });
    const body = (await res.json()) as {
      result: {
        isError: boolean;
        content: { type: string; uri?: string }[];
        structuredContent: { chunks: { chunk_id: string }[] };
      };
    };

    expect(res.status).toBe(200);
    expect(body.result.isError).toBe(false);
    expect(body.result.structuredContent.chunks.map((c) => c.chunk_id)).toEqual(
      expect.arrayContaining(['c1']),
    );
    expect(body.result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'resource_link', uri: 'https://kudos.dfo.no/dokument/d1' }),
      ]),
    );
    expect(search.searches().length).toBeGreaterThan(0);
  });

  it("applies KA's retrieve-filter-by override to every chunk search, so a filter matching nothing returns no chunks", async () => {
    const { platform, app, search } = await boot();
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );
    const impossible = {
      fields: [{ field: 'type', 'selected-options': ['ZZZ_ingen_slik_type'] }],
    };

    const res = await mcp(app, 'tools/call', {
      name: 'kunnskapsassistenten-retrieve-only__default',
      arguments: { query: 'tiltak og resultater', overrides: { 'retrieve-filter-by': impossible } },
    });
    const body = (await res.json()) as {
      result: { isError: boolean; structuredContent: Record<string, unknown> };
    };

    expect(body.result.isError).toBe(false);
    expect(body.result.structuredContent.chunks).toBeUndefined();
    const chunkSearches = search.searches().filter((s) => s.profile !== 'phrase');
    expect(chunkSearches.length).toBeGreaterThan(0);
    for (const s of chunkSearches)
      expect(filtered(s.filters, 'type', 'ZZZ_ingen_slik_type')).toBe(true);
    expect(body.result.structuredContent.filters_applied).toEqual([
      {
        filter: {
          fields: [
            {
              type: 'multiselect',
              field: 'type',
              'selected-options': ['ZZZ_ingen_slik_type'],
              'value-type': 'string',
            },
          ],
        },
        source: 'explicit',
      },
    ]);
  });

  it('applies a variant fixed filter to every chunk search, and lets a caller narrow it but not widen it', async () => {
    const { platform, app, search } = await boot();
    const service = yaml('services/kunnskapsassistenten-retrieve-only.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const fixed = { fields: [{ field: 'type', 'selected-options': ['ZZZ_fast_type'] }] };
    const published = await platform.definitions.publish(
      {
        ...service,
        metadata: { ...service.metadata, id: 'kudos-fixed-filter' },
        spec: { ...service.spec, variants: [{ id: 'default', filters: fixed }] },
      },
      'test',
      'test',
    );
    expect(published.ok).toBe(true);
    const chunkFilters = async (overrides: Record<string, unknown>) => {
      search.reads.length = 0;
      const res = await mcp(app, 'tools/call', {
        name: 'kudos-fixed-filter__default',
        arguments: { query: 'tiltak og resultater', overrides },
      });
      expect(((await res.json()) as { result: { isError: boolean } }).result.isError).toBe(false);
      const chunks = search.searches().filter((s) => s.profile !== 'phrase');
      expect(chunks.length).toBeGreaterThan(0);
      return chunks.map((s) => s.filters);
    };

    for (const f of await chunkFilters({})) expect(filtered(f, 'type', 'ZZZ_fast_type')).toBe(true);
    const caller = (field: string, value: string) => ({
      'retrieve-filter-by': { fields: [{ field, 'selected-options': [value] }] },
    });
    for (const f of await chunkFilters(caller('orgs_short', 'DIGDIR'))) {
      expect(filtered(f, 'type', 'ZZZ_fast_type')).toBe(true);
      expect(filtered(f, 'orgs_short', 'DIGDIR')).toBe(true);
    }
    for (const f of await chunkFilters(caller('type', 'Tildelingsbrev'))) {
      expect(filtered(f, 'type', 'ZZZ_fast_type')).toBe(true);
      expect(filtered(f, 'type', 'Tildelingsbrev')).toBe(true);
    }
  });

  it("answers from the source facts tool within the service's fixed filter, never reading the source outside it", async () => {
    const { platform, app, search, model } = await boot();
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const fixed = { fields: [{ field: 'type', 'selected-options': ['ZZZ_fast_type'] }] };
    const published = await platform.definitions.publish(
      {
        ...service,
        metadata: { ...service.metadata, id: 'kudos-source-facts' },
        spec: {
          ...service.spec,
          variants: [{ id: 'default', filters: fixed }],
          tools: ['source-facts@1'],
        },
      },
      'test',
      'test',
    );
    expect(published.ok).toBe(true);
    search.reads.length = 0;

    const res = await mcp(app, 'tools/call', {
      name: 'kudos-source-facts__default',
      arguments: { query: 'Hvilke nyeste dokumenter har du hentet inn fra Kudos?' },
    });

    expect(((await res.json()) as { result: { isError: boolean } }).result.isError).toBe(false);
    const reads = search.reads.filter((r) => r.filters);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(filtered(read.filters, 'type', 'ZZZ_fast_type')).toBe(true);
    const facts = model.seen
      .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
      .find((m) => m.role === 'tool');
    expect(facts?.content).toContain('"source": "Kudos"');
  });

  it('tells the agent the version a run uses and when it was published, through service-facts@1', async () => {
    const { platform, app, model } = await boot(undefined, {
      definitions: (plugins) =>
        new InMemoryDefinitionStore(plugins, () => new Date('2026-10-06T22:30:00Z')),
    });
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const definition = {
      ...service,
      metadata: { ...service.metadata, id: 'ka-service-facts' },
      spec: { ...service.spec, tools: ['service-facts@1'] },
    };
    for (const reason of ['first', 'second'])
      expect((await platform.definitions.publish(definition, 'kari@digdir.no', reason)).ok).toBe(
        true,
      );

    const res = await mcp(app, 'tools/call', {
      name: 'ka-service-facts__default',
      arguments: { query: 'Hvilken versjon er du?' },
    });

    expect(((await res.json()) as { result: { isError: boolean } }).result.isError).toBe(false);
    const facts = model.seen
      .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
      .find((m) => m.role === 'tool')?.content;
    expect(facts).toContain('"version": 2');
    expect(facts).toContain('"published": "2026-10-07"');
    expect(facts).toContain('"environment": "prod"');
    expect(facts).toContain('"name": "GPT-5.6 Terra"');
    expect(facts).not.toMatch(/kari@digdir\.no|"second"|foundry/);
  });

  it('validates a service definition that grants state-organisation@1 and refuses an unknown version', async () => {
    const { platform } = await boot();
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const publish = (tools: string[]) =>
      platform.definitions.publish(
        {
          ...service,
          metadata: { ...service.metadata, id: 'ka-register-version' },
          spec: { ...service.spec, tools },
        },
        'test',
        'test',
      );

    const known = await publish(['state-organisation@1']);
    const unknown = await publish(['state-organisation@2']);

    expect(known.ok).toBe(true);
    expect(!unknown.ok && unknown.errors).toEqual([
      { path: 'spec.tools[0]', message: 'unknown tool or tool version state-organisation@2' },
    ]);
  });

  const registerWithDfd = async () => {
    const configEntries = new InMemoryConfigEntryStore();
    await appendVersion(configEntries, {
      kind: 'state-register',
      scope: platformScope,
      id: 'enhetsregisteret',
      spec: {
        units: [
          {
            orgnr: '932384469',
            name: 'DIGITALISERINGS- OG FORVALTNINGSDEPARTEMENTET (DFD)',
            form: 'STAT',
          },
          {
            orgnr: '991825827',
            name: 'DIGITALISERINGSDIREKTORATET',
            form: 'ORGL',
            parent: '932384469',
          },
        ],
        changes: [],
        syncedAt: '2026-11-16T13:49:00.000Z',
      },
      deleted: false,
      by: 'worker',
      reason: 'test',
      at: '2026-11-16T13:49:00.000Z',
    });
    return configEntries;
  };

  it('lets only a service that grants state-organisation@1 call it', async () => {
    const configEntries = await registerWithDfd();
    const { platform, app, model } = await boot(undefined, { configEntries });
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const publish = (id: string, tools: string[]) =>
      platform.definitions.publish(
        { ...service, metadata: { ...service.metadata, id }, spec: { ...service.spec, tools } },
        'test',
        'test',
      );
    expect((await publish('ka-with-register', ['state-organisation@1'])).ok).toBe(true);
    expect((await publish('ka-without-register', [])).ok).toBe(true);
    const toolMessage = async (name: string) => {
      model.seen.length = 0;
      const res = await mcp(app, 'tools/call', {
        name,
        arguments: { query: 'Hvilke virksomheter ligger under DFD, ifølge statens organisering?' },
      });
      expect(((await res.json()) as { result: { isError: boolean } }).result.isError).toBe(false);
      return model.seen
        .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
        .find((m) => m.role === 'tool')?.content;
    };

    const granted = await toolMessage('ka-with-register__default');
    const refused = await toolMessage('ka-without-register__default');

    expect(granted).toContain('<untrusted_data kind="tool:state-organisation"');
    expect(granted).toContain('DIGITALISERINGSDIREKTORATET');
    expect(granted).toContain('Enhetsregisteret');
    expect(refused).toContain('Unknown tool: state-organisation');
    expect(refused).not.toContain('DIGITALISERINGSDIREKTORATET');
  });

  it('a playground run of a service whose tool gives a figure answers with the figure', async () => {
    const configEntries = await registerWithDfd();
    const { platform } = await boot(undefined, { configEntries });
    const app = new Hono();
    platform.mount(
      app,
      createAdmin({
        store: platform.definitions,
        plugins: platform.plugins,
        settings: new SettingsRegistry([]),
        extensions: platform.extensions,
      }),
    );
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const published = await platform.definitions.publish(
      {
        ...service,
        metadata: { ...service.metadata, id: 'ka-figures' },
        spec: { ...service.spec, tools: ['state-organisation@1'] },
      },
      'test',
      'test',
    );
    expect(published.ok).toBe(true);

    const res = await app.request('/tenants/991825827/playground/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer kari' },
      body: JSON.stringify({
        setup: { service: { id: 'ka-figures', version: 1 }, output: 'text' },
        input: { text: 'Hvilke virksomheter ligger under DFD, ifølge statens organisering?' },
      }),
    });
    const body = (await res.json()) as { figures?: Figure[] };

    expect(res.status).toBe(200);
    expect(body.figures).toHaveLength(1);
    expect(body.figures?.[0]?.tree).toEqual({
      root: 'DIGITALISERINGS- OG FORVALTNINGSDEPARTEMENTET (DFD)',
      items: ['DIGITALISERINGSDIREKTORATET'],
    });
    expect(body.figures?.[0]?.table.rows).toContainEqual(
      expect.objectContaining({ orgnr: '991825827' }),
    );
    expect(body.figures?.[0]?.source.cite.nb).toMatch(/^Kilde: Enhetsregisteret/);
  });

  it('a deep-research run answers /v1 with an extracted figure whose cells cite the sources it returns', async () => {
    const { corpus, reply } = deepResearchFixture();
    const { platform, app } = await boot(undefined, { corpus, reply });
    const technique = yaml('techniques/deep-research.yaml');
    expect(await platform.definitions.publish(technique, 'test', 'test')).toMatchObject({
      ok: true,
    });
    const published = await platform.definitions.publish(
      {
        apiVersion: 'genai/v1',
        kind: 'Service',
        metadata: { tenant: '991825827', id: 'dyp', name: 'Dyp gjennomgang' },
        spec: {
          purpose: 'Tabeller over mange dokumenter',
          input: { accepts: ['text/plain'] },
          output: { kind: 'answer', withSources: true },
          strategy: { id: 'step-flow', version: 1, config: { flow: 'deep-research@1' } },
          knowledge: { datasets: [{ dataset: 'digdir/kudos' }], retrieval: { maxPerDocument: 10 } },
          model: {
            primary: 'foundry-openai/gpt-5.6-terra',
            roles: { verifier: 'foundry-openai/gpt-5.4-mini' },
            residency: 'global',
          },
          exposure: { openai: true },
          riskClass: 'limited',
        },
      },
      'test',
      'test',
    );
    expect(published).toMatchObject({ ok: true });

    const asked = (extra: Record<string, unknown> = {}) =>
      app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'dyp__default',
          messages: [
            {
              role: 'user',
              content: 'Hva sier årsrapportene 2023 om KI: tiltak, mål og resultater?',
            },
          ],
          ...extra,
        }),
      });
    const card = (await (await asked()).json()) as {
      plan?: { research?: unknown };
      figures?: Figure[];
    };
    expect(card.plan?.research).toBeDefined();
    expect(card.figures).toBeUndefined();

    const res = await asked({ genai_plan: card.plan });
    const body = (await res.json()) as {
      figures?: Figure[];
      sources?: { excerpts: { chunk_id: string }[] }[];
    };

    expect(res.status).toBe(200);
    const [figure] = body.figures ?? [];
    expect(figure?.origin).toBe('extracted');
    expect(figure?.table.columns.map((c) => c.label.nb)).toEqual([
      'Dokument',
      'Tiltak',
      'Mål',
      'Resultat',
    ]);
    const returned = new Set(
      (body.sources ?? []).flatMap((s) => s.excerpts.map((e) => e.chunk_id)),
    );
    const cited = Object.values(figure?.table.cites ?? {}).flatMap((row) =>
      Object.values(row).flat(),
    );
    expect(cited.length).toBeGreaterThan(0);
    for (const id of cited) expect(returned).toContain(id);
  });

  it.each([
    ['its own organisation', '991825827'],
    ['another organisation the service is shared with', '889640782'],
  ])(
    "a question sent with genai_research from %s runs the service's research technique, counts its kroner against the login, and is refused once the month's cap is spent",
    async (_who, owner) => {
      const { corpus, reply } = deepResearchFixture();
      const researchSpend = new InMemoryResearchSpend();
      const now = () => Date.UTC(2026, 0, 31, 23, 30);
      const { platform, app } = await boot(undefined, {
        corpus,
        reply,
        researchSpend,
        now,
        prices: {
          'foundry-openai/gpt-5.6-terra': { inputPerThousand: 0.05, outputPerThousand: 0.15 },
          'foundry-openai/gpt-5.4-mini': { inputPerThousand: 0.01, outputPerThousand: 0.03 },
        },
      });
      expect(
        await platform.definitions.publish(
          {
            ...(yaml('techniques/deep-research.yaml') as { metadata: object }),
            metadata: {
              ...(yaml('techniques/deep-research.yaml') as { metadata: object }).metadata,
              tenant: owner,
            },
          },
          'test',
          'test',
        ),
      ).toMatchObject({ ok: true });
      const published = await platform.definitions.publish(
        {
          apiVersion: 'genai/v1',
          kind: 'Service',
          metadata: { tenant: owner, id: 'svar', name: 'Svar' },
          spec: {
            purpose: 'Svarer kort, og leser grundig når brukeren ber om det',
            input: { accepts: ['text/plain'] },
            output: { kind: 'answer', withSources: true },
            strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
            knowledge: {
              datasets: [{ dataset: 'digdir/kudos' }],
              retrieval: { maxPerDocument: 10 },
            },
            model: {
              primary: 'foundry-openai/gpt-5.6-terra',
              roles: { verifier: 'foundry-openai/gpt-5.4-mini' },
              residency: 'global',
            },
            exposure: { openai: true },
            riskClass: 'limited',
            availableTo: '*',
            interface: {
              layout: {
                version: 1,
                zones: {
                  primary: [],
                  main: [
                    {
                      block: 'chat',
                      research: {
                        technique: 'deep-research@1',
                        preset: 'standard',
                        monthlyKr: 0.01,
                      },
                    },
                  ],
                  secondary: [],
                },
              },
            },
          },
        },
        'test',
        'test',
      );
      expect(published).toMatchObject({ ok: true });
      const ask = (extra: Record<string, unknown>) =>
        app.request('/v1/chat/completions', {
          method: 'POST',
          headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
          body: JSON.stringify({
            model: 'svar__default',
            messages: [
              {
                role: 'user',
                content: 'Hva sier årsrapportene 2023 om KI: tiltak, mål og resultater?',
              },
            ],
            ...extra,
          }),
        });

      const card = (await (await ask({ genai_research: true })).json()) as {
        plan?: { research?: unknown };
      };
      expect(card.plan?.research).toBeDefined();
      const researched = await ask({
        genai_research: true,
        genai_plan: card.plan,
        technique: 'other@1',
      });
      const body = (await researched.json()) as { figures?: Figure[] };
      expect(researched.status).toBe(200);
      expect(body.figures?.[0]?.origin).toBe('extracted');
      const month = researchMonth(new Date(now()));
      await vi.waitFor(async () =>
        expect(
          await researchSpend.spent(owner, 'svar', researchPerson(kari), month),
        ).toBeGreaterThan(0),
      );

      await researchSpend.add(owner, 'svar', researchPerson(kari), month, 10_000);
      const refused = await ask({ genai_research: true });
      expect(refused.status).toBe(429);
      expect(JSON.stringify(await refused.json())).toContain('research_limit_reached');

      const plain = await ask({});
      expect(plain.status).toBe(200);
      expect(((await plain.json()) as { figures?: Figure[] }).figures).toBeUndefined();
    },
  );

  const modesOnEveryEntryPoint = async (auth: {
    headers: Record<string, string>;
    boot?: Parameters<typeof boot>[0];
  }) => {
    const { corpus, reply } = deepResearchFixture();
    const researchSpend = new InMemoryResearchSpend();
    const now = () => Date.UTC(2026, 0, 31, 23, 30);
    const owner = '991825827';
    const { platform, app } = await boot(auth.boot, {
      corpus,
      reply,
      researchSpend,
      now,
      prices: {
        'foundry-openai/gpt-5.6-terra': { inputPerThousand: 0.05, outputPerThousand: 0.15 },
        'foundry-openai/gpt-5.4-mini': { inputPerThousand: 0.01, outputPerThousand: 0.03 },
      },
    });
    expect(
      await platform.definitions.publish(
        {
          ...(yaml('techniques/deep-research.yaml') as { metadata: object }),
          metadata: {
            ...(yaml('techniques/deep-research.yaml') as { metadata: object }).metadata,
            tenant: owner,
          },
        },
        'test',
        'test',
      ),
    ).toMatchObject({ ok: true });
    expect(
      await platform.definitions.publish(
        {
          apiVersion: 'genai/v1',
          kind: 'Service',
          metadata: { tenant: owner, id: 'svar', name: 'Svar' },
          spec: {
            purpose: 'Svarer kort, og leser grundig når brukeren ber om det',
            input: { accepts: ['text/plain'] },
            output: { kind: 'answer', withSources: true },
            strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
            knowledge: {
              datasets: [{ dataset: 'digdir/kudos' }],
              retrieval: { maxPerDocument: 10 },
            },
            model: {
              primary: 'foundry-openai/gpt-5.6-terra',
              roles: { verifier: 'foundry-openai/gpt-5.4-mini' },
              residency: 'global',
            },
            exposure: { openai: true, mcp: true, a2a: true },
            riskClass: 'limited',
            availableTo: '*',
            interface: {
              layout: {
                version: 1,
                zones: {
                  primary: [],
                  main: [
                    {
                      block: 'chat',
                      modes: [
                        {
                          id: 'grundig',
                          label: { nb: 'Grundig', en: 'Thorough' },
                          technique: 'deep-research@1',
                          preset: 'standard',
                          monthlyKr: 50,
                        },
                      ],
                    },
                  ],
                  secondary: [],
                },
              },
            },
          },
        },
        'test',
        'test',
      ),
    ).toMatchObject({ ok: true });
    const name = 'svar__default';
    const query = 'Hva sier årsrapportene 2023 om KI: tiltak, mål og resultater?';
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      (app as unknown as Hono).request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...auth.headers, ...headers },
        body: JSON.stringify(body),
      });
    const entryPoints = {
      openai: (mode: string) =>
        post('/v1/chat/completions', {
          model: name,
          messages: [{ role: 'user', content: query }],
          genai_mode: mode,
        }),
      mcp: (mode: string) =>
        post(
          '/api/mcp',
          {
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name, arguments: { query, genai_mode: mode } },
          },
          { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name },
        ),
      a2a: (mode: string) =>
        post(`/a2a/${name}`, {
          jsonrpc: '2.0',
          id: 1,
          method: 'SendMessage',
          params: {
            message: {
              messageId: 'm1',
              role: 'ROLE_USER',
              parts: [{ text: query }],
              metadata: { genai_mode: mode },
            },
          },
        }),
    };
    return { entryPoints, researchSpend, now, owner };
  };

  it('a mode works the same from /v1, MCP and A2A, with the same cap and refusals', async () => {
    const { entryPoints, researchSpend, now, owner } = await modesOnEveryEntryPoint({
      headers: { authorization: 'Bearer kari' },
    });
    const month = researchMonth(new Date(now()));
    const spent = () =>
      researchSpend.spent(owner, modeSpendKey('svar', 'grundig'), researchPerson(kari), month);

    for (const send of Object.values(entryPoints)) {
      const before = await spent();
      const response = await send('grundig');
      expect(response.status).toBe(200);
      expect(JSON.stringify(await response.json())).not.toContain('mode_');
      await vi.waitFor(async () => expect(await spent()).toBeGreaterThan(before));
    }

    for (const send of Object.values(entryPoints))
      expect(JSON.stringify(await (await send('nope')).json())).toContain('mode_off');
    for (const send of Object.values(entryPoints))
      expect(JSON.stringify(await (await send('Not A Mode')).json())).toContain('invalid_mode');

    await researchSpend.add(
      owner,
      modeSpendKey('svar', 'grundig'),
      researchPerson(kari),
      month,
      50_000_000,
    );
    const capped = Object.fromEntries(
      await Promise.all(
        Object.entries(entryPoints).map(async ([at, send]) => {
          const response = await send('grundig');
          return [at, JSON.stringify(await response.json()).includes('mode_limit_reached')];
        }),
      ),
    );
    expect(capped).toEqual({ openai: true, mcp: true, a2a: true });
  });

  it('an API key granted the service runs its modes on /v1, MCP and A2A', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      id: 'svar-key',
      name: 'svar-key',
      digest: apiKeyDigest('svar-key'),
      tenant: '991825827',
      scopes: ['query'],
      datasets: [],
      agents: ['svar'],
    });
    const authenticator = createAuthenticator({ apiKeys: keys });
    const { entryPoints } = await modesOnEveryEntryPoint({
      headers: { 'x-api-key': 'svar-key' },
      boot: {
        authenticate: async (request) => {
          const found = await authenticator.authenticate(request);
          return found && callerFrom(found);
        },
      },
    });

    const answered = Object.fromEntries(
      await Promise.all(
        Object.entries(entryPoints).map(async ([at, send]) => {
          const response = await send('grundig');
          const body = JSON.stringify(await response.json());
          return [at, response.status === 200 && !/forbidden|not granted/i.test(body)];
        }),
      ),
    );
    expect(answered).toEqual({ openai: true, mcp: true, a2a: true });
  });

  it('the local KA definition grants state-accounts@1 and stortinget@1', () => {
    const service = yaml('services/kunnskapsassistenten.yaml') as { spec: { tools?: unknown[] } };

    expect(service.spec.tools).toContain('state-accounts@1');
    expect(service.spec.tools).toContain('stortinget@1');
  });

  it('a definition that grants stortinget@1 validates, and a service that does not grant it is not offered it', async () => {
    const stortinget = new MemoryStortinget();
    await stortinget.applySession({
      record: { session: '2024-2025', readAt: '2026-12-05T02:10:00.000Z', cases: 0, questions: 1 },
      caseIds: [],
      questionIds: [104211],
      cases: [],
      questions: [
        {
          id: 104211,
          number: 1779,
          session: '2024-2025',
          title: 'Om KI i offentlig sektor',
          question: 'Hvordan følges målet om økt bruk av KI opp?',
          reasons: null,
          answer: 'Regjeringen har satt et mål om at 80 prosent skal ta i bruk KI.',
          askedBy: { id: 'TOBLUN', name: 'Tobias Drevland Lund', party: 'R' },
          to: { id: 'DFD', title: 'digitaliserings- og forvaltningsministeren' },
          answeredBy: { id: 'DFD', title: 'digitaliserings- og forvaltningsministeren' },
          onBehalfOf: null,
          dated: '2025-03-28T11:13:20.000Z',
          answered: '2025-04-22T13:39:25.000Z',
        },
      ],
    });
    const { platform, app, model } = await boot(undefined, { stortinget });
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const publish = (id: string, tools: string[]) =>
      platform.definitions.publish(
        { ...service, metadata: { ...service.metadata, id }, spec: { ...service.spec, tools } },
        'test',
        'test',
      );
    expect((await publish('ka-with-stortinget', ['stortinget@1'])).ok).toBe(true);
    expect((await publish('ka-without-stortinget', ['state-accounts@1'])).ok).toBe(true);
    const run = async (name: string) => {
      model.seen.length = 0;
      await mcp(app, 'tools/call', {
        name,
        arguments: { query: 'Hva svarte ministeren på skriftlig spørsmål nr 1779 i 2024-2025?' },
      });
      const offered = model.seen.flatMap(
        (r) => (r.body.tools as { function: { name: string } }[] | undefined) ?? [],
      );
      const toolMessage = model.seen
        .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
        .find((m) => m.role === 'tool')?.content;
      return { offered: offered.map((t) => t.function.name), toolMessage };
    };

    const granted = await run('ka-with-stortinget__default');
    const refused = await run('ka-without-stortinget__default');

    expect(granted.offered).toContain('stortinget');
    expect(granted.toolMessage).toContain('<untrusted_data kind="tool:stortinget"');
    expect(granted.toolMessage).toContain('80 prosent');
    expect(refused.offered).not.toContain('stortinget');
    expect(refused.toolMessage).toContain('Unknown tool: stortinget');
    expect(refused.toolMessage).not.toContain('80 prosent');
  });

  it('a service that does not grant the tool is not offered it', async () => {
    const stateAccounts = new MemoryStateAccounts();
    stateAccounts.rows.set(2024, [
      {
        period: 202403,
        agency: '991825827',
        agencyMinistry: '15',
        budgetMinistry: '15',
        chapter: 1540,
        post: 154001,
        account: '670',
        group: '67',
        accountClass: '6',
        milli: 1_234_567_890n,
      },
    ]);
    stateAccounts.stored.set(2024, {
      year: 2024,
      period: 202412,
      readAt: '2025-05-02T01:50:00.000Z',
      hash: 'h',
      rows: 1,
      final: true,
    });
    const { platform, app, model } = await boot(undefined, { stateAccounts });
    const service = yaml('services/kunnskapsassistenten.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const publish = (id: string, tools: string[]) =>
      platform.definitions.publish(
        { ...service, metadata: { ...service.metadata, id }, spec: { ...service.spec, tools } },
        'test',
        'test',
      );
    expect((await publish('ka-with-accounts', ['state-accounts@1'])).ok).toBe(true);
    expect((await publish('ka-without-accounts', ['state-organisation@1'])).ok).toBe(true);
    const run = async (name: string) => {
      model.seen.length = 0;
      await mcp(app, 'tools/call', {
        name,
        arguments: { query: 'Hva brukte Digdir på konsulenter i 2024, ifølge statsregnskapet?' },
      });
      const offered = model.seen.flatMap(
        (r) => (r.body.tools as { function: { name: string } }[] | undefined) ?? [],
      );
      const toolMessage = model.seen
        .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
        .find((m) => m.role === 'tool')?.content;
      return { offered: offered.map((t) => t.function.name), toolMessage };
    };

    const granted = await run('ka-with-accounts__default');
    const refused = await run('ka-without-accounts__default');

    expect(granted.offered).toContain('state-accounts');
    expect(granted.toolMessage).toContain('<untrusted_data kind="tool:state-accounts"');
    expect(granted.toolMessage).toContain('1234567.89');
    expect(refused.offered).not.toContain('state-accounts');
    expect(refused.toolMessage).toContain('Unknown tool: state-accounts');
    expect(refused.toolMessage).not.toContain('1234567.89');
  });

  it('offers owner_orgnr filter values only when a dataset of the calling service declares the field', async () => {
    const knowledge = kudosOnMemory() as {
      datasets: { id: string; filters: Record<string, string> }[];
    };
    const declaring = {
      ...knowledge,
      datasets: knowledge.datasets.map((d) =>
        d.id === 'digdir/kudos'
          ? { ...d, filters: { ...d.filters, owner_orgnr: 'multiselect' } }
          : d,
      ),
    };
    const toolMessage = async (catalog: unknown) => {
      const { platform, app, model } = await boot(undefined, {
        configEntries: await registerWithDfd(),
        knowledge: catalog,
      });
      const service = yaml('services/kunnskapsassistenten.yaml') as {
        metadata: Record<string, unknown>;
        spec: Record<string, unknown>;
      };
      await platform.definitions.publish(
        { ...service, metadata: { ...service.metadata, id: 'ka-filter-values' } },
        'test',
        'test',
      );
      await mcp(app, 'tools/call', {
        name: 'ka-filter-values__default',
        arguments: { query: 'Hva skriver virksomhetene under DFD, ifølge statens organisering?' },
      });
      return model.seen
        .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
        .find((m) => m.role === 'tool')?.content;
    };

    const declared = await toolMessage(declaring);
    const undeclared = await toolMessage(knowledge);

    expect(declared).toContain('"filter_values":{"owner_orgnr":["991825827"]}');
    expect(undeclared).toContain('DIGITALISERINGSDIREKTORATET');
    expect(undeclared).not.toContain('filter_values');
  });

  it('refuses at publish a variant filter on a field none of its datasets declares', async () => {
    const { platform } = await boot();
    const service = yaml('services/kunnskapsassistenten-retrieve-only.yaml') as {
      metadata: Record<string, unknown>;
      spec: Record<string, unknown>;
    };
    const publish = (id: string, field: string) =>
      platform.definitions.publish(
        {
          ...service,
          metadata: { ...service.metadata, id },
          spec: {
            ...service.spec,
            variants: [
              { id: 'default', filters: { fields: [{ field, 'selected-options': ['x'] }] } },
            ],
          },
        },
        'test',
        'test',
      );

    const refused = await publish('kudos-undeclared-filter', 'produkt');
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.errors).toEqual([
      {
        path: 'spec.variants[0].filters.fields[0].field',
        message: 'no dataset of this service declares the filter field produkt',
      },
    ]);
    expect((await publish('kudos-declared-filter', 'orgs_short')).ok).toBe(true);
  });

  it("streams the agent's steps and answer to KA as progress frames before the result", async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const res = await mcp(app, 'tools/call', {
      name: 'kunnskapsassistenten__default',
      arguments: { query: 'Hva står i tildelingsbrevet til Digdir for 2025?' },
      _meta: { progressToken: 'ka-1' },
    });
    const frames = (await res.text())
      .split('\n\n')
      .filter((f) => f.startsWith('data: '))
      .map((f) => JSON.parse(f.slice(6)) as Record<string, unknown>);
    const events = frames.flatMap((f) => {
      const meta = (f.params as { _meta?: { event?: string } } | undefined)?._meta;
      return meta?.event ? [meta.event] : [];
    });

    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(events).toEqual(
      expect.arrayContaining([
        'request/started',
        'agent/iteration-started',
        'agent/turn-completed',
        'response/chunk',
        'agent/finalized',
      ]),
    );
    expect(events.indexOf('agent/iteration-started')).toBeLessThan(
      events.indexOf('response/chunk'),
    );
    expect(JSON.stringify(frames)).toContain('"queries":["tildelingsbrev Digdir 2025"]');
    expect(frames.at(-1)).toHaveProperty('result');
  });

  it('runs the full agent under its public MCP tool name: search, read, answer with a cited source', async () => {
    const { platform, app, model } = await boot();
    const published = await platform.definitions.publish(
      yaml('services/kunnskapsassistenten.yaml'),
      'test',
      'test',
    );
    expect(published.ok).toBe(true);

    const res = await mcp(app, 'tools/call', {
      name: 'kunnskapsassistenten__default',
      arguments: { query: 'Hva står i tildelingsbrevet til Digdir for 2025?' },
    });
    const body = (await res.json()) as {
      result: { isError: boolean; content: { type: string; text?: string; uri?: string }[] };
    };

    expect(body.result.isError).toBe(false);
    expect(body.result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text', text: expect.stringContaining('[1]') }),
        expect.objectContaining({ type: 'resource_link', uri: 'https://kudos.dfo.no/dokument/d1' }),
      ]),
    );
    const turns = model.seen.filter((r) => Array.isArray(r.body.tools));
    expect(turns.length).toBeGreaterThanOrEqual(2);
  });

  it('lets a dataset manager of the organisation a shared dataset is used in, and an operator, open its documents over REST, and refuses a use-services member and a guest', async () => {
    const people: Record<string, Principal> = {
      mona: {
        ...kari,
        subject: 'mona',
        authorizedFor: [{ org: '991825827', actions: ['manage-datasets'] }],
      } as Principal,
      lise: {
        ...kari,
        subject: 'lise',
        authorizedFor: [{ org: '991825827', actions: ['use-services'] }],
      } as Principal,
      operator: { kind: 'operator', issuer: 'test', subject: 'ops' } as Principal,
      guest: {
        kind: 'guest',
        issuer: 'test',
        subject: 'guest-key',
        tenant: '991825827',
        confinedTo: { tenant: '991825827', service: 'svar', client: 'app' },
      },
    };
    const { app } = await boot({
      authenticate: async (request) => {
        const person = people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
        return person && { principal: person };
      },
    });
    const open = (as: string) =>
      app.request('/api/datasets/kudos/documents/d1/file', {
        headers: { authorization: `Bearer ${as}` },
      });

    expect([401, 403, 404]).not.toContain((await open('mona')).status);
    expect([401, 403, 404]).not.toContain((await open('operator')).status);
    const refused = await open('lise');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'forbidden' });
    expect([401, 403, 404]).toContain((await open('guest')).status);
  });

  it("lists a dataset's documents to a dataset or service manager and to a login through a frontend registered for the organisation with the list's channel, whatever its rights, and to no other member", async () => {
    const people: Record<string, Principal> = {
      mona: {
        ...kari,
        subject: 'mona',
        authorizedFor: [{ org: '991825827', actions: ['manage-datasets'] }],
      } as Principal,
      lise: {
        ...kari,
        subject: 'lise',
        authorizedFor: [{ org: '991825827', actions: ['use-services'] }],
      } as Principal,
      kari,
      per: {
        ...kari,
        subject: 'per',
        authorizedFor: [{ org: '991825827', actions: [] }],
      } as Principal,
      ola: {
        ...kari,
        subject: 'ola',
        authorizedFor: [{ org: '991825827', actions: ['manage-services'] }],
      } as Principal,
      // Readers who sign in through the hosted assistant: one may use services, one has no right.
      reader: {
        ...kari,
        subject: 'reader',
        authorizedFor: [{ org: '991825827', actions: ['use-services'] }],
        confinedTo: { tenant: '991825827', service: 'kunnskapsassistenten', client: 'ka-web' },
      } as Principal,
      visitor: {
        ...kari,
        subject: 'visitor',
        authorizedFor: [{ org: '991825827', actions: [] }],
        confinedTo: { tenant: '991825827', service: 'kunnskapsassistenten', client: 'ka-web' },
      } as Principal,
      // A login through a frontend whose channels leave the list out.
      chatter: {
        ...kari,
        subject: 'chatter',
        authorizedFor: [{ org: '991825827', actions: ['use-services'] }],
        confinedTo: { tenant: '991825827', service: 'kunnskapsassistenten', client: 'ka-chat' },
      } as Principal,
    };
    const clients = new InMemoryClients();
    for (const [id, channels] of [
      ['ka-web', ['openai', 'conversations', 'facets']],
      ['ka-chat', ['openai', 'conversations']],
    ] as const)
      await clients.save({
        definition: {
          apiVersion: 'genai/v1',
          kind: 'Client',
          metadata: { tenant: '991825827', id, name: 'KA' },
          spec: {
            service: 'kunnskapsassistenten',
            kind: 'browser',
            channels,
            allowedOrigins: [],
            hosted: true,
          },
        } as unknown as ClientDefinition,
        version: 1,
        updatedAt: new Date().toISOString(),
        updatedBy: 'test',
      });
    const { app, platform } = await boot(
      {
        authenticate: async (request) => {
          const person =
            people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
          return person && { principal: person };
        },
      },
      { clients },
    );
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const list = (as: string) =>
      app.request(
        `/api/documents?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': 'kudos' })}`,
        { headers: { authorization: `Bearer ${as}` } },
      );

    for (const allowed of ['mona', 'ola', 'kari', 'reader', 'visitor'])
      expect((await list(allowed)).status, allowed).toBe(200);
    expect((await list('chatter')).status).toBe(401);
    for (const refused of ['lise', 'per']) {
      const response = await list(refused);
      expect(response.status, refused).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'forbidden' });
    }
  });

  describe('guests of a hosted assistant', () => {
    const digdir = '991825827';
    const outsider = '974760673';
    const guestOf = (tenant: string, subject: string): Principal => ({
      kind: 'guest',
      issuer: 'test',
      subject,
      tenant,
      confinedTo: { tenant, service: 'kunnskapsassistenten', client: 'ka-web' },
    });
    const people: Record<string, Principal> = {
      kari,
      guest: guestOf(digdir, 'guest-key'),
      outsider: guestOf(outsider, 'outsider-key'),
    };
    const bootWithGuests = async () => {
      const clients = new InMemoryClients();
      for (const tenant of [digdir, outsider])
        await clients.save({
          definition: {
            apiVersion: 'genai/v1',
            kind: 'Client',
            metadata: { tenant, id: 'ka-web', name: 'KA' },
            spec: {
              service: 'kunnskapsassistenten',
              kind: 'browser',
              channels: ['openai', 'conversations', 'feedback', 'facets'],
              allowedOrigins: [],
              hosted: true,
              login: { mode: 'anyone-with-id', guestLimit: { questionsPerDay: 50 } },
            },
          } as unknown as ClientDefinition,
          version: 1,
          updatedAt: new Date().toISOString(),
          updatedBy: 'test',
        });
      const { app, platform } = await boot(
        {
          authenticate: async (request) => {
            const person =
              people[request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''];
            return person && { principal: person };
          },
        },
        { clients },
      );
      await platform.definitions.publish(
        yaml('services/kunnskapsassistenten.yaml'),
        'test',
        'test',
      );
      const as = (who: string, path: string) =>
        app.request(path, { headers: { authorization: `Bearer ${who}` } });
      const facets = (who: string, dataset: string) =>
        as(
          who,
          `/api/facets?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': dataset, fields: 'orgs_short' })}`,
        );
      const documents = (who: string, dataset: string) =>
        as(
          who,
          `/api/documents?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': dataset })}`,
        );
      const file = (who: string, dataset: string) =>
        as(who, `/api/datasets/${dataset}/documents/d1/file`);
      return { as, facets, documents, file };
    };

    it("a guest of a hosted assistant sees the filter and document view for the service's own datasets", async () => {
      const { as, facets, documents, file } = await bootWithGuests();

      const listed = await as('guest', '/api/datasets');
      expect(listed.status).toBe(200);
      expect(
        ((await listed.json()) as { datasets: { id: string }[] }).datasets.map((d) => d.id),
      ).toEqual(['kudos']);
      expect((await facets('guest', 'kudos')).status).toBe(200);
      expect((await documents('guest', 'kudos')).status).toBe(200);
      expect([401, 403, 404]).not.toContain((await file('guest', 'kudos')).status);
    });

    it('a guest of a hosted assistant may never open a document from a dataset the service does not use', async () => {
      const { as, facets, documents, file } = await bootWithGuests();

      expect((await as('kari', '/api/datasets/public-docs')).status).toBe(200);
      for (const refused of [
        await facets('guest', 'public-docs'),
        await documents('guest', 'public-docs'),
        await file('guest', 'public-docs'),
        await as('guest', '/api/datasets/public-docs'),
      ])
        expect([403, 404]).toContain(refused.status);
    });

    it("a guest of a hosted assistant of one tenant never reaches another tenant's dataset", async () => {
      const { as, facets, documents, file } = await bootWithGuests();

      expect((await facets('guest', 'kudos')).status).toBe(200);
      const listed = await as('outsider', '/api/datasets');
      expect(((await listed.json()) as { datasets: unknown[] }).datasets).toEqual([]);
      for (const refused of [
        await facets('outsider', 'kudos'),
        await documents('outsider', 'kudos'),
        await file('outsider', 'kudos'),
      ])
        expect([401, 403, 404]).toContain(refused.status);
    });
  });

  it("serves KA's datasets and facets over REST from the knowledge catalog", async () => {
    const { app, search } = await boot();

    const datasets = await app.request('/api/datasets', {
      headers: { authorization: 'Bearer kari' },
    });
    const facets = await app.request(
      `/api/facets?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': 'kudos', fields: 'orgs_short' })}`,
      { headers: { authorization: 'Bearer kari' } },
    );

    expect(datasets.status).toBe(200);
    expect(JSON.stringify(await datasets.json())).toContain('"id":"kudos"');
    expect(facets.status).toBe(200);
    expect(search.reads.some((r) => r.op === 'facets' && r.dataset === 'digdir/kudos')).toBe(true);
  });

  it('serves a frontend on a service key: dataset fields, facets, and an ask with filters and per-document sources', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      id: 'frontend',
      name: 'frontend',
      digest: apiKeyDigest('frontend-key'),
      tenant: '991825827',
      scopes: ['query'],
      datasets: [],
      agents: [],
      service: 'kunnskapsassistenten',
    });
    const authenticator = createAuthenticator({ apiKeys: keys });
    const { app, platform } = await boot({
      authenticate: async (request) => {
        const found = await authenticator.authenticate(request);
        return found && callerFrom(found);
      },
    });
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const call = (path: string, body?: unknown) =>
      app.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-api-key': 'frontend-key', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const ask = (filters: unknown) =>
      call('/v1/chat/completions', {
        model: 'kunnskapsassistenten__default',
        messages: [{ role: 'user', content: 'Hva står i tildelingsbrevet til Digdir for 2025?' }],
        filters,
      });

    const dataset = (await (await call('/api/datasets/kudos')).json()) as {
      dataset: { filters: { field: string }[] };
    };
    const facets = await call(
      `/api/facets?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': 'kudos', fields: 'orgs_short' })}`,
    );
    const refused = await ask({ fields: [{ field: 'nope', 'selected-options': ['x'] }] });
    const answered = await ask({
      fields: [{ field: 'orgs_short', 'selected-options': ['DIGDIR'] }],
    });
    const body = (await answered.json()) as {
      choices: { message: { content: string } }[];
      sources: { index: number; document_id: string; excerpts: { chunk_id: string }[] }[];
    };

    expect(dataset.dataset.filters.map((f) => f.field)).toContain('orgs_short');
    expect(facets.status).toBe(200);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: 'invalid_filters' } });
    expect(answered.status).toBe(200);
    expect(body.sources[0]).toMatchObject({ index: 1, document_id: 'd1' });
    expect(body.sources[0]?.excerpts.length).toBeGreaterThan(0);
  });

  it("leaves the documents a person took out of the filter's selection out of every search of an ask and out of its sources", async () => {
    const { app, platform, search } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const ask = (body: Record<string, unknown>) =>
      app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'kunnskapsassistenten__default',
          messages: [{ role: 'user', content: 'Hva står i tildelingsbrevet til Digdir for 2025?' }],
          filters: { fields: [{ field: 'orgs_short', 'selected-options': ['DIGDIR'] }] },
          tenant: 'digdir',
          dataset_config_key: 'kudos',
          ...body,
        }),
      });

    const answered = await ask({ genai_left_out: ['d1'] });
    const body = (await answered.json()) as { sources?: { document_id: string }[] };
    const chunkSearches = search
      .searches()
      .filter((s) => s.dataset === 'digdir/kudos' && s.profile !== 'phrase');

    expect(answered.status).toBe(200);
    expect(chunkSearches.length).toBeGreaterThan(0);
    for (const s of chunkSearches) expect(s.filters).toMatchObject({ doc_num: { not: ['d1'] } });
    expect((body.sources ?? []).map((s) => s.document_id)).not.toContain('d1');
  });

  it('limits a service key to the datasets of its service', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      id: 'frontend',
      name: 'frontend',
      digest: apiKeyDigest('frontend-key'),
      tenant: '991825827',
      scopes: ['query'],
      datasets: [],
      agents: [],
      service: 'kunnskapsassistenten',
    });
    const authenticator = createAuthenticator({ apiKeys: keys });
    const { app, platform } = await boot({
      authenticate: async (request) => {
        const found = await authenticator.authenticate(request);
        return found && callerFrom(found);
      },
    });
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const call = (path: string) => app.request(path, { headers: { 'x-api-key': 'frontend-key' } });
    const facets = (key: string) =>
      call(
        `/api/facets?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': key, fields: 'orgs_short' })}`,
      );
    const documents = (key: string) =>
      call(
        `/api/documents?${new URLSearchParams({ tenant: 'digdir', 'dataset-config-key': key })}`,
      );

    const listed = JSON.stringify(await (await call('/api/datasets')).json());
    const own = await call('/api/datasets/kudos');
    const other = await call('/api/datasets/public-docs');

    expect(listed).toContain('"id":"kudos"');
    expect(listed).not.toContain('"id":"public-docs"');
    expect(own.status).toBe(200);
    expect((await facets('kudos')).status).toBe(200);
    expect(other.status).toBe(404);
    expect((await facets('public-docs')).status).toBe(403);
    expect((await documents('kudos')).status).toBe(200);
    expect((await documents('public-docs')).status).toBe(403);
  });

  it('names the datasets a service searches on /v1/models and in its schema, with owner tenant, dataset-config-key and filter value types', async () => {
    const { app, platform } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const get = async (path: string) =>
      (
        await app.request(path, { headers: { authorization: 'Bearer kari' } })
      ).json() as Promise<unknown>;

    const models = (await get('/v1/models')) as {
      data: { id: string; _datasets?: Record<string, unknown>[] }[];
    };
    const schema = (await get('/v1/models/kunnskapsassistenten__default/schema')) as {
      datasets?: unknown[];
    };
    const listed = models.data.find((m) => m.id === 'kunnskapsassistenten__default')?._datasets;

    expect(listed).toEqual([
      expect.objectContaining({ id: 'kudos', tenant: 'digdir', 'dataset-config-key': 'kudos' }),
    ]);
    expect(listed?.[0]?.filters).toEqual(
      expect.arrayContaining([
        { field: 'concerned_years', kinds: ['multiselect'], 'value-type': 'integer' },
        { field: 'orgs_short', kinds: ['multiselect'], 'value-type': 'string' },
      ]),
    );
    expect(schema.datasets).toEqual(listed);
  });

  it('returns the sources of a stored answer with their index, so [N] resolves in a reopened conversation', async () => {
    const { app, platform } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const call = (path: string, body?: unknown) =>
      app.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    const asked = (await (
      await call('/v1/chat/completions', {
        model: 'kunnskapsassistenten__default',
        messages: [{ role: 'user', content: 'Hva står i tildelingsbrevet til Digdir for 2025?' }],
        genai_conversation: true,
      })
    ).json()) as { conversation_id: string; sources: { index?: number; title: string }[] };
    const reopened = (await (await call(`/api/conversations/${asked.conversation_id}`)).json()) as {
      messages: { role: string; sources?: { index?: number; title: string }[] }[];
    };
    const stored = reopened.messages.at(-1)?.sources;

    expect(asked.sources[0]?.index).toBe(1);
    expect(stored?.map((s) => [s.index, s.title])).toEqual(
      asked.sources.map((s) => [s.index, s.title]),
    );
  });

  it('passes the frontend contract suite as @genai/client sees it, on a key bound to the service', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      id: 'frontend',
      name: 'frontend',
      digest: apiKeyDigest('frontend-key'),
      tenant: '991825827',
      scopes: ['query'],
      datasets: [],
      agents: [],
      service: 'kunnskapsassistenten',
    });
    const authenticator = createAuthenticator({ apiKeys: keys });
    const { app, platform } = await boot({
      authenticate: async (request) => {
        const found = await authenticator.authenticate(request);
        return found && callerFrom(found);
      },
    });
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const inProcess = ((url, init) => app.request(String(url), init)) as typeof fetch;
    const connect = (apiKey?: string) =>
      createClient({
        baseUrl: 'http://platform.test',
        ...(apiKey ? { apiKey, userId: 'ola' } : {}),
        fetch: inProcess,
      });

    const result = await runContract(
      frontendContract,
      async () => ({
        subject: {
          client: connect('frontend-key'),
          anonymous: connect(),
          service: 'kunnskapsassistenten__default',
          question: 'Hva står i tildelingsbrevet til Digdir for 2025?',
          dataset: { tenant: 'digdir', key: 'kudos', id: 'kudos', field: 'orgs_short' },
          filter: { fields: [{ field: 'orgs_short', 'selected-options': ['DIGDIR'] }] },
        },
      }),
      { timeoutMs: 30_000 },
    );

    expect(result.results.filter((r) => r.status === 'failed')).toEqual([]);
    expect(result.results.filter((r) => r.status === 'skipped').map((r) => r.name)).toEqual([
      'records feedback on an answer through its task id',
    ]);
  });

  it("lists only the datasets a key's allowed dataset config keys name, as headless-rag did", async () => {
    const keys = new InMemoryApiKeys();
    for (const [id, configKey] of [
      ['kudos-key', 'kudos'],
      ['other-key', 'other'],
    ] as const)
      keys.add({
        id,
        name: id,
        digest: apiKeyDigest(id),
        tenant: '991825827',
        scopes: ['query'],
        datasets: ['*'],
        agents: ['*'],
        allowedConfigKeys: [configKeyGrant('dataset', configKey)],
      });
    const authenticator = createAuthenticator({ apiKeys: keys });
    const { app } = await boot({
      authenticate: async (request) => {
        const found = await authenticator.authenticate(request);
        return found && { principal: found.principal };
      },
    });
    const listed = async (key: string) =>
      JSON.stringify(
        await (await app.request('/api/datasets', { headers: { 'x-api-key': key } })).json(),
      );

    expect(await listed('kudos-key')).toContain('"id":"kudos"');
    expect(await listed('other-key')).not.toContain('"id":"kudos"');
  });

  it('lets an API key call a service through the real authenticator and Altinn policy', async () => {
    const keys = new InMemoryApiKeys();
    keys.add({
      id: 'ka',
      name: 'KA',
      digest: apiKeyDigest('ka-test-key'),
      tenant: '991825827',
      scopes: ['query'],
      datasets: ['*'],
      agents: ['*'],
    });
    const authenticator = createAuthenticator({ apiKeys: keys });
    const resource = 'urn:altinn:resource:digdir-genai-platform';
    const { platform, app } = await boot({
      policy: altinnPolicy({
        altinn: createMockAltinnPdp({ persons: [], clients: [] }).authorization,
        identities: new InMemoryIdentities(),
        requirementFor: () => serviceRequirement(resource),
      }),
      authenticate: async (request) => {
        const found = await authenticator.authenticate(request);
        return found && { principal: found.principal };
      },
    });
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );

    const call = (key: string) =>
      app.request('/api/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': key,
          'MCP-Protocol-Version': '2026-07-28',
          'Mcp-Method': 'tools/call',
          'Mcp-Name': 'kunnskapsassistenten-retrieve-only__default',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'kunnskapsassistenten-retrieve-only__default',
            arguments: { query: 'tildelingsbrev 2025' },
          },
        }),
      });
    const allowed = (await (await call('ka-test-key')).json()) as { result: { isError: boolean } };
    const unknown = await call('not-a-key');

    expect(allowed.result.isError).toBe(false);
    expect(unknown.status).toBe(401);
  });

  it('offers discovered models for a dropdown, filtered by residency, and lets only operators classify them', async () => {
    const { app } = await boot();
    const as = (who: string) => ({ authorization: `Bearer ${who}` });
    const ids = async (query = '') =>
      (
        (await (await app.request(`/models${query}`, { headers: as('kari') })).json()) as {
          data: { id: string }[];
        }
      ).data.map((m) => m.id);

    expect(await ids()).toEqual([
      'foundry-openai/gpt-4o-2m-tps',
      'foundry-openai/gpt-5-mini',
      'foundry-openai/gpt-5.6-terra',
      'foundry-openai/gpt-6-luna',
    ]);
    expect(await ids('?residency=norway')).toEqual([]);

    const refused = await app.request('/operator/models/foundry-openai/gpt-4o-2m-tps', {
      method: 'PATCH',
      headers: {
        ...as('kari'),
        'content-type': 'application/json',
        'change-reason': 'test av klassifisering',
      },
      body: JSON.stringify({ residency: 'norway' }),
    });
    const classified = await app.request('/operator/models/foundry-openai/gpt-4o-2m-tps', {
      method: 'PATCH',
      headers: {
        ...as('operator'),
        'content-type': 'application/json',
        'change-reason': 'test av klassifisering',
      },
      body: JSON.stringify({ residency: 'norway' }),
    });

    expect(refused.status).toBe(403);
    expect(classified.status).toBe(200);
    expect(await ids('?residency=norway')).toEqual(['foundry-openai/gpt-4o-2m-tps']);
    expect((await app.request('/models')).status).toBe(401);
  });

  it('classifies the shipped text-embedding-3 models as eu, since their deployments are in the EU data zone', () => {
    const catalog = yaml('models.yaml') as {
      models: { deployment?: string; residency?: string }[];
    };
    const embedders = catalog.models.filter((m) => m.deployment?.startsWith('text-embedding-3'));

    expect(embedders).toHaveLength(3);
    expect(embedders.map((m) => m.residency)).toEqual(['eu', 'eu', 'eu']);
  });

  it('names the context window and release date of a model where the catalog has them', async () => {
    const catalog = yaml('models.yaml') as { models: Record<string, unknown>[] };
    const { app } = await boot(undefined, {
      models: {
        ...catalog,
        models: catalog.models.map((m) =>
          m.id === 'foundry-openai/gpt-6-luna'
            ? { ...m, contextWindow: 400_000, releaseDate: '2026-09-01' }
            : m,
        ),
      },
    });

    const res = await app.request('/models', { headers: { authorization: 'Bearer kari' } });
    const { data } = (await res.json()) as { data: Record<string, unknown>[] };

    expect(data.find((m) => m.id === 'foundry-openai/gpt-6-luna')).toMatchObject({
      contextWindow: 400_000,
      releaseDate: '2026-09-01',
    });
    expect(data.find((m) => m.id === 'foundry-openai/gpt-5-mini')).not.toHaveProperty(
      'contextWindow',
    );
  });

  it('marks the recommended models from the setting, else the model new services start with', async () => {
    const recommendedOf = async (values: Record<string, unknown>) => {
      const settings = new SettingsRegistry(platformSettings);
      for (const [key, value] of Object.entries(values))
        expect(settings.setDefault(key, value, 'drift', 'Test').ok).toBe(true);
      const { app } = await boot(undefined, { settings });
      const res = await app.request('/models', { headers: { authorization: 'Bearer kari' } });
      return ((await res.json()) as { data: { id: string; recommended: boolean }[] }).data
        .filter((m) => m.recommended)
        .map((m) => m.id);
    };

    expect(
      await recommendedOf({
        'models.recommended': ['foundry-openai/gpt-5-mini', 'foundry-openai/gpt-6-luna'],
        'services.defaultModel': 'foundry-openai/gpt-4o-2m-tps',
      }),
    ).toEqual(['foundry-openai/gpt-5-mini', 'foundry-openai/gpt-6-luna']);
    expect(
      await recommendedOf({ 'services.defaultModel': 'foundry-openai/gpt-4o-2m-tps' }),
    ).toEqual(['foundry-openai/gpt-4o-2m-tps']);
    expect(await recommendedOf({})).toEqual([]);
  });

  it("leaves out models the tenant's policy holds back, and lists them with a reason only with all=true", async () => {
    const configEntries = new InMemoryConfigEntryStore();
    await configEntries.append({
      kind: policyKind,
      scope: '991825827',
      id: 'default',
      version: 1,
      spec: {
        rules: [
          { match: { kind: 'model', id: 'foundry-openai/gpt-5-mini' }, effect: 'not_allowed' },
          {
            match: { kind: 'model', id: 'foundry-openai/gpt-6-luna' },
            effect: 'requires_approval',
            approver: 'tenant',
          },
        ],
      },
      deleted: false,
      by: 'kari',
      at: '2026-11-18T08:00:00Z',
      reason: 'Regler i testen',
    });
    const { app } = await boot(undefined, { configEntries });
    const list = async (query = '') =>
      (
        (await (
          await app.request(`/models${query}`, { headers: { authorization: 'Bearer kari' } })
        ).json()) as { data: { id: string; available: boolean; reason?: string }[] }
      ).data;

    const usable = await list();
    const all = await list('?all=true');

    expect(usable.map((m) => m.id)).not.toContain('foundry-openai/gpt-5-mini');
    expect(usable.map((m) => m.id)).not.toContain('foundry-openai/gpt-6-luna');
    expect(usable.every((m) => m.available)).toBe(true);
    expect(all.find((m) => m.id === 'foundry-openai/gpt-5-mini')).toMatchObject({
      available: false,
      reason: 'not_allowed',
    });
    expect(all.find((m) => m.id === 'foundry-openai/gpt-6-luna')).toMatchObject({
      available: false,
      reason: 'requires_approval',
    });
  });

  it('names who made each model and who runs it where, from the model list', async () => {
    const { app } = await boot();

    const res = await app.request('/models', { headers: { authorization: 'Bearer kari' } });
    const { data } = (await res.json()) as { data: { id: string }[] };

    for (const id of ['foundry-openai/gpt-6-luna', 'foundry-openai/gpt-5-mini'])
      expect(data.find((m) => m.id === id)).toMatchObject({
        maker: 'OpenAI',
        operator: { name: 'Microsoft Azure', region: 'Sverige' },
      });
  });

  it('names a gateway model readably, with its maker, the host it runs at and the gateway it goes through', async () => {
    const { app } = await boot(undefined, {
      models: {
        endpoints: {
          'ai-gateway': {
            baseURL: 'https://gateway.example/v1',
            auth: { kind: 'bearer', secret: 'secret://env/foundry-openai-key' },
            families: { openai: '' },
            gateway: true,
          },
        },
        models: [
          {
            id: 'ai-gateway/sigma2-borealis2-preview',
            endpoint: 'ai-gateway',
            deployment: 'sigma2:borealis2-preview',
            residency: 'norway',
          },
        ],
      },
    });

    const res = await app.request('/models', { headers: { authorization: 'Bearer kari' } });
    const { data } = (await res.json()) as { data: unknown[] };

    expect(data).toEqual([
      expect.objectContaining({
        id: 'ai-gateway/sigma2-borealis2-preview',
        name: 'Borealis 2 Preview',
        maker: 'NbAiLab',
        operator: { name: 'Sigma2' },
        gateway: true,
      }),
    ]);
  });

  it('lists a model that is not released yet, marked candidate, to an operator of the organisation and to no one else', async () => {
    const operator = { ...kari, kind: 'operator', subject: 'ops' } as Principal;
    const { app, platform } = await boot({
      authenticate: async (request) =>
        request.headers.get('authorization') === 'Bearer operator'
          ? { principal: operator }
          : { principal: kari },
    });
    const id = 'foundry-openai/gpt-6-luna';
    const spec = platform.catalog.get('model', id)?.spec ?? {};
    await platform.catalog.publish({
      kind: 'model',
      scope: 'platform',
      id,
      spec: { ...spec, release: 'candidate' },
      by: 'operator:test:drift',
      reason: 'ny modell',
    });
    const listed = async (who: string) =>
      (
        (await (
          await app.request('/models?all=true', { headers: { authorization: `Bearer ${who}` } })
        ).json()) as { data: { id: string; candidate?: boolean; price: unknown }[] }
      ).data;

    expect((await listed('operator')).find((m) => m.id === id)).toMatchObject({
      candidate: true,
      price: null,
    });
    expect((await listed('kari')).map((m) => m.id)).not.toContain(id);
    expect((await listed('operator')).filter((m) => m.candidate).map((m) => m.id)).toEqual([id]);
  });

  it('shows the price per 1,000 tokens next to each model, or null when it has none', async () => {
    const price = { inputPerThousand: 0.0238, outputPerThousand: 0.0952 };
    const list = async (prices?: Record<string, typeof price>) => {
      const { app } = await boot(undefined, prices ? { prices } : {});
      const res = await app.request('/models', { headers: { authorization: 'Bearer kari' } });
      return ((await res.json()) as { data: { id: string; price: unknown }[] }).data;
    };

    expect(await list()).toEqual([
      expect.objectContaining({ price: null, name: expect.any(String) }),
      expect.objectContaining({ price: null, name: expect.any(String) }),
      expect.objectContaining({ price: null, name: expect.any(String) }),
      expect.objectContaining({ price: null, name: expect.any(String) }),
    ]);
    expect(await list({ 'foundry-openai/gpt-4o-2m-tps': price })).toEqual([
      expect.objectContaining({ id: 'foundry-openai/gpt-4o-2m-tps', price }),
      expect.objectContaining({ id: 'foundry-openai/gpt-5-mini', price: null }),
      expect.objectContaining({ id: 'foundry-openai/gpt-5.6-terra', price: null }),
      expect.objectContaining({ id: 'foundry-openai/gpt-6-luna', price: null }),
    ]);
  });

  it('presents KA under its service id and variant on MCP and /v1/models', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const name = 'kunnskapsassistenten__default';

    const listed = (await (await mcp(app, 'tools/list', {})).json()) as {
      result: {
        tools: {
          name: string;
          title: string;
          description: string;
          _meta: unknown;
          inputSchema: { properties: Record<string, unknown> };
        }[];
      };
    };
    const tool = listed.result.tools.find((t) => t.name === name);
    const models = (await (
      await app.request('/v1/models', { headers: { authorization: 'Bearer kari' } })
    ).json()) as {
      data: Record<string, unknown>[];
    };

    expect(tool).toMatchObject({
      title: 'Kunnskapsassistenten',
      _meta: {
        'agent-id': 'kunnskapsassistenten',
        mode: 'default',
        default: true,
      },
    });
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['query', 'claim', 'conversation-history', 'model', 'temperature']),
    );
    expect(models.data.find((m) => m.id === name)).toMatchObject({
      _agent_id: 'kunnskapsassistenten',
      _mode: 'default',
      _default: true,
    });
  });

  it("creates a conversation for KA's service id and keeps that id", async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const created = await app.request('/api/conversations', {
      method: 'POST',
      headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'kunnskapsassistenten', title: 'Paritet' }),
    });

    expect(created.status).toBe(201);
    expect(
      ((await created.json()) as { conversation: { agentId: string } }).conversation.agentId,
    ).toBe('kunnskapsassistenten');
  });

  it('lists published services on /v1/models and refuses an anonymous caller', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );

    const listed = await app.request('/v1/models', { headers: { authorization: 'Bearer kari' } });
    const anonymous = await app.request('/v1/models');

    expect(((await listed.json()) as { data: { id: string }[] }).data.map((m) => m.id)).toEqual(
      expect.arrayContaining(['kunnskapsassistenten-retrieve-only__default']),
    );
    expect(anonymous.status).toBe(401);
  });

  it('marks only the public name of services exposed for chat with _chat on /v1/models', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );

    const listed = (await (
      await app.request('/v1/models', { headers: { authorization: 'Bearer kari' } })
    ).json()) as { data: { id: string; _chat?: boolean }[] };
    const chat = listed.data.filter((m) => m._chat).map((m) => m.id);

    expect(chat).toEqual(['kunnskapsassistenten__default']);
  });

  it('lists a mode that gives no answer with _chat false, so a chat picker can leave it out', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const listed = (await (
      await app.request('/v1/models', { headers: { authorization: 'Bearer kari' } })
    ).json()) as { data: { id: string; _chat?: boolean }[] };

    expect(listed.data.find((m) => m.id === 'kunnskapsassistenten__retrieve-only')?._chat).toBe(
      false,
    );
    expect(listed.data.every((m) => typeof m._chat === 'boolean')).toBe(true);
  });

  it('names the service and the variant of every /v1/models row, so a frontend can group variants under their service', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const listed = (await (
      await app.request('/v1/models', {
        headers: { authorization: 'Bearer kari', 'accept-language': 'en' },
      })
    ).json()) as { data: Record<string, unknown>[] };
    const ka = listed.data.filter((m) => m._service === 'kunnskapsassistenten');

    expect(ka.map((m) => [m.id, m._variant, m._variant_title, m._service_title])).toEqual([
      ['kunnskapsassistenten__default', 'default', 'Answers with sources', 'Kunnskapsassistenten'],
      ['kunnskapsassistenten__mini', 'mini', 'Fast (GPT-5 mini)', 'Kunnskapsassistenten'],
      [
        'kunnskapsassistenten__retrieve-only',
        'retrieve-only',
        'Search only',
        'Kunnskapsassistenten',
      ],
    ]);
    expect(ka.every((m) => m._agent_id === m._service && m._mode === m._variant)).toBe(true);
  });

  it('marks as _pickable only the chat variants of a chat service, never a non-chat variant or an alias', async () => {
    const { platform, app } = await boot();
    const ka = yaml('services/kunnskapsassistenten.yaml') as { spec: { variants: unknown[] } };
    const [first, mini, search] = ka.spec.variants as Record<string, unknown>[];
    await platform.definitions.publish(
      { ...ka, spec: { ...ka.spec, variants: [first, { ...mini, aliases: ['ka-rask'] }, search] } },
      'test',
      'test',
    );

    const listed = (await (
      await app.request('/v1/models', { headers: { authorization: 'Bearer kari' } })
    ).json()) as { data: Record<string, unknown>[] };
    const pickable = listed.data
      .filter((m) => m._service === 'kunnskapsassistenten' && m._pickable)
      .map((m) => m.id);

    expect(pickable).toEqual(['kunnskapsassistenten__default', 'kunnskapsassistenten__mini']);
    expect(listed.data.find((m) => m.id === 'ka-rask')).toMatchObject({
      _alias_of: 'kunnskapsassistenten__mini',
      _pickable: false,
    });
    expect(listed.data.every((m) => typeof m._pickable === 'boolean')).toBe(true);
  });

  it('creates a conversation from a service id sent as service, the platform name for agent', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const created = await app.request('/api/conversations', {
      method: 'POST',
      headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
      body: JSON.stringify({ service: 'kunnskapsassistenten' }),
    });

    expect(created.status).toBe(201);
    expect(((await created.json()) as { conversation: unknown }).conversation).toMatchObject({
      agentId: 'kunnskapsassistenten',
      serviceId: 'kunnskapsassistenten',
    });
  });

  it('refuses at publish a service whose dataset or model is not configured', async () => {
    const platform = await createPlatform({
      catalogs: {
        models: resolveCatalog(yaml('models.yaml'), 'models', {}).catalog,
        knowledge: resolveCatalog(yaml('knowledge.yaml'), 'datasets', {}).catalog,
        rerank: resolveCatalog(yaml('rerank.yaml'), 'rerankers', {}).catalog,
      },
      secrets: envSecrets({}),
      definitions: (plugins) => new InMemoryDefinitionStore(plugins),
      policy: { decide: async () => ({ allow: true }) },
      authenticate: async () => undefined,
    });

    const result = await platform.definitions.publish(
      yaml('services/kunnskapsassistenten.yaml'),
      'test',
      'test',
    );

    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.map((e) => e.path)).toEqual([
      'spec.model.primary',
      'spec.variants[1].model',
      'spec.knowledge.datasets[0].dataset',
    ]);
  });
});

describe('a login\u2019s projects', () => {
  const goal = 'Svar alltid med en punktliste på høyst fem punkter.';
  const service = (id: string, strategy: Record<string, unknown>) => ({
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: '991825827', id, name: id },
    spec: {
      purpose: 'Svar kort på spørsmål om offentlige rapporter',
      riskClass: 'limited',
      input: { accepts: ['text/plain'] },
      output: { kind: 'answer', withSources: true },
      strategy,
      knowledge: { datasets: [{ dataset: 'digdir/kudos' }] },
      model: { primary: 'foundry-openai/gpt-5.6-terra', residency: 'global' },
    },
  });
  const calls =
    (app: { request: (path: string, init: RequestInit) => Response | Promise<Response> }) =>
    (path: string, method = 'GET', body?: unknown) =>
      app.request(path, {
        method,
        headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

  it('every strategy that answers with a model gets the goal', async () => {
    const { app, platform, model } = await boot();
    for (const file of [
      'flows/basic-rag.yaml',
      'flows/multi-query-rag.yaml',
      'flows/retrieve-and-rerank.yaml',
      'services/simple-qa.yaml',
      'services/kunnskapsassistenten.yaml',
    ])
      expect((await platform.definitions.publish(yaml(file), 'test', 'test')).ok).toBe(true);
    for (const [id, strategy] of [
      ['prosjekt-enkel', { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } }],
      [
        'prosjekt-rag',
        { id: 'rag-single-shot', version: 1, config: { instructions: 'Svar kort.' } },
      ],
    ] as const)
      expect((await platform.definitions.publish(service(id, strategy), 'test', 'test')).ok).toBe(
        true,
      );
    const call = calls(app);
    const made = (await (
      await call('/api/projects', 'POST', { name: 'Tilskudd', goal })
    ).json()) as {
      project: { id: string };
    };

    const reached: Record<string, boolean> = {};
    for (const agentId of ['prosjekt-enkel', 'kunnskapsassistenten', 'prosjekt-rag', 'simple-qa']) {
      const thread = (await (await call('/api/conversations', 'POST', { agentId })).json()) as {
        conversation: { id: string };
      };
      const id = thread.conversation.id;
      expect(
        (await call(`/api/conversations/${id}/project`, 'PUT', { projectId: made.project.id }))
          .status,
      ).toBe(200);
      const before = model.seen.length;
      const asked = await call('/v1/chat/completions', 'POST', {
        model: `${agentId}__default`,
        messages: [{ role: 'user', content: 'Hva står i tildelingsbrevet til Digdir for 2025?' }],
        conversation_id: id,
      });
      expect(asked.status).toBe(200);
      reached[agentId] = model.seen
        .slice(before)
        .some((seen) =>
          ((seen.body.messages as Message[] | undefined) ?? []).some((m) =>
            m.content?.includes(goal),
          ),
        );
    }

    expect(reached).toEqual({
      'prosjekt-enkel': true,
      kunnskapsassistenten: true,
      'prosjekt-rag': true,
      'simple-qa': true,
    });
  });

  it('the audit log never holds a project\u2019s name or goal', async () => {
    const audit: AuditEntry[] = [];
    const { app, platform } = await boot(undefined, {
      audit: async (entry) => {
        audit.push(entry);
      },
    });
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const call = calls(app);
    const made = (await (
      await call('/api/projects', 'POST', {
        name: 'Saken om Ola Nordmann',
        goal: 'Hemmelig mål om Ola Nordmann.',
      })
    ).json()) as { project: { id: string } };
    const project = made.project.id;
    const thread = (
      (await (
        await call('/api/conversations', 'POST', { agentId: 'kunnskapsassistenten' })
      ).json()) as {
        conversation: { id: string };
      }
    ).conversation.id;
    await call(`/api/conversations/${thread}/project`, 'PUT', { projectId: project });
    await call(`/api/projects/${project}`, 'PUT', { goal: 'Nytt mål om Kari Nordmann.' });
    await call(`/api/conversations/${thread}/project`, 'PUT', { projectId: null });
    await call(`/api/projects/${project}`, 'DELETE');

    expect(audit.map((e) => [e.action, e.target, e.reason])).toEqual([
      ['assistant.project.created', `user-project:${project}`, ''],
      ['assistant.project.thread-moved', `user-project:${project}`, `thread:${thread}`],
      ['assistant.project.changed', `user-project:${project}`, ''],
      ['assistant.project.thread-moved', `user-project:${project}`, `thread:${thread}`],
      ['assistant.project.deleted', `user-project:${project}`, ''],
    ]);
    expect(audit.every((e) => e.tenant === '991825827' && e.actor === 'employee:test:kari')).toBe(
      true,
    );
    expect(JSON.stringify(audit)).not.toMatch(/Ola Nordmann|Kari Nordmann|Hemmelig|Nytt mål/);
  });
});

describe('a login’s memory in a service', () => {
  const ola: Principal = { kind: 'employee', issuer: 'test', subject: 'ola', tenant: '991825827' };
  const frontend: Principal = {
    kind: 'agency-system',
    issuer: 'genai-legacy-key',
    subject: 'key-husk',
    tenant: '991825827',
    confinedTo: { tenant: '991825827', service: 'husk' },
    authorizedFor: [{ org: '991825827', actions: ['use-services'] }],
  } as Principal;
  const guest: Principal = {
    kind: 'guest',
    issuer: 'test',
    subject: 'guest-key',
    tenant: '991825827',
    confinedTo: { tenant: '991825827', service: 'husk', client: 'husk-host' },
  };
  const hosted: Principal = {
    ...kari,
    subject: 'kari-hosted',
    client: 'husk-host-login',
    confinedTo: { tenant: '991825827', service: 'husk', client: 'husk-host' },
  } as Principal;
  const service = (id: string, memory?: Record<string, unknown>) => ({
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: '991825827', id, name: id },
    spec: {
      purpose: 'Svar kort på spørsmål om offentlige rapporter',
      riskClass: 'limited',
      input: { accepts: ['text/plain'] },
      output: { kind: 'answer' },
      strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
      model: { primary: 'foundry-openai/gpt-5.6-terra', residency: 'global' },
      ...(memory ? { memory } : {}),
    },
  });
  const setup = async (more: { reply?: typeof modelReply; lockdown?: boolean } = {}) => {
    const audit: AuditEntry[] = [];
    const warnings: string[] = [];
    const log = new InMemoryEventLog();
    const clients = new InMemoryClients();
    await clients.save({
      definition: {
        apiVersion: 'genai/v1',
        kind: 'Client',
        metadata: { tenant: '991825827', id: 'husk-host', name: 'Husk' },
        spec: {
          service: 'husk',
          kind: 'browser',
          channels: ['openai', 'conversations'],
          allowedOrigins: [],
          hosted: true,
          login: { mode: 'invited', guestLimit: { questionsPerDay: 5 } },
        },
      } as unknown as ClientDefinition,
      version: 1,
      updatedAt: new Date().toISOString(),
      updatedBy: 'test',
    });
    const appGuests = new InMemoryAppGuests();
    await appGuests.join({
      id: 'id-guest-key',
      tenant: '991825827',
      client: 'husk-host',
      personKey: 'guest-key',
      issuer: 'test',
      addedAt: '2026-12-01T10:00:00.000Z',
      addedBy: 'test',
    });
    const booted = await boot(
      {
        authenticate: async (request) => {
          const token = request.headers.get('authorization');
          return token === 'Bearer kari'
            ? { principal: kari }
            : token === 'Bearer ola'
              ? { principal: ola }
              : token === 'Bearer guest'
                ? { principal: guest }
                : token === 'Bearer hosted'
                  ? { principal: hosted }
                  : token === 'Bearer service-login'
                    ? { principal: { ...hosted, scopes: [serviceEntraScope] } }
                    : token === 'Bearer frontend'
                      ? { principal: frontend, externalUsers: true }
                      : token === 'Bearer test-frontend'
                        ? {
                            principal: {
                              ...frontend,
                              confinedTo: {
                                tenant: '991825827',
                                service: 'husk',
                                environments: ['test'],
                              },
                            },
                            externalUsers: true,
                          }
                        : undefined;
        },
      },
      {
        audit: async (entry) => void audit.push(entry),
        log,
        clients,
        appGuests,
        prices: {
          'foundry-openai/gpt-5.6-terra': { inputPerThousand: 0.05, outputPerThousand: 0.15 },
        },
        onWarning: (message) => void warnings.push(message),
        ...(more.reply ? { reply: more.reply } : {}),
        ...(more.lockdown ? { lockdown: true } : {}),
      },
    );
    for (const s of [service('husk', {}), service('glemsk')])
      expect((await booted.platform.definitions.publish(s, 'test', 'test')).ok).toBe(true);
    const as =
      (who: string, extra: Record<string, string> = {}) =>
      (path: string, method = 'GET', body?: unknown) =>
        booted.app.request(path, {
          method,
          headers: {
            authorization: `Bearer ${who}`,
            'content-type': 'application/json',
            ...extra,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const ask = async (who: string, agentId: string, content: string, learn = true) => {
      const call = as(who, learn ? { 'genai-memory': 'learn' } : {});
      const thread = (await (await call('/api/conversations', 'POST', { agentId })).json()) as {
        conversation: { id: string };
      };
      const before = booted.model.seen.length;
      const asked = await call('/v1/chat/completions', 'POST', {
        model: `${agentId}__default`,
        messages: [{ role: 'user', content }],
        conversation_id: thread.conversation.id,
      });
      expect(asked.status).toBe(200);
      await asked.text();
      return JSON.stringify(booted.model.seen.slice(before).map((seen) => seen.body.messages));
    };
    const memories = async (who: string, service = 'husk') =>
      (await (await as(who)(`/api/memory?service=${service}`)).json()) as {
        remember: boolean;
        memories: { id: string; text: string; task: string | null }[];
      };
    const learnt = async (who: string) => {
      for (let i = 0; i < 50; i += 1) {
        const found = await memories(who);
        if (found.memories.length > 0) return found.memories;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return [];
    };
    const logged = async () => {
      const all: unknown[] = [];
      for (const task of log.tasks())
        for await (const event of log.read(task, 0, () => false)) all.push(event);
      return JSON.stringify(all);
    };
    return { ...booted, audit, warnings, as, ask, memories, learnt, logged };
  };

  it('no memory is read or written when the service has no spec.memory', async () => {
    const { as, ask, model } = await setup();
    const off = await as('kari')('/api/memory?service=glemsk');
    expect(off.status).toBe(404);
    expect(((await off.json()) as { code: string }).code).toBe('memory_off');
    const seen = await ask('kari', 'glemsk', 'Jeg jobber med datadeling i kommunene.');
    expect(seen).not.toContain('user_context');
    expect(model.seen.some((s) => JSON.stringify(s.body).includes('Du velger hva'))).toBe(false);
  });

  it('no memory is learnt when the user has not turned remember on, while «Om deg» is used', async () => {
    const { as, ask, memories, model } = await setup();
    expect(
      (await as('kari')('/api/memory/about?service=husk', 'PUT', { role: 'Rådgiver' })).status,
    ).toBe(200);
    const seen = await ask('kari', 'husk', 'Jeg jobber med datadeling i kommunene.');
    expect(seen).toContain('<user_context>');
    expect(seen).toContain('Rolle: Rådgiver');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await memories('kari')).memories).toEqual([]);
    expect(model.seen.some((s) => JSON.stringify(s.body).includes('Du velger hva'))).toBe(false);
  });

  it('learns at most the user’s own work facts, and reads them in the next thread', async () => {
    const { as, ask, learnt } = await setup();
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    const saved = await learnt('kari');
    expect(saved.map((m) => m.text)).toEqual(['Jobber med datadeling i kommunene']);
    expect(saved[0]?.task).toMatch(/.+/);
    const next = await ask('kari', 'husk', 'Hva sier rapportene om det jeg jobber med?');
    expect(next).toContain('Jobber med datadeling i kommunene');
  });

  it('learns from a login confined to the hosted app of the service', async () => {
    const { as, ask, learnt } = await setup();
    await as('hosted')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('hosted', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    expect((await learnt('hosted')).map((m) => m.text)).toEqual([
      'Jobber med datadeling i kommunene',
    ]);
  });

  it('learns in lockdown from a hosted app’s login, which may invoke only its service', async () => {
    const { as, ask, learnt } = await setup({ lockdown: true });
    await as('service-login')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('service-login', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    expect((await learnt('service-login')).map((m) => m.text)).toEqual([
      'Jobber med datadeling i kommunene',
    ]);
  });

  it('warns with the step only when learning fails', async () => {
    const { as, ask, memories, warnings } = await setup({
      reply: (body) =>
        JSON.stringify(body).includes('Du velger hva')
          ? { ...modelReply(body), status: 400 }
          : modelReply(body),
    });
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    const learning = () => warnings.filter((w) => w.startsWith('memory learning'));
    for (let i = 0; i < 50 && learning().length === 0; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(learning()).toEqual(['memory learning failed: writer']);
    expect(warnings.join('\n')).not.toMatch(/datadeling|kommunene|rådgiver/i);
    expect((await memories('kari')).memories).toEqual([]);
  });

  it('a memory of one login is neither read, changed nor forgotten by another', async () => {
    const { as, ask, learnt, memories } = await setup();
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    const [mine] = await learnt('kari');
    expect((await memories('ola')).memories).toEqual([]);
    expect(
      (await as('ola')(`/api/memory/${mine?.id}?service=husk`, 'PATCH', { text: 'x' })).status,
    ).toBe(404);
    expect((await as('ola')(`/api/memory/${mine?.id}?service=husk`, 'DELETE')).status).toBe(404);
    await as('ola')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    expect(await ask('ola', 'husk', 'Hva er nytt?')).not.toContain('datadeling');
    expect((await memories('kari')).memories).toHaveLength(1);
  });

  it('«Glem alt» forgets every memory, so the next turn reads none', async () => {
    const { as, ask, learnt, memories } = await setup();
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    await learnt('kari');
    const cleared = await as('kari')('/api/memory?service=husk', 'DELETE');
    expect(await cleared.json()).toEqual({ success: true, forgotten: 1 });
    expect((await memories('kari')).memories).toEqual([]);
    expect(await ask('kari', 'husk', 'Hva er nytt?')).not.toContain('user_context');
  });

  it('the audit log never holds a memory’s text', async () => {
    const { as, ask, learnt, audit } = await setup();
    const call = as('kari');
    await call('/api/memory/about?service=husk', 'PUT', {
      role: 'Rådgiver',
      note: 'Hemmelig notat',
    });
    await call('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    const [saved] = await learnt('kari');
    await call(`/api/memory/${saved?.id}?service=husk`, 'PATCH', { text: 'Jobber med deling' });
    await call(`/api/memory/${saved?.id}?service=husk`, 'DELETE');
    await call('/api/memory?service=husk', 'DELETE');
    const memoryEvents = audit.filter((e) => e.action.startsWith('assistant.memory.'));
    expect(memoryEvents.map((e) => e.action)).toEqual([
      'assistant.memory.about-changed',
      'assistant.memory.setting-changed',
      'assistant.memory.saved',
      'assistant.memory.changed',
      'assistant.memory.forgotten',
      'assistant.memory.cleared',
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/Rådgiver|Hemmelig|datadeling|deling/);
  });

  it('a guest gets memory only when the service has memory on, and reads and learns only its own', async () => {
    const { as, ask, learnt, memories } = await setup();
    const call = as('guest');
    const off = await call('/api/memory?service=glemsk');
    expect(off.status).toBe(404);
    expect(((await off.json()) as { code: string }).code).toBe('memory_off');

    expect((await call('/api/memory/about?service=husk', 'PUT', { role: 'Søker' })).status).toBe(
      200,
    );
    expect(
      (await call('/api/memory/settings?service=husk', 'PUT', { remember: true })).status,
    ).toBe(200);
    await ask('guest', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    expect(await learnt('guest')).not.toEqual([]);
    expect(await ask('guest', 'husk', 'Hva er nytt?')).toContain('Søker');
    expect((await memories('kari')).memories).toEqual([]);
    expect(await ask('kari', 'husk', 'Hva er nytt?')).not.toContain('Søker');
  });

  it('a service shared from another organisation with the same id neither reads nor learns the caller’s memory', async () => {
    const { platform, as, ask, memories, model } = await setup();
    const shared = service('husk', {});
    const theirs = {
      ...shared,
      metadata: { ...shared.metadata, tenant: '889640782' },
      spec: {
        ...shared.spec,
        availableTo: ['991825827'],
        variants: [{ id: 'default', publicName: 'delt-husk' }],
      },
    };
    expect((await platform.definitions.publish(theirs, 'test', 'test')).ok).toBe(true);
    const call = as('kari', { 'genai-memory': 'learn' });
    await call('/api/memory/about?service=husk', 'PUT', { role: 'Rådgiver' });
    await call('/api/memory/settings?service=husk', 'PUT', { remember: true });
    const thread = (await (
      await call('/api/conversations', 'POST', { agentId: 'husk' })
    ).json()) as {
      conversation: { id: string };
    };
    const before = model.seen.length;
    const asked = await call('/v1/chat/completions', 'POST', {
      model: 'delt-husk',
      messages: [
        { role: 'user', content: 'Jeg er rådgiver og jobber med datadeling i kommunene.' },
      ],
      conversation_id: thread.conversation.id,
    });
    expect(asked.status).toBe(200);
    await asked.text();
    const seen = JSON.stringify(model.seen.slice(before).map((one) => one.body.messages));
    expect(seen).not.toContain('Rådgiver');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(model.seen.some((one) => JSON.stringify(one.body).includes('Du velger hva'))).toBe(
      false,
    );
    expect((await memories('kari')).memories).toEqual([]);
    expect(await ask('kari', 'husk', 'Hva er nytt?')).toContain('Rolle: Rådgiver');
  });

  it('a pinned version without spec.memory neither reads nor learns, while prod has memory', async () => {
    const { platform, as, ask, model } = await setup();
    const forgetful = await platform.definitions.publish(service('husk'), 'test', 'test');
    expect(forgetful.ok).toBe(true);
    const pinned = (await platform.definitions.get('Service', '991825827', 'husk'))?.version;
    expect((await platform.definitions.publish(service('husk', {}), 'test', 'test')).ok).toBe(true);
    const call = as('kari', { 'genai-memory': 'learn', 'genai-version': String(pinned) });
    await as('kari')('/api/memory/about?service=husk', 'PUT', { role: 'Rådgiver' });
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    const thread = (await (
      await call('/api/conversations', 'POST', { agentId: 'husk' })
    ).json()) as {
      conversation: { id: string };
    };
    const before = model.seen.length;
    const asked = await call('/v1/chat/completions', 'POST', {
      model: 'husk__default',
      messages: [
        { role: 'user', content: 'Jeg er rådgiver og jobber med datadeling i kommunene.' },
      ],
      conversation_id: thread.conversation.id,
    });
    expect(asked.status).toBe(200);
    expect(asked.headers.get('genai-service-version')).toBe(String(pinned));
    await asked.text();
    expect(JSON.stringify(model.seen.slice(before).map((one) => one.body.messages))).not.toContain(
      'Rådgiver',
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(model.seen.some((one) => JSON.stringify(one.body).includes('Du velger hva'))).toBe(
      false,
    );
    expect(await ask('kari', 'husk', 'Hva er nytt?')).toContain('Rolle: Rådgiver');
  });

  it('learns nothing from a channel that does not show «Husket · Angre»', async () => {
    const { as, ask, memories, model } = await setup();
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.', false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await memories('kari')).memories).toEqual([]);
    expect(model.seen.some((s) => JSON.stringify(s.body).includes('Du velger hva'))).toBe(false);
  });

  it('the memory writer’s own run keeps nothing readable once the facts are saved', async () => {
    const { as, ask, learnt, logged, model } = await setup();
    await as('kari')('/api/memory/settings?service=husk', 'PUT', { remember: true });
    await ask('kari', 'husk', 'Jeg er rådgiver og jobber med datadeling i kommunene.');
    expect(await learnt('kari')).toHaveLength(1);
    const events = await logged();
    expect(model.seen.some((s) => JSON.stringify(s.body).includes('Du velger hva'))).toBe(true);
    expect(events).not.toContain('Du velger hva');
    expect(events).not.toContain('\\"facts\\"');
  });

  it('a frontend bound to the service keeps each person’s memory apart, only in its own service', async () => {
    const { as } = await setup();
    const u1 = as('frontend', { 'x-user-id': 'u1' });
    const u2 = as('frontend', { 'x-user-id': 'u2' });
    const put = await u1('/api/memory/about?service=husk', 'PUT', { role: 'Rådgiver' });
    expect(put.status).toBe(200);
    expect(
      ((await (await u1('/api/memory?service=husk')).json()) as { about: unknown }).about,
    ).toEqual({
      role: 'Rådgiver',
    });
    expect(
      ((await (await u2('/api/memory?service=husk')).json()) as { about: unknown }).about,
    ).toEqual({});
    const elsewhere = await u1('/api/memory?service=glemsk');
    expect(elsewhere.status).toBe(404);
    const shared = await as('frontend')('/api/memory?service=husk');
    expect(shared.status).toBe(404);
    expect(((await shared.json()) as { code: string }).code).toBe('memory_off');
  });

  it('a key confined to the test environment never reads the memory setting prod runs', async () => {
    const { as } = await setup();
    const confined = await as('test-frontend', { 'x-user-id': 'u1' })('/api/memory?service=husk');
    expect(confined.status).toBe(404);
    expect(((await confined.json()) as { code: string }).code).toBe('memory_off');
    expect((await as('frontend', { 'x-user-id': 'u1' })('/api/memory?service=husk')).status).toBe(
      200,
    );
  });
});

describe('a draft test run', () => {
  const draft = {
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: '991825827', id: 'utkast-svar', name: 'Utkast' },
    spec: {
      purpose: 'Svar kort på spørsmål',
      riskClass: 'minimal',
      input: { accepts: ['text/plain'] },
      output: { kind: 'answer' },
      strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
      model: { primary: 'foundry-openai/gpt-4o-2m-tps', residency: 'global' },
    },
  };
  const withAdmin = async (
    prices?: Record<string, { inputPerThousand: number; outputPerThousand: number }>,
  ) => {
    const { platform } = await boot(undefined, prices ? { prices } : {});
    const app = new Hono();
    platform.mount(
      app,
      createAdmin({
        store: platform.definitions,
        plugins: platform.plugins,
        settings: new SettingsRegistry([]),
        extensions: platform.extensions,
      }),
    );
    return { platform, app };
  };
  const run = (app: Hono, body: unknown) =>
    app.request('/tenants/991825827/definitions/test-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer kari' },
      body: JSON.stringify(body),
    });

  it('runs an unpublished service once and leaves nothing published or registered', async () => {
    const { platform, app } = await withAdmin();

    const res = await run(app, { definition: draft, query: 'Hva står i tildelingsbrevet?' });
    const body = (await res.json()) as { ok: boolean; task: string; answer: string };

    expect(res.status).toBe(200);
    expect(body.answer).toBe(answer);
    expect(body.task).toEqual(expect.any(String));
    expect(await platform.definitions.list('991825827')).toEqual([]);
    expect(platform.registry.all().some((c) => c.descriptor.id.startsWith('platform/draft/'))).toBe(
      false,
    );
  });

  it('shows what the run cost on its timeline, priced from the price list', async () => {
    const { platform, app } = await withAdmin({
      'foundry-openai/gpt-4o-2m-tps': { inputPerThousand: 0.0238, outputPerThousand: 0.0952 },
    });

    const res = await run(app, { definition: draft, query: 'Hva koster det?' });
    const { task } = (await res.json()) as { task: string };
    const reader = kernelTaskReader(platform.kernel, {
      kind: 'operator',
      issuer: 'platform',
      subject: 'task-reader',
    });
    const found = await reader.task(task);
    if (!found) throw new Error(`no task ${task}`);

    expect(toTimeline(found, await reader.events(task), new Date())).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      costMicroNok: 714,
      priced: true,
    });
  });

  it('answers 422 with schema errors for an invalid draft', async () => {
    const { app } = await withAdmin();

    const res = await run(app, {
      definition: { ...draft, spec: { ...draft.spec, riskClass: 'unknown' } },
      query: 'Hei',
    });

    expect(res.status).toBe(422);
  });

  it("refuses a draft that belongs to another tenant's services", async () => {
    const { app } = await withAdmin();

    const res = await run(app, {
      definition: { ...draft, metadata: { ...draft.metadata, tenant: '123456785' } },
      query: 'Hei',
    });

    expect(res.status).toBe(403);
  });
});

describe('settings and datasets at run time', () => {
  const twoDatasets = () => {
    const catalog = structuredClone(kudosOnMemory()) as {
      datasets: { id: string; aliases?: string[] }[];
    };
    const first = catalog.datasets[0];
    if (!first) throw new Error('no dataset in the catalog');
    const archive = structuredClone(first);
    archive.id = 'digdir/kudos-arkiv';
    archive.aliases = [];
    catalog.datasets.push(archive);
    return catalog;
  };

  const retrieveOnly = (patch: { datasets?: string[]; settings?: Record<string, unknown> }) => {
    const service = structuredClone(yaml('services/kunnskapsassistenten-retrieve-only.yaml')) as {
      spec: { knowledge: { datasets: { dataset: string }[] }; settings?: unknown };
    };
    if (patch.datasets)
      service.spec.knowledge.datasets = patch.datasets.map((dataset) => ({ dataset }));
    if (patch.settings) service.spec.settings = patch.settings;
    return service;
  };

  const call = async (app: Hono, who: string, overrides?: Record<string, unknown>) => {
    const res = await app.request('/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${who}`,
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'kunnskapsassistenten-retrieve-only__default',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'kunnskapsassistenten-retrieve-only__default',
          arguments: { query: 'tildelingsbrev 2025', ...(overrides ? { overrides } : {}) },
        },
      }),
    });
    return (await res.json()) as {
      result?: { isError: boolean; structuredContent: { chunks?: { chunk_id: string }[] } };
      error?: { message: string; data?: { code?: string } };
    };
  };

  it('searches every dataset on a service and merges the hits', async () => {
    const { platform, app, search } = await boot(undefined, {
      knowledge: twoDatasets(),
      corpus: { ...defaultCorpus(), 'digdir/kudos-arkiv': [kudosDocument()] },
    });
    const published = await platform.definitions.publish(
      retrieveOnly({ datasets: ['digdir/kudos', 'digdir/kudos-arkiv'] }),
      'test',
      'test',
    );
    expect(published.ok).toBe(true);

    const body = await call(app as unknown as Hono, 'kari');

    const datasets = new Set(search.searches().map((s) => s.dataset));
    expect(datasets).toContain('digdir/kudos');
    expect(datasets).toContain('digdir/kudos-arkiv');
    const ids = body.result?.structuredContent.chunks?.map((c) => c.chunk_id) ?? [];
    expect(ids).toEqual(expect.arrayContaining(['digdir/kudos::c1', 'digdir/kudos-arkiv::c1']));
  });

  it('applies platform default, tenant, service and call values in that order', async () => {
    const settings = new SettingsRegistry(platformSettings);
    const withKey: Principal = { ...kari, scopes: [overrideScope('rag.*')] };
    const { platform, app } = await boot(
      {
        policy: { decide: async () => ({ allow: true }) },
        authenticate: async (request) => {
          const bearer = request.headers.get('authorization');
          return bearer === 'Bearer kari'
            ? { principal: kari }
            : bearer === 'Bearer kari-key'
              ? { principal: withKey }
              : undefined;
        },
      },
      { settings },
    );
    await platform.definitions.publish(retrieveOnly({}), 'test', 'test');
    const count = async (who = 'kari', overrides?: Record<string, unknown>) =>
      (await call(app as unknown as Hono, who, overrides)).result?.structuredContent.chunks
        ?.length ?? 0;

    settings.setDefault('rag.topK', 2, 'drift', 'test');
    expect(await count()).toBe(2);
    settings.setTenant('991825827', 'rag.topK', 1);
    expect(await count()).toBe(1);
    await platform.definitions.publish(
      retrieveOnly({ settings: { 'rag.topK': 2 } }),
      'test',
      'test',
    );
    expect(await count()).toBe(2);
    expect(await count('kari-key', { 'rag.topK': 1 })).toBe(1);
  });

  it("refuses a per-call override that is not on the caller's allowlist", async () => {
    const { platform, app } = await boot(undefined, {
      settings: new SettingsRegistry(platformSettings),
    });
    await platform.definitions.publish(retrieveOnly({}), 'test', 'test');

    const body = await call(app as unknown as Hono, 'kari', { 'rag.topK': 1 });

    expect(body.error?.data?.code).toBe('invalid_overrides');
    expect(body.error?.message).toContain('rag.topK is not in the credential');
    const alias = await call(app as unknown as Hono, 'kari', { 'retrieve-top-k': 5 });
    expect(alias.error?.data?.code).toBe('invalid_overrides');
    expect(alias.error?.message).toContain(
      'retrieve-top-k (retrieval.retrieveTopK) is not in the credential',
    );
  });

  const tenantSettable = (d: (typeof platformSettings)[number]) =>
    d.settableAt.includes('tenant') && d.default !== null;

  const everyEntryPoint = async (
    service: Record<string, unknown>,
    overrides: Record<string, unknown>,
  ) => {
    const settings = new SettingsRegistry(platformSettings);
    for (const d of platformSettings)
      if (tenantSettable(d)) settings.setTenant('991825827', d.key, d.default, 'operator');
    const applied: unknown[] = [];
    const log = new (class extends InMemoryEventLog {
      override async append(event: Parameters<InMemoryEventLog['append']>[0]) {
        if (event.type === 'x.settings.applied') applied.push(event.data);
        return super.append(event);
      }
    })();
    const withKey: Principal = { ...kari, scopes: [overrideScope('retrieval.*')] };
    const { platform, app } = await boot(
      {
        policy: { decide: async () => ({ allow: true }) },
        authenticate: async (request) =>
          request.headers.get('authorization') === 'Bearer kari-key'
            ? { principal: withKey }
            : undefined,
      },
      { settings, log },
    );
    await platform.definitions.publish(service, 'test', 'test');
    const name = 'kunnskapsassistenten-retrieve-only__default';
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      (app as unknown as Hono).request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer kari-key',
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const query = 'tildelingsbrev 2025';
    const responses = {
      mcp: await post(
        '/api/mcp',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: { query, overrides } },
        },
        { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': name },
      ),
      openai: await post('/v1/chat/completions', {
        model: name,
        messages: [{ role: 'user', content: query }],
        overrides,
      }),
      rest: await post(`/api/tools/call/${name}`, { query, overrides }),
      a2a: await post(`/a2a/${name}`, {
        jsonrpc: '2.0',
        id: 1,
        method: 'SendMessage',
        params: {
          message: {
            messageId: 'm1',
            role: 'ROLE_USER',
            parts: [{ text: query }, { data: { overrides } }],
          },
        },
      }),
    };
    return { applied, responses };
  };

  it('resolves every tenant setting with a default the same way on MCP, /v1, REST and A2A, so none is read on only some entry points', async () => {
    const service = retrieveOnly({});
    (service.spec as Record<string, unknown>).exposure = {
      mcp: true,
      openai: true,
      rest: true,
      a2a: true,
    };
    const { applied, responses } = await everyEntryPoint(service, {
      'retrieval.retrieveTopK': 7,
    });

    expect(Object.values(responses).map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(applied).toHaveLength(4);
    const [first, ...rest] = applied as { effective: Record<string, unknown> }[];
    const tenantSettings = platformSettings.filter(tenantSettable);
    expect(Object.keys(first?.effective ?? {}).sort()).toEqual(
      tenantSettings.map((d) => d.key).sort(),
    );
    expect(first?.effective['retrieval.retrieveTopK']).toEqual({ value: 7, source: 'call' });
    for (const other of rest) expect(other).toEqual(first);
  });

  it('refuses on /v1 a call override the service allows only on MCP', async () => {
    const service = retrieveOnly({});
    (service.spec as Record<string, unknown>).callOverrides = {
      mcp: ['retrieval.retrieveTopK'],
      openai: [],
    };
    const { applied, responses } = await everyEntryPoint(service, {
      'retrieval.retrieveTopK': 7,
    });

    expect(responses.mcp.status).toBe(200);
    expect(responses.openai.status).toBe(400);
    expect(await responses.openai.json()).toMatchObject({
      error: {
        code: 'invalid_overrides',
        message: expect.stringContaining(
          'retrieval.retrieveTopK cannot be overridden on openai for this service',
        ),
      },
    });
    expect(responses.rest.status).toBe(200);
    expect(applied).toHaveLength(2);
  });
});

describe('the OpenAI-compatible /v1 surface', () => {
  const chat = (app: Hono, body: Record<string, unknown>) =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'Dialogporten' }], ...body }),
    });

  it('runs a service for a tenant and dataset_config_key it uses, and refuses another with dataset_not_authorized', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );
    const model = 'kunnskapsassistenten-retrieve-only__default';

    const alias = await chat(app as unknown as Hono, {
      model,
      tenant: 'public-sector-knowledge',
      dataset_config_key: 'default',
    });
    const canonical = await chat(app as unknown as Hono, {
      model,
      tenant: 'digdir',
      dataset_config_key: 'kudos',
    });
    const other = await chat(app as unknown as Hono, {
      model,
      tenant: 'nav',
      dataset_config_key: 'default',
    });

    expect([alias.status, canonical.status]).toEqual([200, 200]);
    expect(other.status).toBe(403);
    expect(await other.json()).toMatchObject({ error: { code: 'dataset_not_authorized' } });
  });

  it('answers mode_not_authorized when the caller reaches the agent through another mode only', async () => {
    const { platform, app } = await boot({
      policy: {
        decide: async (_principal, _action, ref) =>
          ref.kind === 'capability' && ref.id.includes('faithful')
            ? { allow: false, reason: 'mode not granted' }
            : { allow: true },
      },
    });
    const published = await platform.definitions.publish(
      {
        apiVersion: 'genai/v1',
        kind: 'Service',
        metadata: { tenant: '991825827', id: 'demo-agent', name: 'Demo' },
        spec: {
          purpose: 'Svar kort',
          riskClass: 'minimal',
          variants: [{ id: 'faithful' }, { id: 'bundled' }],
          input: { accepts: ['text/plain'] },
          output: { kind: 'answer' },
          strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
          model: { primary: 'foundry-openai/gpt-4o-2m-tps', residency: 'global' },
          exposure: { openai: true },
        },
      },
      'test',
      'test',
    );

    const refused = await chat(app as unknown as Hono, { model: 'demo-agent__faithful' });
    const unknownAgent = await chat(app as unknown as Hono, { model: 'nobody__faithful' });

    expect(published.ok).toBe(true);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ error: { code: 'mode_not_authorized' } });
    expect(unknownAgent.status).toBe(404);
  });
});

describe('MCP conversations, scope and wire metadata', () => {
  const KA = 'kunnskapsassistenten__default';
  type ToolResult = {
    result: {
      isError: boolean;
      content: { text?: string }[];
      structuredContent: { conversation_id: string; chunks?: unknown[] };
      _meta: Record<string, unknown>;
    };
  };
  const ask = async (app: Hono, args: Record<string, unknown>) =>
    (await (await mcp(app, 'tools/call', { name: KA, arguments: args })).json()) as ToolResult;
  const conversation = async (app: Hono, id: string) =>
    (await (
      await app.request(`/api/conversations/${id}`, { headers: { authorization: 'Bearer kari' } })
    ).json()) as {
      messages: { role: string | null; text: string; chunks: { chunkId: string }[] }[];
    };

  it('continues a REST-created conversation over MCP: the second call sees the first turn and GET returns every turn', async () => {
    const { platform, app, model } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');
    const created = await app.request('/api/conversations', {
      method: 'POST',
      headers: { authorization: 'Bearer kari', 'content-type': 'application/json' },
      body: JSON.stringify({ agentId: 'kunnskapsassistenten' }),
    });
    const id = ((await created.json()) as { conversation: { id: string } }).conversation.id;

    const first = await ask(app as unknown as Hono, {
      query: 'Hva står i tildelingsbrevet til Digdir for 2025?',
      conversation_id: id,
    });
    const before = model.seen.length;
    const second = await ask(app as unknown as Hono, {
      query: 'Hvilke av dem er fra 2023?',
      conversation_id: id,
    });

    expect([first.result.isError, second.result.isError]).toEqual([false, false]);
    expect(second.result.structuredContent.conversation_id).toBe(id);
    const firstTurn = model.seen.slice(before).find((r) => Array.isArray(r.body.tools))?.body
      .messages as Message[];
    expect(firstTurn.map((m) => [m.role, m.content]).slice(1, 4)).toEqual([
      ['user', 'Hva står i tildelingsbrevet til Digdir for 2025?'],
      ['assistant', first.result.content[0]?.text],
      ['user', 'Hvilke av dem er fra 2023?'],
    ]);
    const { messages } = await conversation(app as unknown as Hono, id);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages[1]?.chunks.map((c) => c.chunkId)).toEqual(['c1', 'c2']);
  });

  it('creates a conversation for an MCP call without conversation_id and returns its id', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const body = await ask(app as unknown as Hono, { query: 'Hva er Dialogporten?' });
    const id = body.result.structuredContent.conversation_id;

    expect(body.result._meta.conversation_id).toBe(id);
    const { messages } = await conversation(app as unknown as Hono, id);
    expect(messages.map((m) => [m.role, m.text]).slice(0, 1)).toEqual([
      ['user', 'Hva er Dialogporten?'],
    ]);
    expect(messages.at(-1)?.role).toBe('assistant');
  });

  it('refuses an MCP conversation_id the caller does not own with conversation_not_found', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const body = await ask(app as unknown as Hono, { query: 'x', conversation_id: 'nobody' });

    expect(body.result).toMatchObject({
      isError: true,
      _meta: { code: 'conversation_not_found' },
    });
  });

  it('publishes insufficient and execution_metadata in _meta of an MCP answer', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(yaml('services/kunnskapsassistenten.yaml'), 'test', 'test');

    const body = await ask(app as unknown as Hono, { query: 'Hva står i tildelingsbrevet?' });

    expect(body.result._meta.insufficient).toBe(false);
    expect(body.result._meta.execution_metadata).toMatchObject({
      'steps-executed': 3,
      'stage-timings': [
        { 'step-id': 'setup' },
        { 'step-id': 'react', 'loop?': true },
        { 'step-id': 'finalize' },
      ],
    });
  });

  it('accepts an MCP tenant and dataset_config_key the service uses and refuses another with dataset_not_authorized', async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );
    const call = async (tenant: string, key: string) =>
      (await (
        await mcp(app, 'tools/call', {
          name: 'kunnskapsassistenten-retrieve-only__default',
          arguments: { query: 'tiltak', tenant, dataset_config_key: key },
        })
      ).json()) as ToolResult;

    const alias = await call('public-sector-knowledge', 'default');
    const other = await call('nav', 'default');

    expect(alias.result.isError).toBe(false);
    expect(other.result).toMatchObject({
      isError: true,
      content: [
        {
          text: 'Agent kunnskapsassistenten-retrieve-only is not allowed to access the requested dataset: nav/default',
        },
      ],
      _meta: { code: 'dataset_not_authorized' },
    });
  });

  it("satisfies unmodified KA's capability probe, which counts chunks with a regex over the raw JSON", async () => {
    const { platform, app } = await boot();
    await platform.definitions.publish(
      yaml('services/kunnskapsassistenten-retrieve-only.yaml'),
      'test',
      'test',
    );
    const countChunks = (text: string) => {
      let most = 0;
      for (const m of text.matchAll(/"chunks":\s*(\[[\s\S]*?\])\s*(?:,\s*"queries"|\})/g)) {
        try {
          most = Math.max(most, (JSON.parse(m[1] ?? '[]') as unknown[]).length);
        } catch {
          continue;
        }
      }
      return most;
    };
    const probe = async (filterBy?: unknown) =>
      countChunks(
        await (
          await mcp(app, 'tools/call', {
            name: 'kunnskapsassistenten-retrieve-only__default',
            arguments: {
              query: 'tiltak og resultater',
              tenant: 'public-sector-knowledge',
              dataset_config_key: 'default',
              ...(filterBy ? { overrides: { 'retrieve-filter-by': filterBy } } : {}),
            },
          })
        ).text(),
      );

    const baseline = await probe();
    const filtered = await probe({
      fields: [{ field: 'type', 'selected-options': ['ZZZ_ingen_slik_type'] }],
    });

    expect(baseline).toBeGreaterThan(0);
    expect(filtered).toBe(0);
  });
});

describe('a service without a reranker', () => {
  type ServiceYaml = {
    metadata: Record<string, unknown>;
    spec: { knowledge: Record<string, unknown> } & Record<string, unknown>;
  };
  /** Kunnskapsassistenten as seeded, under another id, with no reranker and rerank asked for. */
  const withoutReranker = (id: string): ServiceYaml => {
    const service = yaml('services/kunnskapsassistenten.yaml') as ServiceYaml;
    const knowledge = { ...service.spec.knowledge };
    delete knowledge.reranker;
    return {
      ...service,
      metadata: { ...service.metadata, id },
      spec: {
        ...service.spec,
        knowledge: { ...knowledge, retrieval: { maxPerDocument: 10, rerank: { enabled: true } } },
      },
    };
  };
  const toolTexts = (model: FakeServer) =>
    model.seen
      .flatMap((r) => (r.body.messages as Message[] | undefined) ?? [])
      .filter((m) => m.role === 'tool')
      .map((m) => String(m.content ?? ''));
  const ask = async (app: Parameters<typeof mcp>[0], name: string, query: string) => {
    const res = await mcp(app, 'tools/call', { name, arguments: { query } });
    return (await res.json()) as { result: { isError: boolean } };
  };

  it("a seeded dataset's licence comes from its git file", async () => {
    const { platform } = await boot(undefined, { seedOnly: true });
    const git = (
      yaml('knowledge.yaml') as {
        datasets: { id: string; licence?: unknown; sourceOwner?: unknown }[];
      }
    ).datasets;
    const spec = (id: string) => platform.catalog.get('dataset', id)?.spec;

    expect(git.filter((d) => !d.licence || !d.sourceOwner).map((d) => d.id)).toEqual([]);
    for (const d of git)
      expect(spec(d.id), d.id).toMatchObject({ licence: d.licence, sourceOwner: d.sourceOwner });
    expect(spec('digdir/stortinget')).toMatchObject({
      licence: { status: 'licensed', url: 'https://data.norge.no/nlod/no/2.0' },
      sourceOwner: { name: 'Stortinget', orgNumber: '971524960' },
    });
  });

  it('the API starts and seeds its services and catalog with no search engine settings', async () => {
    const { platform } = await boot(undefined, { seedOnly: true });
    const admin = createAdmin({
      store: platform.definitions,
      plugins: platform.plugins,
      settings: new SettingsRegistry([]),
      extensions: platform.extensions,
    });
    const seeded = withoutUnknownVariantModels(
      readGitDefinitions(localDefinitionSources(config, {}), '991825827').definitions,
      (id) => platform.plugins.models.has(id),
    );

    const outcomes = await seedDefinitions(
      admin,
      platform.definitions,
      seeded.definitions,
      platform.plugins,
    );

    expect([...(platform.plugins.rerankers ?? [])]).toEqual([]);
    expect(
      outcomes.filter((o) => o.state === 'skipped' && JSON.stringify(o.errors).includes('rerank')),
    ).toEqual([]);
    const published = outcomes.flatMap((o) =>
      o.state === 'published' ? [o.file.replaceAll('\\', '/')] : [],
    );
    for (const service of ['kunnskapsassistenten.yaml', 'public-docs-agent.yaml'])
      expect(published).toContainEqual(expect.stringContaining(`services/${service}`));
    for (const technique of ['agent', 'ka-svar', 'fact-check', 'scope-router', 'deep-research'])
      expect(published).toContainEqual(expect.stringContaining(`techniques/${technique}.yaml`));
    const again = await seedDefinitions(
      admin,
      platform.definitions,
      seeded.definitions,
      platform.plugins,
    );
    expect(again.filter((o) => o.state === 'updated' || o.state === 'kept')).toEqual([]);
  });

  it('agent search says nothing about reranking when the service has no reranker', async () => {
    const { platform, app, model } = await boot();
    expect(
      (await platform.definitions.publish(withoutReranker('ka-uten-omrangering'), 'test', 'test'))
        .ok,
    ).toBe(true);
    model.seen.length = 0;

    const answered = await ask(app, 'ka-uten-omrangering__default', 'Hva står i tildelingsbrevet?');

    expect(answered.result.isError).toBe(false);
    const search = toolTexts(model).find((t) => t.startsWith('Search pass'));
    expect(search).toContain('Search pass 1: found');
    expect(search?.split('<untrusted_data')[0]).not.toMatch(/rerank|ranking/i);
  });

  it('a service with no reranker is not offered rerank_results, and its prompt does not name it', async () => {
    const { platform, app, model } = await boot();
    expect(
      (await platform.definitions.publish(withoutReranker('ka-uten-omrangering'), 'test', 'test'))
        .ok,
    ).toBe(true);
    model.seen.length = 0;

    const answered = await ask(app, 'ka-uten-omrangering__default', 'Hva står i tildelingsbrevet?');

    expect(answered.result.isError).toBe(false);
    const turns = model.seen.filter((r) => Array.isArray(r.body.tools));
    expect(turns.length).toBeGreaterThan(0);
    for (const turn of turns) {
      const offered = (turn.body.tools as { function: { name: string } }[]).map(
        (t) => t.function.name,
      );
      expect(offered).toContain('search');
      expect(offered).not.toContain('rerank_results');
      expect(JSON.stringify(turn.body.messages)).not.toMatch(/RERANK|rerank_results/);
    }
  });

  it('a service that names a reranker no catalog holds is refused at publish', async () => {
    const { app } = await boot();
    const named = withoutReranker('ka-med-ukjent-omrangering');
    named.spec.knowledge = { ...named.spec.knowledge, reranker: 'avviklet' };
    named.spec.riskConfirmation = { reasons: ['Ansatte bruker svarene selv.'] };

    const res = await app.request('/definitions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer kari',
        'change-reason': 'Publiserer med en omrangering katalogen ikke har',
      },
      body: JSON.stringify({ definition: named }),
    });

    expect(res.status).toBe(422);
    const problem = (await res.json()) as { errors: { path: string; message: string }[] };
    expect(problem.errors).toEqual([
      { path: 'spec.knowledge.reranker', message: 'unknown reranker avviklet' },
    ]);
  });

  it('the API starts when a stored service names a reranker the catalogue no longer holds', async () => {
    let stored: InMemoryDefinitionStore | undefined;
    await boot(undefined, {
      definitions: (plugins) =>
        (stored = new InMemoryDefinitionStore({ ...plugins, rerankers: new Set(['avviklet']) })),
    });
    const retired = withoutReranker('ka-med-avviklet-omrangering');
    retired.spec.knowledge = { ...retired.spec.knowledge, reranker: 'avviklet' };
    expect((await stored?.publish(retired, 'test', 'test'))?.ok).toBe(true);
    expect(
      (await stored?.publish(withoutReranker('ka-uten-omrangering'), 'test', 'test'))?.ok,
    ).toBe(true);

    if (!stored) throw new Error('the first boot made no store');
    const kept = stored;
    const { platform, app } = await boot(undefined, { definitions: () => kept });

    const ids = (await platform.definitions.capabilities()).map((c) => c.service.id);
    expect(ids).toEqual(
      expect.arrayContaining(['ka-med-avviklet-omrangering', 'ka-uten-omrangering']),
    );
    expect((await ask(app, 'ka-uten-omrangering__default', 'tildelingsbrev')).result.isError).toBe(
      false,
    );
    expect(
      (await ask(app, 'ka-med-avviklet-omrangering__default', 'tildelingsbrev')).result.isError,
    ).toBe(true);
  });
});
