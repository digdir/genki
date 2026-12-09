// @vitest-environment jsdom
import { slotInterfaces } from '@genai/definitions';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { slotInterfacesCopy } from '../../mock/techniques';
import { kari, renderAt } from '../../test-utils';
import { forgetChosenEditions } from '../service-v3/ServiceV3Page';
import { forgetSetupNotices } from '../service-v3/SetupV3';
import type { TechniqueDetail } from '../../api/techniques';
import { agentOutlineId, fromApi, toDefinition } from './convert';
import { resetTechniques } from './store';

type Call = { url: string; method: string; body: unknown; reason: string | undefined };

const recording = (
  flags: Record<string, boolean>,
  rewrite?: (url: string, body: unknown) => unknown,
) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { person: flags } },
  });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      reason: headers.get('change-reason') ?? undefined,
    });
    const answer = await inner(input, init);
    if (!rewrite || method !== 'GET' || !answer.ok) return answer;
    return Response.json(rewrite(url, await answer.json()), { status: answer.status });
  };
  return { calls, fetch };
};

const open = async (
  path: string,
  flags: Record<string, boolean>,
  rewrite?: (url: string, body: unknown) => unknown,
) => {
  const recorded = recording(flags, rewrite);
  await renderAt(path, recorded.fetch);
  return recorded;
};

const openLive = async (
  path: string,
  flags: Record<string, boolean>,
  rewrite?: (url: string, body: unknown) => unknown,
) => {
  const recorded = recording(flags, rewrite);
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = path;
  render(<App auth={auth} fetch={recorded.fetch} live />);
  return recorded;
};

const bindTo =
  (service: string, flow: string) =>
  (_url: string, body: unknown): unknown => {
    const walk = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(walk);
      if (!value || typeof value !== 'object') return value;
      const node = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
      const meta = node.metadata as { id?: string } | undefined;
      return node.kind === 'Service' && meta?.id === service
        ? {
            ...node,
            spec: {
              ...(node.spec as object),
              strategy: { id: 'step-flow', version: 1, config: { flow, preset: 'thorough' } },
            },
          }
        : node;
    };
    return walk(body);
  };

const techniquePath = (id: string) => `#/building-blocks/technique/${id}`;

const kaSvar = (url: string, body: unknown): unknown => {
  if (!/\/techniques\/ka-svar(\?|$)/.test(url)) return body;
  return {
    ...(body as object),
    usedBy: [],
    definition: {
      apiVersion: 'genai/v1',
      kind: 'StepFlow',
      metadata: { tenant: '310000000', id: 'ka-svar', name: 'KA-svar' },
      spec: {
        purpose: 'Søker og svarer med kontrollerte kilder',
        steps: [
          {
            id: 'research',
            name: 'Søk, les og svar',
            block: 'agent@2',
            params: { serviceSettings: true },
            fills: { verifier: 'cascade-classic@1', stopRule: 'model-answers@1' },
          },
        ],
      },
    },
  };
};

document.getAnimations ??= () => [];
beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
  window.matchMedia ??= (media: string) =>
    ({
      matches: false,
      media,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.show ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.location.hash = '';
  localStorage.clear();
  resetTechniques();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  forgetChosenEditions();
  forgetSetupNotices();
});

