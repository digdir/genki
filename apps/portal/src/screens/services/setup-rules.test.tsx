// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { logTimelines } from '../../data/log';
import { exampleDatasets, exampleOrganisations, exampleServices, mockFetch } from '../../mock';
import type { ModelOption } from '../../types';

vi.mock('../service/sections', async (original) => {
  const real = await original<typeof import('../service/sections')>();
  return {
    ...real,
    locate: (...args: Parameters<typeof real.locate>) =>
      args[1][2] === 'settings'
        ? {
            section: 'setup' as const,
            detail: 'limits',
            redirect: real.servicePath(args[0], 'setup', '/limits'),
          }
        : real.locate(...args),
  };
});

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
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const liveModels: ModelOption[] = [
  {
    id: 'foundry-openai/gpt-4.1',
    residency: 'eu',
    capabilities: ['stream'],
    price: { inputPerThousand: 0.02, outputPerThousand: 0.08 },
  },
];

const found = exampleServices.find((s) => s.id === 'rapportassistenten');
const published = found?.latest.definition as {
  spec: Record<string, unknown> & {
    strategy: { config: Record<string, unknown> };
    model: Record<string, unknown>;
  };
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}

type Reply = (url: string, method: string) => Response | undefined;

const openService = async (
  hash: string,
  {
    draft,
    files,
    reply,
  }: { draft?: Record<string, unknown>; files?: Record<string, string>; reply?: Reply } = {},
) => {
  const calls: Call[] = [];
  const base = mockFetch(exampleServices, logTimelines, liveModels, exampleDatasets, {
    features: {
      quality: draft
        ? { drafts: { rapportassistenten: { definition: draft, ...(files ? { files } : {}) } } }
        : {},
    },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    calls.push({ url, method, body });
    return reply?.(url, method) ?? base(input, init);
  };
  const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
  await auth.login();
  window.location.hash = hash;
  render(<App auth={auth} fetch={fetch} live />);
  await screen.findByRole('heading', { level: 1, name: 'Rapportassistenten' });
  return calls;
};

const withSpec = (spec: Record<string, unknown>) => ({
  ...published,
  spec: { ...published.spec, ...spec },
});

describe('a redirect to an area of Oppsett', () => {
  it('keeps the area in the address after the redirect', async () => {
    await openService('#/services/rapportassistenten/settings');
    await waitFor(() =>
      expect(window.location.hash).toBe('#/services/rapportassistenten/advanced/limits'),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.hash).toBe('#/services/rapportassistenten/advanced/limits');
  });
});

describe('Inndata', () => {
  it('fetches no dataset values for its fields until one of them is opened', async () => {
    const field = (id: string, facet: string) => ({
      id,
      label: id,
      kind: 'choice',
      required: false,
      optionsFrom: { dataset: 'digdir/kudos', facet },
    });
    const calls = await openService('#/services/rapportassistenten/setup/input', {
      draft: withSpec({
        riskConfirmation: { riskClass: published.spec.riskClass },
        knowledge: { datasets: [{ dataset: 'digdir/kudos' }], runtimeDocuments: false },
        input: {
          ...(published.spec.input as Record<string, unknown>),
          fields: [field('type', 'type'), field('virksomhet', 'orgs_long'), field('art', 'type')],
        },
      }),
    });
    await screen.findAllByRole('button', { name: /^Endre/ }, { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls.filter((c) => c.url.includes('/api/facets'))).toEqual([]);
  });
});
