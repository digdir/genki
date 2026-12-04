// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { AppGuestsView } from '../api/app-login';
import { mockAnsattporten } from '../auth';
import { mockFetch } from '../mock';
import { kari, renderAt } from '../test-utils';
import type { ClientView } from '../types';

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const hostedApp: ClientView = {
  definition: {
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant: '999888777', id: 'rapport-web' },
    spec: {
      service: 'rapportassistenten',
      kind: 'browser',
      channels: ['openai'],
      allowedOrigins: [],
      hosted: true,
      hostnames: [{ hostname: 'rapport.apps.genki-test.digdir.cloud', environment: 'prod' }],
    },
  },
  version: 1,
  updatedAt: '2026-11-01T10:00:00Z',
  updatedBy: 'platform:hostnames',
  deliveries: [],
};

const withGuests = (): AppGuestsView => ({
  mode: 'invited',
  guestLimit: { questionsPerDay: 50 },
  guests: [
    {
      id: 'g-siri',
      name: 'Siri Holm',
      addedAt: '2026-11-20T10:00:00Z',
      endsAt: '2026-12-31T23:59:59.000Z',
    },
    { id: 'g-anon', name: null, addedAt: '2026-11-27T08:30:00Z', endsAt: null },
  ],
  invites: [
    {
      id: 'inv-1',
      reason: 'Konsulent i prosjektet',
      createdBy: 'employee:ansattporten:kari',
      createdAt: '2026-12-02T09:00:00Z',
      expiresAt: '2026-12-09T09:00:00Z',
      guestEndsAt: null,
      usedAt: null,
    },
  ],
});

const setup = ({
  app,
  operator = false,
  apiOperator = operator,
}: { app?: AppGuestsView; operator?: boolean; apiOperator?: boolean } = {}) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, {
    clients: [hostedApp],
    features: {
      appLogin: { apps: app ? { 'rapport-web': app } : {}, operator: apiOperator },
      platformStatus: { operator },
    },
  });
  const writes: { url: string; method: string; body: unknown; reason: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET')
      writes.push({
        url: String(input),
        method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        reason: decodeURIComponent(new Headers(init?.headers).get('change-reason') ?? ''),
      });
    return base(input, init);
  };
  return { fetch, writes };
};

const loginChoices = () => screen.findByRole('group', { name: 'Hvem kan logge inn' });
const lastSave = () =>
  screen.getAllByRole('button', { name: 'Lagre endringene' }).at(-1) as HTMLElement;
const reasonText = 'Gjester fra prosjektet skal prøve appen';

