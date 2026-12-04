// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { mockAnsattporten } from '../auth';
import { mockFetch } from '../mock';
import type { Organisation, UsageReport } from '../types';

document.getAnimations ??= () => [];
beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

const useOnly: Organisation[] = [
  { orgNumber: '999888777', name: 'Testetaten', actions: ['use-services', 'view-usage'] },
];
const userOnly: Organisation[] = [
  { orgNumber: '999888777', name: 'Testetaten', actions: ['use-services'] },
];
const manager: Organisation[] = [
  {
    orgNumber: '999888777',
    name: 'Testetaten',
    actions: ['use-services', 'manage-services', 'view-usage'],
  },
];

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const renderAs = async (
  path: string,
  organisations: Organisation[],
  base: typeof fetch = mockFetch(undefined, undefined, undefined, undefined, {
    features: { quality: {} },
  }),
) => {
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    calls.push(`${init?.method ?? 'GET'} ${urlOf(input)}`);
    return base(input, init);
  };
  const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations });
  await auth.login();
  window.location.hash = path;
  render(<App auth={auth} fetch={fetch} live />);
  return calls;
};

const reason = 'Du trenger rettigheten «Administrere tjenester».';

const expectLockedWithReason = (button: HTMLElement) => {
  expect(button.getAttribute('aria-disabled')).toBe('true');
  const hint = document.getElementById(button.getAttribute('aria-describedby') ?? '');
  expect(hint?.textContent).toMatch(/Administrere tjenester/);
  expect(button.parentElement?.contains(hint)).toBe(true);
};

describe('buttons the person has no right for', () => {
  it('the empty Statistikk names the right instead of offering a service to someone without it', async () => {
    const empty: UsageReport = {
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-06T10:00:00.000Z',
      priced: true,
      totals: { inputTokens: 0, outputTokens: 0, requests: 0, costMicroNok: 0 },
      daily: [],
      byService: [],
      byModel: [],
    };
    await renderAs(
      '#/statistics',
      useOnly,
      mockFetch(undefined, undefined, undefined, undefined, { usage: empty }),
    );

    expect(await screen.findByText(reason)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Lag en tjeneste' })).toBeNull();
  });

  it('API key buttons are disabled with the missing right next to them', async () => {
    const calls = await renderAs('#/integrations?tab=keys', useOnly);
    const create = await screen.findByRole('button', { name: 'Ny API-nøkkel' });
    expectLockedWithReason(create);
    fireEvent.click(create);
    expect(screen.queryByRole('heading', { name: 'Ny API-nøkkel' })).toBeNull();
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
  });

  it('a service page names the missing right instead of reading the service without manage-services', async () => {
    for (const path of [
      '#/services/rapportassistenten/setup',
      '#/services/rapportassistenten/quality?view=testsets',
      '#/services/rapportassistenten/log/changes',
    ]) {
      const calls = await renderAs(path, useOnly);
      expect(await screen.findByText(reason)).toBeTruthy();
      expect(screen.queryByRole('heading', { level: 2, name: 'Grunnleggende' })).toBeNull();
      expect(calls.filter((c) => /\/definitions\/services\/|\/draft(\?|$)/.test(c))).toEqual([]);
      cleanup();
    }
  });

  it('opening a new service without manage-services explains it up front and saves no draft', async () => {
    const calls = await renderAs('#/services/new', useOnly);
    expect(await screen.findByRole('heading', { name: 'Du kan ikke lage tjenester' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lag med KI|Start/ })).toBeNull();
    expect(window.location.hash).toBe('#/services/new');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
  });

  it('calls certain to be refused are not fired on load for people without the right', async () => {
    const calls = await renderAs('#/overview', useOnly);
    await screen.findByRole('heading', { name: 'Siste endringer' });
    expect(await screen.findByText(reason)).toBeTruthy();
    cleanup();
    calls.push(...(await renderAs('#/integrations?tab=systems', useOnly)));
    await screen.findByRole('region', { name: 'Koblinger' });
    cleanup();
    calls.push(...(await renderAs('#/developer/settings', useOnly)));
    await screen.findAllByText(reason);
    expect(calls.filter((c) => /\/(audit|maskinporten-clients|export)(\?|$)/.test(c))).toEqual([]);
  });
});

describe('cost estimate before a paid test set run', () => {
  it('Kjør testsettet asks for confirmation with an estimate before starting a run', async () => {
    const usage: UsageReport = {
      from: '',
      to: '',
      priced: true,
      totals: { inputTokens: 0, outputTokens: 0, requests: 4, runs: 4, costMicroNok: 2_000_000 },
      daily: [],
      byService: [
        {
          service: 'rapportassistenten',
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            requests: 4,
            runs: 4,
            costMicroNok: 2_000_000,
          },
        },
      ],
      byModel: [],
    };
    const base = mockFetch(undefined, undefined, undefined, undefined, {
      features: { quality: {} },
    });
    const calls = await renderAs(
      '#/services/rapportassistenten/quality?view=testsets',
      manager,
      async (input, init) =>
        urlOf(input).split('?')[0]?.endsWith('/usage')
          ? new Response(JSON.stringify(usage), {
              headers: { 'content-type': 'application/json' },
            })
          : base(input, init),
    );
    await screen.findByText('Hvor mange tilsyn hadde vi i 2025?');
    fireEvent.click(screen.getByRole('button', { name: 'Kjør testsettet' }));

    const confirm = (await screen.findByRole('heading', { name: /^Kjøre testsettet med \d+/ }))
      .parentElement as HTMLElement;
    expect(await within(confirm).findByText(/^Anslått kostnad: omtrent/)).toBeTruthy();
    expect(within(confirm).getByText(/snittet per kjøring av tjenesten de siste 30 dagene/));
    expect(calls.some((c) => c.startsWith('POST') && c.includes('/eval-runs'))).toBe(false);

    fireEvent.click(within(confirm).getByRole('button', { name: 'Start kjøringen' }));
    await screen.findByRole('region', { name: 'Kjøringer av testsettet' });
    expect(calls.some((c) => c.startsWith('POST') && c.includes('/eval-runs'))).toBe(true);
  });
});

