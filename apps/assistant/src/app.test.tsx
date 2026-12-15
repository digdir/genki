// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fromTemplate, turnOff, withSetting } from '@genai/ui-blocks';
import { LocaleProvider } from '@genai/i18n/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { hostnameOf, inLanguage, isPageLink, showTheme } from './host';
import { browserLogin, type HostLogin } from './login';

document.getAnimations ??= () => [];

const view = {
  hostname: 'ka.example.no',
  tenant: '991825827',
  service: 'klarsprak',
  environment: 'prod',
  name: { nb: 'Klarspråkassistenten', en: 'The plain language assistant' },
  login: {
    issuer: 'https://login.example.no',
    clientId: 'klarsprak-host',
    audience: 'aud-ka',
    altinnResource: 'urn:altinn:resource:ka',
  },
  menu: [
    { label: 'Om', page: 'om' },
    { label: { nb: 'Hjelp', en: 'Help' }, href: 'https://example.no/hjelp' },
  ],
  pages: [{ id: 'om', title: 'Om tjenesten' }],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const genki =
  (routes: Record<string, () => Response>): typeof fetch =>
  async (input) =>
    (routes[String(input)] ?? (() => json({ code: 'host_not_found' }, 404)))();

const memory = () => {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
};

const jwt = (claims: Record<string, unknown>) =>
  `x.${btoa(JSON.stringify(claims)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}.x`;

const browser = (at = 'https://ka.example.no/') => {
  const went: string[] = [];
  const storage = memory();
  const location = { url: new URL(at) };
  const signIn = (login: HostLogin) =>
    browserLogin({
      ...login,
      fetch: (input, init) => globalThis.fetch(input, init),
      storage,
      location: () => location.url,
      navigate: (to) => went.push(to),
    });
  return { went, storage, location, signIn };
};

const draw = (
  path: string,
  fetcher: typeof fetch,
  locale: 'nb' | 'en' = 'nb',
  signIn = browser().signIn,
) =>
  render(
    <LocaleProvider preference={locale}>
      <App hostname="ka.example.no" path={path} signIn={signIn} fetcher={fetcher} />
    </LocaleProvider>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  delete document.documentElement.dataset.colorScheme;
  document.head.querySelectorAll('[data-genki-theme]').forEach((e) => e.remove());
});

