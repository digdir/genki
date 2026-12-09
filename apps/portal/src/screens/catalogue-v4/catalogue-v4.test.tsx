// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '../../mock';
import { renderAt } from '../../test-utils';
import type { Recipe } from '../../api/recipes';
import { firstReadyRecipe } from '../service-v3/recommended';
import { recommendedDraft } from '../service-v3/recommended-draft';
import { catalogueHomeOf } from './redirects';

type Call = { url: string; method: string; body: unknown; reason: string | undefined };

const recording = (flags: Record<string, boolean>) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { person: flags } },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      reason: headers.get('change-reason') ?? undefined,
    });
    return inner(input, init);
  };
  return { calls, fetch };
};

const open = async (path: string, flags: Record<string, boolean>) => {
  const recorded = recording(flags);
  await renderAt(path, recorded.fetch);
  return recorded;
};

const modelPath = `#/building-blocks/model/${encodeURIComponent('aivar/borealis-27b')}`;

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
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('old Katalog links', () => {
  const home = (path: string) => catalogueHomeOf({ segments: path.split('/').filter(Boolean) });

  it('sends an old kind list to the new Katalog filtered on its type', () => {
    expect(home('/building-blocks/models')).toBe('#/building-blocks?view=all&type=model');
    expect(home('/building-blocks/models/in-use')).toBe(
      '#/building-blocks?view=all&type=model&inuse=1',
    );
    expect(home('/building-blocks/tool')).toBe('#/building-blocks?view=all&type=tool');
    expect(home('/building-blocks/guardrail')).toBe('#/building-blocks?view=all&type=rule');
    expect(home('/building-blocks/judge')).toBe('#/building-blocks?view=all&type=rule');
  });

  it("sends an old detail's versions and used-by tabs to the item's Katalog page", () => {
    expect(home('/building-blocks/model/m1/versions')).toBe('#/building-blocks/model/m1');
    expect(home('/building-blocks/tool/t1/used-by')).toBe('#/building-blocks/tool/t1');
    expect(home('/building-blocks/guardrail/g1')).toBe('#/building-blocks/rule/g1');
    expect(home('/building-blocks/judge/j1/versions')).toBe('#/building-blocks/rule/j1');
  });

  it('leaves the old pages the new Katalog has no page for', () => {
    expect(home('/building-blocks/model/m1')).toBeUndefined();
    expect(home('/building-blocks/skill/s1/versions')).toBeUndefined();
    expect(home('/building-blocks/skill')).toBeUndefined();
    expect(home('/building-blocks/search_engine')).toBeUndefined();
    expect(home('/building-blocks/new')).toBeUndefined();
    expect(home('/building-blocks/connectors')).toBeUndefined();
  });
});

