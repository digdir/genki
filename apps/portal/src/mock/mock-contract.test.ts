import { describe, expect, it } from 'vitest';
import { validate, type UiSchema } from '@genai/schema-forms';
import { parse } from 'yaml';
import { buildExampleUsage } from '../data/usage';
import { exampleServices, exampleStepFlow, mockFetch } from '../mock';
import builtInBlocks from './builtin-blocks.json';
import { exampleRuns } from './example/runs';
import { exampleExtraServices } from './example/services';
import { platformStepBlocks } from './step-blocks';
import served from './strategy-schemas.json';

const reason = { 'change-reason': 'Prøver kontrakten i mocken' };
const call = async (path: string, init?: RequestInit) => {
  const response = await mockFetch()(`/api${path}`, init);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

describe('the mock follows the API contract', () => {
  it('gives every overview service its status, warnings and runs this week', async () => {
    const { body } = await call('/tenants/999888777/overview');
    const services = body.services as Record<string, unknown>[];
    expect(services.length).toBeGreaterThan(0);
    for (const service of services) {
      expect(service).toMatchObject({ status: expect.any(String), warnings: [] });
      expect(typeof service.runsThisWeek).toBe('number');
    }
  });

  it('names the organisations on /me', async () => {
    const { body } = await call('/me');
    expect(body.organisations).toContainEqual(
      expect.objectContaining({ orgNumber: '999888777', name: 'Testetaten' }),
    );
  });

  it('gives a failed run its failure reason', async () => {
    const { body } = await call('/tenants/999888777/tasks?status=failed');
    const rows = body.data as { failure?: { reason: string } }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.failure?.reason).toBeTruthy();
  });

  it('refuses an empty dataset description, like the API', async () => {
    const { status } = await call('/tenants/999888777/datasets/nettsider', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...reason },
      body: JSON.stringify({ description: '' }),
    });
    expect(status).toBe(400);
  });

  it('activates an approved tool change, so the tool is in use and no longer waiting', async () => {
    const fetch = mockFetch();
    const approved = await fetch('/api/tenants/999888777/tool-connections/arkiv/approve', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...reason },
      body: JSON.stringify({ tool: 'arkiv.sok' }),
    });
    expect(approved.status).toBe(200);
    const view = (await (await fetch('/api/tenants/999888777/integrations')).json()) as {
      connections: {
        id: string;
        tools: { name: string; description: string }[];
        pending: unknown[];
      }[];
    };
    const arkiv = view.connections.find((c) => c.id === 'arkiv');
    expect(arkiv?.pending).toEqual([]);
    expect(arkiv?.tools).toContainEqual({
      name: 'arkiv.sok',
      description: 'Søk i saksarkivet, nå med datofilter',
    });
  });

  it('names the person who paused a service', async () => {
    const fetch = mockFetch();
    await fetch('/api/tenants/999888777/services/rapportassistenten/lifecycle', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...reason },
      body: JSON.stringify({ state: 'paused' }),
    });
    const lifecycle = (await (
      await fetch('/api/tenants/999888777/services/rapportassistenten/lifecycle')
    ).json()) as { by?: string; byName?: string };
    expect(lifecycle).toMatchObject({ by: 'employee:ansattporten:kari', byName: 'Kari Nordmann' });
  });

  it('names the environment on /health and lists past incidents on the status', async () => {
    expect((await call('/health')).body).toMatchObject({ environment: 'genki-test' });
    const { body } = await call('/tenants/999888777/status');
    expect((body.pastIncidents as unknown[]).length).toBeGreaterThan(0);
    expect((body.pastIncidents as Record<string, unknown>[])[0]).toMatchObject({
      date: expect.any(String),
      title: expect.any(String),
      text: expect.any(String),
    });
  });
});

