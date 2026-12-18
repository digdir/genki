// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari, renderLive } from '../../test-utils';
import { clampRail, railMax, railMin, storedRailWidth } from './Rail';
import type { DraftChange } from '../services/setup-diff';
import { changeHref, forgetChosenEditions, openedFromLink } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';
import { v3Published, v3Redirect, v3ShownTab, v3TabOf } from './tabs';
import { batchRunOf } from './QualityV3';
import { availableSections, locate } from '../service/sections';
import { ServiceV3Provider, type ServiceV3Value } from './context';
import { ServiceV3Tabs } from './Frame';
import { whereOf } from './publish-changes';
import { nextStepOf, useTried } from './next-step';
import type { ApiClient } from '../../api';
import { tryKey, tryStore } from './try-store';

const v3On = { features: { flags: { tenant: {} } } };

const serviceTabs = () => screen.findByRole('tablist', { name: /^Deler av / });

const triedOnce = (id: string, status: 'done' | 'failed' = 'done') =>
  tryStore.add(tryKey('999888777', id), {
    id: 'svar-1',
    question: 'Hva kan du hjelpe med?',
    at: 1,
    primary: 'test',
    sides: { test: { edition: 'test', status, text: 'Svar', steps: [], model: 'm' } },
  });

const endOfSetup = async () =>
  waitFor(() => {
    const last = document.querySelector('.v3-setup .v3-layout-main')?.lastElementChild;
    if (!last?.classList.contains('v3-setup-next')) throw new Error('no next step yet');
    return last as HTMLElement;
  });

const openNeverPublished = async (id: string, rest = '/setup') => {
  const base = mockFetch(undefined, undefined, undefined, undefined, v3On);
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
      definition: { ...template, metadata: { tenant: '999888777', id, name: 'Aldri publisert' } },
      files: {},
      revision: 0,
    }),
  });
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = `#/services/${id}${rest}`;
  render(<App auth={auth} fetch={base} live />);
};

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
  tryStore.clear();
});
afterEach(() => {
  cleanup();
  forgetChosenEditions();
  forgetSetupNotices();
});

