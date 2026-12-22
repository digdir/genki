// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch, type FeatureMockOptions } from '../../mock';
import { exampleDocuments } from '../../mock/datasets';
import { renderAt } from '../../test-utils';
import type { Organisation } from '../../types';
import type { ExecutionView } from '../../api/datasets';
import type { Recipe } from '../../api/recipes';
import { firstReadyRecipe } from '../service-v3/recommended';
import { recommendedDraft } from '../service-v3/recommended-draft';
import { catalogueHomeOf } from './redirects';

type Call = { url: string; method: string; body: unknown; reason: string | undefined };

const recording = (
  flags: Record<string, boolean>,
  datasets: FeatureMockOptions['datasets'] = {},
) => {
  const calls: Call[] = [];
  const inner = mockFetch(undefined, undefined, undefined, undefined, {
    features: { flags: { person: flags }, datasets },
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

describe('searching Katalog', () => {
  it('finds a collection by a compound of a word in its description, and not by an unrelated word', async () => {
    await open('#/building-blocks?view=all&q=%C3%A5rsrapport', {});
    expect(await screen.findByText('Kudos-rapporter')).toBeTruthy();
    expect(screen.queryByText('Veiledere og rundskriv')).toBeNull();
    cleanup();
    await open('#/building-blocks?view=all&q=sykkel', {});
    expect((await screen.findAllByText('Ingen treff.')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Kudos-rapporter')).toBeNull();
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

describe('changing collections and blocks in Katalog', () => {
  const veiledere = '#/building-blocks/knowledge/veiledere';
  const kudos = `#/building-blocks/knowledge/${encodeURIComponent('digdir/kudos')}`;
  const openAs = async (
    path: string,
    actions: string[],
    datasets?: FeatureMockOptions['datasets'],
  ) => {
    const recorded = recording({}, datasets);
    const organisations: Organisation[] = [{ orgNumber: '999888777', name: 'Testetaten', actions }];
    const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations });
    await auth.login();
    window.location.hash = path;
    render(<App auth={auth} fetch={recorded.fetch} />);
    return recorded;
  };
  const editor = ['use-services', 'manage-datasets'];
  const settingsCard = async () =>
    (await screen.findByRole('heading', { level: 2, name: 'Innstillinger' })).closest(
      'section',
    ) as HTMLElement;

  it('a file uploaded from Katalog while the settings are open can be tried there', async () => {
    await openAs(veiledere, editor);
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const fields = within(await screen.findByRole('region', { name: 'Felt fra sidene' }));
    await waitFor(() => expect(fields.queryByRole('status')).toBeNull());
    expect(fields.queryByRole('option', { name: 'notat.html' })).toBeNull();
    fireEvent.change(document.querySelector('.c4-card2 input[type="file"]') as HTMLElement, {
      target: { files: [new File(['<html>'], 'notat.html', { type: 'text/html' })] },
    });
    expect(await fields.findByRole('option', { name: 'notat.html' })).toBeTruthy();
  });

  it('a file removed from Katalog while the settings are open is no longer offered there', async () => {
    const id = '999888777/veiledere';
    const file = { name: 'notat.html', size: 10, type: 'html' };
    const [first] = exampleDocuments[id] ?? [];
    if (!first) throw new Error('the example documents changed');
    await openAs(veiledere, editor, {
      uploads: { [id]: [file] },
      documents: { [id]: [{ ...first, title: 'Notatet', original: file }] },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const fields = within(await screen.findByRole('region', { name: 'Felt fra sidene' }));
    await fields.findByRole('option', { name: 'notat.html' });
    fireEvent.click(await screen.findByRole('button', { name: 'Flere valg for Notatet' }));
    fireEvent.click(await screen.findByText('Fjern'));
    await waitFor(() => expect(fields.queryByRole('option', { name: 'notat.html' })).toBeNull());
  });

  it("an editor can rename and describe the organisation's own collection from Katalog", async () => {
    const { calls } = await openAs(veiledere, editor);
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const card = await settingsCard();
    const name = await within(card).findByRole('textbox', { name: /^Navn/ });
    fireEvent.change(name, { target: { value: 'Veiledere 2027' } });
    fireEvent.change(within(card).getByRole('textbox', { name: 'Beskrivelse' }), {
      target: { value: 'Alle veiledere' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Lagre endringene' }));
    expect(await within(card).findByText(/Skriv en begrunnelse/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    fireEvent.change(within(card).getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Nytt navn for 2027' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Lagre endringene' }));
    await waitFor(() => {
      const put = calls.find((c) => c.method === 'PUT' && /\/datasets\/veiledere$/.test(c.url));
      expect(put?.body).toMatchObject({ name: 'Veiledere 2027', description: 'Alle veiledere' });
      expect(decodeURIComponent(put?.reason ?? '')).toBe('Nytt navn for 2027');
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Veiledere 2027' })).toBeTruthy();
  });

  it("Katalog's settings of a one-pipeline website collection offer the ingestion switch", async () => {
    await openAs('#/building-blocks/knowledge/nettsider', editor);
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const card = await settingsCard();
    expect(await within(card).findByRole('switch', { name: 'Innlesing på' })).toBeTruthy();
  });

  it("pausing a collection in Katalog's settings greys its run button without a reload", async () => {
    await openAs('#/building-blocks/knowledge/nettsider', editor);
    const readNow = await screen.findByRole('button', { name: 'Les inn nå' });
    expect(readNow.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const card = await settingsCard();
    fireEvent.click(await within(card).findByRole('switch', { name: 'Innlesing på' }));
    fireEvent.change(within(card).getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Nettstedet bygges om' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Lagre endringene' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Les inn nå' }).getAttribute('aria-disabled')).toBe(
        'true',
      ),
    );
    expect(screen.getByText(/^Innlesingen er slått av\./)).toBeTruthy();
  });

  const openWithRun = async (run: Partial<ExecutionView>) => {
    await openAs(veiledere, editor, {
      executions: {
        '999888777/veiledere/upload': [
          {
            id: 'ex-1',
            status: 'failed',
            startedAt: '2026-11-18T05:00:00Z',
            endedAt: '2026-11-18T05:10:00Z',
            ...run,
          },
        ],
      },
    });
    const heading = await screen.findByRole('heading', { level: 2, name: 'Innlesinger' });
    return within(heading.closest('section') as HTMLElement);
  };
  const runsLink = { name: 'Se innlesinger' };

  it("a failed run's row shows its error", async () => {
    const card = await openWithRun({ error: 'JSONL-linje 2 er ikke gyldig JSON' });
    expect(card.getByText('Feilet')).toBeTruthy();
    expect(card.getByText('JSONL-linje 2 er ikke gyldig JSON.')).toBeTruthy();
    expect(card.getByRole('link', runsLink).getAttribute('href')).toMatch(
      /^#\/datasets\/[^/]*veiledere\/ingestions$/,
    );
  });

  it("a cancelled run's row shows its error, and no extra row when a person cancelled it", async () => {
    const stopped = await openWithRun({ status: 'cancelled', error: 'nettstedet avviste genki' });
    expect(stopped.getByText('Nettstedet avviste genki.')).toBeTruthy();
    expect(stopped.getByRole('link', runsLink)).toBeTruthy();
    cleanup();
    const byPerson = await openWithRun({ status: 'cancelled' });
    expect(byPerson.getByText('Avbrutt')).toBeTruthy();
    expect(byPerson.queryByRole('link', runsLink)).toBeNull();
  });

  it("a succeeded run's row shows no error", async () => {
    const card = await openWithRun({ status: 'succeeded', error: 'fra et tidligere forsøk' });
    expect(card.getByText('Fullført')).toBeTruthy();
    expect(card.getAllByRole('row')).toHaveLength(2);
    expect(card.queryByText(/fra et tidligere forsøk/i)).toBeNull();
    expect(card.queryByRole('link', runsLink)).toBeNull();
  });

  it("Katalog shows a shared collection's licence and source owner read only", async () => {
    await openAs(kudos, ['use-services']);
    const card = (
      await screen.findByRole('heading', { level: 2, name: 'Lisens og kildeeier' })
    ).closest('section') as HTMLElement;

    expect(within(card).queryByRole('radio')).toBeNull();
    expect(card.textContent).toContain('Vilkår uten lisens');
    expect(card.textContent).toContain('https://kudos.dfo.no/apne-data');
    expect(card.textContent).toContain(
      'Direktoratet for forvaltning og økonomistyring (DFØ) · 986252932',
    );
  });

  it("the owner sees the known licence's name in Katalog and in the licence card", async () => {
    await openAs(veiledere, editor);
    const read = (
      await screen.findByRole('heading', { level: 2, name: 'Lisens og kildeeier' })
    ).closest('section') as HTMLElement;
    expect(read.textContent).toContain('Lisens: NLOD 2.0');

    fireEvent.click(await screen.findByRole('button', { name: 'Endre Innstillinger' }));
    const card = await settingsCard();
    expect(await within(card).findByText('Kjent lisens: NLOD 2.0')).toBeTruthy();
  });

  it('an editor deletes the collection only after typing its name and a reason', async () => {
    const { calls } = await openAs(veiledere, editor);
    await screen.findByRole('heading', { level: 1, name: 'Veiledere og rundskriv' });
    fireEvent.click(screen.getByRole('button', { name: 'Flere valg for Veiledere og rundskriv' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Slett', hidden: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Slette Veiledere og rundskriv?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett dokumentsamlingen' }));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Skriv navnet på dokumentsamlingen for å bekrefte',
      }),
      { target: { value: 'Veiledere og rundskriv' } },
    );
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Erstattet av ny samling' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett dokumentsamlingen' }));
    await waitFor(() => {
      const del = calls.find((c) => c.method === 'DELETE');
      expect(decodeURIComponent(del?.reason ?? '')).toBe('Erstattet av ny samling');
      expect(window.location.hash).toBe('#/building-blocks?goal=knowledge');
    });
  });

  it('opens a collection from a link that names it by its full id', async () => {
    await openAs(
      `#/building-blocks/knowledge/${encodeURIComponent('999888777/veiledere')}`,
      editor,
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Veiledere og rundskriv' }),
    ).toBeTruthy();
  });

  it('a person without the right to manage services cannot change a model in Katalog', async () => {
    await openAs(`#/building-blocks/model/${encodeURIComponent('aivar/borealis-27b')}`, [
      'use-services',
      'manage-datasets',
    ]);
    await screen.findByRole('heading', { level: 1, name: /Borealis/ });
    await settingsCard();
    expect(screen.queryByRole('button', { name: 'Endre Innstillinger' })).toBeNull();
  });

  it("a platform collection's settings stay read-only in Katalog", async () => {
    await openAs(kudos, editor);
    await settingsCard();
    expect(screen.queryByRole('button', { name: 'Endre Innstillinger' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Flere valg for Kudos-rapporter' })).toBeNull();
  });

  it('a person without edit rights sees no edit action', async () => {
    await openAs(veiledere, ['use-services', 'manage-services']);
    await settingsCard();
    expect(screen.queryByRole('button', { name: 'Endre Innstillinger' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Flere valg for Veiledere og rundskriv' }),
    ).toBeNull();
  });
});

describe('Katalog keeps what the old block page could do', () => {
  const openAs = async (path: string, actions: string[]) => {
    const recorded = recording({});
    const organisations: Organisation[] = [{ orgNumber: '999888777', name: 'Testetaten', actions }];
    const auth = mockAnsattporten({ name: 'Ingrid Berg', organisations });
    await auth.login();
    window.location.hash = path;
    render(<App auth={auth} fetch={recorded.fetch} />);
    return recorded;
  };
  const editor = ['use-services', 'manage-services'];

  it('the owner of a tool connection syncs it and sees its tools on its Katalog page', async () => {
    const { calls } = await openAs('#/building-blocks/tool/arkiv', editor);
    expect(await screen.findByRole('heading', { level: 2, name: 'Tilkobling' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'arkiv.hent' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Synkroniser nå' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/arkiv/sync'))).toBe(true),
    );
  });

  it('a person without the right to manage services sees the connection but cannot sync it', async () => {
    await openAs('#/building-blocks/tool/arkiv', ['use-services']);
    expect(await screen.findByRole('heading', { level: 2, name: 'Tilkobling' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Synkroniser nå' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Vis API-kall' })).toBeNull();
  });

  it('asks for a reason before it sends an approval request from Katalog', async () => {
    const { calls } = await openAs('#/building-blocks/tool/a2a-skatt', editor);
    fireEvent.click(await screen.findByRole('button', { name: 'Be om godkjenning' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Be om godkjenning for Skatteveilederen',
    });
    const send = within(dialog).getByRole('button', { name: 'Send forespørselen' });
    fireEvent.click(send);
    expect(await within(dialog).findByText(/minst 10 tegn/)).toBeTruthy();
    expect(calls.some((c) => c.url.endsWith('/approval-requests'))).toBe(false);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Veiledningen trenger skatteregler' },
    });
    fireEvent.click(send);
    await waitFor(() => {
      const request = calls.find((c) => c.url.endsWith('/approval-requests'));
      expect(decodeURIComponent(request?.reason ?? '')).toBe('Veiledningen trenger skatteregler');
    });
  });

  it('a person without the right to manage services cannot ask for approval from Katalog', async () => {
    await openAs('#/building-blocks/tool/a2a-skatt', ['use-services']);
    await screen.findByRole('heading', { level: 1, name: 'Skatteveilederen' });
    expect(screen.queryByRole('button', { name: 'Be om godkjenning' })).toBeNull();
  });

  it("shows the API call and the item's test sets with links to Kvalitet", async () => {
    await openAs(modelPath, editor);
    const sets = await screen.findByRole('region', { name: 'Testsett' });
    expect(
      within(sets).getByRole('link', { name: 'Rapportassistenten' }).getAttribute('href'),
    ).toBe('#/services/rapportassistenten/quality');
    expect(within(sets).getByText(/84 av 100/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Vis API-kall' }));
    const call = await screen.findByRole('dialog', { name: 'Borealis 27B' });
    expect(call.textContent).toContain('/building-blocks/model/aivar%2Fborealis-27b');
  });

  it('leaves the copy of a Digdir work instruction to the editor Katalog links to', async () => {
    await openAs('#/building-blocks/instruction/klarsprak-i-brev', editor);
    const link = await screen.findByRole('link', { name: 'Åpne i Arbeidsinstrukser' });
    cleanup();
    await openAs(link.getAttribute('href') ?? '', editor);
    expect(await screen.findByRole('button', { name: 'Lag en kopi' })).toBeTruthy();
  });
});