describe('techniques against the mock API client', { timeout: 20_000 }, () => {
  it('reads a technique through the API and copies it with a reason', async () => {
    vi.stubEnv('VITE_API', 'mock');
    const { calls } = await open(techniquePath('agent'), { serviceV4: true, techniques: true });
    await screen.findByRole('heading', { level: 1, name: 'Agent' }, { timeout: 10_000 });
    expect(calls.some((c) => /\/techniques\/agent\?owner=digdir$/.test(c.url))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Flere valg for Agent' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Lag kopi', hidden: true }));
    await waitFor(() => {
      const post = calls.find((c) => c.method === 'POST' && /\/techniques$/.test(c.url));
      expect(post?.body).toMatchObject({ from: expect.stringMatching(/^agent@\d+$/) });
      expect(decodeURIComponent(post?.reason ?? '')).toMatch(/^Kopi av Agent/);
    });
    await waitFor(() => expect(window.location.hash).toMatch(/technique\/agent-kopi/));
  });

  it('serves Sparring as a Digdir technique, with its plan and rewrite steps', async () => {
    vi.stubEnv('VITE_API', 'mock');
    const { calls } = await open(techniquePath('sparring'), { serviceV4: true, techniques: true });
    await screen.findByRole('heading', { level: 1, name: 'Sparring' }, { timeout: 10_000 });
    expect(calls.some((c) => /\/techniques\/sparring\?owner=digdir$/.test(c.url))).toBe(true);
    expect(screen.getAllByText('Vis en plan ved brede spørsmål').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Skriv om svaret uten nytt søk').length).toBeGreaterThan(0);
  });

  it('serves the slot registry the definitions package declares', () => {
    const fromDefinitions = Object.values(slotInterfaces).map((i) => ({
      id: i.id,
      title: i.title,
      options: i.options.map((o) => ({ ref: o.ref, title: o.title, honoured: o.honoured })),
    }));
    expect(slotInterfacesCopy).toEqual(fromDefinitions);
  });
});

