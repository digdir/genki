// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockFetch } from '../../mock';
import { contrastLevel } from './contrast';
import { studioAt } from './studio.test-utils';

beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

const recording = () => {
  const base = mockFetch();
  const calls: { method: string; path: string; body: unknown; reason: string | null }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, 'http://mock').pathname;
    if (path.includes('/themes'))
      calls.push({
        method: init?.method ?? 'GET',
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
        reason: new Headers(init?.headers).get('change-reason'),
      });
    return base(input, init);
  };
  return { fetch, calls };
};

describe('«Tema» under Utforming', () => {
  it('shows Digdir, the organisation and each service as layers, the organisation first', async () => {
    await studioAt('#/design/theme');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tema' })).toBeTruthy();
    const layers = screen.getByRole('navigation', { name: 'Lag' });
    expect(
      within(layers).getByRole('link', { name: /Digdir.*Standard, kan ikke endres/ }),
    ).toBeTruthy();
    expect(within(layers).getByRole('link', { name: /Rapportassistenten.*Arver/ })).toBeTruthy();
    expect(
      within(layers).getByRole('link', { name: /Kunnskapsassistenten.*5 farger, hjørner 4/ }),
    ).toBeTruthy();
    expect(within(layers).getByRole('link', { current: 'page' }).textContent).toMatch(
      /2 farger endret/,
    );
  });

  it('marks a colour «Endret» once it differs from the layer below, and «Arvet» when set back', async () => {
    await studioAt('#/design/theme');
    const brand = await screen.findByRole('textbox', { name: 'Merke 1' });
    const row = brand.closest('.theme-color') as HTMLElement;
    expect(within(row).getByText('Arvet')).toBeTruthy();
    fireEvent.change(brand, { target: { value: '#7A2E8E' } });
    expect(within(row).getByText('Endret')).toBeTruthy();
    fireEvent.change(brand, { target: { value: '#F45F63' } });
    expect(within(row).getByText('Arvet')).toBeTruthy();
  });

  it('saves the organisation’s layer over the version it showed, with a reason that names what changed', async () => {
    const { fetch, calls } = recording();
    await studioAt('#/design/theme', fetch);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 1' }), {
      target: { value: '#7A2E8E' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText('Lagret i testutgaven')).toBeTruthy();
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.body).toEqual({
      theme: { colors: { accent: '#1A6B3F', neutral: '#1C2A33', brand1: '#7A2E8E' } },
      ifVersion: 1,
    });
    expect(decodeURIComponent(put?.reason ?? '')).toBe('Tema for virksomheten endret: Merke 1');
  });

  it('a failed save after a successful one no longer shows the earlier success', async () => {
    const { fetch } = recording();
    let failPut = false;
    const flaky: typeof globalThis.fetch = async (input, init) => {
      if (failPut && init?.method === 'PUT')
        return new Response(JSON.stringify({ title: 'Failed', detail: 'Lagring feilet' }), {
          status: 500,
          headers: { 'content-type': 'application/problem+json' },
        });
      return fetch(input, init);
    };
    await studioAt('#/design/theme', flaky);
    const brand = await screen.findByRole('textbox', { name: 'Merke 1' });
    fireEvent.change(brand, { target: { value: '#7A2E8E' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText('Lagret i testutgaven')).toBeTruthy();
    failPut = true;
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 1' }), {
      target: { value: '#112233' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText('Lagring feilet')).toBeTruthy();
    expect(screen.queryByText('Lagret i testutgaven')).toBeNull();
  });

  it('saves an app’s layer into its service draft, inheriting what it no longer sets', async () => {
    const base = mockFetch();
    let saved: { definition: { spec: { interface: Record<string, unknown> } } } | undefined;
    const definition = {
      kind: 'Service',
      metadata: { tenant: '999888777', id: 'rapport' },
      spec: { interface: { layout: { version: 1 } } },
    };
    await studioAt('#/design/theme', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, 'http://mock').pathname;
      if (path.endsWith('/services/rapport/draft')) {
        if (init?.method === 'PUT') saved = JSON.parse(String(init.body));
        return Response.json({ definition, files: {}, revision: 3 });
      }
      return base(input, init);
    });
    const layers = await screen.findByRole('navigation', { name: 'Lag' });
    fireEvent.click(within(layers).getByRole('link', { name: /Rapportassistenten/ }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 3' }), {
      target: { value: '#2B5B84' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText(/Lagret i utkastet til tjenesten/)).toBeTruthy();
    expect(saved?.definition.spec.interface).toEqual({
      layout: { version: 1 },
      theme: { colors: { brand3: '#2B5B84' } },
    });
  });

  it('saves a service theme into a new draft when the service has none', async () => {
    const base = mockFetch();
    let saved:
      | { definition: { spec: { interface: Record<string, unknown> } }; revision: number }
      | undefined;
    const definition = {
      kind: 'Service',
      metadata: { tenant: '999888777', id: 'rapport' },
      spec: { interface: { layout: { version: 1 } } },
    };
    await studioAt('#/design/theme', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, 'http://mock').pathname.endsWith('/services/rapport/draft')) {
        if (init?.method === 'PUT') {
          saved = JSON.parse(String(init.body));
          return Response.json({ revision: 1 });
        }
        return Response.json(null);
      }
      if (new URL(url, 'http://mock').pathname.endsWith('/definitions/services/rapport'))
        return Response.json({ latest: { version: 2, definition, files: {} } });
      return base(input, init);
    });
    const layers = await screen.findByRole('navigation', { name: 'Lag' });
    fireEvent.click(within(layers).getByRole('link', { name: /Rapportassistenten/ }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 3' }), {
      target: { value: '#2B5B84' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText(/Lagret i utkastet til tjenesten/)).toBeTruthy();
    expect(saved?.revision).toBe(0);
    expect(saved?.definition.spec.interface).toEqual({
      layout: { version: 1 },
      theme: { colors: { brand3: '#2B5B84' } },
    });
  });

  it('says why when a service theme cannot be saved', async () => {
    const base = mockFetch();
    await studioAt('#/design/theme', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const path = new URL(url, 'http://mock').pathname;
      if (path.endsWith('/services/rapport/draft')) return Response.json(null);
      if (path.endsWith('/definitions/services/rapport'))
        return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } });
      return base(input, init);
    });
    const layers = await screen.findByRole('navigation', { name: 'Lag' });
    fireEvent.click(within(layers).getByRole('link', { name: /Rapportassistenten/ }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 3' }), {
      target: { value: '#2B5B84' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(
      await screen.findByText(
        /Kunne ikke starte et utkast av tjenesten, så temaet ble ikke lagret/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Lagret i utkastet til tjenesten/)).toBeNull();
  });

  it('turns Julepynt on for one service into its draft, off by default and never for the organisation', async () => {
    const base = mockFetch();
    let saved: { definition: { spec: { interface: Record<string, unknown> } } } | undefined;
    const definition = {
      kind: 'Service',
      metadata: { tenant: '999888777', id: 'rapport' },
      spec: { interface: { layout: { version: 1 } } },
    };
    await studioAt('#/design/theme', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, 'http://mock').pathname.endsWith('/services/rapport/draft')) {
        if (init?.method === 'PUT') saved = JSON.parse(String(init.body));
        return Response.json({ definition, files: {}, revision: 3 });
      }
      return base(input, init);
    });
    await screen.findByRole('textbox', { name: 'Aksent' });
    expect(screen.queryByRole('switch', { name: 'Julepynt' })).toBeNull();
    const layers = screen.getByRole('navigation', { name: 'Lag' });
    fireEvent.click(within(layers).getByRole('link', { name: /Rapportassistenten/ }));
    const christmas = await screen.findByRole('switch', { name: 'Julepynt' });
    expect((christmas as HTMLInputElement).checked).toBe(false);
    const save = screen.getByRole('button', { name: 'Lagre tema' });
    fireEvent.click(christmas);
    fireEvent.change(screen.getByLabelText('Til og med'), { target: { value: '2027-01-06' } });
    fireEvent.change(screen.getByLabelText('Til og med'), { target: { value: '' } });
    fireEvent.click(christmas);
    expect(screen.queryByLabelText('Til og med')).toBeNull();
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(christmas);
    fireEvent.change(screen.getByLabelText('Til og med'), { target: { value: '2027-01-06' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText(/Lagret i utkastet til tjenesten/)).toBeTruthy();
    expect(saved?.definition.spec.interface.theme).toEqual({
      decorations: { christmas: true, until: '2027-01-06' },
    });
  });

  it('after saving a service’s theme, points on to publishing the service', async () => {
    const base = mockFetch();
    const definition = {
      kind: 'Service',
      metadata: { tenant: '999888777', id: 'rapport' },
      spec: { interface: { layout: { version: 1 } } },
    };
    await studioAt('#/design/theme?service=rapport', async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, 'http://mock').pathname.endsWith('/services/rapport/draft'))
        return Response.json({ definition, files: {}, revision: 3 });
      return base(input, init);
    });
    const layers = await screen.findByRole('navigation', { name: 'Lag' });
    expect(within(layers).getByRole('link', { current: 'page' }).textContent).toMatch(
      /Rapportassistenten/,
    );
    expect(within(layers).getByText('Tjenester')).toBeTruthy();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 3' }), {
      target: { value: '#2B5B84' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    const next = await screen.findByRole('link', {
      name: 'Publiser Rapportassistenten når dere er klare',
    });
    expect(next.getAttribute('href')).toBe('#/services/rapport/setup/publish');
  });

  it('says so when a service has no theme of its own yet, rather than passing the organisation’s off as it', async () => {
    await studioAt('#/design/theme?service=uten-oppsett', mockFetch());
    expect(
      await screen.findByText(/Tjenesten får sitt eget tema når den er publisert med et oppsett/),
    ).toBeTruthy();
  });

  it('saves a shell size into the layer, and nothing for a field left empty', async () => {
    const { fetch, calls } = recording();
    await studioAt('#/design/theme', fetch);
    const field = await screen.findByRole('spinbutton', { name: 'Venstre panel, px' });
    expect(field.getAttribute('placeholder')).toBe('252');
    fireEvent.change(field, { target: { value: '320' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Lesebredde, px' }), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    expect(await screen.findByText('Lagret i testutgaven')).toBeTruthy();
    const put = calls.find((c) => c.method === 'PUT');
    expect((put?.body as { theme: { shell?: object } }).theme.shell).toEqual({ primaryWidth: 320 });
    expect(decodeURIComponent(put?.reason ?? '')).toBe(
      'Tema for virksomheten endret: Venstre panel, px',
    );
  });

  it('takes a saved organisation theme into use from its test edition with «Ta i bruk»', async () => {
    const { fetch, calls } = recording();
    await studioAt('#/design/theme', fetch);
    expect(screen.queryByRole('button', { name: 'Ta i bruk' })).toBeNull();
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 1' }), {
      target: { value: '#7A2E8E' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ta i bruk' }));
    expect(await screen.findByText('Temaet er i bruk')).toBeTruthy();
    const promote = calls.find((c) => c.path.endsWith('/themes/organisation/promote'));
    expect(promote?.body).toEqual({ ifVersion: 2 });
    expect(decodeURIComponent(promote?.reason ?? '')).toBe('Tema for virksomheten tatt i bruk');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ta i bruk' })).toBeNull());
  });

  it('goes back to an earlier edition of the organisation theme with «Gå tilbake»', async () => {
    const { fetch, calls } = recording();
    await studioAt('#/design/theme', fetch);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 1' }), {
      target: { value: '#7A2E8E' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Ta i bruk' }));
    await screen.findByText('Temaet er i bruk');
    const first = await waitFor(() => {
      const row = screen.getByText('Utgave 1').closest('li') as HTMLElement;
      expect(within(row).queryByText('I bruk')).toBeNull();
      return row;
    });
    fireEvent.click(within(first).getByRole('button', { name: 'Gå tilbake' }));
    expect(await screen.findByText('Utgave 1 er i bruk')).toBeTruthy();
    const rollback = calls.find((c) => c.path.endsWith('/themes/organisation/rollback'));
    expect(rollback?.body).toEqual({ version: 1 });
    expect(decodeURIComponent(rollback?.reason ?? '')).toBe('Gikk tilbake til utgave 1 av temaet');
    const edition = (name: string) =>
      (screen.getByText(name).closest('li') as HTMLElement).textContent;
    await waitFor(() => expect(edition('Utgave 1')).toContain('I bruk'));
    expect(edition('Utgave 2')).toContain('Testutgave');
  });

  it('offers «Gå tilbake» on every edition but the one I bruk, newer ones too', async () => {
    const { fetch, calls } = recording();
    await studioAt('#/design/theme', fetch);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Merke 1' }), {
      target: { value: '#7A2E8E' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre tema' }));
    const back = await screen.findByRole('button', { name: 'Gå tilbake' });
    const row = back.closest('li') as HTMLElement;
    expect(within(row).getByText('Utgave 2')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Gå tilbake' })).toHaveLength(1);
    fireEvent.click(back);
    expect(await screen.findByText('Utgave 2 er i bruk')).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/themes/organisation/rollback'))?.body).toEqual({
      version: 2,
    });
  });

  it('shows the contrast pairs with the labels their ratios earn', async () => {
    await studioAt('#/design/theme');
    const row = (label: string) => screen.getByText(label).closest('li') as HTMLElement;
    await screen.findByText('Tekst på aksent');
    expect(within(row('Tekst på aksent')).getByText('Bestått')).toBeTruthy();
    expect(within(row('Merke 2 på bakgrunnen')).getByText('2,1:1')).toBeTruthy();
    expect(within(row('Merke 2 på bakgrunnen')).getByText('Ikke til tekst')).toBeTruthy();
  });

  it('keeps Digdir’s layer read-only', async () => {
    await studioAt('#/design/theme');
    const layers = await screen.findByRole('navigation', { name: 'Lag' });
    fireEvent.click(within(layers).getByRole('link', { name: /Digdir/ }));
    const accent = await screen.findByRole('textbox', { name: 'Aksent' });
    expect(accent.hasAttribute('readonly')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Lagre tema' })).toBeNull();
  });

  it('reads a pasted theme-builder configuration into the layer', async () => {
    await studioAt('#/design/theme');
    const paste = await screen.findByRole('textbox', { name: 'Fra theme.designsystemet.no' });
    fireEvent.change(paste, {
      target: {
        value: '{"colors":{"main":{"accent":"#2B5B84"},"neutral":"#1C2A33"},"borderRadius":8}',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les inn' }));
    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: 'Aksent' }) as HTMLInputElement).value).toBe(
        '#2B5B84',
      ),
    );
    expect((screen.getByRole('combobox', { name: 'Hjørner' }) as HTMLSelectElement).value).toBe(
      '8',
    );
  });

  it('reads a pasted configuration through the API, so it is held to the same rules', async () => {
    const { fetch, calls } = recording();
    await studioAt('#/design/theme', fetch);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Fra theme.designsystemet.no' }), {
      target: { value: '{"colors":{"accent":"#2B5B84"}}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les inn' }));
    await waitFor(() =>
      expect(
        calls.find((c) => c.path.endsWith('/themes/check') && 'config' in (c.body as object))?.body,
      ).toEqual({ config: { colors: { accent: '#2B5B84' } }, layer: 'organisation' }),
    );
  });

  it('says which colour names a pasted configuration has that genki does not take', async () => {
    await studioAt('#/design/theme');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Fra theme.designsystemet.no' }), {
      target: { value: '{"colors":{"primary":"#2B5B84"}}' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Les inn' }));
    expect(
      await screen.findByText(
        'Ukjent farge: primary. Bruk accent, neutral, brand1, brand2 og brand3.',
      ),
    ).toBeTruthy();
  });
});

describe('theme helpers', () => {
  it('labels a ratio as the theme builder does: 4.5 passes, 3 is large text only, below is not text', () => {
    expect(contrastLevel(6.1)).toBe('passed');
    expect(contrastLevel(4.5)).toBe('passed');
    expect(contrastLevel(3.1)).toBe('largeOnly');
    expect(contrastLevel(2.1)).toBe('notText');
  });
});