describe('the v3 service page', () => {
  it('the service page lands on Oversikt as the first of six tabs', async () => {
    await renderLive('#/services/rapportassistenten', v3On);
    const tabs = await serviceTabs();
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Oversikt', 'Oppsett', 'Utforming', 'Kvalitet', 'Logg', 'Avansert']);
    await waitFor(() =>
      expect(within(tabs).getByRole('tab', { selected: true }).textContent).toBe('Oversikt'),
    );
    expect(window.location.hash).toBe('#/services/rapportassistenten');
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
  });

  it('a never-published service hides Oversikt, Kvalitet and Logg, and opens on Oppsett instead of Oversikt', async () => {
    await openNeverPublished('bare-oversikt', '');
    const tabs = await serviceTabs();
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Oppsett', 'Utforming', 'Avansert']);
    await waitFor(() =>
      expect(within(tabs).getByRole('tab', { selected: true }).textContent).toBe('Oppsett'),
    );
    expect(screen.queryByText(/^Ikke publisert ennå\./)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Slik går det' })).toBeNull();
  });

  it('a published service keeps Oversikt, Kvalitet and Logg when its in-use version fails to load', () => {
    const service = { isNew: false, inUse: undefined } as unknown as ServiceV3Value;
    render(
      <ServiceV3Provider value={service}>
        <ServiceV3Tabs
          id="rapportassistenten"
          name="Rapportassistenten"
          current={v3ShownTab('overview', v3Published(service))}
          edition="test"
        />
      </ServiceV3Provider>,
    );
    const tabs = screen.getByRole('tablist', { name: /^Deler av / });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Oversikt', 'Oppsett', 'Utforming', 'Kvalitet', 'Logg', 'Avansert']);
    expect(within(tabs).getByRole('tab', { selected: true }).textContent).toBe('Oversikt');
  });

  it('counts a service as published once it exists, and a new one never', () => {
    expect(v3Published({ isNew: false })).toBe(true);
    expect(v3Published({ isNew: true })).toBe(false);
  });

  it('a never-published service nobody has tried leads to Prøv tjenesten in the header, on Utforming too', async () => {
    await openNeverPublished('til-proving', '/interface');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(await within(head).findByRole('button', { name: 'Prøv tjenesten' })).toBeTruthy();
    expect(within(head).queryByRole('link', { name: 'Publiser' })).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Gå til publisering' })).toBeNull();
  });

  it('a never-published service that has been tried leads to Gå til publisering in the header, on Utforming too', async () => {
    triedOnce('publiser-etter-proving');
    await openNeverPublished('publiser-etter-proving', '/interface');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    const next = await within(head).findByRole('link', { name: 'Gå til publisering' });
    expect(next.getAttribute('href')).toBe('#/services/publiser-etter-proving/setup/publish');
    expect(within(head).queryByRole('button', { name: 'Prøv tjenesten' })).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Publiser' })).toBeNull();
  });

  it('a published service has Publiser on Oppsett, never a next step', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(await within(head).findByRole('link', { name: /^Publiser/ })).toBeTruthy();
    expect(within(head).queryByRole('button', { name: 'Prøv tjenesten' })).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Gå til publisering' })).toBeNull();
  });

  it('the header has the same actions on a never-published service, with deleting tucked into «…»', async () => {
    await openNeverPublished('samme-valg');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' })).toBeTruthy();
    expect(within(head).queryByRole('button', { name: 'Slett testutgaven' })).toBeNull();
    expect(
      within(head).getByRole('button', { name: 'Flere valg for Aldri publisert' }),
    ).toBeTruthy();
  });

  it('a source-rule change links to Avansert › Effektiv konfigurasjon, since Oppsett has no Kildekrav', () => {
    const change = { area: 'guards', topic: 'sourceRule' } as DraftChange;
    expect(changeHref('rapportassistenten', change)).toBe(
      '#/services/rapportassistenten/advanced/config',
    );
  });

  it('a purpose change links to the publish step, where Formål is', () => {
    const change = { area: 'purpose', topic: 'purpose' } as DraftChange;
    expect(changeHref('rapportassistenten', change)).toBe(
      '#/services/rapportassistenten/setup/publish',
    );
  });

  it('a languages change links to Om tjenesten on Oppsett, where Språk is', () => {
    const change = { area: 'purpose', topic: 'languages' } as DraftChange;
    expect(changeHref('rapportassistenten', change)).toBe(
      '#/services/rapportassistenten/setup/purpose',
    );
  });

  it('an answer-language guard change links to Språk on Oppsett', () => {
    const change = { area: 'guards', topic: 'guard', subject: 'language' } as DraftChange;
    expect(changeHref('rapportassistenten', change)).toBe(
      '#/services/rapportassistenten/setup/language',
    );
  });

  it('on the publish step a purpose change links to the publish step and an answer-language change to Språk', () => {
    expect(whereOf({ area: 'purpose', topic: 'purpose' } as DraftChange)).toEqual([
      'setup',
      '/publish',
    ]);
    expect(whereOf({ area: 'guards', topic: 'guard', subject: 'language' } as DraftChange)).toEqual(
      ['setup', '/language'],
    );
  });

  it('any safety-rule change links to Avansert › Effektiv konfigurasjon too', () => {
    const change = { area: 'guards', topic: 'guard' } as DraftChange;
    expect(changeHref('rapportassistenten', change)).toBe(
      '#/services/rapportassistenten/advanced/config',
    );
  });

  it('Oversikt has no edition switch, and its tabs keep the edition chosen elsewhere', async () => {
    await renderLive('#/services/rapportassistenten/setup?edition=in-use', v3On);
    let tabs = await serviceTabs();
    await screen.findByText('Det brukerne har nå');
    fireEvent.click(within(tabs).getByRole('tab', { name: 'Oversikt' }));
    await waitFor(() => expect(window.location.hash).toBe('#/services/rapportassistenten'));
    await screen.findByRole('region', { name: 'Slik går det' });
    expect(screen.queryByRole('radio', { name: /^I bruk/ })).toBeNull();
    tabs = await serviceTabs();
    expect(within(tabs).getByRole('tab', { name: 'Kvalitet' }).getAttribute('href')).toBe(
      '#/services/rapportassistenten/quality?edition=in-use',
    );
  });

  it('switching to I bruk does not open the Prøv rail', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await serviceTabs();
    expect(screen.queryByRole('complementary', { name: 'Assistent' })).toBeNull();
    fireEvent.click(await screen.findByRole('radio', { name: /^I bruk/ }));
    await screen.findByText('Det brukerne har nå');
    expect(screen.queryByRole('complementary', { name: 'Assistent' })).toBeNull();
  });

  it('a closed Prøv rail stays closed across tabs and editions until Prøv opens it', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }));
    const rail = await screen.findByRole('complementary', { name: 'Assistent' });
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    fireEvent.click(await screen.findByRole('radio', { name: /^I bruk/ }));
    await screen.findByText('Det brukerne har nå');
    fireEvent.click(await screen.findByRole('radio', { name: 'Testutgave' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Kvalitet' }));
    await waitFor(() => expect(window.location.hash).toMatch(/\/quality/));
    fireEvent.click(await screen.findByRole('tab', { name: 'Oppsett' }));
    await waitFor(() => expect(window.location.hash).toMatch(/\/setup/));
    expect(screen.queryByRole('complementary', { name: 'Assistent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }));
    expect(await screen.findByRole('complementary', { name: 'Assistent' })).toBeTruthy();
  });

  it('shows Publiser as a link to the publish page in the testutgave for someone who may publish', async () => {
    await renderLive('#/services/rapportassistenten', v3On);
    await serviceTabs();
    const publish = screen.getByRole('link', { name: 'Publiser' });
    expect(publish.getAttribute('href')).toBe('#/services/rapportassistenten/setup/publish');
    expect(publish.getAttribute('aria-disabled')).toBeNull();
  });

  it('shows no Publiser in the I bruk view', async () => {
    await renderLive('#/services/rapportassistenten/setup?edition=in-use', v3On);
    await serviceTabs();
    await screen.findByText('Det brukerne har nå');
    expect(screen.queryByRole('link', { name: 'Publiser' })).toBeNull();
  });

  it('shows Utforming as today’s screen inside the v3 header', async () => {
    await renderLive('#/services/rapportassistenten/interface', v3On);
    await serviceTabs();
    expect(await screen.findByText('Forhåndsvisning av tjenesten')).toBeTruthy();
  });

  it('sends the old Historikk address to Logg › Endringer', async () => {
    await renderLive('#/services/rapportassistenten/versions', v3On);
    await serviceTabs();
    await waitFor(() =>
      expect(window.location.hash).toBe('#/services/rapportassistenten/log/changes'),
    );
  });

  it('shows no publish page in the I bruk edition', async () => {
    await renderLive('#/services/rapportassistenten/setup/publish?edition=in-use', v3On);
    await serviceTabs();
    await screen.findByText('Det brukerne har nå');
    expect(screen.queryByRole('heading', { name: /^Publiser / })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /Begrunnelse/ })).toBeNull();
  });

  it('switching edition from Logg › Endringer lands on a page that exists', async () => {
    await renderLive('#/services/rapportassistenten/log/changes', v3On);
    await serviceTabs();
    fireEvent.click(await screen.findByRole('radio', { name: /^I bruk/ }));
    await waitFor(() =>
      expect(window.location.hash).toBe('#/services/rapportassistenten/setup?edition=in-use'),
    );
  });

  it('keeps Lagre som teknikk out of the «…» menu, since Teknikk offers it', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Flere valg for Rapportassistenten' }),
    );
    await screen.findByRole('button', { name: 'Kjør på mange dokumenter', hidden: true });
    expect(screen.queryByRole('button', { name: 'Lagre som teknikk', hidden: true })).toBeNull();
  });

  it("offers to discard the testutgave's changes only when it differs from the version in use", async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Flere valg for Rapportassistenten' }),
    );
    await screen.findByRole('button', { name: 'Kjør på mange dokumenter', hidden: true });
    expect(screen.queryByRole('button', { name: 'Forkast endringer', hidden: true })).toBeNull();
    cleanup();
    await renderLive('#/services/rapportassistenten/setup', {
      features: { ...v3On.features, quality: { example: true } },
    });
    await waitFor(() => expect(document.querySelector('.v3-head .ds-badge')).not.toBeNull(), {
      timeout: 12000,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Flere valg for Rapportassistenten' }));
    expect(
      await screen.findByRole('button', { name: 'Forkast endringer', hidden: true }),
    ).toBeTruthy();
  });

  it('goes back to the version in use after the owner confirms the discard', async () => {
    const deletes: string[] = [];
    await renderLive(
      '#/services/rapportassistenten/setup',
      { features: { ...v3On.features, quality: { example: true } } },
      (url, method) => {
        if (method === 'DELETE' && url.endsWith('/rapportassistenten/draft')) deletes.push(url);
        return undefined;
      },
    );
    const badge = await waitFor(
      () => {
        const found = document.querySelector('.v3-head .ds-badge');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      },
      { timeout: 12000 },
    );
    const count = badge.getAttribute('data-count') ?? badge.textContent ?? '';
    fireEvent.click(screen.getByRole('button', { name: 'Flere valg for Rapportassistenten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Forkast endringer', hidden: true }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/går tilbake til utgave \d+, som er i bruk/)).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole('button', { name: new RegExp(`^Forkast ${count} endring`) }),
    );
    expect(await screen.findByText(/^Endringene er forkastet\./)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(deletes).toHaveLength(1);
    await waitFor(() => expect(document.querySelector('.v3-head .ds-badge')).toBeNull());
    expect(document.getElementById('v3-status-rapportassistenten')?.textContent).toBe(
      'Alt er publisert',
    );
  });

  it('puts the testutgave back to the older version in use when production does not run the latest published one', async () => {
    const writes: { method: string; body: unknown }[] = [];
    const base = mockFetch(undefined, undefined, undefined, undefined, {
      features: {
        ...v3On.features,
        environments: { initial: { rapportassistenten: { prod: { version: 6 }, test: {} } } },
      },
    });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (url.endsWith('/rapportassistenten/draft') && method !== 'GET')
        writes.push({ method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const response = await base(input, init);
      if (!url.endsWith('/rapportassistenten/versions/6')) return response;
      const old = (await response.json()) as {
        definition: { spec: { strategy: { config: Record<string, unknown> } } };
      };
      const spec = old.definition.spec;
      return Response.json({
        ...old,
        definition: {
          ...old.definition,
          spec: {
            ...spec,
            strategy: {
              ...spec.strategy,
              config: { ...spec.strategy.config, instructions: 'Svar kort.' },
            },
          },
        },
      });
    };
    const auth = mockAnsattporten(kari);
    await auth.login();
    window.location.hash = '#/services/rapportassistenten/setup';
    render(<App auth={auth} fetch={fetch} live />);
    await screen.findByText(/^\d+ endring(er)? ikke publisert$/, {}, { timeout: 12000 });
    fireEvent.click(screen.getByRole('button', { name: 'Flere valg for Rapportassistenten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Forkast endringer', hidden: true }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/går tilbake til utgave 6, som er i bruk/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Forkast \d+ endring/ }));
    expect(await screen.findByText(/^Endringene er forkastet\. Du ser nå utgave 6/)).toBeTruthy();
    expect(writes.map((w) => w.method)).toEqual(['PUT']);
    expect(writes[0]?.body).toMatchObject({
      definition: { spec: { strategy: { config: { instructions: 'Svar kort.' } } } },
    });
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(within(head).getByText('Alt er publisert')).toBeTruthy();
    expect(screen.queryByText(/endring(er)? ikke publisert$/)).toBeNull();
  });

  it('in I bruk, Publiser keeps its place, disabled with a short reason', async () => {
    await renderLive('#/services/rapportassistenten/setup?edition=in-use', v3On);
    await serviceTabs();
    expect(await screen.findByText('Det brukerne har nå')).toBeTruthy();
    const head = document.querySelector('.v3-head') as HTMLElement;
    const publish = within(head).getByRole('button', { name: 'Publiser' });
    expect(publish.getAttribute('aria-disabled')).toBe('true');
    expect(publish.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      document.getElementById(publish.getAttribute('aria-describedby') as string)?.textContent,
    ).toBe('Publiser fra testutgaven');
  });

  it('a never-published service says «testutgave», never «utkast», in the v3 header', async () => {
    await openNeverPublished('aldri-publisert');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(await within(head).findByText('Bare testutgave, ikke publisert')).toBeTruthy();
    fireEvent.click(
      await within(head).findByRole('button', { name: 'Flere valg for Aldri publisert' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Slett testutgaven', hidden: true }));
    expect(
      await screen.findByText(
        'Vil du slette testutgaven av Aldri publisert? Den slettes for alle i virksomheten og kan ikke angres.',
      ),
    ).toBeTruthy();
    expect(head.textContent).not.toMatch(/utkast/i);
    expect(screen.queryByText(/utkast/i)).toBeNull();
  });

  it('resizes the rail with the arrow keys within 320 to 520 px and remembers it', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }));
    const handle = await screen.findByRole('separator', { name: 'Bredde på feltet' });
    act(() => {
      fireEvent.keyDown(handle, { key: 'Home' });
    });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(railMax));
    act(() => {
      fireEvent.keyDown(handle, { key: 'End' });
    });
    expect(handle.getAttribute('aria-valuenow')).toBe(String(railMin));
    expect(storedRailWidth()).toBe(railMin);
  });
});