describe('Prøv on the v3 service page', () => {
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  });

  it('offers «Nytt» to save a testspørsmål to someone with manage-services', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    await renderAs(
      '#/services/rapportassistenten/setup',
      manager,
      mockFetch(undefined, undefined, undefined, undefined, {
        features: { quality: {}, flags: { tenant: { serviceV3: true } } },
      }),
    );
    const rail = await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    await within(rail).findByText('Mine testspørsmål');
    expect(within(rail).getByRole('button', { name: 'Nytt' })).toBeTruthy();
  });
});

describe('rights in live mode', () => {
  const fromApi =
    (org: string, rights: string[]): typeof fetch =>
    (input, init) =>
      (urlOf(input).split('?')[0] ?? '').endsWith(`/tenants/${org}/me`)
        ? Promise.resolve(Response.json({ rights }))
        : mockFetch()(input, init);

  it('uses the rights the API reports when the login lists the organisation without actions', async () => {
    await renderAs(
      '#/integrations?tab=keys',
      [{ orgNumber: '312521172', name: 'FALSK IDIOTSIKKER ELEFANT' }],
      fromApi('312521172', ['use-services', 'manage-services', 'view-usage']),
    );
    const create = await screen.findByRole('button', { name: 'Ny API-nøkkel' });
    await expect.poll(() => create.getAttribute('aria-disabled')).not.toBe('true');
  });

  it('the API answer wins over the actions in the login', async () => {
    await renderAs('#/integrations?tab=keys', manager, fromApi('999888777', ['use-services']));
    const create = await screen.findByRole('button', { name: 'Ny API-nøkkel' });
    await expect.poll(() => create.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('runs waiting for approval in «Trenger deg nå»', () => {
  const asksFor = (calls: string[]) =>
    calls.filter((c) => c.startsWith('GET') && c.includes('status=interrupted'));

  it("asks only for my own waiting runs when I cannot answer anyone else's", async () => {
    const calls = await renderAs('#/overview', useOnly);
    await waitFor(() => expect(asksFor(calls)).toHaveLength(1));
    expect(asksFor(calls)[0]).toContain('actor=me');
  });

  it('asks for every waiting run when I may answer them all', async () => {
    const calls = await renderAs('#/overview', manager);
    await waitFor(() => expect(asksFor(calls)).toHaveLength(1));
    expect(asksFor(calls)[0]).not.toContain('actor=');
  });
});

describe('the run log for someone who may only use services', () => {
  const runLists = (calls: string[]) =>
    calls.filter((c) => c.startsWith('GET') && /\/tasks(\?|$)/.test(c));

  it('the log asks only for my own runs and offers no «Bare mine» filter', async () => {
    const calls = await renderAs('#/log/runs', userOnly);
    await waitFor(() => expect(runLists(calls).length).toBeGreaterThan(0));
    expect(runLists(calls).filter((c) => !c.includes('actor=me'))).toEqual([]);
    expect(screen.queryByRole('checkbox', { name: 'Bare mine' })).toBeNull();
  });

  it('the log offers «Bare mine» and asks for every run to someone who views usage', async () => {
    const calls = await renderAs('#/log/runs', useOnly);
    await waitFor(() => expect(runLists(calls).length).toBeGreaterThan(0));
    expect(runLists(calls).some((c) => !c.includes('actor='))).toBe(true);
    expect(await screen.findByRole('checkbox', { name: 'Bare mine' })).toBeTruthy();
  });

  it('the overview asks for no failed runs of others', async () => {
    const calls = await renderAs('#/overview', userOnly);
    await screen.findByRole('heading', { name: 'Siste endringer' });
    expect(runLists(calls).filter((c) => !c.includes('actor=me'))).toEqual([]);
  });
});

describe("a dataset's contents for someone who may only use services", () => {
  it('the Innhold tab names the missing right and reads no documents', async () => {
    const calls = await renderAs(
      `#/datasets/${encodeURIComponent('999888777/nettsider')}`,
      userOnly,
    );
    await screen.findByRole('heading', { level: 1, name: 'Nettsidene til Testetaten' });
    expect(
      await screen.findByText('Du trenger rettigheten «Administrere dokumentsamlinger».'),
    ).toBeTruthy();
    expect(calls.filter((c) => /\/(documents|uploads)(\/|\?|$)/.test(c))).toEqual([]);
  });

  it('the Innhold tab reads the documents for someone who manages services', async () => {
    const calls = await renderAs(
      `#/datasets/${encodeURIComponent('999888777/nettsider')}`,
      manager,
    );
    await screen.findByRole('heading', { level: 1, name: 'Nettsidene til Testetaten' });
    await waitFor(() => expect(calls.some((c) => c.includes('/documents'))).toBe(true));
  });
});
