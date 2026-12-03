// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari, renderLive } from '../../test-utils';
import { clampRail, railMax, railMin, storedRailWidth } from './Rail';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';
import { v3Redirect, v3TabOf } from './tabs';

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

  it('a never-published service has the same six tabs and an honest Oversikt', async () => {
    await openNeverPublished('bare-oversikt', '');
    const tabs = await serviceTabs();
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Oversikt', 'Oppsett', 'Utforming', 'Kvalitet', 'Logg', 'Avansert']);
    await waitFor(() =>
      expect(within(tabs).getByRole('tab', { selected: true }).textContent).toBe('Oversikt'),
    );
    expect(await screen.findByText(/^Ikke publisert ennå\./)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Slik går det' })).toBeNull();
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

  it('a source-rule line in the header list lands on Oppsett with Kildekrav focused, not on Publiser', async () => {
    await renderLive('#/services/rapportassistenten/setup', {
      features: { ...v3On.features, quality: { example: true } },
    });
    await screen.findByRole('button', { name: /endringer? ikke publisert/ }, { timeout: 12000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Krav om kilde' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Krav om kilde' }));
    fireEvent.click(screen.getByRole('button', { name: /endringer? ikke publisert/ }));
    const popover = document.querySelector('.v3-status-pop') as HTMLElement;
    const line = await waitFor(() => {
      const found = [...popover.querySelectorAll('a')].find((l) =>
        l.getAttribute('href')?.endsWith('/setup/source-rule'),
      );
      expect(found).toBeTruthy();
      return found as HTMLAnchorElement;
    });
    window.location.hash = line.getAttribute('href') as string;
    const rules = await waitFor(() => {
      const found = document.getElementById('omrade-guards');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await waitFor(() => expect(rules.contains(document.activeElement)).toBe(true));
    expect(window.location.hash).toBe('#/services/rapportassistenten/setup/source-rule');
    expect(screen.queryByRole('heading', { name: /^Publiser/ })).toBeNull();
  });

  it('Oversikt has no edition switch, and its tabs keep the edition chosen elsewhere', async () => {
    await renderLive('#/services/rapportassistenten/setup?edition=in-use', v3On);
    let tabs = await serviceTabs();
    await screen.findByText('Det brukerne har nå');
    fireEvent.click(within(tabs).getByRole('tab', { name: 'Oversikt' }));
    await waitFor(() => expect(window.location.hash).toBe('#/services/rapportassistenten'));
    await screen.findByRole('region', { name: 'Slik går det' });
    expect(screen.queryByRole('radio', { name: 'I bruk' })).toBeNull();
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
    fireEvent.click(await screen.findByRole('radio', { name: 'I bruk' }));
    await screen.findByText('Det brukerne har nå');
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })).toBeNull();
  });

  it('a closed Prøv rail stays closed across tabs and editions until Prøv opens it', async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    const rail = await screen.findByRole('complementary', { name: 'Prøv og Spør' });
    fireEvent.click(within(rail).getByRole('button', { name: 'Lukk' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'I bruk' }));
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
    fireEvent.click(await screen.findByRole('radio', { name: 'I bruk' }));
    await waitFor(() =>
      expect(window.location.hash).toBe('#/services/rapportassistenten/setup?edition=in-use'),
    );
  });

  it('opens Lagre som oppskrift from the «…» menu as a dialog on the same tab', async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    await renderLive('#/services/rapportassistenten/setup', v3On);
    await serviceTabs();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Flere valg for Rapportassistenten' }),
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Lagre som oppskrift', hidden: true }),
    );
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(window.location.hash).toBe('#/services/rapportassistenten/setup');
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
    expect(v3Redirect('ka', 'environments', undefined)).toBe('/services/ka/advanced/channels');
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
