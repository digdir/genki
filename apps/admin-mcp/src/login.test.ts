import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { genkiClient, requireSafeUrl } from './client.js';
import {
  browserLogin,
  codeChallenge,
  devLoginSource,
  loginOptionsFrom,
  sessionToken,
  type LoginOptions,
} from './login.js';

const issuer = 'https://ansattporten.example';

const fakeProvider = (endpoints = issuer, authorize = endpoints) => {
  const exchanges: URLSearchParams[] = [];
  let refreshes = 0;
  const fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/.well-known/openid-configuration'))
      return Response.json({
        authorization_endpoint: `${authorize}/authorize`,
        token_endpoint: `${endpoints}/token`,
      });
    const form = new URLSearchParams(String(init?.body));
    exchanges.push(form);
    if (form.get('grant_type') === 'refresh_token') {
      refreshes += 1;
      return Response.json({ access_token: `refreshed-${refreshes}`, expires_in: 600 });
    }
    return Response.json({ access_token: 'person-token', refresh_token: 'r1', expires_in: 600 });
  }) as typeof globalThis.fetch;
  return { fetch, exchanges };
};

let port = 18765;

const options = (
  provider: ReturnType<typeof fakeProvider>,
  browser: (authorize: URL) => Promise<void> | void,
  extra: Partial<LoginOptions> = {},
): LoginOptions => {
  port += 1;
  return {
    issuer,
    clientId: 'genki-admin-mcp',
    audience: 'digdir:genai',
    altinnResource: 'urn:altinn:resource:digdir-genai-platform-test',
    redirectUri: `http://127.0.0.1:${port}/callback`,
    fetch: provider.fetch,
    timeoutMs: 5_000,
    open: (url) => {
      void browser(new URL(url));
    },
    ...extra,
  };
};

const callbackFor = (authorize: URL, params: Record<string, string>) => {
  const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '');
  for (const [k, v] of Object.entries(params)) callback.searchParams.set(k, v);
  return callback.toString();
};

const approve = async (authorize: URL) => {
  await fetch(
    callbackFor(authorize, { code: 'the-code', state: authorize.searchParams.get('state') ?? '' }),
  );
};