describe('techniques against a real API', { timeout: 20_000 }, () => {
  it('actions without an endpoint are hidden against a real API', async () => {
    await open(techniquePath('ka-svar'), { serviceV4: true, techniques: true }, kaSvar);
    await screen.findByRole('heading', { level: 1, name: 'KA-svar' }, { timeout: 10_000 });
    expect(screen.queryByRole('button', { name: 'Legg til steg' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Legg til steg før/ })).toBeNull();
    expect(screen.queryByRole('switch', { name: 'Vis kjøring' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Arkiver' })).toBeTruthy();
  });

  it('effect numbers show only from eval runs', async () => {
    await open(techniquePath('ka-svar'), { serviceV4: true, techniques: true }, kaSvar);
    await screen.findByRole('heading', { level: 1, name: 'KA-svar' }, { timeout: 10_000 });
    expect(screen.queryByText(/\d+(,\d+)? kr/)).toBeNull();
    cleanup();
    resetTechniques();
    vi.stubEnv('VITE_API', 'mock');
    await open(techniquePath('ka-svar'), { serviceV4: true, techniques: true });
    await screen.findByRole('heading', { level: 1, name: 'KA-svar' }, { timeout: 10_000 });
    expect(screen.getAllByText(/\d+(,\d+)? kr/).length).toBeGreaterThan(0);
  });

  it('shows options the runtime cannot run yet as coming and never selectable', async () => {
    await open(techniquePath('ka-svar'), { serviceV4: true, techniques: true }, kaSvar);
    await screen.findByRole('heading', { level: 1, name: 'KA-svar' }, { timeout: 10_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Vis stegene i Søk, les og svar' }));
    fireEvent.click(await screen.findByRole('button', { name: /Sjekk verktøysvarene/ }));
    const coming = await screen.findByRole('radio', { name: /\(kommer\)/ });
    expect((coming as HTMLInputElement).disabled).toBe(true);
  });

  it('keeps the technique id behind Avansert on the technique page', async () => {
    await open(techniquePath('ka-svar'), { serviceV4: true, techniques: true }, kaSvar);
    await screen.findByRole('heading', { level: 1, name: 'KA-svar' }, { timeout: 10_000 });
    const advanced = screen.getAllByText('Avansert')[0]?.closest('details');
    expect(advanced?.open).toBe(false);
    expect(within(advanced as HTMLElement).getByText('ka-svar')).toBeTruthy();
  });

  it('saves a swapped step as a new version with if-match and a reason', async () => {
    const { calls } = await open(
      techniquePath('ka-svar'),
      { serviceV4: true, techniques: true },
      kaSvar,
    );
    await screen.findByRole('heading', { level: 1, name: 'KA-svar' }, { timeout: 10_000 });
    fireEvent.click(screen.getByRole('button', { name: 'Vis stegene i Søk, les og svar' }));
    fireEvent.click(await screen.findByRole('button', { name: /Kontroller påstandene/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Én kontroll til slutt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lagre som ny versjon' }));
    const dialog = await screen.findByRole('dialog', { name: 'Lagre ny versjon' });
    fireEvent.change(within(dialog).getByRole('textbox'), {
      target: { value: 'Én kontroll til slutt for KA' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lagre som ny versjon' }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === 'PUT' && /\/techniques\/ka-svar$/.test(c.url));
      expect(decodeURIComponent(put?.reason ?? '')).toBe('Én kontroll til slutt for KA');
      expect(JSON.stringify(put?.body)).toContain('verify-claims-final@1');
    });
  });
});

describe('«Teknikk» on the service page', { timeout: 20_000 }, () => {
  const v3 = { serviceV3: true };

  it('with techniques off, Oppsett shows v3s «Teknikk» section', async () => {
    await openLive('#/services/rapportassistenten/setup', v3);
    await screen.findByRole('heading', { level: 2, name: 'Teknikk' }, { timeout: 15_000 });
    expect(screen.queryByRole('heading', { name: 'Slik svarer tjenesten' })).toBeNull();
  });

  it('keeps v3s section for a service that runs no technique', async () => {
    await openLive('#/services/rapportassistenten/setup', { ...v3, techniques: true });
    await screen.findByRole('heading', { level: 2, name: 'Teknikk' }, { timeout: 15_000 });
    expect(screen.queryByRole('heading', { name: 'Slik svarer tjenesten' })).toBeNull();
  });

  it('binds an unbound service to a copy of a Digdir technique in the test edition', async () => {
    const { calls } = await openLive('#/services/rapportassistenten/setup', {
      ...v3,
      techniques: true,
    });
    await screen.findByRole('heading', { level: 2, name: 'Teknikk' }, { timeout: 15_000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Bytt teknikk' }));
    const dialog = await screen.findByRole('dialog', { name: 'Bytt teknikk' });
    const cards = await within(dialog).findAllByRole('radio', { name: /^Agent\s*Digdir/ });
    fireEvent.click(cards[0] as HTMLElement);
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Bruk denne' }));

    await waitFor(() => {
      const copy = calls.find((c) => c.method === 'POST' && /\/techniques$/.test(c.url));
      expect(copy?.body).toMatchObject({ from: expect.stringMatching(/^agent@\d+$/) });
      expect(decodeURIComponent(copy?.reason ?? '')).toMatch(/^Kopi av Agent/);
    });
    await waitFor(
      () => {
        const draft = calls.find(
          (c) => c.method === 'PUT' && /rapportassistenten/.test(c.url) && /draft/.test(c.url),
        );
        const config = (
          draft?.body as { definition?: { spec?: { strategy?: { config?: { flow?: string } } } } }
        )?.definition?.spec?.strategy?.config;
        expect(config?.flow).toMatch(/^agent-for-.*@1$/);
        expect(draft?.reason).toBeTruthy();
      },
      { timeout: 5_000 },
    );
  });

  it('shows the technique a service is bound to under «Teknikk», never «Slik svarer tjenesten»', async () => {
    await openLive(
      '#/services/rapportassistenten/setup',
      { ...v3, techniques: true },
      bindTo('rapportassistenten', 'ka-svar@2'),
    );
    expect(await screen.findByText('KA-svar', undefined, { timeout: 15_000 })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Teknikk' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Slik svarer tjenesten' })).toBeNull();
  });
});

describe('adjusting a bound technique for the service', { timeout: 30_000 }, () => {
  it('saves the service own instructions on the technique binding in the test edition', async () => {
    const { calls } = await openLive(
      '#/services/rapportassistenten/setup',
      { serviceV3: true, techniques: true },
      bindTo('rapportassistenten', 'ka-svar@2'),
    );
    const summary = await screen.findByText('Tilpass for tjenesten', undefined, {
      timeout: 15_000,
    });
    fireEvent.click(summary);
    const instructions = await within(summary.closest('details') as HTMLElement).findByLabelText(
      'Egne instruksjoner',
    );
    fireEvent.change(instructions, { target: { value: 'Svar for saksbehandlere.' } });
    fireEvent.blur(instructions);

    await waitFor(
      () => {
        const draft = calls.findLast(
          (c) => c.method === 'PUT' && /rapportassistenten/.test(c.url) && /draft/.test(c.url),
        );
        const config = (
          draft?.body as { definition?: { spec?: { strategy?: { config?: unknown } } } }
        )?.definition?.spec?.strategy?.config;
        expect(config).toMatchObject({
          flow: 'ka-svar@2',
          serviceInstructions: 'Svar for saksbehandlere.',
        });
      },
      { timeout: 5_000 },
    );
  });
});

describe('converting a technique definition', () => {
  const detail = (steps: Record<string, unknown>[]): TechniqueDetail => ({
    id: 'own',
    owner: '310000000',
    publisher: 'own',
    name: 'Egen',
    description: 'Egen teknikk',
    purpose: 'answer',
    version: 3,
    updatedAt: '2026-12-01T00:00:00Z',
    reason: 'Første',
    slots: ['verifier'],
    presets: [{ id: 'fast' }, { id: 'thorough', default: true, off: ['route'] }],
    testSets: [],
    usedBy: [],
    latestVersion: 3,
    definition: { apiVersion: 'genai/v1', kind: 'StepFlow', spec: { purpose: 'x', steps } },
    slotDetails: [],
    guarantees: [],
  });

  it('gives a Digdir technique a plain name and one line in the chosen language', () => {
    const digdir = { ...detail([]), id: 'deep-research', publisher: 'digdir' as const };
    expect(fromApi(digdir, 'nb')).toMatchObject({ name: 'Dyp research' });
    expect(fromApi(digdir, 'en')).toMatchObject({ name: 'Deep research' });
    expect(fromApi(digdir, 'en').line).toMatch(/^Reads many documents/);
  });

  it("keeps the name an organisation gave its own technique, even with a Digdir technique's id", () => {
    const own = { ...detail([]), id: 'agent', name: 'Vår agent' };
    expect(fromApi(own, 'en')).toMatchObject({ name: 'Vår agent', line: 'Egen teknikk' });
  });

  it('puts the default preset first and marks steps a preset turns off', () => {
    const t = fromApi(
      detail([
        { id: 'route', block: 'classify@1' },
        { id: 'agent', block: 'agent@2', fills: { verifier: 'cascade-classic@1' } },
      ]),
      'nb',
    );
    expect(t.presets.map((p) => p.id)).toEqual(['thorough', 'fast']);
    expect(t.steps[0]?.offIn).toEqual(['thorough']);
    expect(t.steps[1]?.technique).toBe(agentOutlineId);
    expect(t.baseline).toEqual({});
  });

  it('writes a swapped fill back into the step it came from and keeps the rest', () => {
    const t = fromApi(
      detail([
        { id: 'route', block: 'classify@1', params: { labels: ['a'] } },
        { id: 'agent', block: 'agent@2', params: { stop: { maxIterations: 4 } } },
      ]),
      'nb',
    );
    const agent = t.steps[1];
    if (!agent) throw new Error('no agent step');
    const draft = {
      ...t,
      steps: [
        t.steps[0],
        { ...agent, fills: { ...agent.fills, verifier: 'verify-claims-final@1' } },
      ],
    } as typeof t;
    const steps = (toDefinition(draft).spec as { steps: Record<string, unknown>[] }).steps;
    expect(steps[0]).toEqual({ id: 'route', block: 'classify@1', params: { labels: ['a'] } });
    expect(steps[1]).toMatchObject({
      id: 'agent',
      block: 'agent@2',
      params: { stop: { maxIterations: 4 } },
      fills: { verifier: 'verify-claims-final@1', stopRule: 'model-answers@1' },
    });
  });
});
