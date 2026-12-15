/** Sign-in through genki's BFF (ADR 0061): the page holds no token, only the host's session cookie. */
export interface SignedIn {
  name: string | null;
  organisation: string | null;
  organisations: { orgNumber: string; name?: string }[];
  expiresAt: string;
  person?: string;
  /** Set for a guest of the app, with the organisation that owns it. */
  guest?: { owner?: string };
}

export type HostSession =
  | { kind: 'off' }
  | { kind: 'unavailable' }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; who: SignedIn };

export interface HostSignIn {
  /** Whether the host serves the BFF, and who is signed in through it. */
  session(): Promise<HostSession>;
  signInUrl(next: string, lang?: string): string;
  signOutUrl: string;
  /** Headers for every API call from the page, so a state-changing call passes the CSRF check. */
  headers(): Record<string, string>;
  chooseOrganisation(orgNumber: string): Promise<SignedIn>;
}

const isJson = (response: Response) =>
  /^application\/([a-z0-9.+-]*\+)?json\s*(;|$)/i.test(response.headers.get('content-type') ?? '');

const isSignedIn = (body: unknown): body is SignedIn =>
  typeof body === 'object' &&
  body !== null &&
  typeof (body as SignedIn).expiresAt === 'string' &&
  Array.isArray((body as SignedIn).organisations);

export const bffSignIn = (fetcher: typeof fetch = fetch): HostSignIn => ({
  session: async () => {
    const response = await fetcher('/auth/me', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    // Without the BFF the host answers its page here, not JSON.
    if (!isJson(response)) return { kind: 'off' };
    const body: unknown = await response.json().catch(() => undefined);
    if (response.status === 401) return { kind: 'signed-out' };
    if (response.ok && isSignedIn(body)) return { kind: 'signed-in', who: body };
    const code = (body as { code?: unknown } | undefined)?.code;
    if (
      (response.status === 404 && code === 'bff-not-configured') ||
      (response.status === 503 && code === 'login-unavailable')
    )
      return { kind: 'unavailable' };
    return { kind: 'off' };
  },
  signInUrl: (next, lang) =>
    `/auth/login?next=${encodeURIComponent(next)}${lang ? `&lang=${encodeURIComponent(lang)}` : ''}`,
  signOutUrl: '/auth/logout',
  headers: () => ({ 'genai-csrf': '1' }),
  chooseOrganisation: async (orgNumber) => {
    const response = await fetcher('/auth/org', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ organisation: orgNumber }),
    });
    if (!response.ok) throw new Error(`choosing the organisation answered ${response.status}`);
    return (await response.json()) as SignedIn;
  },
});