describe('v3 addresses', () => {
  it('keeps the rail between 320 and 520 px', () => {
    expect(clampRail(100)).toBe(320);
    expect(clampRail(900)).toBe(520);
    expect(clampRail(400)).toBe(400);
  });

  it('keeps Oversikt and folds Historikk, Teknisk and the YAML into the six tabs', () => {
    expect(v3Redirect('ka', 'overview', undefined)).toBeUndefined();
    expect(v3TabOf('overview')).toBe('overview');
    expect(v3Redirect('ka', 'versions', undefined)).toBe('/services/ka/log/changes');
    expect(v3Redirect('ka', 'definition', undefined)).toBe('/services/ka/advanced/config');
    expect(v3Redirect('ka', 'advanced', 'yaml')).toBe('/services/ka/advanced/config');
    expect(v3Redirect('ka', 'setup', undefined)).toBeUndefined();
  });

  it('moves the old Test, Innstillinger, Batch and Miljøer addresses into the six tabs, and leaves a new service on Oversikt', () => {
    expect(v3Redirect('ka', 'test', undefined)).toBe('/services/ka/setup/try');
    expect(v3Redirect('ka', 'settings', undefined)).toBe('/services/ka/advanced/limits');
    expect(v3Redirect('ka', 'batch', undefined)).toBe('/services/ka/quality/batch');
    expect(v3Redirect('ka', 'environments', undefined)).toBe('/services/ka/advanced/environments');
    expect(v3Redirect('new', 'overview', undefined)).toBeUndefined();
  });

  it('sends an old batch run to its run under Kvalitet, and an old undo link to Utgaver i bruk', () => {
    expect(v3Redirect('ka', 'batch', 'r1')).toBe('/services/ka/quality/batch/r1');
    expect(v3Redirect('ka', 'versions', undefined, 'test', new URLSearchParams('undo=1'))).toBe(
      '/services/ka/advanced/environments',
    );
  });

  it('opens the run drawer for an old log address and Prøv for the old Test address', () => {
    expect(openedFromLink('log', 't1')).toEqual({ run: 't1', try: false });
    expect(openedFromLink('log', 'changes')).toBeUndefined();
    expect(openedFromLink('setup', 'try')).toEqual({ run: undefined, try: true });
    expect(openedFromLink('setup', 'model')).toBeUndefined();
  });

  it('keeps the batch run in the address under Kvalitet', () => {
    const at = locate(
      'ka',
      ['services', 'ka', 'quality', 'batch', 'r1'],
      new URLSearchParams(),
      availableSections({ isNew: false }),
    );
    expect(at.detail).toBe('batch/r1');
    expect(batchRunOf(at.detail)).toEqual({ run: 'r1' });
    expect(batchRunOf('kjoringer')).toBeUndefined();
  });

  it('keeps the I bruk edition and the chosen channel when an old address moves', () => {
    expect(v3Redirect('ka', 'versions', undefined, 'inUse')).toBe(
      '/services/ka/log/changes?edition=in-use',
    );
    expect(v3Redirect('ka', 'channels', 'web', 'inUse')).toBe(
      '/services/ka/advanced/channels/web?edition=in-use',
    );
    expect(v3Redirect('ka', 'channels', 'web')).toBe('/services/ka/advanced/channels/web');
    expect(v3TabOf('log')).toBe('log');
    expect(v3TabOf('versions')).toBe('log');
  });
});