describe('Tilgang: hvem kan logge inn i appen', () => {
  it('shows the four login choices for a service with a hosted app', async () => {
    await renderAt('#/access/services?open=rapportassistenten', setup().fetch);
    const group = await loginChoices();
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.getAttribute('value'))).toEqual([
      'organisation',
      'invited',
      'anyone-with-id',
      'open',
    ]);
    expect(
      (within(group).getByRole('radio', { name: 'Bare egne ansatte' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(within(group).getByRole('radio', { name: 'Ansatte og inviterte gjester' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Gjester' })).toBeNull();
  });

  it('shows no login choices for a service without a hosted app', async () => {
    await renderAt('#/access/services?open=rapportassistenten');
    await screen.findByRole('group', { name: 'Hvem kan bruke Rapportassistenten?' });
    expect(screen.queryByRole('group', { name: 'Hvem kan logge inn' })).toBeNull();
  });

  it('keeps «Alle med BankID eller MinID» disabled for someone who is not an operator', async () => {
    await renderAt('#/access/services?open=rapportassistenten', setup().fetch);
    const group = await loginChoices();
    const anyone = within(group).getByRole('radio', { name: 'Alle med BankID eller MinID' });
    expect((anyone as HTMLInputElement).disabled).toBe(true);
    expect(within(group).getByText('En operatør i Digdir slår dette på')).toBeTruthy();
  });

  it('lets an operator choose «Alle med BankID eller MinID»', async () => {
    await renderAt('#/access/services?open=rapportassistenten', setup({ operator: true }).fetch);
    const group = await loginChoices();
    await waitFor(() =>
      expect(
        (
          within(group).getByRole('radio', {
            name: 'Alle med BankID eller MinID',
          }) as HTMLInputElement
        ).disabled,
      ).toBe(false),
    );
  });

  it('shows «Åpen uten innlogging» as not available', async () => {
    await renderAt('#/access/services?open=rapportassistenten', setup().fetch);
    const group = await loginChoices();
    const open = within(group).getByRole('radio', { name: 'Åpen uten innlogging' });
    expect((open as HTMLInputElement).disabled).toBe(true);
    expect(within(group).getByText('Ikke tilgjengelig ennå')).toBeTruthy();
  });

  it('asks for a guest limit before it saves guests, and sends the reason with it', async () => {
    const { fetch, writes } = setup();
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    const group = await loginChoices();
    fireEvent.click(within(group).getByRole('radio', { name: 'Ansatte og inviterte gjester' }));
    fireEvent.change(screen.getByLabelText('Hvorfor endrer du dette? (vises i loggen)'), {
      target: { value: reasonText },
    });
    const save = lastSave();
    fireEvent.click(save);
    expect(screen.getByText('Fyll inn minst én grense.')).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.change(screen.getByLabelText('Spørsmål per dag'), { target: { value: '1001' } });
    fireEvent.click(save);
    expect(screen.getByText('Et helt tall fra 1 til 1000.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Spørsmål per dag'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('Kroner per dag'), { target: { value: '25' } });
    fireEvent.click(save);
    expect(await screen.findByRole('heading', { name: 'Gjester' })).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'PUT',
        url: expect.stringContaining('/clients/rapport-web/login'),
        body: { mode: 'invited', guestLimit: { questionsPerDay: 40, krPerDay: 25 } },
        reason: reasonText,
      }),
    ]);
  });

  it('says an operator must approve when the API refuses «Alle med BankID eller MinID»', async () => {
    const { fetch } = setup({ operator: true, apiOperator: false });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    const group = await loginChoices();
    const anyone = within(group).getByRole('radio', { name: 'Alle med BankID eller MinID' });
    await waitFor(() => expect((anyone as HTMLInputElement).disabled).toBe(false));
    fireEvent.click(anyone);
    fireEvent.change(screen.getByLabelText('Spørsmål per dag'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Hvorfor endrer du dette? (vises i loggen)'), {
      target: { value: reasonText },
    });
    fireEvent.click(lastSave());
    expect(await screen.findByText('Krever godkjenning fra en operatør')).toBeTruthy();
  });

  it('lists guests with their end date and removes one after confirming', async () => {
    const { fetch, writes } = setup({ app: withGuests() });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    const list = await screen.findByRole('list', { name: 'Gjester' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.textContent).toContain('Siri Holm');
    expect(rows[0]?.textContent).toMatch(/Slutter 31\. desember 2026/);
    expect(rows[1]?.textContent).toContain('Uten navn');
    expect(rows[1]?.textContent).toContain('Ingen sluttdato');
    expect(screen.getByText('Konsulent i prosjektet')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Fjern Siri Holm' }));
    expect(
      screen.getByText('Fjerne Siri Holm? Det genki har lagret om gjesten, slettes.'),
    ).toBeTruthy();
    expect(writes).toEqual([]);
    const ask = screen.getByRole('group', {
      name: 'Fjerne Siri Holm? Det genki har lagret om gjesten, slettes.',
    });
    fireEvent.change(within(ask).getByLabelText('Begrunnelse'), {
      target: { value: 'Prosjektet er over for Siri' },
    });
    fireEvent.click(within(ask).getByRole('button', { name: 'Fjern Siri Holm' }));
    await waitFor(() => expect(screen.queryByText('Siri Holm')).toBeNull());
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'DELETE',
        url: expect.stringContaining('/clients/rapport-web/guests/g-siri'),
        reason: 'Prosjektet er over for Siri',
      }),
    ]);
  });

  it('changes a guest end date and can clear it', async () => {
    const { fetch, writes } = setup({ app: withGuests() });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    await screen.findByRole('list', { name: 'Gjester' });
    fireEvent.click(screen.getByRole('button', { name: 'Endre sluttdato for Siri Holm' }));
    expect((screen.getByLabelText('Sluttdato') as HTMLInputElement).value).toBe('2026-12-31');
    fireEvent.click(screen.getByRole('button', { name: 'Fjern sluttdato' }));
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Siri blir med videre' },
    });
    fireEvent.click(lastSave());
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: 'PUT', body: { endsAt: null } });
  });

  it('shows a new invite link once', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { fetch, writes } = setup({ app: withGuests() });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    await screen.findByRole('list', { name: 'Gjester' });
    fireEvent.click(screen.getByRole('button', { name: 'Inviter' }));
    expect((screen.getByLabelText('Gyldig i (dager)') as HTMLInputElement).value).toBe('7');
    fireEvent.change(screen.getByLabelText('Gyldig i (dager)'), { target: { value: '31' } });
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Ekstern fagperson i høringen' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lag lenke' }));
    expect(await screen.findByText('Fra 1 til 30 dager.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Gyldig i (dager)'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Gjest til (valgfritt)'), {
      target: { value: '2027-01-31' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lag lenke' }));
    const link = (await screen.findByLabelText('Invitasjonslenke')) as HTMLInputElement;
    expect(link.value).toMatch(
      /^https:\/\/rapport-web\.apps\.genki-test\.digdir\.cloud\/auth\/login\?invite=/,
    );
    expect(screen.getByText('Lenken vises bare nå og virker én gang')).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'POST',
        body: { expiresInDays: 3, guestEndsAt: '2027-01-31' },
        reason: 'Ekstern fagperson i høringen',
      }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Kopier' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link.value));
    fireEvent.click(screen.getByRole('button', { name: 'Ferdig' }));
    expect(screen.queryByLabelText('Invitasjonslenke')).toBeNull();
    expect(await screen.findByText('Ekstern fagperson i høringen')).toBeTruthy();
  });

  it('shows the login choices in English when the portal is in English', async () => {
    const auth = mockAnsattporten(kari);
    await auth.login();
    window.location.hash = '#/access/services?open=rapportassistenten';
    render(<App auth={auth} fetch={setup().fetch} languages={['en-GB']} />);
    const group = await screen.findByRole('group', { name: 'Who can sign in' });
    expect(within(group).getByRole('radio', { name: 'Own employees only' })).toBeTruthy();
    expect(within(group).getByRole('radio', { name: 'Anyone with BankID or MinID' })).toBeTruthy();
    expect(within(group).getByText('Not available yet')).toBeTruthy();
  });
});
