// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari, renderLive } from '../../test-utils';
import { clampRail, railMax, railMin, storedRailWidth } from './Rail';
import type { DraftChange } from '../services/setup-diff';
import { changeHref, forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';
import { v3Published, v3Redirect, v3ShownTab, v3TabOf } from './tabs';
import { ServiceV3Provider, type ServiceV3Value } from './context';
import { ServiceV3Tabs } from './Frame';
import type { ServiceDefinition } from '../../data/service-definition';

const v3On = { features: { flags: { tenant: { serviceV3: true as const } } } };

const serviceTabs = () => screen.findByRole('tablist', { name: /^Deler av / });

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
});
afterEach(() => {
  cleanup();
  forgetChosenEditions();
  forgetSetupNotices();
});

describe('the service page without the v3 flag', () => {
  it('keeps today’s tabs and header, with no rail', async () => {
    await renderLive('#/services/rapportassistenten');
    const tabs = await screen.findByRole('tablist', { name: /Rapportassistenten/ });
    expect(within(tabs).getByRole('tab', { name: /Oversikt/ })).toBeTruthy();
    expect(within(tabs).queryByRole('tab', { name: 'Logg' })).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
    expect(screen.queryByRole('tablist', { name: /^Deler av / })).toBeNull();
  });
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

  it('a published service keeps Oversikt, Kvalitet and Logg while its version in use is still loading', () => {
    const tabsFor = (service: Pick<ServiceV3Value, 'isNew' | 'inUse' | 'inUseLoading'>) => (
      <ServiceV3Provider value={service as ServiceV3Value}>
        <ServiceV3Tabs
          id="rapportassistenten"
          name="Rapportassistenten"
          current={v3ShownTab('overview', v3Published(service))}
          edition="test"
        />
      </ServiceV3Provider>
    );
    const view = render(tabsFor({ isNew: false, inUse: undefined, inUseLoading: true }));
    const shown = () => {
      const tabs = screen.getByRole('tablist', { name: /^Deler av / });
      return {
        names: within(tabs)
          .getAllByRole('tab')
          .map((tab) => tab.textContent),
        selected: within(tabs).getByRole('tab', { selected: true }).textContent,
      };
    };
    const all = ['Oversikt', 'Oppsett', 'Utforming', 'Kvalitet', 'Logg', 'Avansert'];
    expect(shown()).toEqual({ names: all, selected: 'Oversikt' });
    view.rerender(tabsFor({ isNew: false, inUse: {} as ServiceDefinition, inUseLoading: false }));
    expect(shown()).toEqual({ names: all, selected: 'Oversikt' });
  });

  it('counts a service as published while its version in use loads, and a new one never', () => {
    expect(v3Published({ isNew: false, inUse: undefined, inUseLoading: true })).toBe(true);
    expect(v3Published({ isNew: false, inUse: {}, inUseLoading: false })).toBe(true);
    expect(v3Published({ isNew: false, inUse: undefined, inUseLoading: false })).toBe(false);
    expect(v3Published({ isNew: true, inUse: undefined, inUseLoading: true })).toBe(false);
  });

  it('on Oppsett of a never-published service the header leads to Utforming instead of Publiser', async () => {
    await openNeverPublished('til-utforming');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    const next = await within(head).findByRole('link', { name: 'Gå til utforming' });
    expect(next.getAttribute('href')).toBe('#/services/til-utforming/interface');
    expect(within(head).queryByRole('link', { name: 'Publiser' })).toBeNull();
  });

  it('a never-published service leads to the publish step with Gå til publisering on every tab but Oppsett', async () => {
    await openNeverPublished('publiser-fra-utforming', '/interface');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    const next = await within(head).findByRole('link', { name: 'Gå til publisering' });
    expect(next.getAttribute('href')).toBe('#/services/publiser-fra-utforming/setup/publish');
    expect(within(head).queryByRole('link', { name: 'Publiser' })).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Gå til utforming' })).toBeNull();
  });

  it('a published service has Publiser on Oppsett, never Gå til utforming or Gå til publisering', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(await within(head).findByRole('link', { name: /^Publiser/ })).toBeTruthy();
    expect(within(head).queryByRole('link', { name: 'Gå til utforming' })).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Gå til publisering' })).toBeNull();
  });

  it('Prøv is always in the header, says whether the rail is open, and one click toggles it', async () => {
    await renderLive('#/services/rapportassistenten/quality', v3On);
    await serviceTabs();
    await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    const prøv = screen.getByRole('button', { name: 'Prøv og spør' });
    expect(prøv.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(prøv);
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
    expect(prøv.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(prøv);
    expect(await screen.findByRole('complementary', { name: 'Prøv og Spør' })).toBeTruthy();
    expect(prøv.getAttribute('aria-expanded')).toBe('true');
    expect(window.location.hash).toBe('#/services/rapportassistenten/quality');
  });

  it('the header has the same actions on a never-published service, with deleting tucked into «…»', async () => {
    await openNeverPublished('samme-valg');
    await serviceTabs();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(within(head).getByRole('button', { name: 'Prøv og spør' })).toBeTruthy();
    expect(within(head).queryByRole('button', { name: 'Slett testutgaven' })).toBeNull();
    expect(
      within(head).getByRole('button', { name: 'Flere valg for Aldri publisert' }),
    ).toBeTruthy();
  });

  it('every line in the header list of unpublished changes links to where the change is', async () => {
    await renderLive('#/services/rapportassistenten/setup', {
      features: { ...v3On.features, quality: { example: true } },
    });
    fireEvent.click(
      await screen.findByRole('button', { name: /endringer? ikke publisert/ }, { timeout: 12000 }),
    );
    const items = await waitFor(() => {
      const found = document.querySelectorAll('.v3-status-list li');
      expect(found.length).toBeGreaterThan(0);
      return [...found];
    });
    for (const item of items) expect(item.querySelector('a[href^="#/services/"]')).not.toBeNull();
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
    const rail = await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    fireEvent.click(await screen.findByRole('radio', { name: /^I bruk/ }));
    await screen.findByText('Det brukerne har nå');
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
  });

  it('a closed Prøv rail stays closed across tabs and editions until Prøv opens it', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    const rail = await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    fireEvent.click(await screen.findByRole('radio', { name: /^I bruk/ }));
    await screen.findByText('Det brukerne har nå');
    fireEvent.click(await screen.findByRole('radio', { name: 'Testutgave' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Kvalitet' }));
    await waitFor(() => expect(window.location.hash).toMatch(/\/quality/));
    fireEvent.click(await screen.findByRole('tab', { name: 'Oppsett' }));
    await waitFor(() => expect(window.location.hash).toMatch(/\/setup/));
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv og spør' }));
    expect(await screen.findByRole('complementary', { name: 'Prøv og Spør' })).toBeTruthy();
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
    await screen.findByRole('button', { name: /endringer? ikke publisert/ }, { timeout: 12000 });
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
    const status = await screen.findByRole(
      'button',
      { name: /endringer? ikke publisert/ },
      { timeout: 12000 },
    );
    const count = status.textContent?.match(/\d+/)?.[0];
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
    expect(screen.queryByRole('button', { name: /endringer? ikke publisert/ })).toBeNull();
    const head = document.querySelector('.v3-head') as HTMLElement;
    expect(within(head).getByText('Alt er publisert')).toBeTruthy();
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
    expect(v3Redirect('ka', 'test', undefined)).toBe('/services/ka/setup');
    expect(v3Redirect('ka', 'settings', undefined)).toBe('/services/ka/advanced/limits');
    expect(v3Redirect('ka', 'batch', undefined)).toBe('/services/ka/quality');
    expect(v3Redirect('ka', 'environments', undefined)).toBe('/services/ka/advanced/environments');
    expect(v3Redirect('new', 'overview', undefined)).toBeUndefined();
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

describe('the service page with serviceV4 on', () => {
  const v4On = { features: { flags: { tenant: { serviceV4: true as const } } } };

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