describe('the service page with the new Katalog', () => {
  const v4On = { features: { flags: { tenant: {} } } };

  it('the header has only Publiser with the change count and «…», no «Prøv og spør»', async () => {
    await renderLive('#/services/rapportassistenten/setup', {
      features: { ...v4On.features, quality: { example: true } },
    });
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(within(head).queryByRole('button', { name: 'Prøv og spør' })).toBeNull();
    expect(within(head).queryByRole('button', { name: /ikke publisert/ })).toBeNull();
    const publish = within(head).getByRole('link', { name: 'Publiser' });
    await waitFor(() => expect(publish.querySelector('.ds-badge')).not.toBeNull(), {
      timeout: 12000,
    });
    const description = document.getElementById(publish.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toMatch(/endring(er)? ikke publisert$/);
    expect(
      within(head).getByRole('button', { name: 'Flere valg for Rapportassistenten' }),
    ).toBeTruthy();
  });

  it('the round launcher opens Prøv tjenesten, and closing the panel gives the launcher back focus', async () => {
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    expect(screen.queryByRole('complementary', { name: 'Assistent' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }));
    const rail = await screen.findByRole('complementary', { name: 'Assistent' });
    const tab = within(rail).getByRole('tab', { name: 'Prøv tjenesten' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tab);
    expect(within(rail).getByRole('tab', { name: 'Hjelp med oppsettet' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prøv tjenesten eller få hjelp' })).toBeNull();
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    const launcher = await screen.findByRole('button', { name: 'Prøv tjenesten eller få hjelp' });
    await waitFor(() => expect(document.activeElement).toBe(launcher));
  });

  it('the launcher shows its label on focus', async () => {
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    const launcher = screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' });
    expect(launcher.getAttribute('title')).toBeNull();
    expect(document.querySelector('.v3-launcher-label')).toBeNull();
    act(() => launcher.focus());
    expect(document.querySelector('.v3-launcher-label')?.textContent).toBe(
      'Prøv tjenesten eller få hjelp',
    );
    act(() => launcher.blur());
    expect(document.querySelector('.v3-launcher-label')).toBeNull();
  });

  it('the launcher intro shows until it is dismissed, and stays hidden on a later visit', async () => {
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    const intro = screen.getByRole('note');
    expect(intro.textContent).toBe('Prøv tjenesten her, eller spør om hjelp med oppsettet');
    fireEvent.click(within(intro).getByRole('button', { name: 'Skjul tipset' }));
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    expect(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' })).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('opening the panel hides the launcher intro for good', async () => {
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    expect(screen.getByRole('note')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }));
    const rail = await screen.findByRole('complementary', { name: 'Assistent' });
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    await screen.findByRole('button', { name: 'Prøv tjenesten eller få hjelp' });
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('the launcher is not on the publish page, and Publiser has no count when nothing has changed', async () => {
    await renderLive('#/services/rapportassistenten/setup/publish', v4On);
    await screen.findByRole('heading', { level: 1, name: 'Rapportassistenten' });
    await waitFor(() => expect(document.querySelector('.v3-head')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Prøv tjenesten eller få hjelp' })).toBeNull();
    cleanup();
    await renderLive('#/services/rapportassistenten/setup', v4On);
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    const publish = within(head).getByRole('link', { name: 'Publiser' });
    expect(publish.querySelector('.ds-badge')).toBeNull();
    expect(
      await screen.findByRole('button', { name: 'Prøv tjenesten eller få hjelp' }),
    ).toBeTruthy();
  });
});

describe('the next step after Oppsett', () => {
  it('is Prøv tjenesten before a try, Gå til publisering after, and nothing once published', () => {
    const publishHref = '#/services/ny/setup/publish';
    expect(nextStepOf({ published: false, tried: false, publishHref })).toEqual({ kind: 'try' });
    expect(nextStepOf({ published: false, tried: true, publishHref })).toEqual({
      kind: 'publish',
      href: publishHref,
    });
    expect(nextStepOf({ published: false, tried: true, publishHref: undefined })).toBeUndefined();
    expect(nextStepOf({ published: true, tried: false, publishHref })).toBeUndefined();
  });

  it(
    'a new service ends Oppsett with Prøv tjenesten, which opens the try pane, then with Gå til publisering after a try, like the header',
    { timeout: 30000 },
    async () => {
      await openNeverPublished('neste-steg');
      await serviceTabs();
      const end = await endOfSetup();
      fireEvent.click(within(end).getByRole('button', { name: 'Prøv tjenesten' }));
      const rail = await screen.findByRole('complementary', { name: 'Assistent' });
      expect(
        within(rail).getByRole('tab', { name: 'Prøv tjenesten' }).getAttribute('aria-selected'),
      ).toBe('true');
      fireEvent.change(
        await within(rail).findByRole('textbox', { name: 'Spørsmål til tjenesten' }),
        { target: { value: 'Hva kan du hjelpe med?' } },
      );
      fireEvent.click(within(rail).getByRole('button', { name: 'Send' }));
      const next = await within(await endOfSetup()).findByRole(
        'link',
        { name: 'Gå til publisering' },
        { timeout: 10000 },
      );
      expect(next.getAttribute('href')).toBe('#/services/neste-steg/setup/publish');
      const head = document.querySelector('.v3-head') as HTMLElement;
      expect(
        within(head).getByRole('link', { name: 'Gå til publisering' }).getAttribute('href'),
      ).toBe('#/services/neste-steg/setup/publish');
      expect(
        within(await endOfSetup()).queryByRole('button', { name: 'Prøv tjenesten' }),
      ).toBeNull();
    },
  );

  it('counts a completed trial in the service log as tried', async () => {
    const page = vi.fn(async () => ({ data: [], total: 1, limit: 1, offset: 0 }));
    const api = { serviceTabs: { taskPage: page } } as unknown as ApiClient;
    const { result } = renderHook(() =>
      useTried({ api, tenant: '999888777', id: 'logget', live: true }, true),
    );
    await waitFor(() => expect(result.current).toBe(true));
    expect(page).toHaveBeenCalledWith(
      '999888777',
      { service: 'logget', origin: 'playground', status: 'completed', limit: 1, offset: 0 },
      expect.anything(),
    );
  });

  it('does not count a failed answer as tried, nor ask the log for a service that is not live or needs no next step', async () => {
    const page = vi.fn(async () => ({ data: [], total: 1, limit: 1, offset: 0 }));
    const api = { serviceTabs: { taskPage: page } } as unknown as ApiClient;
    const service = { api, tenant: '999888777', id: 'feilet' };
    triedOnce('feilet', 'failed');
    const draft = renderHook(() => useTried({ ...service, live: false }, true));
    const published = renderHook(() => useTried({ ...service, live: true }, false));
    await act(async () => {});
    expect(draft.result.current).toBe(false);
    expect(published.result.current).toBe(false);
    expect(page).not.toHaveBeenCalled();
  });

  it('moves focus into the try pane from Prøv tjenesten, also when the pane is open, and back to the button when the pane closes', async () => {
    await openNeverPublished('fokus-proving');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    const button = await within(head).findByRole('button', { name: 'Prøv tjenesten' });
    button.focus();
    fireEvent.click(button);
    const rail = await screen.findByRole('complementary', { name: 'Assistent' });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(rail).getByRole('tab', { name: 'Prøv tjenesten' }),
      ),
    );
    button.focus();
    fireEvent.click(button);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(rail).getByRole('tab', { name: 'Prøv tjenesten' }),
      ),
    );
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it('puts focus on the publish step when Gå til publisering at the end of Oppsett opens it', async () => {
    triedOnce('fokus-publisering');
    await openNeverPublished('fokus-publisering');
    await serviceTabs();
    const link = await within(await endOfSetup()).findByRole('link', {
      name: 'Gå til publisering',
    });
    link.focus();
    act(() => {
      window.location.hash = link.getAttribute('href') as string;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    const title = await screen.findByRole('heading', { level: 2, name: /^Publiser / });
    await waitFor(() => expect(document.activeElement).toBe(title));
  });

  it('a published service ends Oppsett with no next step', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    await screen.findByRole('textbox', { name: 'Instruksjoner' }, { timeout: 10000 });
    expect(document.querySelector('.v3-setup-next')).toBeNull();
  });
});
