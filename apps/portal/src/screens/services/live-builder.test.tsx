// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { logTimelines } from '../../data/log';
import { exampleDatasets, exampleOrganisations, exampleServices, mockFetch } from '../../mock';
import type { ModelOption } from '../../types';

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
  { id: 'foundry-openai/gpt-4.1-mini', residency: 'global', capabilities: ['stream'] },
  {
    id: 'foundry-openai/gpt-4.1',
    residency: 'eu',
    capabilities: ['stream'],
    price: { inputPerThousand: 0.02, outputPerThousand: 0.08 },
  },
];

interface Call {
  url: string;
  method: string;
  body: unknown;
}

describe('the live builder', () => {
  const addFromElsewhere = async () => {
    const calls: Call[] = [];
    const base = mockFetch(exampleServices, logTimelines, liveModels, exampleDatasets);
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      calls.push({ url, method: init?.method ?? 'GET', body });
      return base(input, init);
    };
    const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
    await auth.login();
    window.location.hash = `#/services/rapportassistenten/setup/sources?addDataset=${encodeURIComponent('999888777/veiledere')}`;
    render(<App auth={auth} fetch={fetch} live />);

    await waitFor(
      () =>
        expect(
          calls
            .filter((c) => c.method === 'PUT' && /\/rapportassistenten\/draft$/.test(c.url))
            .at(-1)?.body,
        ).toMatchObject({
          definition: {
            spec: {
              knowledge: {
                datasets: [{ dataset: 'digdir/kudos' }, { dataset: '999888777/veiledere' }],
              },
            },
          },
        }),
      { timeout: 3000 },
    );
    expect(window.location.hash).toBe('#/services/rapportassistenten/setup/sources');
  };

  it('adds the document collection a person chose elsewhere to the draft once, and drops it from the address', async () => {
    await addFromElsewhere();
  });

  it('adds the same collection again on a later visit after it left the draft', async () => {
    await addFromElsewhere();
    cleanup();
    await addFromElsewhere();
  });
});

describe('a new service saved as a draft on the server', () => {
  const draftPath = /\/services\/(utkast-[0-9a-f]{8})\/draft$/;
  const draftWrites = (calls: Call[], method: string) =>
    calls.filter((c) => c.method === method && draftPath.test(c.url));

  const quiet = (
    refuse?: (method: string, url: string) => Response | undefined,
    drafts: Record<string, { definition: Record<string, unknown> }> = {},
  ) => {
    const calls: Call[] = [];
    const base = mockFetch(exampleServices, logTimelines, liveModels, exampleDatasets, {
      features: {
        quality: { drafts },
        assistant: {
          reply: () => ({
            turnId: 'trn_quiet',
            status: 'completed',
            message: 'Jeg venter på mer fra deg.',
            proposals: [],
            usage: { tokens: 10, budgetLeftToday: 1000, dailyBudget: 1000 },
          }),
        },
      },
    });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
      calls.push({ url, method, body });
      return refuse?.(method, url) ?? base(input, init);
    };
    return { calls, fetch };
  };

  it('saves no draft in the organisation the person switches to while a new service is being saved', async () => {
    const { calls, fetch: base } = quiet();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'PUT' && url.includes('/tenants/999888777/') && draftPath.test(url)) {
        calls.push({ url, method: 'PUT', body: undefined });
        return new Promise<Response>(() => undefined);
      }
      return base(input, init);
    };
    const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
    await auth.login();
    window.location.hash = '#/services/new';
    render(<App auth={auth} fetch={fetch} live />);
    await waitFor(() => expect(draftWrites(calls, 'PUT')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Brukermeny for Ingrid Berg, Testetaten' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Prøvekommunen/ }));
    await waitFor(() => expect(window.location.hash).toBe('#/overview?org=999777666'));
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(draftWrites(calls, 'PUT').filter((c) => c.url.includes('/tenants/999777666/'))).toEqual(
      [],
    );
  });

  it('saves the new service in the organisation the address names when the address changes it', async () => {
    const { calls, fetch: base } = quiet();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'PUT' && url.includes('/tenants/999888777/') && draftPath.test(url)) {
        calls.push({ url, method: 'PUT', body: undefined });
        return new Promise<Response>(() => undefined);
      }
      return base(input, init);
    };
    const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations: exampleOrganisations });
    await auth.login();
    window.location.hash = '#/services/new';
    render(<App auth={auth} fetch={fetch} live />);
    await waitFor(() => expect(draftWrites(calls, 'PUT')).toHaveLength(1));

    window.location.hash = '#/services/new?org=999777666';

    await waitFor(() =>
      expect(
        draftWrites(calls, 'PUT').filter((c) => c.url.includes('/tenants/999777666/')),
      ).toHaveLength(1),
    );
  });
});