describe('the example world looks like genki in use', () => {
  const world = () => mockFetch(undefined, undefined, undefined, undefined, { example: true });
  const get = async (fetch: typeof globalThis.fetch, path: string) => {
    const response = await fetch(`/api${path}`);
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const tenants = ['999888777', '999777666', '999666555'];

  it('opens the definition of every service each organisation lists', async () => {
    const fetch = world();
    for (const tenant of tenants) {
      const listed = (await get(fetch, `/tenants/${tenant}/services`)).body.data as {
        id: string;
      }[];
      expect(listed.length).toBeGreaterThan(0);
      for (const { id } of listed)
        expect((await get(fetch, `/tenants/${tenant}/definitions/services/${id}`)).status).toBe(
          200,
        );
    }
  });

  it('opens the steps of every run an organisation sees in the log', async () => {
    const fetch = world();
    for (const tenant of tenants) {
      const rows = (await get(fetch, `/tenants/${tenant}/tasks?limit=5000`)).body.data as {
        id: string;
        capability: string;
      }[];
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows.filter((r) => r.capability.startsWith(`${tenant}/`)))
        expect((await get(fetch, `/tenants/${tenant}/tasks/${row.id}/timeline`)).status).toBe(200);
    }
  });

  it('keeps a run out of reach for other organisations', async () => {
    const fetch = world();
    const rows = (await get(fetch, '/tenants/999888777/tasks?limit=5000')).body.data as {
      id: string;
      capability: string;
    }[];
    const own = rows.find((r) => r.capability.startsWith('999888777/rapportassistenten'));
    expect((await get(fetch, `/tenants/999777666/tasks/${own?.id}/timeline`)).status).toBe(404);
  });

  it('counts usage on the services of each organisation', async () => {
    const fetch = world();
    const servicesOf = async (tenant: string) =>
      ((await get(fetch, `/tenants/${tenant}/usage`)).body.byService as { service: string }[]).map(
        (s) => s.service,
      );
    expect(await servicesOf('999777666')).toEqual(['byggesak-veileder', 'saksframlegg-kort']);
    expect(await servicesOf('999666555')).toEqual(['arsrapport-analyse', 'regelverkshjelpen']);
    expect(await servicesOf('999888777')).toContain('rapportassistenten');
  });

  it('ends usage on the day it is built, with the hearing batch running that day', () => {
    const report = buildExampleUsage('2026-12-01T10:00:00.000Z');
    const today = report.daily.at(-1);
    expect(today?.date).toBe('2026-12-01');
    expect(today?.byService?.horingsoppsummering?.inputTokens).toBeGreaterThan(0);
  });

  it('spreads a month of runs over every status, with a reason on each failure', () => {
    const now = new Date('2026-12-01T15:00:00Z');
    const { rows } = exampleRuns(now);
    const days = new Set(rows.map((r) => r.createdAt.slice(0, 10)));
    expect(days.size).toBeGreaterThanOrEqual(28);
    expect(new Set(rows.map((r) => r.status))).toEqual(
      new Set(['completed', 'failed', 'cancelled', 'interrupted', 'running']),
    );
    expect(new Set(rows.flatMap((r) => (r.failure ? [r.failure.code] : [])))).toEqual(
      new Set(['budget_exceeded', 'deadline_exceeded', 'guardrail']),
    );
    expect(exampleRuns(now).rows).toEqual(rows);
  });

  it('shows a hosted address in every state the address screen knows', async () => {
    const fetch = world();
    const { body } = await get(fetch, '/tenants/999888777/services/horingsoppsummering/hostnames');
    const states = (body.hostnames as { state: string; failure: string | null }[]).map(
      (h) => h.state,
    );
    expect(new Set(states)).toEqual(new Set(['active', 'pending-dns', 'binding', 'failed']));
  });

  it('keeps a paused, an archived and a draft-only service apart', async () => {
    const fetch = world();
    const listed = (await get(fetch, '/tenants/999888777/services')).body.data as {
      id: string;
      lifecycle: string;
    }[];
    expect(listed).toContainEqual(
      expect.objectContaining({ id: 'nettsider-nynorsk', lifecycle: 'paused' }),
    );
    expect(listed).toContainEqual(
      expect.objectContaining({ id: 'klagesvar', lifecycle: 'archived' }),
    );
    const drafts = (await get(fetch, '/tenants/999888777/service-drafts')).body.data as {
      id: string;
      latestVersion: number | null;
    }[];
    expect(drafts).toContainEqual(
      expect.objectContaining({ id: 'innbyggerveileder', latestVersion: null }),
    );
    expect((await get(fetch, '/tenants/999777666/service-drafts')).body.data).toEqual([]);
  });
});

describe('the mock agrees with the platform it stands in for', () => {
  const schemas = (
    served as { schemas: Record<string, UiSchema & { additionalProperties?: unknown }> }
  ).schemas;

  it('configures every service strategy with only what its schema allows', () => {
    for (const service of [...exampleServices, ...exampleExtraServices()]) {
      const strategy = (service.latest.definition.spec as { strategy?: Record<string, unknown> })
        .strategy as { id: string; version: number; config: Record<string, unknown> } | undefined;
      if (!strategy) continue;
      const schema = schemas[`/schemas/Strategy.${strategy.id}%40${strategy.version}`];
      expect(schema, `${service.id} uses ${strategy.id}`).toBeDefined();
      if (!schema) continue;
      expect(Object.keys(strategy.config).filter((k) => !(k in (schema.properties ?? {})))).toEqual(
        [],
      );
      expect(validate(schema, strategy.config)).toEqual({});
    }
  });

  it('gives every step in the sample flow the settings its block requires', () => {
    type Step = { block?: string; params?: unknown; cases?: { steps: Step[] }[]; else?: Step[] };
    const steps = (exampleStepFlow.latest.definition.spec as { steps: Step[] }).steps;
    const all = (list: Step[]): Step[] =>
      list.flatMap((s) => [
        s,
        ...all((s.cases ?? []).flatMap((c) => c.steps)),
        ...all(s.else ?? []),
      ]);
    for (const step of all(steps).filter((s) => s.block)) {
      const block = platformStepBlocks.find((b) => b.ref === step.block);
      expect(block, step.block).toBeDefined();
      expect(validate(block?.params as UiSchema, step.params ?? {})).toEqual({});
    }
  });

  it('builds the built-in design elements from the seed files', async () => {
    const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
      readdirSync: (path: URL) => string[];
      readFileSync: (path: URL, encoding: 'utf8') => string;
    };
    const dir = new URL('../../../api/config/local/blocks/', import.meta.url);
    const seeds = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.yaml'))
      .sort()
      .map((f) => {
        const seed = parse(fs.readFileSync(new URL(f, dir), 'utf8')) as {
          metadata: { id: string; name: string };
          spec: unknown;
        };
        return { id: seed.metadata.id, name: seed.metadata.name, spec: seed.spec };
      });
    expect(builtInBlocks).toEqual(seeds);
  });

  it('publishes a service that was never published without asking for quality gates', async () => {
    const fetch = mockFetch(undefined, undefined, undefined, undefined, { example: true });
    const checks = async (service: string) =>
      (await (await fetch(`/api/tenants/999888777/services/${service}/draft/checks`)).json()) as {
        ready: boolean;
      };
    expect(await checks('innbyggerveileder')).toMatchObject({ ready: true });
    expect(await checks('rapportassistenten')).toMatchObject({ ready: false });
  });
});
