// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import type { ServiceSpec } from '../../data/service-definition';
import { mockFetch } from '../../mock';
import { kari } from '../../test-utils';
import { resetTechniques } from '../techniques/store';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';
import { runModelsOf, type BoundTechnique } from './setup-run-models';

const v3On = { features: { flags: { tenant: { serviceV3: true as const } } } };

const sparring: BoundTechnique = {
  id: 'sparring',
  name: 'Sparring',
  presets: [
    { id: 'grundig', models: { planner: 'foundry-openai/gpt-5.4-mini' } },
    {
      id: 'standard',
      default: true,
      models: { planner: 'foundry-openai/gpt-5.4-mini', primary: 'anthropic/claude-opus-5.5' },
    },
  ],
};

const spec = (extra: Partial<ServiceSpec> = {}) =>
  ({
    purpose: '',
    model: { primary: 'ai-gateway/borealis-27b' },
    strategy: { id: 'step-flow', version: 1, config: { flow: 'sparring@2' } },
    ...extra,
  }) as unknown as ServiceSpec;

const techniqueOf = (id: string) => (id === 'sparring' ? sparring : undefined);

describe('the models a service really runs with', () => {
  it('takes each role from the bound technique preset, and its primary over the service model', () => {
    const [run] = runModelsOf(spec(), techniqueOf);
    expect(run?.technique?.preset.id).toBe('standard');
    expect(run?.primaryFromTechnique).toBe(true);
    expect(run?.roles).toEqual([
      { role: 'planner', model: 'foundry-openai/gpt-5.4-mini' },
      { role: 'primary', model: 'anthropic/claude-opus-5.5' },
    ]);
  });

  it('keeps the service model as primary when the preset names none', () => {
    const [run] = runModelsOf(
      spec({
        strategy: {
          id: 'step-flow',
          version: 1,
          config: { flow: 'sparring@2', preset: 'grundig' },
        },
      }),
      techniqueOf,
    );
    expect(run?.primaryFromTechnique).toBe(false);
    expect(run?.roles.find((r) => r.role === 'primary')?.model).toBe('ai-gateway/borealis-27b');
  });

  it('reads the preset of the technique version the service pins, not the latest', () => {
    const latest: BoundTechnique = {
      ...sparring,
      presets: [{ id: 'standard', default: true, models: { primary: 'openai/gpt-5.4' } }],
    };
    const asked: (number | undefined)[] = [];
    const [run] = runModelsOf(spec(), (id, version) => {
      asked.push(version);
      return id === 'sparring' && version === 2 ? sparring : latest;
    });
    expect(asked).toEqual([2]);
    expect(run?.roles.find((r) => r.role === 'primary')?.model).toBe('anthropic/claude-opus-5.5');
  });

  it('groups variants that run the same models and splits one that runs others', () => {
    const groups = runModelsOf(
      spec({
        variants: [
          { id: 'default' },
          { id: 'kort' },
          { id: 'rask', strategy: { id: 'agent-loop', version: 1, config: {} } },
        ],
      }),
      techniqueOf,
    );
    expect(groups.map((g) => g.variants.map((v) => v.id))).toEqual([['default', 'kort'], ['rask']]);
    expect(groups[1]?.technique).toBeUndefined();
  });
});

const detail = {
  id: 'sparring',
  owner: '999888777',
  publisher: 'own',
  name: 'Sparring',
  description: 'Sparrer med deg',
  purpose: 'answer',
  version: 2,
  latestVersion: 2,
  updatedAt: '2026-12-01T10:00:00Z',
  reason: 'Ny',
  slots: [],
  presets: [{ id: 'standard', default: true }],
  testSets: [],
  usedBy: [],
  slotDetails: [],
  guarantees: [],
  definition: {
    metadata: { id: 'sparring', name: 'Sparring' },
    spec: {
      steps: [],
      technique: {
        purpose: 'answer',
        presets: [
          {
            id: 'standard',
            title: { nb: 'Standard', en: 'Standard' },
            default: true,
            models: {
              planner: 'foundry-openai/gpt-5.4-mini',
              primary: 'anthropic/claude-opus-5.5',
            },
          },
        ],
      },
    },
  },
};

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
  resetTechniques();
});
afterEach(() => {
  cleanup();
  forgetChosenEditions();
  forgetSetupNotices();
});

describe('the Modell card for a technique-bound service', { timeout: 30_000 }, () => {
  it('shows the preset’s models per role and sends model changes to the technique', async () => {
    const id = 'sparring-tjeneste';
    const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = url.split('?')[0] ?? '';
      if ((init?.method ?? 'GET') === 'GET') {
        if (/\/tenants\/[^/]+\/techniques$/.test(path)) return Response.json({ data: [detail] });
        if (path.endsWith('/techniques/slots')) return Response.json({ data: [], guarantees: [] });
        if (path.endsWith('/techniques/sparring')) return Response.json(detail);
      }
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
          metadata: { tenant: '999888777', id, name: 'Sparring' },
          spec: {
            ...template.spec,
            strategy: { id: 'step-flow', version: 1, config: { flow: 'sparring@2' } },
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
    const heading = await screen.findByRole(
      'heading',
      { level: 2, name: 'Modell' },
      { timeout: 15_000 },
    );
    const section = heading.closest('section') as HTMLElement;
    expect(await within(section).findByText('Planlegger')).toBeTruthy();
    expect(within(section).getByText('Skriver svaret')).toBeTruthy();
    expect(within(section).getByText('Fra teknikken Sparring, utgave Standard')).toBeTruthy();
    expect(within(section).queryByRole('button', { name: 'Bytt modell' })).toBeNull();
    expect(
      within(section).getByRole('link', { name: 'Endre i teknikken' }).getAttribute('href'),
    ).toBe(`#/building-blocks/technique/sparring?service=${id}`);
  });
});

describe('the Modell card reads the pinned technique version', { timeout: 30_000 }, () => {
  it('shows the roles of the version the service pins when the technique has a later one', async () => {
    const id = 'sparring-festet';
    const later = {
      ...detail,
      version: 3,
      latestVersion: 3,
      definition: {
        ...detail.definition,
        spec: {
          steps: [],
          technique: {
            purpose: 'answer',
            presets: [{ id: 'standard', default: true, models: { primary: 'openai/gpt-5.4' } }],
          },
        },
      },
    };
    const asked: string[] = [];
    const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const [path = '', query = ''] = url.split('?');
      if ((init?.method ?? 'GET') === 'GET') {
        if (/\/tenants\/[^/]+\/techniques$/.test(path)) return Response.json({ data: [later] });
        if (path.endsWith('/techniques/slots')) return Response.json({ data: [], guarantees: [] });
        if (path.endsWith('/techniques/sparring')) {
          asked.push(query);
          return Response.json(new URLSearchParams(query).get('version') === '2' ? detail : later);
        }
      }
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
          metadata: { tenant: '999888777', id, name: 'Sparring' },
          spec: {
            ...template.spec,
            strategy: { id: 'step-flow', version: 1, config: { flow: 'sparring@2' } },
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
    const heading = await screen.findByRole(
      'heading',
      { level: 2, name: 'Modell' },
      { timeout: 15_000 },
    );
    const section = heading.closest('section') as HTMLElement;
    expect(await within(section).findByText('Planlegger')).toBeTruthy();
    expect(asked.some((q) => new URLSearchParams(q).get('version') === '2')).toBe(true);
  });
});