describe('the portal against a real API', () => {
  it('sends the old knowledge and shared service pages to Katalog', async () => {
    await open('#/datasets', {});
    await waitFor(() => expect(window.location.hash).toBe('#/building-blocks?goal=knowledge'));
  });

  it('leaves shared services on their own page until Katalog reads them from the API', async () => {
    await open('#/shared-services', {});
    await screen.findAllByRole('heading', { level: 1 });
    expect(window.location.hash).toBe('#/shared-services');
  });

  it('keeps Delte tjenester in the menu while Katalog does not read them', async () => {
    await open('#/building-blocks', { techniques: true });
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    const menu = screen.getByRole('navigation', { name: 'Hovedmeny' });
    expect(within(menu).getByRole('link', { name: 'Delte tjenester' })).toBeTruthy();
    expect(within(menu).queryByRole('link', { name: 'Dokumentsamlinger' })).toBeNull();
  });

  it('offers no copy on the cards and no «Ny» for kinds without a create API', async () => {
    await open('#/building-blocks?view=all', {});
    await screen.findByRole('heading', { level: 2, name: 'Modeller' });
    expect(screen.queryByRole('button', { name: 'Ny i Modeller' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ny i Regler' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Ny i Kunnskap' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lag kopi', hidden: true })).toBeNull();
  });

  it('keeps the pages Katalog cannot replace yet', async () => {
    await open('#/developer/triggers', {});
    await screen.findAllByRole('heading', { level: 1 });
    expect(window.location.hash).toBe('#/developer/triggers');
  });

  it('shows no techniques while the techniques flag is off', async () => {
    await open('#/building-blocks', {});
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    expect(screen.queryByRole('link', { name: /Endre hvordan den jobber/ })).toBeNull();
  });

  it('lists the techniques from the API when the techniques flag is on', async () => {
    const { calls } = await open('#/building-blocks', { techniques: true });
    await screen.findByRole('link', { name: /Endre hvordan den jobber/ });
    expect(calls.some((c) => /\/techniques$/.test(c.url) && c.method === 'GET')).toBe(true);
  });

  it('saves a changed setting as a new version with the reason given', async () => {
    const { calls } = await open(modelPath, {});
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const card = screen
      .getByRole('button', { name: 'Lagre som ny versjon' })
      .closest('section') as HTMLElement;
    fireEvent.change(within(card).getByRole('textbox', { name: 'Temperatur' }), {
      target: { value: '0.5' },
    });
    fireEvent.change(within(card).getByRole('textbox', { name: 'Hva endret du?' }), {
      target: { value: 'Mer variasjon' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Lagre som ny versjon' }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/settings'));
      expect(decodeURIComponent(put?.reason ?? '')).toBe('Mer variasjon');
      expect(put?.body).toMatchObject({ settings: { temperature: 0.5 } });
    });
  });

  it('hides the actions the API does not have', async () => {
    await open(modelPath, {});
    await screen.findByRole('button', { name: 'Endre Innstillinger' });
    expect(screen.queryByRole('button', { name: /Flere valg for/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lag kopi' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Endre Tilgang' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gå tilbake hit' })).toBeNull();
  });
});

describe('techniques in Katalog', () => {
  const flags = { techniques: true };
  const draftPut = (calls: Call[], service: RegExp) =>
    calls.find((c) => c.method === 'PUT' && service.test(c.url) && /draft/.test(c.url));
  const flowOf = (call: Call | undefined) =>
    (call?.body as { definition?: { spec?: { strategy?: { config?: { flow?: string } } } } })
      ?.definition?.spec?.strategy?.config?.flow;

  it('turns the old switch link for a service into a technique choice that returns to the service', async () => {
    const { calls } = await open('#/building-blocks?type=recipe&service=rapportassistenten', flags);
    await screen.findByText(/Du velger teknikk for/);
    const agent = (await screen.findByRole('link', { name: 'Agent' })).closest('li') as HTMLElement;
    fireEvent.click(within(agent).getByRole('button', { name: 'Velg' }));
    const panel = await screen.findByRole('complementary', { name: 'Bruk Agent' });
    expect(within(panel).queryByRole('combobox')).toBeNull();
    fireEvent.click(await within(panel).findByRole('button', { name: 'Legg inn i testutgaven' }));
    await waitFor(
      () => {
        expect(flowOf(draftPut(calls, /rapportassistenten/))).toMatch(/^agent-for-.*@1$/);
        expect(window.location.hash).toBe('#/services/rapportassistenten/setup');
      },
      { timeout: 5_000 },
    );
  });

  it('starts a new service from Katalog with the recommended setup and the recommended technique bound', async () => {
    const { calls, fetch } = await open('#/building-blocks', flags);
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    fireEvent.click(screen.getByRole('button', { name: 'Ny' }));
    const pick = await screen.findByRole('dialog', { name: 'Hva vil du lage?' });
    expect(within(pick).getByRole('radio', { name: /^Tjeneste/ })).toHaveProperty('checked', true);
    fireEvent.click(within(pick).getByRole('button', { name: 'Neste' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ny tjeneste' });
    const recommended = await within(dialog).findByRole('radio', { name: /\(anbefalt\)/ });
    expect(recommended).toHaveProperty('checked', true);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Navn på tjenesten' }), {
      target: { value: 'Postmottak' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lag tjenesten' }));
    await waitFor(
      () => {
        expect(flowOf(draftPut(calls, /utkast-/))).toMatch(/@\d+$/);
        expect(window.location.hash).toMatch(/^#\/services\/utkast-[^/]+\/setup$/);
      },
      { timeout: 5_000 },
    );
    const saved = (draftPut(calls, /utkast-/)?.body as { definition: Record<string, unknown> })
      .definition as { metadata: { tenant: string }; spec: Record<string, unknown> };
    const read = async (pattern: RegExp) =>
      (await fetch(calls.find((c) => c.method === 'GET' && pattern.test(c.url))?.url ?? '')).json();
    const { definition: template } = (await read(/definitions\/template/)) as {
      definition: Record<string, unknown>;
    };
    const { recipes } = (await read(/step-flows\/techniques$/)) as { recipes: Recipe[] };
    const expected = recommendedDraft({
      tenant: saved.metadata.tenant,
      template,
      recipe: firstReadyRecipe(recipes),
      name: 'Postmottak',
    });
    const { strategy, ...rest } = saved.spec;
    const { strategy: recommendedStrategy, ...recommendedRest } = expected.spec;
    expect(rest).toEqual(recommendedRest);
    expect(strategy).not.toEqual(recommendedStrategy);
  });
});

describe('Katalog prototype in mock mode', () => {
  it('folds Delte tjenester into Katalog in the menu', async () => {
    vi.stubEnv('VITE_API', 'mock');
    await open('#/building-blocks', { techniques: true });
    await screen.findByRole('heading', { name: 'Hva vil du gjøre?' });
    const menu = screen.getByRole('navigation', { name: 'Hovedmeny' });
    expect(within(menu).queryByRole('link', { name: 'Delte tjenester' })).toBeNull();
  });

  it('shows Digdir items read-only and offers a copy', async () => {
    vi.stubEnv('VITE_API', 'mock');
    await open(modelPath, { techniques: true });
    await screen.findByRole('heading', { level: 1, name: /Borealis/ });
    expect(screen.queryByRole('button', { name: /^Endre / })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Flere valg for/ }));
    expect(await screen.findByRole('button', { name: 'Lag kopi', hidden: true })).toBeTruthy();
  });
});