describe('logging in through the browser', () => {
  it('asks for genki with PKCE and a 127.0.0.1 callback, and exchanges the code with the verifier', async () => {
    const provider = fakeProvider();
    let asked: URL | undefined;

    const tokens = await browserLogin(
      options(provider, (authorize) => {
        asked = authorize;
        return approve(authorize);
      }),
    );

    const query = asked?.searchParams;
    expect(query?.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(query?.get('resource')).toBe('digdir:genai');
    expect(query?.get('code_challenge_method')).toBe('S256');
    expect(query?.get('authorization_details')).toContain('digdir-genai-platform-test');
    expect(query?.get('acr_values')).toBeNull();
    const exchange = provider.exchanges[0];
    expect(exchange?.get('code')).toBe('the-code');
    expect(codeChallenge(exchange?.get('code_verifier') ?? '')).toBe(query?.get('code_challenge'));
    expect(tokens).toMatchObject({ accessToken: 'person-token', refreshToken: 'r1' });
  });

  it('asks for an Entra ID login and no Altinn resource when none is configured', async () => {
    const provider = fakeProvider();
    let asked: URL | undefined;
    const settings = options(provider, (authorize) => {
      asked = authorize;
      return approve(authorize);
    });
    delete settings.altinnResource;

    await browserLogin(settings);

    expect(asked?.searchParams.get('acr_values')).toBe('entraid');
    expect(asked?.searchParams.has('authorization_details')).toBe(false);
    expect(asked?.searchParams.get('resource')).toBe('digdir:genai');
  });

  it('listens on both loopback addresses when the registered callback says localhost', async () => {
    const provider = fakeProvider();
    port += 1;
    const own = port;
    const redirectUri = `http://localhost:${own}/callback`;

    const tokens = await browserLogin({
      ...options(provider, async (authorize) => {
        expect(authorize.searchParams.get('redirect_uri')).toBe(redirectUri);
        await fetch(
          `http://127.0.0.1:${own}/callback?code=the-code&state=${authorize.searchParams.get('state') ?? ''}`,
        );
      }),
      redirectUri,
    });

    expect(tokens.accessToken).toBe('person-token');
  });

  it('refuses a token response without an access token', async () => {
    const provider = fakeProvider();
    const empty = {
      ...provider,
      fetch: (async (url: string, init?: RequestInit) =>
        url.endsWith('/token')
          ? Response.json({ token_type: 'Bearer' })
          : provider.fetch(url, init)) as typeof fetch,
    };

    await expect(browserLogin(options(empty, approve))).rejects.toThrow('no access token');
  });

  it('refuses a callback that is not on this machine', async () => {
    await expect(
      browserLogin({ ...options(fakeProvider(), approve), redirectUri: 'https://evil.example/cb' }),
    ).rejects.toThrow(/this machine/);
  });

  it('ignores callbacks from another login and keeps waiting for its own', async () => {
    const provider = fakeProvider();

    const tokens = await browserLogin(
      options(provider, async (authorize) => {
        const stray = await fetch(callbackFor(authorize, { error: 'access_denied', state: 'x' }));
        expect(stray.status).toBe(404);
        await approve(authorize);
      }),
    );

    expect(tokens.accessToken).toBe('person-token');
    expect(provider.exchanges).toHaveLength(1);
  });

  it('refuses a login provider whose endpoints point to another host', async () => {
    const provider = fakeProvider('https://elsewhere.example');

    await expect(browserLogin(options(provider, approve))).rejects.toThrow(/points outside/);
  });

  it('accepts an authorize endpoint on a subdomain of the issuer, as Ansattporten has', async () => {
    const provider = fakeProvider(issuer, 'https://login.ansattporten.example');

    const tokens = await browserLogin(options(provider, approve));

    expect(tokens.accessToken).toBe('person-token');
  });

  it('refuses a host that only ends with the issuer host', async () => {
    const provider = fakeProvider(issuer, 'https://evilansattporten.example');

    await expect(browserLogin(options(provider, approve))).rejects.toThrow(/points outside/);
  });

  it('shows a signed-in page in the browser language that never repeats the code or the state', async () => {
    const pages: {
      language: string;
      status: number;
      headers: Headers;
      body: string;
      state: string;
    }[] = [];
    const visits: Promise<void>[] = [];
    const visit = (language: string) => (authorize: URL) => {
      const done = load(language, authorize);
      visits.push(done);
      return done;
    };
    const load = async (language: string, authorize: URL) => {
      const state = authorize.searchParams.get('state') ?? '';
      const response = await fetch(callbackFor(authorize, { code: 'the-code', state }), {
        headers: { 'accept-language': language },
      });
      pages.push({
        language,
        status: response.status,
        headers: response.headers,
        body: await response.text(),
        state,
      });
    };

    await browserLogin(options(fakeProvider(), visit('nb-NO,nb;q=0.9,en;q=0.8')));
    await browserLogin(options(fakeProvider(), visit('en-GB,en;q=0.9')));
    await Promise.all(visits);

    const nb = pages.find((page) => page.language.startsWith('nb'));
    const en = pages.find((page) => page.language.startsWith('en'));
    expect(pages).toHaveLength(2);
    expect(nb?.status).toBe(200);
    expect(nb?.body).toContain('Du er logget inn');
    expect(en?.body).toContain('You are signed in');
    for (const page of pages) {
      expect(page.body).not.toContain('the-code');
      expect(page.body).not.toContain(page.state);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });

  it('shows a page that says the sign-in was not completed when the provider sends an error', async () => {
    let page = '';
    let visited: Promise<void> | undefined;
    const load = async (authorize: URL) => {
      const response = await fetch(
        callbackFor(authorize, {
          error: 'access_denied',
          state: authorize.searchParams.get('state') ?? '',
        }),
      );
      page = await response.text();
    };
    const settings = options(fakeProvider(), (authorize) => {
      visited = load(authorize);
      return visited;
    });

    await expect(browserLogin(settings)).rejects.toThrow('access_denied');
    await visited;
    expect(page).toContain('Innloggingen ble ikke fullført');
  });

  it('says so when the callback port is busy', async () => {
    const provider = fakeProvider();
    const settings = options(provider, approve);
    const squatter = createServer().listen(Number(new URL(settings.redirectUri).port), '127.0.0.1');
    await new Promise((resolve) => squatter.once('listening', resolve));

    await expect(browserLogin(settings)).rejects.toThrow(/port \d+ is busy/);
    squatter.close();
  });

  it('keeps the token in memory, renews it with the refresh token, and logs in once for parallel calls', async () => {
    const provider = fakeProvider();
    let clock = 0;
    let logins = 0;
    const token = sessionToken(
      options(
        provider,
        (authorize) => {
          logins += 1;
          return approve(authorize);
        },
        { now: () => clock },
      ),
    );

    const [first, second] = await Promise.all([token.get(), token.get()]);
    clock = 10 * 60_000;
    const later = await token.get();
    token.invalidate?.();
    const renewed = await token.get();

    expect([first, second]).toEqual(['person-token', 'person-token']);
    expect(later).toBe('refreshed-1');
    expect(renewed).toBe('refreshed-2');
    expect(logins).toBe(1);
  });

  it('uses the refresh token from each refresh for the next one, as one-time refresh tokens need', async () => {
    const used: string[] = [];
    let issued = 0;
    const provider = fakeProvider();
    const rotating = {
      ...provider,
      fetch: (async (url: string, init?: RequestInit) => {
        const form = new URLSearchParams(String(init?.body));
        if (form.get('grant_type') !== 'refresh_token') return provider.fetch(url, init);
        used.push(form.get('refresh_token') ?? '');
        issued += 1;
        return Response.json({
          access_token: `a${issued}`,
          refresh_token: `r${issued + 1}`,
          expires_in: 120,
        });
      }) as typeof fetch,
    };
    let clock = 0;
    const token = sessionToken(options(rotating, approve, { now: () => clock }));

    await token.get();
    clock += 10 * 60_000;
    await token.get();
    clock += 10 * 60_000;
    await token.get();

    expect(used).toEqual(['r1', 'r2']);
  });
});

describe('login settings from the environment', () => {
  const open = () => undefined;

  it('defaults to production Ansattporten, the API audience, the 5173 callback and no Altinn resource', () => {
    expect(loginOptionsFrom({}, 'the-client', open)).toEqual({
      issuer: 'https://ansattporten.no',
      clientId: 'the-client',
      audience: 'digdir:genai',
      redirectUri: 'http://127.0.0.1:5173/callback',
      open,
    });
  });

  it('takes the issuer and a trimmed Altinn resource from the environment', () => {
    const settings = loginOptionsFrom(
      {
        ANSATTPORTEN_ISSUER: 'https://test.ansattporten.no',
        GENKI_ALTINN_RESOURCE: ' urn:altinn:resource:digdir-genai-platform-test ',
      },
      'the-client',
      open,
    );

    expect(settings.issuer).toBe('https://test.ansattporten.no');
    expect(settings.altinnResource).toBe('urn:altinn:resource:digdir-genai-platform-test');
  });

  it('asks for no Altinn resource when GENKI_ALTINN_RESOURCE is blank', () => {
    expect(loginOptionsFrom({ GENKI_ALTINN_RESOURCE: '  ' }, 'c', open)).not.toHaveProperty(
      'altinnResource',
    );
  });

  it('refuses a login issuer over plain http that is not on this machine', () => {
    expect(() =>
      loginOptionsFrom({ ANSATTPORTEN_ISSUER: 'http://ansattporten.no' }, 'c', open),
    ).toThrow(/https/);
  });
});

describe('where tokens may go', () => {
  it('sends tokens only over https, except to this machine', () => {
    expect(requireSafeUrl('GENKI_API_BASE', 'https://api.genki-test.digdir.cloud/')).toBe(
      'https://api.genki-test.digdir.cloud',
    );
    expect(requireSafeUrl('GENKI_API_BASE', 'http://localhost:8080')).toBe('http://localhost:8080');
    expect(() => requireSafeUrl('GENKI_API_BASE', 'http://genki.example')).toThrow(/https/);
  });

  it('uses the development login only against a local API', () => {
    expect(() => devLoginSource('https://api.genki-test.digdir.cloud')).toThrow(/local API/);
  });

  it('gets a fresh token and retries once when the API says the token is no longer valid', async () => {
    let tokens = 0;
    let calls = 0;
    const client = genkiClient({
      apiBase: 'https://api.genki.test',
      tenant: '991825827',
      token: {
        get: async () => `t${tokens}`,
        invalidate: () => {
          tokens += 1;
        },
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        calls += 1;
        const auth = new Headers(init?.headers).get('authorization');
        return auth === 'Bearer t1'
          ? Response.json({ ok: true })
          : new Response('{}', { status: 401 });
      }) as typeof fetch,
    });

    expect(await client.request('GET', '/me')).toEqual({ ok: true });
    expect(calls).toBe(2);
  });
});