describe('the assistant host', () => {
  it('draws only the service’s name above the sign-in, and no menu: the pages are in the profile menu after login', async () => {
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json(view) }));

    const name = await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    expect(name.getAttribute('href')).toBe('/');
    expect(screen.getByRole('banner').textContent).toBe('Klarspråkassistenten');
    expect(screen.queryByRole('group', { name: 'Språk / Language' })).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Om' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Hjelp' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Logg inn' })).toBeTruthy();
  });

  it('loads the service’s theme from its own origin after Designsystemet’s default, and its colour scheme', async () => {
    const hash = 'a'.repeat(64);
    const theme = { css: `/v1/themes/${hash}.css`, colorScheme: 'dark' };
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }) }));

    await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    const link = document.head.querySelector('link[data-genki-theme]');
    expect(link?.getAttribute('href')).toBe(`/api/v1/themes/${hash}.css`);
    expect(document.documentElement.dataset.colorScheme).toBe('dark');
  });

  it('follows a changed theme scheme when the person never chose one', async () => {
    localStorage.setItem('assistant.colorScheme', 'dark');
    localStorage.setItem('assistant.colorSchemeChosen', 'no');
    document.documentElement.dataset.colorScheme = 'dark';
    const theme = { css: null, colorScheme: 'light' };
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }) }));

    await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    expect(document.documentElement.dataset.colorScheme).toBe('light');
  });

  it('goes back to auto when the theme that set dark is gone and the person never chose', async () => {
    localStorage.setItem('assistant.colorScheme', 'dark');
    localStorage.setItem('assistant.colorSchemeChosen', 'no');
    document.documentElement.dataset.colorScheme = 'dark';
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, theme: null }) }));

    await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    expect(document.documentElement.dataset.colorScheme).toBe('auto');
  });

  it('keeps a scheme the person chose when the theme changes, even one the theme had too', async () => {
    localStorage.setItem('assistant.colorScheme', 'dark');
    localStorage.setItem('assistant.colorSchemeChosen', 'yes');
    document.documentElement.dataset.colorScheme = 'dark';
    const theme = { css: null, colorScheme: 'light' };
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }) }));

    await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    expect(document.documentElement.dataset.colorScheme).toBe('dark');
  });

  it('keeps a light or dark scheme stored before themes as the person’s choice', async () => {
    localStorage.setItem('assistant.colorScheme', 'light');
    document.documentElement.dataset.colorScheme = 'light';
    const theme = { css: null, colorScheme: 'dark' };
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }) }));

    await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    expect(document.documentElement.dataset.colorScheme).toBe('light');
    expect(localStorage.getItem('assistant.colorSchemeChosen')).toBe('yes');
  });

  it('keeps «Auto» when the person chose it over a theme that sets dark', async () => {
    localStorage.setItem('assistant.colorScheme', 'auto');
    localStorage.setItem('assistant.colorSchemeChosen', 'yes');
    document.documentElement.dataset.colorScheme = 'auto';
    const theme = { css: null, colorScheme: 'dark' };
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }) }));

    await screen.findByRole('link', { name: 'Klarspråkassistenten' });
    expect(document.documentElement.dataset.colorScheme).toBe('auto');
  });

  it('loads no stylesheet from anywhere but a theme address of the API', () => {
    showTheme({ css: 'https://evil.example/x.css', colorScheme: 'auto' }, document, null);
    showTheme({ css: '/v1/themes/../../x.css', colorScheme: 'auto' }, document, null);
    expect(document.head.querySelector('link[data-genki-theme]')).toBeNull();
  });

  it('writes a theme it is given as text, and leaves it for a theme stylesheet from genki', () => {
    const sha = 'a'.repeat(64);
    showTheme({ css: null, colorScheme: 'auto' }, document, null, ':root { --x: 1; }');
    expect(document.head.querySelector('style[data-genki-theme]')?.textContent).toBe(
      ':root { --x: 1; }',
    );
    showTheme(
      { css: `/v1/themes/${sha}.css`, colorScheme: 'auto' },
      document,
      null,
      ':root { --x: 1; }',
    );
    expect(document.head.querySelector('style[data-genki-theme]')).toBeNull();
    expect(document.head.querySelector('link[data-genki-theme]')?.getAttribute('href')).toBe(
      `/api/v1/themes/${sha}.css`,
    );
  });

  it('asks the person to log in to Genki in one card that names the service, the button last', async () => {
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json(view) }));

    const title = await screen.findByRole('heading', { level: 1, name: 'Logg inn på Genki' });
    const card = title.closest('.ah-signin-card') as HTMLElement;
    expect(
      within(card).getByText('For å bruke Klarspråkassistenten må du logge inn med Ansattporten.'),
    ).toBeTruthy();
    expect(card.lastElementChild?.textContent).toBe('Logg inn');
  });

  it('offers no sign-in where genki names no issuer', async () => {
    const without = { ...view, login: { ...view.login, issuer: null } };
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json(without) }));

    expect(await screen.findByText('Innlogging er ikke satt opp her.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Logg inn' })).toBeNull();
    expect(screen.queryByText('Du kan lese sidene under.')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('follows the person’s language in the service’s texts', async () => {
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json(view) }), 'en');

    expect(await screen.findByRole('link', { name: 'The plain language assistant' })).toBeTruthy();
    expect(screen.getByText(/The plain language assistant/, { selector: 'p' })).toBeTruthy();
  });

  it('keeps a service in one language to it, with no language choice, whatever the browser asks for', async () => {
    const bokmal = { ...view, languages: ['nb'] };
    const langWhenDrawn = new Promise<string>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('.ah-signin-page')) return;
        observer.disconnect();
        resolve(document.documentElement.lang);
      });
      observer.observe(document.body, { subtree: true, childList: true });
    });
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json(bokmal) }), 'en');

    expect(await langWhenDrawn).toBe('nb');
    expect(screen.getByRole('link', { name: 'Klarspråkassistenten' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Logg inn' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Språk / Language' })).toBeNull();
    expect(document.documentElement.lang).toBe('nb');
  });

  it('offers the language choice under «Innstillinger» when the service speaks more than one', async () => {
    history.replaceState(null, '', '/innstillinger');
    const fetcher = signedIn(
      {
        ...nextLayout,
        zones: { ...nextLayout.zones, primary: [{ block: 'threads' }, { block: 'settings' }] },
      },
      { '/api/v1/hosts/ka.example.no': () => json({ ...view, languages: ['nb', 'en'] }) },
    );
    render(
      <LocaleProvider preference="nb">
        <App
          hostname="ka.example.no"
          path="/innstillinger"
          signIn={browser().signIn}
          fetcher={fetcher}
        />
      </LocaleProvider>,
    );

    await screen.findByRole('heading', { level: 1, name: 'Generelt' });
    const rows = [...document.querySelectorAll('.uib-settings-row-title')].map(
      (r) => r.textContent,
    );
    expect(rows).toContain('Språk');
    history.replaceState(null, '', '/');
  });

  it('remembers a scheme picked under «Utseende» as the person’s own choice', async () => {
    history.replaceState(null, '', '/innstillinger');
    const fetcher = signedIn({
      ...nextLayout,
      zones: { ...nextLayout.zones, primary: [{ block: 'threads' }, { block: 'settings' }] },
    });
    render(
      <LocaleProvider preference="nb">
        <App
          hostname="ka.example.no"
          path="/innstillinger"
          signIn={browser().signIn}
          fetcher={fetcher}
        />
      </LocaleProvider>,
    );

    const group = await screen.findByRole('group', { name: 'Utseende' });
    expect(localStorage.getItem('assistant.colorSchemeChosen')).toBe('no');
    fireEvent.click(within(group).getByRole('radio', { name: 'Lyst' }));
    expect(localStorage.getItem('assistant.colorSchemeChosen')).toBe('yes');
    expect(localStorage.getItem('assistant.colorScheme')).toBe('light');
    history.replaceState(null, '', '/');
  });

  it('says there is no assistant on a hostname genki does not know', async () => {
    draw('/', genki({}));

    expect(
      await screen.findByRole('heading', { name: 'Her er det ingen assistent.' }),
    ).toBeTruthy();
  });

  it('draws a page from the menu as Markdown, with raw HTML as text', async () => {
    draw(
      '/om',
      genki({
        '/api/v1/hosts/ka.example.no': () => json(view),
        '/api/v1/hosts/ka.example.no/pages/om': () =>
          json({ id: 'om', title: 'Om tjenesten', body: '# Hvem\n\nVi er <b>Digdir</b>.' }),
      }),
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'Om tjenesten' })).toBeTruthy();
    expect(await screen.findByRole('heading', { level: 2, name: 'Hvem' })).toBeTruthy();
    expect(document.querySelector('article b')).toBeNull();
  });

  it('links a page only to https and mailto addresses, as the menu does', async () => {
    const body = [
      '[Sikker](https://example.no/a) [Usikker](http://example.no/b) [Post](mailto:post@example.no)',
      '[Innlogget](https://kari:hemmelig@example.no/) <http://example.no/c> <https://example.no/d>',
    ].join('\n\n');
    draw(
      '/om',
      genki({
        '/api/v1/hosts/ka.example.no': () => json(view),
        '/api/v1/hosts/ka.example.no/pages/om': () =>
          json({ id: 'om', title: 'Om tjenesten', body }),
      }),
    );

    await screen.findByRole('heading', { level: 1, name: 'Om tjenesten' });
    const hrefs = [...document.querySelectorAll('article a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      'https://example.no/a',
      'mailto:post@example.no',
      'https://example.no/d',
    ]);
    expect(document.querySelector('article')?.textContent).toContain('Usikker');
  });

  it('checks a mailto address in linear time', () => {
    const long = `mailto:${'a@'.repeat(50_000)}`;
    const started = performance.now();
    expect(isPageLink(long)).toBe(false);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('starts no login on a hostname genki does not answer for, such as one opened to another tenant', async () => {
    const asked: string[] = [];
    const notHere: typeof fetch = async (input) => {
      asked.push(String(input));
      return json({ type: 'urn:genai:problem:host-not-found', status: 404 }, 404);
    };
    vi.stubGlobal('fetch', notHere);
    draw('/', notHere);

    expect(
      await screen.findByRole('heading', { name: 'Her er det ingen assistent.' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Logg inn' })).toBeNull();
    expect(asked).toEqual(['/api/v1/hosts/ka.example.no']);
  });

  it('sends the person to the issuer with the host’s client, PKCE and its own callback', async () => {
    const at = browser('https://ka.example.no/?q=1');
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) =>
      String(input) === 'https://login.example.no/.well-known/openid-configuration'
        ? json({
            issuer: 'https://login.example.no',
            authorization_endpoint: 'https://login.example.no/authorize',
            token_endpoint: 'https://login.example.no/token',
          })
        : json({}, 404),
    );
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json(view) }), 'nb', at.signIn);

    fireEvent.click(await screen.findByRole('button', { name: 'Logg inn' }));

    await vi.waitFor(() => expect(at.went).toHaveLength(1));
    const authorize = new URL(at.went[0] ?? '');
    expect(authorize.origin + authorize.pathname).toBe('https://login.example.no/authorize');
    const q = authorize.searchParams;
    expect(q.get('client_id')).toBe('klarsprak-host');
    expect(q.get('redirect_uri')).toBe('https://ka.example.no/auth/callback');
    expect(q.get('resource')).toBe('aud-ka');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(JSON.parse(q.get('authorization_details') ?? '[]')).toEqual([
      { type: 'ansattporten:altinn:resource', resource: 'urn:altinn:resource:ka' },
    ]);
    expect(q.get('code_challenge')).toMatch(/^[\w-]{43}$/);
    const pending = JSON.parse(at.storage.getItem('assistant.klarsprak-host.login') ?? '{}');
    expect(q.get('state')).toBe(pending.state);
    expect(q.get('nonce')).toBe(pending.nonce);
    expect(pending.returnTo).toBe('/?q=1');
  });

  it('draws the service’s layout once the callback has exchanged the code', async () => {
    const at = browser('https://ka.example.no/auth/callback?code=c1&state=s1');
    at.storage.setItem(
      'assistant.klarsprak-host.login',
      JSON.stringify({ state: 's1', verifier: 'v1', nonce: 'n1', returnTo: '/' }),
    );
    const posted: string[] = [];
    const asked: string[] = [];
    const layout = {
      version: 1,
      zones: { primary: [], main: [{ block: 'chat' }], secondary: [] },
      profile: { assistantName: 'Klarspråkassistenten', suggestions: ['Skriv om dette'] },
    };
    const token = jwt({ sub: 'kari', exp: 4_102_444_800 });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push(`${url} ${new Headers(init?.headers).get('authorization') ?? ''}`);
      if (url === '/api/v1/hosts/ka.example.no') return json(view);
      if (url.endsWith('/.well-known/openid-configuration'))
        return json({
          issuer: 'https://login.example.no',
          authorization_endpoint: 'https://login.example.no/authorize',
          token_endpoint: 'https://login.example.no/token',
        });
      if (url === 'https://login.example.no/token') {
        posted.push(String(init?.body));
        return json({ access_token: token, id_token: jwt({ nonce: 'n1', name: 'Kari Nordmann' }) });
      }
      if (url === '/api/v1/models') return json({ data: [{ id: 'klarsprak__default' }] });
      if (url === '/api/v1/models/klarsprak__default/interface') return json({ layout });
      return json({ data: [] });
    });
    draw('/auth/callback?code=c1&state=s1', globalThis.fetch, 'nb', at.signIn);

    expect(await screen.findByText('Skriv om dette')).toBeTruthy();
    const body = new URLSearchParams(posted[0]);
    expect(body.get('code')).toBe('c1');
    expect(body.get('code_verifier')).toBe('v1');
    expect(body.get('redirect_uri')).toBe('https://ka.example.no/auth/callback');
    expect(asked).toContain(`/api/v1/models Bearer ${token}`);
    expect(screen.getByRole('button', { name: 'Kari Nordmann' })).toBeTruthy();
    expect(at.storage.getItem('assistant.klarsprak-host.login')).toBeNull();
  });

  it('refuses a callback whose state is not the one it sent', async () => {
    const at = browser('https://ka.example.no/auth/callback?code=c1&state=forged');
    at.storage.setItem(
      'assistant.klarsprak-host.login',
      JSON.stringify({ state: 's1', verifier: 'v1', nonce: 'n1', returnTo: '/' }),
    );
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return json({}, 404);
    });
    draw(
      '/auth/callback?code=c1&state=forged',
      genki({ '/api/v1/hosts/ka.example.no': () => json(view) }),
      'nb',
      at.signIn,
    );

    expect(await screen.findByText('Innloggingen mislyktes. Prøv igjen.')).toBeTruthy();
    expect(asked).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Logg ut' })).toBeNull();
  });

  it('sends a visitor on a redirect hostname to the same path on the hostname it names', async () => {
    const went: string[] = [];
    render(
      <LocaleProvider preference="nb">
        <App
          hostname="qa.example.no"
          path="/sider/om?q=1"
          signIn={browser().signIn}
          navigate={(to) => went.push(to)}
          fetcher={genki({
            '/api/v1/hosts/qa.example.no': () =>
              json({ hostname: 'qa.example.no', redirectTo: 'ka.example.no' }),
          })}
        />
      </LocaleProvider>,
    );

    await vi.waitFor(() => expect(went).toEqual(['https://ka.example.no/sider/om?q=1']));
  });

  it('never follows a redirect to something that is not a hostname', async () => {
    const went: string[] = [];
    render(
      <LocaleProvider preference="nb">
        <App
          hostname="qa.example.no"
          path="//evil.example/x"
          signIn={browser().signIn}
          navigate={(to) => went.push(to)}
          fetcher={genki({
            '/api/v1/hosts/qa.example.no': () =>
              json({ hostname: 'qa.example.no', redirectTo: 'evil.example/x?' }),
          })}
        />
      </LocaleProvider>,
    );

    await screen.findByText('Her er det ingen assistent.');
    expect(went).toEqual([]);
  });

  it('signs in through the host’s BFF when it serves one, and comes back to the same address in the same language', async () => {
    const went: string[] = [];
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      asked.push(String(input));
      return json({}, 404);
    });
    render(
      <LocaleProvider preference="nb">
        <App
          hostname="ka.example.no"
          path="/?q=1"
          signIn={browser().signIn}
          navigate={(to) => went.push(to)}
          fetcher={genki({
            '/api/v1/hosts/ka.example.no': () => json(view),
            '/auth/me': () => json({ code: 'signed-out' }, 401),
          })}
        />
      </LocaleProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Logg inn' }));

    expect(went).toEqual(['/auth/login?next=%2F%3Fq%3D1&lang=nb']);
    expect(asked).toEqual([]);
  });

  it('calls genki through the BFF with its CSRF header and no token once the host has signed the person in', async () => {
    const went: string[] = [];
    const asked: { url: string; headers: Headers }[] = [];
    const layout = {
      version: 1,
      zones: { primary: [], main: [{ block: 'chat' }], secondary: [] },
      profile: { assistantName: 'Klarspråkassistenten', suggestions: ['Skriv om dette'] },
    };
    const routes: Record<string, () => Response> = {
      '/api/v1/hosts/ka.example.no': () => json(view),
      '/auth/me': () =>
        json({
          name: 'Kari Nordmann',
          organisation: '991825827',
          organisations: [{ orgNumber: '991825827' }],
          expiresAt: '2026-11-19T18:00:00.000Z',
        }),
      '/api/v1/models': () => json({ data: [{ id: 'klarsprak__default' }] }),
      '/api/v1/models/klarsprak__default/interface': () => json({ layout }),
    };
    const fetcher: typeof fetch = async (input, init) => {
      asked.push({ url: String(input), headers: new Headers(init?.headers) });
      return (routes[String(input)] ?? (() => json({ data: [] })))();
    };
    vi.stubGlobal('fetch', fetcher);
    render(
      <LocaleProvider preference="nb">
        <App
          hostname="ka.example.no"
          path="/"
          signIn={browser().signIn}
          navigate={(to) => went.push(to)}
          fetcher={fetcher}
        />
      </LocaleProvider>,
    );

    expect(await screen.findByText('Skriv om dette')).toBeTruthy();
    const models = asked.find((a) => a.url === '/api/v1/models');
    expect(models?.headers.get('genai-csrf')).toBe('1');
    expect(asked.every((a) => a.headers.get('authorization') === null)).toBe(true);
    expect(asked.some((a) => a.url.includes('openid-configuration'))).toBe(false);

    const menu = document.querySelector<HTMLElement>('.uib-shell-profile-menu');
    expect(menu?.querySelector('a[href="/auth/logout"]')?.textContent).toBe('Logg ut');
    expect(went).toEqual([]);
  });

  const nextLayout = {
    version: 1,
    look: 'next',
    zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
    profile: { assistantName: 'Klarspråkassistenten', suggestions: ['Skriv om dette'] },
  };
  const kari = {
    name: 'Kari Nordmann',
    organisation: '991825827',
    organisations: [{ orgNumber: '991825827' }],
    expiresAt: '2026-11-19T18:00:00.000Z',
  };
  const signedIn = (
    layout: unknown,
    extra: Record<string, () => Response> = {},
    who: Record<string, unknown> = kari,
  ) => {
    const routes: Record<string, () => Response> = {
      '/api/v1/hosts/ka.example.no': () => json(view),
      '/auth/me': () => json(who),
      '/api/v1/models': () => json({ data: [{ id: 'klarsprak__default' }] }),
      '/api/v1/models/klarsprak__default/interface': () => json({ layout }),
      ...extra,
    };
    const fetcher: typeof fetch = async (input) =>
      (routes[String(input)] ?? (() => json({ data: [], conversations: [] })))();
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  };
  const inLanguages = (
    preference: 'nb' | 'en' | null,
    detected: string[],
    languages = ['nb', 'en'],
  ) => {
    const asked: string[] = [];
    const fetcher = signedIn(nextLayout, {
      '/api/v1/hosts/ka.example.no': () => json({ ...view, languages }),
    });
    const watched: typeof fetch = async (input, init) => {
      const language = new Headers(init?.headers).get('accept-language');
      if (language) asked.push(language);
      return fetcher(input, init);
    };
    vi.stubGlobal('fetch', watched);
    render(
      <LocaleProvider initialPreference={preference} detected={detected}>
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={watched} />
      </LocaleProvider>,
    );
    return asked;
  };

  it('shows the app in bokmål when the person chose Norwegian, whatever the browser asks for', async () => {
    const asked = inLanguages('nb', ['en-US', 'en']);

    expect(await screen.findByRole('heading', { name: 'Tråder' })).toBeTruthy();
    expect(screen.queryByText('Threads')).toBeNull();
    expect(document.documentElement.lang).toBe('nb');
    await waitFor(() => expect(asked).toContain('nb'));
    expect(asked).not.toContain('en');
  });

  it('starts in the service’s first language until the person chooses, whatever the browser asks for', async () => {
    inLanguages(null, ['en-US', 'en']);

    expect(await screen.findByRole('heading', { name: 'Tråder' })).toBeTruthy();
  });

  it('starts in English for a service that lists English first', async () => {
    inLanguages(null, ['nb-NO'], ['en', 'nb']);

    expect(await screen.findByRole('heading', { name: 'Threads' })).toBeTruthy();
  });

  it('shows the app in English when the person chose English, and asks genki in English', async () => {
    const asked = inLanguages('en', ['nb-NO']);

    expect(await screen.findByRole('heading', { name: 'Threads' })).toBeTruthy();
    await waitFor(() => expect(asked).toContain('en'));
    expect(asked).not.toContain('nb');
  });

  const menuEntries = () =>
    [...document.querySelectorAll('.uib-shell-profile-menu li')].map((li) => li.textContent);

  describe('when the sign-in ends while the assistant is open', () => {
    const draftKey = 'assistant.klarsprak.signedOutDraft';
    const kept = () =>
      JSON.parse(sessionStorage.getItem(draftKey) ?? 'null') as {
        owner: string;
        savedAt: number;
        text: string;
      } | null;
    const keep = (owner: string, text: string, savedAt = Date.now()) =>
      sessionStorage.setItem(draftKey, JSON.stringify({ owner, savedAt, text }));
    const kariSignedIn = { ...kari, person: 'person-kari' };
    const olaSignedIn = { ...kari, name: 'Ola Nordmann', person: 'person-ola' };
    const signedOutProblem = () =>
      new Response(
        JSON.stringify({ type: 'urn:genai:problem:signed-out', code: 'signed-out', status: 401 }),
        { status: 401, headers: { 'content-type': 'application/problem+json' } },
      );
    const stored = {
      conversation: { id: 't-old', topic: 'En gammel tråd', tags: [], created: 1 },
      messages: [
        { id: 'q', role: 'user', text: 'Hva er fast?', created: 1, chunks: [] },
        {
          id: 'a',
          role: 'assistant',
          text: 'Rapporteringen er fast [1].',
          created: 2,
          chunks: [],
          sources: [
            {
              index: 1,
              title: 'Tildelingsbrev 2022',
              document_id: 'kudos::d1',
              excerpts: [{ chunk_id: 'c1', text: 'Rapporteringen skjer hvert år.' }],
            },
          ],
        },
      ],
    };
    const model = {
      id: 'klarsprak__default',
      _service: 'klarsprak',
      _service_title: 'Klarspråk',
      _pickable: true,
      _chat: true,
      _datasets: [{ tenant: '991825827', 'dataset-config-key': 'kudos', filters: [] }],
    };
    const session = (
      layout: unknown,
      refused: (url: string) => boolean = () => true,
      who: Record<string, unknown> = kariSignedIn,
      refusal: () => Response = signedOutProblem,
    ) => {
      let ended = false;
      const genkiAnswers = signedIn(layout, {}, who);
      const fetcher: typeof fetch = async (input) => {
        const url = String(input);
        if (ended && url.startsWith('/api/') && !url.startsWith('/api/v1/hosts/') && refused(url))
          return refusal();
        if (url === '/api/v1/models') return json({ data: [model] });
        if (url === '/api/api/datasets') return json({ datasets: [] });
        if (url === '/api/api/conversations/t-old') return json(stored);
        if (url === '/api/api/conversations') return json({ conversation: { id: 't-new' } });
        if (url.startsWith('/api/api/conversations?'))
          return json({
            conversations: [{ id: 't-old', topic: 'En gammel tråd', tags: [], created: 1 }],
          });
        return genkiAnswers(input);
      };
      vi.stubGlobal('fetch', fetcher);
      return {
        fetcher,
        end: () => {
          ended = true;
        },
      };
    };
    const open = (fetcher: typeof fetch, went: string[] = []) =>
      render(
        <LocaleProvider preference="nb">
          <App
            hostname="ka.example.no"
            path={`${location.pathname}${location.search}`}
            signIn={browser().signIn}
            navigate={(to) => went.push(to)}
            fetcher={fetcher}
          />
        </LocaleProvider>,
      );
    const questionField = /^(Still et spørsmål|Spør videre|Spørsmål til .*)$/;
    const askingLayout = fromTemplate('knowledge-assistant-next').layout;
    const signedOutShown = async () => {
      expect(await screen.findByRole('heading', { name: 'Du er logget ut' })).toBeTruthy();
      expect(screen.queryByRole('textbox', { name: questionField })).toBeNull();
      expect(screen.getAllByRole('main')).toHaveLength(1);
    };

    afterEach(() => {
      sessionStorage.clear();
      history.replaceState(null, '', '/');
    });

    it('says so on a question, keeps the question unsent and gives it back after the next login', async () => {
      history.replaceState(null, '', '/?t=t-old');
      const went: string[] = [];
      const { fetcher, end } = session(askingLayout);
      open(fetcher, went);
      await screen.findByText('Hva er fast?');
      const field = await screen.findByRole('textbox', { name: questionField });
      await screen.findByRole('button', { name: 'Send spørsmålet' });
      fireEvent.change(field, { target: { value: 'Når er fristen?' } });
      end();
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));

      await signedOutShown();
      expect(screen.queryByText(/Ingen tilgang/)).toBeNull();
      await waitFor(() =>
        expect(kept()).toMatchObject({ owner: 'person-kari', text: 'Når er fristen?' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Logg inn igjen' }));
      expect(went).toEqual(['/auth/login?next=%2F%3Ft%3Dt-old&lang=nb']);

      cleanup();
      open(session(askingLayout).fetcher);
      const back = await screen.findByRole('textbox', { name: questionField });
      expect((back as HTMLTextAreaElement).value).toBe('Når er fristen?');
      expect(sessionStorage.getItem(draftKey)).toBeNull();
    });

    const fieldAfterLogin = async (who: Record<string, unknown>) => {
      open(session(askingLayout, () => true, who).fetcher);
      await screen.findByRole('button', { name: who.name as string });
      return (await screen.findByRole('textbox', { name: questionField })) as HTMLTextAreaElement;
    };

    it('gives a kept question back only to the same person, and deletes it for anyone else', async () => {
      keep('person-kari', 'Et spørsmål om lønn');
      const ola = await fieldAfterLogin(olaSignedIn);
      expect(ola.value).toBe('');
      expect(sessionStorage.getItem(draftKey)).toBeNull();

      cleanup();
      sessionStorage.setItem(draftKey, JSON.stringify({ savedAt: Date.now(), text: 'Uten eier' }));
      const unnamed = await fieldAfterLogin({ ...kari });
      expect(unnamed.value).toBe('');
      expect(sessionStorage.getItem(draftKey)).toBeNull();

      cleanup();
      keep('person-kari', 'Et spørsmål om lønn');
      expect((await fieldAfterLogin(kariSignedIn)).value).toBe('Et spørsmål om lønn');
    });

    it('drops a kept question older than 30 minutes', async () => {
      keep('person-kari', 'Et nyere spørsmål', Date.now() - 29 * 60_000);
      expect((await fieldAfterLogin(kariSignedIn)).value).toBe('Et nyere spørsmål');
      cleanup();
      keep('person-kari', 'Et gammelt spørsmål', Date.now() - 31 * 60_000);
      expect((await fieldAfterLogin(kariSignedIn)).value).toBe('');
      expect(sessionStorage.getItem(draftKey)).toBeNull();
    });

    it('says so when the session has run out and genki answers 401 with no reason', async () => {
      const { fetcher, end } = session(
        askingLayout,
        (url) => url.startsWith('/api/api/conversations?'),
        kariSignedIn,
        () =>
          new Response(
            JSON.stringify({ type: 'about:blank', title: 'Unauthorized', status: 401 }),
            {
              status: 401,
              headers: { 'content-type': 'application/problem+json' },
            },
          ),
      );
      end();
      open(fetcher);

      await signedOutShown();
    });

    it('keeps a question whose answer is refused after its new thread was made', async () => {
      const { fetcher, end } = session(
        askingLayout,
        (url) => !url.startsWith('/api/api/conversations'),
      );
      open(fetcher);
      const field = await screen.findByRole('textbox', { name: questionField });
      await screen.findByRole('button', { name: 'Send spørsmålet' });
      fireEvent.change(field, { target: { value: 'Hva gjelder i år?' } });
      end();
      fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));

      await signedOutShown();
      await waitFor(() => expect(kept()?.text).toBe('Hva gjelder i år?'));
    });

    it('says so when the thread list is refused, and keeps the question being written', async () => {
      keep('person-kari', 'Et utkast');
      const { fetcher, end } = session(askingLayout, (url) =>
        url.startsWith('/api/api/conversations?'),
      );
      end();
      open(fetcher);

      await signedOutShown();
      await waitFor(() => expect(kept()?.text).toBe('Et utkast'));
    });

    it('says so when the assistant’s layout is refused as it loads', async () => {
      const { fetcher, end } = session(askingLayout, (url) => url === '/api/v1/models');
      end();
      open(fetcher);

      await signedOutShown();
    });

    it('says so in place of the document view when the document’s file is refused', async () => {
      history.replaceState(null, '', '/?t=t-old');
      const layout = withSetting(
        turnOff(fromTemplate('knowledge-assistant-next'), 'sources'),
        'document-view',
        'file',
        true,
      ).layout;
      const { fetcher, end } = session(
        { ...layout, profile: { ...layout.profile, corpora: { kudos: {} } } },
        (url) => url.includes('/file'),
      );
      end();
      open(fetcher);
      const footnote = await waitFor(() => {
        const mark = document.querySelector<HTMLElement>('.uib-answer-mark');
        expect(mark).toBeTruthy();
        return mark as HTMLElement;
      });
      const field = screen.getByRole('textbox', { name: questionField });
      fireEvent.change(field, { target: { value: 'Og neste år?' } });
      fireEvent.click(footnote);

      await signedOutShown();
      await waitFor(() => expect(kept()?.text).toBe('Og neste år?'));
    });
  });

  it('draws a next-look assistant with no host header and one main landmark, the reader at the panel’s foot', async () => {
    const fetcher = signedIn(nextLayout);
    render(
      <LocaleProvider preference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Kari Nordmann' })).toBeTruthy();
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Språk / Language' })).toBeNull();
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });

  /** Draws the hosted app with an interface answer, and records every URL it asks for. */
  const interfaceDrawer = () => {
    const asked: string[] = [];
    const drawWith = async (shown: Record<string, unknown>) => {
      const fetcher = signedIn(nextLayout, {
        '/api/v1/models/klarsprak__default/interface': () => json({ layout: nextLayout, ...shown }),
      });
      const recording: typeof fetch = (input, init) => {
        asked.push(String(input));
        return fetcher(input, init);
      };
      vi.stubGlobal('fetch', recording);
      render(
        <LocaleProvider preference="nb">
          <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={recording} />
        </LocaleProvider>,
      );
      await screen.findByRole('button', { name: 'Kari Nordmann' });
    };
    return { asked, drawWith };
  };

  it('draws «Dine dokumenter» only when the interface says the service keeps documents', async () => {
    const { asked, drawWith } = interfaceDrawer();

    await drawWith({});
    expect(screen.queryByRole('heading', { name: 'Dine dokumenter' })).toBeNull();
    expect(asked.some((url) => url.includes('/kept-documents'))).toBe(false);
    cleanup();

    await drawWith({ ownDocuments: { maxBytes: 10_485_760 } });
    expect(await screen.findByRole('heading', { name: 'Dine dokumenter' })).toBeTruthy();
    await waitFor(() => expect(asked.some((url) => url.endsWith('/kept-documents'))).toBe(true));
  });

  it('documents in projects alone draw no «Dine dokumenter» (#1374)', async () => {
    const { asked, drawWith } = interfaceDrawer();

    await drawWith({ projectDocuments: { maxBytes: 10_485_760 } });
    expect(screen.queryByRole('heading', { name: 'Dine dokumenter' })).toBeNull();
    expect(asked.some((url) => url.includes('/kept-documents'))).toBe(false);
  });

  it('a guest lists its «Dine dokumenter» and uploads one, as a person of the organisation does', async () => {
    const stored = [
      { id: 'k1', name: 'Søknad.pdf', mediaType: 'application/pdf', size: 2048, status: 'ready' },
    ];
    const sent: string[] = [];
    const routes = signedIn(
      nextLayout,
      {
        '/api/v1/models/klarsprak__default/interface': () =>
          json({ layout: nextLayout, ownDocuments: { maxBytes: 10_485_760 } }),
      },
      { ...kari, organisation: null, organisations: [], guest: { owner: 'Digdir' } },
    );
    const fetcher: typeof fetch = async (input, init) => {
      if (!String(input).endsWith('/kept-documents')) return routes(input, init);
      sent.push(init?.method ?? 'GET');
      if (init?.method === 'POST') {
        const added = {
          id: 'k2',
          name: 'Vedlegg.pdf',
          mediaType: 'application/pdf',
          size: 8,
          status: 'reading',
        };
        stored.push(added);
        return json(added, 202);
      }
      return json({ data: stored });
    };
    vi.stubGlobal('fetch', fetcher);
    render(
      <LocaleProvider preference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    const section = (await screen.findByRole('heading', { name: 'Dine dokumenter' })).closest(
      'section',
    ) as HTMLElement;
    expect(await within(section).findByText('Søknad.pdf')).toBeTruthy();
    fireEvent.change(section.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(['%PDF-1.7'], 'Vedlegg.pdf', { type: 'application/pdf' })] },
    });
    expect(await within(section).findByText('Vedlegg.pdf')).toBeTruthy();
    await waitFor(() => expect(sent).toContain('POST'));
    expect(within(section).queryByText(/mislyktes/u)).toBeNull();
  });

  it('loads the look stylesheet the interface names from genki, and nothing from anywhere else', async () => {
    const css = `/v1/looks/${'a'.repeat(64)}.css`;
    const drawWith = async (looks: unknown, linked = true) => {
      const fetcher = signedIn(nextLayout, {
        '/api/v1/models/klarsprak__default/interface': () => json({ layout: nextLayout, looks }),
      });
      render(
        <LocaleProvider preference="nb">
          <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
        </LocaleProvider>,
      );
      if (linked)
        fireEvent.load(
          await vi.waitFor(() => {
            const found = document.querySelector<HTMLLinkElement>('link[data-genki-look]');
            if (!found) throw new Error('no look stylesheet yet');
            return found;
          }),
        );
      await screen.findByRole('button', { name: 'Kari Nordmann' });
      const links = [...document.querySelectorAll('link[rel=stylesheet]')].map((l) =>
        l.getAttribute('href'),
      );
      cleanup();
      return links;
    };

    expect(await drawWith({ css, blocks: {} })).toEqual([`/api${css}`]);
    expect(document.querySelector('link[data-genki-look]')).toBeNull();
    expect(await drawWith({ css: 'https://evil.example/x.css', blocks: {} }, false)).toEqual([]);
    expect(await drawWith(null, false)).toEqual([]);
  });

  it('draws the assistant only once the look stylesheet has loaded, in the look’s words', async () => {
    const css = `/v1/looks/${'b'.repeat(64)}.css`;
    const looks = {
      css,
      blocks: { threads: { texts: { nb: { 'threads.heading': 'Mine samtaler' } } } },
    };
    const fetcher = signedIn(nextLayout, {
      '/api/v1/models/klarsprak__default/interface': () => json({ layout: nextLayout, looks }),
    });
    render(
      <LocaleProvider preference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    const link = await vi.waitFor(() => {
      const found = document.querySelector<HTMLLinkElement>('link[data-genki-look]');
      if (!found) throw new Error('no look stylesheet yet');
      return found;
    });
    expect(screen.queryByRole('button', { name: 'Kari Nordmann' })).toBeNull();
    fireEvent.load(link);
    await screen.findByRole('button', { name: 'Kari Nordmann' });
    expect(document.body.textContent).toContain('Mine samtaler');
  });

  it('draws the shell at the sizes the service’s theme sets', async () => {
    const theme = { css: null, colorScheme: 'auto', shell: { primaryWidth: 320 } };
    const fetcher = signedIn(nextLayout, {
      '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }),
    });
    render(
      <LocaleProvider preference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    await screen.findByRole('button', { name: 'Kari Nordmann' });
    expect(
      document
        .querySelector<HTMLElement>('.uib-shell')
        ?.style.getPropertyValue('--uib-shell-primary-width'),
    ).toBe('320px');
  });

  describe('Christmas decorations', () => {
    const drawIn = async (theme: unknown, layout: unknown = nextLayout) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 10, 12));
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
      const fetcher = signedIn(layout, {
        '/api/v1/hosts/ka.example.no': () => json({ ...view, theme }),
        ...(layout === nextLayout
          ? {}
          : {
              '/api/v1/models': () =>
                json({ data: [{ id: 'klarsprak__default', _alias_of: 'klarsprak__default' }] }),
            }),
      });
      render(
        <LocaleProvider preference="nb">
          <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
        </LocaleProvider>,
      );
      await screen.findByRole('button', { name: 'Kari Nordmann' });
      return {
        dressed: document.querySelector('.uib-shell')?.classList.contains('uib-christmas'),
        lights: document.querySelector('.christmas-lights'),
        snow: document.querySelector('.christmas-snow'),
      };
    };
    const plain = { css: null, colorScheme: 'auto', shell: {} };

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('dresses the assistant only when the service turned them on, and not after their end date', async () => {
      expect(await drawIn(null)).toEqual({ dressed: false, lights: null, snow: null });
      cleanup();
      expect(await drawIn(plain)).toEqual({ dressed: false, lights: null, snow: null });
      cleanup();
      const on = await drawIn({ ...plain, decorations: { christmas: true } });
      expect(on.dressed).toBe(true);
      expect(on.lights?.getAttribute('aria-hidden')).toBe('true');
      expect(on.snow).not.toBeNull();
      cleanup();
      expect(
        await drawIn({ ...plain, decorations: { christmas: true, until: '2026-12-09' } }),
      ).toEqual({ dressed: false, lights: null, snow: null });
    });

    const fullApp = fromTemplate('knowledge-assistant-next').layout;
    const lightsAndTrees = () => ({
      main: document.querySelectorAll('.uib-shell-main > .christmas-lights').length,
      panels: [...document.querySelectorAll('.uib-shell-side')].map((side) => [
        side.getAttribute('aria-label'),
        side.querySelectorAll(':scope > .uib-shell-box > .christmas-lights').length,
      ]),
      trees: document.querySelectorAll('.uib-welcome .christmas-tree').length,
      hidden: [...document.querySelectorAll('.christmas-lights, .christmas-tree')].every(
        (element) => element.getAttribute('aria-hidden') === 'true',
      ),
    });

    it('draws the lights on every open panel and a tree in the welcome only while julepynt is shown', async () => {
      await drawIn({ ...plain, decorations: { christmas: true } }, fullApp);
      expect(lightsAndTrees()).toEqual({
        main: 1,
        panels: [
          ['Tråder og filter', 1],
          ['Verktøypanelet', 0],
        ],
        trees: 1,
        hidden: true,
      });
      cleanup();
      await drawIn(plain, fullApp);
      expect(document.querySelectorAll('.christmas-lights, .christmas-tree')).toHaveLength(0);
    });

    it('draws no julepynt after the until date', async () => {
      await drawIn({ ...plain, decorations: { christmas: true, until: '2026-12-09' } }, fullApp);
      expect(document.querySelectorAll('.christmas-lights, .christmas-tree')).toHaveLength(0);
      expect(document.querySelector('.uib-christmas')).toBeNull();
    });

    it('lets no snow fall when the reader prefers reduced motion', async () => {
      vi.stubGlobal(
        'matchMedia',
        (query: string) =>
          ({
            matches: query.includes('prefers-reduced-motion'),
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          }) as unknown as MediaQueryList,
      );
      const on = await drawIn({ ...plain, decorations: { christmas: true } });
      expect(on.dressed).toBe(true);
      expect(on.snow).toBeNull();
    });
  });

  it('draws the reader for a login without a name, named by the organisation the login gave', async () => {
    const fetcher = signedIn(
      nextLayout,
      {},
      {
        ...kari,
        name: null,
        organisations: [{ orgNumber: '991825827', name: 'Digitaliseringsdirektoratet' }],
      },
    );
    render(
      <LocaleProvider initialPreference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Digitaliseringsdirektoratet' })).toBeTruthy();
    expect(screen.queryByRole('banner')).toBeNull();
    expect(menuEntries()).toEqual(['Om', 'Hjelp', 'Logg ut']);
    // Named once, as the reader, not again under it as the organisation.
    const menu = document.querySelector<HTMLElement>('.uib-shell-profile-menu');
    expect(menu?.textContent?.split('Digitaliseringsdirektoratet')).toHaveLength(2);
  });

  it('names the reader «Innlogget» when the login gives neither a name nor an organisation', async () => {
    const fetcher = signedIn(
      nextLayout,
      {},
      {
        ...kari,
        name: null,
        organisation: null,
        organisations: [],
      },
    );
    render(
      <LocaleProvider initialPreference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Innlogget' })).toBeTruthy();
    expect(screen.queryByRole('banner')).toBeNull();
  });

  it('a guest sees the same assistant as an employee, with no guest notice', async () => {
    const layout = fromTemplate('knowledge-assistant-next').layout;
    const fetcher = signedIn(
      layout,
      {
        '/api/v1/models': () =>
          json({ data: [{ id: 'klarsprak__default', _alias_of: 'klarsprak__default' }] }),
      },
      {
        ...kari,
        organisation: null,
        organisations: [],
        guest: { owner: 'Digitaliseringsdirektoratet' },
      },
    );
    render(
      <LocaleProvider initialPreference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    await screen.findByRole('button', { name: 'Kari Nordmann' });
    const panels = [...document.querySelectorAll('.uib-shell-side')].map((side) =>
      side.getAttribute('aria-label'),
    );
    expect(panels).toContain('Tråder og filter');
    expect(document.querySelector('.uib-filter')).toBeTruthy();
    expect(document.querySelector('[id$="-panel-document-view"]')).toBeTruthy();
    expect(screen.queryByText(/gjest/i)).toBeNull();
  });

  it('names the organisation in the profile menu by the name the login gave', async () => {
    const fetcher = signedIn(
      nextLayout,
      {},
      {
        ...kari,
        organisations: [{ orgNumber: '991825827', name: 'Digitaliseringsdirektoratet' }],
      },
    );
    render(
      <LocaleProvider initialPreference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    await screen.findByRole('button', { name: 'Kari Nordmann' });
    const menu = document.querySelector<HTMLElement>('.uib-shell-profile-menu');
    expect(menu?.textContent).toContain('Digitaliseringsdirektoratet');
    expect(menu?.textContent).not.toContain('991825827');
  });

  it('puts the host’s pages and links and «Logg ut» in the profile menu, and no language', async () => {
    const fetcher = signedIn(nextLayout);
    render(
      <LocaleProvider initialPreference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    await screen.findByRole('button', { name: 'Kari Nordmann' });
    expect(menuEntries()).toEqual(['Om', 'Hjelp', 'Logg ut']);
    const menu = document.querySelector<HTMLElement>('.uib-shell-profile-menu');
    expect(menu?.querySelector('a[href="/om"]')).toBeTruthy();
    expect(menu?.querySelector('a[href="https://example.no/hjelp"]')).toBeTruthy();
    expect(menu?.querySelector('a[href="/auth/logout"]')?.textContent).toBe('Logg ut');
    expect(menu?.textContent).toContain('991825827');
  });

  it('offers the language first under «Innstillinger», «Generelt», and switches the service to it', async () => {
    const chosen: (string | null)[] = [];
    history.replaceState(null, '', '/innstillinger');
    const fetcher = signedIn({
      ...nextLayout,
      zones: { ...nextLayout.zones, primary: [{ block: 'threads' }, { block: 'settings' }] },
    });
    render(
      <LocaleProvider initialPreference="nb" onPreferenceChange={(p) => chosen.push(p)}>
        <App
          hostname="ka.example.no"
          path="/innstillinger"
          signIn={browser().signIn}
          fetcher={fetcher}
        />
      </LocaleProvider>,
    );

    await screen.findByRole('heading', { level: 1, name: 'Generelt' });
    const rows = [...document.querySelectorAll('.uib-settings-row-title')].map(
      (r) => r.textContent,
    );
    expect(rows[0]).toBe('Språk');
    const language = screen.getByRole('group', { name: 'Språk' });
    fireEvent.click(within(language).getByRole('radio', { name: 'Engelsk' }));
    expect(chosen).toEqual(['en']);
    expect(await screen.findByRole('heading', { level: 1, name: 'General' })).toBeTruthy();
    history.replaceState(null, '', '/');
  });

  it('loads «Innstillinger» when it is opened and draws it in the reader’s language', async () => {
    history.replaceState(null, '', '/innstillinger');
    const fetcher = signedIn(
      {
        ...nextLayout,
        zones: { ...nextLayout.zones, primary: [{ block: 'threads' }, { block: 'settings' }] },
      },
      { '/api/v1/hosts/ka.example.no': () => json({ ...view, languages: ['nb', 'en'] }) },
    );
    render(
      <LocaleProvider preference="en">
        <App
          hostname="ka.example.no"
          path="/innstillinger"
          signIn={browser().signIn}
          fetcher={fetcher}
        />
      </LocaleProvider>,
    );

    expect(await screen.findByRole('heading', { level: 1, name: 'General' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Language' })).toBeTruthy();
    history.replaceState(null, '', '/');
  });

  it('draws a service in one language in it, with no language under «Innstillinger», for a reader in English', async () => {
    history.replaceState(null, '', '/innstillinger');
    const fetcher = signedIn(
      {
        ...nextLayout,
        zones: { ...nextLayout.zones, primary: [{ block: 'threads' }, { block: 'settings' }] },
      },
      { '/api/v1/hosts/ka.example.no': () => json({ ...view, languages: ['nb'] }) },
    );
    render(
      <LocaleProvider preference="en">
        <App
          hostname="ka.example.no"
          path="/innstillinger"
          signIn={browser().signIn}
          fetcher={fetcher}
        />
      </LocaleProvider>,
    );

    await screen.findByRole('heading', { level: 1, name: 'Generelt' });
    const rows = [...document.querySelectorAll('.uib-settings-row-title')].map(
      (r) => r.textContent,
    );
    expect(rows).not.toContain('Språk');
    expect(screen.queryByRole('group', { name: 'Språk' })).toBeNull();
    history.replaceState(null, '', '/');
  });

  it('puts the host’s menu and «Logg ut» in the profile menu of a classic layout too, with no host header', async () => {
    const fetcher = signedIn({
      version: 1,
      zones: { primary: [], main: [{ block: 'chat' }], secondary: [] },
    });
    render(
      <LocaleProvider preference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    expect(await screen.findByRole('button', { name: 'Kari Nordmann' })).toBeTruthy();
    expect(menuEntries()).toEqual(['Om', 'Hjelp', 'Logg ut']);
    expect(screen.queryByRole('banner')).toBeNull();
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });

  it('offers «Logg ut» in the message when the assistant cannot load, the one way out', async () => {
    const fetcher = signedIn(nextLayout, {
      '/api/v1/models/klarsprak__default/interface': () => json({}, 500),
    });
    render(
      <LocaleProvider preference="nb">
        <App hostname="ka.example.no" path="/" signIn={browser().signIn} fetcher={fetcher} />
      </LocaleProvider>,
    );

    expect(
      await screen.findByText('Assistenten kunne ikke lastes. Prøv igjen om litt.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Logg ut' })).toBeTruthy();
  });

  it('shows the service’s icon in the browser tab', async () => {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.href = '/emblem-felleslosning.svg';
    document.head.append(link);
    const icon = 'data:image/svg+xml;base64,PHN2Zy8+';
    draw('/', genki({ '/api/v1/hosts/ka.example.no': () => json({ ...view, icon }) }));

    await screen.findByRole('button', { name: 'Logg inn' });
    expect(link.getAttribute('href')).toBe(icon);
    link.remove();
  });

  it('draws a page with the way back to the assistant before and after it, and no host header', async () => {
    draw(
      '/om',
      genki({
        '/api/v1/hosts/ka.example.no': () => json(view),
        '/api/v1/hosts/ka.example.no/pages/om': () =>
          json({ id: 'om', title: 'Om tjenesten', body: 'Tekst.' }),
      }),
    );

    await screen.findByRole('heading', { level: 1, name: 'Om tjenesten' });
    const back = screen.getAllByRole('link', { name: 'Tilbake til Klarspråkassistenten' });
    expect(back.map((a) => a.getAttribute('href'))).toEqual(['/', '/']);
    expect(screen.queryByRole('banner')).toBeNull();
  });

  it('offers no sign-in when the BFF has no login set up for the hostname', async () => {
    draw(
      '/',
      genki({
        '/api/v1/hosts/ka.example.no': () => json(view),
        '/auth/me': () => json({ code: 'bff-not-configured' }, 404),
      }),
    );

    expect(await screen.findByText('Innlogging er ikke satt opp her.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Logg inn' })).toBeNull();
  });

  it('draws the layout’s texts in the reader’s language, since the blocks take one wording', () => {
    const layout = {
      version: 1,
      zones: { primary: [], main: [{ block: 'chat', settings: { copy: true } }], secondary: [] },
      profile: {
        assistantName: { nb: 'Klarspråkassistenten', en: 'The plain language assistant' },
        suggestions: [{ nb: 'Skriv om', en: 'Rewrite' }, 'Hei'],
      },
    };
    expect(inLanguage(layout, 'en')).toEqual({
      ...layout,
      profile: { assistantName: 'The plain language assistant', suggestions: ['Rewrite', 'Hei'] },
    });
  });

  it('takes the hostname from the address unless a local run names one', () => {
    const url = new URL('https://ka.example.no/om');
    expect(hostnameOf(url, 'annen.example.no')).toBe('annen.example.no');
    expect(hostnameOf(url, undefined)).toBe('ka.example.no');
  });

  it('sets the size mode on the body, not the root, so 1rem stays 16 px', async () => {
    const fs = (await import(`node:${'fs'}`)) as {
      readFileSync: (path: string, encoding: 'utf8') => string;
    };
    const page = fs.readFileSync('apps/assistant/index.html', 'utf8');
    expect(page).toMatch(/<html[^>]*>/);
    expect(page.match(/<html[^>]*>/)?.[0]).not.toContain('data-size');
    expect(page.match(/<body[^>]*>/)?.[0]).toContain('data-size="md"');
  });
});
