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
      hostnames: [{ hostname: 'rapport.apps.genki.digdir.cloud', environment: 'prod' }],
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
      name: null,
      reason: 'Konsulent i prosjektet',
      createdBy: 'employee:ansattporten:kari',
      createdAt: '2026-12-02T09:00:00Z',
      expiresAt: '2026-12-09T09:00:00Z',
      guestEndsAt: null,
      usedAt: null,
    },
    {
      id: 'inv-2',
      name: 'Per Fagperson',
      reason: 'Skal lese gjennom svarene',
      createdBy: 'employee:ansattporten:kari',
      createdAt: '2026-12-03T09:00:00Z',
      expiresAt: '2026-12-10T09:00:00Z',
      guestEndsAt: null,
      usedAt: null,
    },
  ],
});

const setup = ({ app, notForGuests }: { app?: AppGuestsView; notForGuests?: boolean } = {}) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, {
    clients: [hostedApp],
    features: {
      appLogin: {
        apps: app ? { 'rapport-web': app } : {},
        ...(notForGuests ? { notForGuests } : {}),
      },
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

  it('lets an owner who is not an operator open the app to anyone with BankID or MinID', async () => {
    const { fetch, writes } = setup();
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    const group = await loginChoices();
    const anyone = within(group).getByRole('radio', { name: 'Alle med BankID eller MinID' });
    expect((anyone as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(anyone);
    fireEvent.change(screen.getByLabelText('Spørsmål per dag'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Hvorfor endrer du dette? (vises i loggen)'), {
      target: { value: reasonText },
    });
    fireEvent.click(lastSave());
    expect(await screen.findByRole('heading', { name: 'Gjester' })).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'PUT',
        body: { mode: 'anyone-with-id', guestLimit: { questionsPerDay: 10 } },
        reason: reasonText,
      }),
    ]);
  });

  it('says why guests cannot use the service when the API refuses a guest mode', async () => {
    await renderAt(
      '#/access/services?open=rapportassistenten',
      setup({ notForGuests: true }).fetch,
    );
    const group = await loginChoices();
    fireEvent.click(within(group).getByRole('radio', { name: 'Ansatte og inviterte gjester' }));
    fireEvent.change(screen.getByLabelText('Spørsmål per dag'), { target: { value: '10' } });
    fireEvent.change(screen.getByLabelText('Hvorfor endrer du dette? (vises i loggen)'), {
      target: { value: reasonText },
    });
    fireEvent.click(lastSave());
    expect(
      await screen.findByText(
        'Gjester kan ikke bruke tjenesten fordi den har høy risiko, avgjør noe om personer eller er intern.',
      ),
    ).toBeTruthy();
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

  it('sets how many own documents and megabytes each guest may keep, within 500 and 2000', async () => {
    const { fetch, writes } = setup({ app: withGuests() });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    await loginChoices();
    fireEvent.change(screen.getByLabelText('Egne dokumenter'), { target: { value: '501' } });
    fireEvent.change(screen.getByLabelText('Hvorfor endrer du dette? (vises i loggen)'), {
      target: { value: reasonText },
    });
    fireEvent.click(lastSave());
    expect(screen.getByText('Et helt tall fra 1 til 500.')).toBeTruthy();
    expect(writes).toEqual([]);
    fireEvent.change(screen.getByLabelText('Egne dokumenter'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('MB egne dokumenter'), { target: { value: '100' } });
    fireEvent.click(lastSave());
    await waitFor(() =>
      expect(writes).toEqual([
        expect.objectContaining({
          method: 'PUT',
          url: expect.stringContaining('/clients/rapport-web/login'),
          body: {
            mode: 'invited',
            guestLimit: { questionsPerDay: 50, keptDocuments: 20, keptMegabytes: 100 },
          },
        }),
      ]),
    );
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
    expect(within(ask).queryByRole('button', { name: 'Fjern Siri Holm' })).toBeNull();
    fireEvent.click(within(ask).getByRole('button', { name: 'Ja, fjern gjesten' }));
    await waitFor(() => expect(screen.queryByText('Siri Holm')).toBeNull());
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'DELETE',
        url: expect.stringContaining('/clients/rapport-web/guests/g-siri'),
        reason: 'Prosjektet er over for Siri',
      }),
    ]);
  });

  it('labels an invite by who it is for, and by its reason when it names no one', async () => {
    await renderAt('#/access/services?open=rapportassistenten', setup({ app: withGuests() }).fetch);
    const list = await screen.findByRole('list', { name: 'Åpne invitasjoner' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows[0]?.textContent).toContain('Konsulent i prosjektet');
    expect(rows[1]?.textContent).toContain('Per Fagperson');
    expect(rows[1]?.textContent).not.toContain('Skal lese gjennom svarene');
  });

  it('confirms revoking an invite with a label other than the button that opened it', async () => {
    const { fetch, writes } = setup({ app: withGuests() });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Trekk tilbake invitasjonen «Per Fagperson»' }),
    );
    const ask = screen.getByRole('group', { name: 'Trekke tilbake invitasjonen «Per Fagperson»?' });
    expect(within(ask).queryByRole('button', { name: 'Trekk tilbake' })).toBeNull();
    fireEvent.change(within(ask).getByLabelText('Begrunnelse'), {
      target: { value: 'Per skal ikke være med likevel' },
    });
    fireEvent.click(within(ask).getByRole('button', { name: 'Ja, trekk tilbake' }));
    await waitFor(() => expect(screen.queryByText('Per Fagperson')).toBeNull());
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'DELETE',
        url: expect.stringContaining('/clients/rapport-web/invites/inv-2'),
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

  it('sends who an invite is for apart from its reason, and shows a new invite link once', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { fetch, writes } = setup({ app: withGuests() });
    await renderAt('#/access/services?open=rapportassistenten', fetch);
    await screen.findByRole('list', { name: 'Gjester' });
    fireEvent.click(screen.getByRole('button', { name: 'Inviter' }));
    expect((screen.getByLabelText('Gyldig i (dager)') as HTMLInputElement).value).toBe('7');
    fireEvent.change(screen.getByLabelText('Navn på gjesten (valgfritt)'), {
      target: { value: 'Eva Ekstern' },
    });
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
      /^https:\/\/rapport-web\.apps\.genki\.digdir\.cloud\/auth\/login\?invite=/,
    );
    expect(screen.getByText('Lenken vises bare nå og virker én gang')).toBeTruthy();
    expect(writes).toEqual([
      expect.objectContaining({
        method: 'POST',
        body: { expiresInDays: 3, name: 'Eva Ekstern', guestEndsAt: '2027-01-31' },
        reason: 'Ekstern fagperson i høringen',
      }),
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Kopier' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link.value));
    fireEvent.click(screen.getByRole('button', { name: 'Ferdig' }));
    expect(screen.queryByLabelText('Invitasjonslenke')).toBeNull();
    expect(await screen.findByText('Eva Ekstern')).toBeTruthy();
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
