// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LocaleProvider } from '@genai/i18n/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from '../../api';
import type { ServiceRequestView } from '../../api/service-requests';
import { RightsProvider } from '../../Shell';
import type { HostnameView, PortalRight } from '../../types';
import { hostnamesIn } from './EnvironmentsSection';
import { ServiceAddress } from './ServiceAddress';
import { ServiceShareRequest } from './ServiceShareRequest';

afterEach(cleanup);

const view = (hostname: string, fields: Partial<HostnameView> = {}): HostnameView => ({
  id: `id-${hostname}`,
  hostname,
  client: 'klarsprak-host',
  environment: 'prod',
  redirectTo: null,
  apex: false,
  assigned: false,
  managed: false,
  state: 'active',
  failure: null,
  records: [],
  checkedAt: null,
  createdAt: '2026-11-25T10:00:00Z',
  ...fields,
});

const request = (fields: Partial<ServiceRequestView> = {}): ServiceRequestView => ({
  id: 'r1',
  type: 'address',
  service: 'klarsprak',
  state: 'pending',
  reason: 'Ber plattformen om en adresse for tjenesten',
  requestedBy: 'employee:test:kari',
  requestedAt: '2026-11-30T10:00:00Z',
  ...fields,
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Sent {
  method: string;
  path: string;
  reason: string;
  body: unknown;
}

const backend = ({
  hostnames = [] as HostnameView[],
  operatorOnly = false,
  requests = [] as ServiceRequestView[],
  environments = undefined as string[] | undefined,
  availableTo = null as '*' | string[] | null,
  addressFailure = undefined as { type: string; message: string } | undefined,
} = {}) => {
  const sent: Sent[] = [];
  let listed = [...requests];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://test');
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;
    if (method !== 'GET')
      sent.push({
        method,
        path: url.pathname,
        reason: decodeURIComponent(new Headers(init?.headers).get('change-reason') ?? ''),
        body,
      });
    const path = url.pathname;
    if (path.endsWith('/address-requests')) {
      if (method === 'GET')
        return json({ operatorOnly, data: listed.filter((r) => r.type === 'address') });
      if (addressFailure)
        return json(
          {
            type: addressFailure.type,
            title: 'Conflict',
            status: 409,
            errors: [{ path: 'service', message: addressFailure.message }],
          },
          409,
        );
      const made = request();
      listed = [made, ...listed];
      return json(made, 201);
    }
    if (path.endsWith('/share-requests')) {
      if (method === 'GET')
        return json({ availableTo, data: listed.filter((r) => r.type === 'share') });
      const made = request({ type: 'share', availableTo: '*' });
      listed = [made, ...listed];
      return json(made, 201);
    }
    if (path.endsWith('/clients'))
      return json({
        clients: [
          {
            definition: {
              apiVersion: 'genai/v1',
              kind: 'Client',
              metadata: { tenant: '991825827', id: 'klarsprak-host' },
              spec: {
                service: 'klarsprak',
                kind: 'browser',
                channels: ['openai'],
                allowedOrigins: [],
                hosted: true,
                hostnames: [],
                ...(environments ? { environments } : {}),
              },
            },
            version: 1,
            updatedAt: '2026-11-25T10:00:00Z',
            updatedBy: 'employee:test:kari',
            deliveries: [],
          },
        ],
      });
    if (path.endsWith('/hostnames') && method === 'GET')
      return json({ client: 'klarsprak-host', hostnames, assigns: true });
    if (path.endsWith('/hostnames'))
      return json(view(String((body as { hostname: string }).hostname)), 201);
    return json({});
  };
  return { api: createApiClient({ baseUrl: '/api', fetch, token: () => 'test' }), sent };
};

const show = (
  node: React.ReactNode,
  { rights = ['manage-services'] as PortalRight[], locale = 'nb' } = {},
) =>
  render(
    <LocaleProvider preference={locale as 'nb' | 'en'}>
      <RightsProvider value={rights}>
        <main>{node}</main>
      </RightsProvider>
    </LocaleProvider>,
  );

const address = (api: ReturnType<typeof backend>['api'], canManage = true) => (
  <ServiceAddress api={api} tenant="991825827" service="klarsprak" hasApp canManage={canManage} />
);

describe('an address in lockdown', () => {
  it.each([
    [
      'urn:genai:problem:address-request-not-needed',
      'not_needed: an operator is not needed',
      'Du kan gi tjenesten en adresse selv nå.',
    ],
    [
      'urn:genai:problem:service-has-address',
      'has_address: the service has an address already',
      'Tjenesten har allerede en adresse.',
    ],
    [
      'urn:genai:problem:other',
      'something: English detail',
      'Vi kunne ikke sende forespørselen. Prøv igjen om litt.',
    ],
  ])(
    'a failed address request shows catalogue text, not the API’s English (%s)',
    async (type, message, text) => {
      const { api } = backend({ operatorOnly: true, addressFailure: { type, message } });
      show(address(api));

      fireEvent.click(await screen.findByRole('button', { name: 'Be om en adresse' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Begrunnelse' }), {
        target: { value: 'Testerne trenger en adresse før pilot' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send forespørselen' }));

      expect((await screen.findByRole('alert')).textContent).toBe(text);
    },
  );

  it('asks the platform for an address with the owner’s reason, and shows the request waiting', async () => {
    const { api, sent } = backend({ operatorOnly: true });
    show(address(api));

    fireEvent.click(await screen.findByRole('button', { name: 'Be om en adresse' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send forespørselen' }));
    expect(sent).toEqual([]);
    fireEvent.change(screen.getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Testerne trenger en adresse før pilot' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send forespørselen' }));

    expect(await screen.findByText(/Plattformens operatører behandler forespørselen/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Få en adresse' })).toBeNull();
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/tenants/991825827/services/klarsprak/address-requests',
        reason: 'Testerne trenger en adresse før pilot',
        body: {},
      },
    ]);
  });

  it('shows why the last request was declined and lets the owner ask again', async () => {
    const { api } = backend({
      operatorOnly: true,
      requests: [
        request({
          state: 'rejected',
          decision: {
            by: 'operator:test:drift',
            at: '2026-11-30T12:00:00Z',
            reason: 'Vent til pilot',
          },
        }),
      ],
    });
    show(address(api));

    expect(
      await screen.findByText('Forespørselen om adresse ble avslått: Vent til pilot'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Be om en adresse' })).toBeTruthy();
  });

  it('offers the address directly outside lockdown', async () => {
    const { api } = backend();
    show(address(api));

    expect(await screen.findByRole('button', { name: 'Få en adresse' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Be om en adresse' })).toBeNull();
  });
});

describe('an own domain', () => {
  it('names the environment the address shows, from those the hosted client may use', async () => {
    const { api, sent } = backend({ environments: ['prod', 'test'] });
    show(address(api));

    fireEvent.change(await screen.findByRole('textbox', { name: 'Eget domene' }), {
      target: { value: 'test.klarsprak.no' },
    });
    fireEvent.change(await screen.findByRole('combobox', { name: 'Testutgave eller i bruk' }), {
      target: { value: 'test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Legg til' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ hostname: 'test.klarsprak.no', environment: 'test' });
  });

  it('sends visitors on to another address of the service when the owner chooses so', async () => {
    const { api, sent } = backend({ hostnames: [view('klarsprak.no')] });
    show(address(api));

    fireEvent.change(await screen.findByRole('textbox', { name: 'Eget domene' }), {
      target: { value: 'qa.klarsprak.no' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Sende videre til en annen adresse' }));
    const target = screen.getByRole('combobox', { name: 'Sender videre til' });
    fireEvent.click(screen.getByRole('button', { name: 'Legg til' }));

    expect(
      within(target)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['klarsprak.no']);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ hostname: 'qa.klarsprak.no', redirectTo: 'klarsprak.no' });
  });

  it('asks no environment or redirect when the address can only show production', async () => {
    const { api, sent } = backend();
    show(address(api));

    fireEvent.change(await screen.findByRole('textbox', { name: 'Eget domene' }), {
      target: { value: 'klarsprak.no' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Legg til' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(sent[0]?.body).toEqual({ hostname: 'klarsprak.no', environment: 'prod' });
  });
});

describe('hostnames on the environment cards', () => {
  it('lists each environment’s own names, counts a name without one as production, and leaves out redirects and names that do not work', () => {
    const names = [
      view('klarsprak.no'),
      view('legacy.klarsprak.no', { environment: null }),
      view('test.klarsprak.no', { environment: 'test', state: 'binding' }),
      view('qa.klarsprak.no', { environment: null, redirectTo: 'klarsprak.no' }),
      view('old.klarsprak.no', { state: 'removed' }),
      view('broken.klarsprak.no', { state: 'failed' }),
      view('expired.klarsprak.no', { state: 'lapsed' }),
      view('leaving.klarsprak.no', { state: 'removing' }),
    ];

    expect(hostnamesIn('prod', names)).toEqual([
      { hostname: 'klarsprak.no', active: true },
      { hostname: 'legacy.klarsprak.no', active: true },
    ]);
    expect(hostnamesIn('test', names)).toEqual([{ hostname: 'test.klarsprak.no', active: false }]);
  });
});

describe('sharing a service with other organisations', () => {
  const share = (api: ReturnType<typeof backend>['api'], canManage = true) => (
    <ServiceShareRequest api={api} tenant="991825827" service="klarsprak" canManage={canManage} />
  );

  it('asks the platform to share with every organisation, only with a reason', async () => {
    const { api, sent } = backend();
    show(share(api));

    fireEvent.click(
      await screen.findByRole('button', { name: 'Be om deling med alle virksomheter' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send forespørselen' }));
    expect(sent).toEqual([]);

    fireEvent.change(screen.getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Flere kommuner vil bruke tjenesten' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send forespørselen' }));

    expect(await screen.findByText(/Forespørselen er sendt|Venter på plattformen/)).toBeTruthy();
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/api/tenants/991825827/services/klarsprak/share-requests',
        reason: 'Flere kommuner vil bruke tjenesten',
        body: { availableTo: '*' },
      },
    ]);
  });

  it('shows a waiting request instead of the button', async () => {
    const { api } = backend({ requests: [request({ type: 'share', availableTo: '*' })] });
    show(share(api));

    expect(
      await screen.findByText('Venter på plattformen: deling med alle virksomheter.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers nothing once the service is shared with everyone', async () => {
    const { api } = backend({ availableTo: '*' });
    const { container } = show(share(api));

    await waitFor(() => expect(container.querySelector('main')?.textContent).toBe(''));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers no request without manage-services', async () => {
    const { api } = backend();
    show(share(api, false), { rights: ['use-services'] });

    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  });

  it('speaks English', async () => {
    const { api } = backend();
    show(share(api), { locale: 'en' });

    expect(
      await screen.findByRole('button', { name: 'Ask to share with every organisation' }),
    ).toBeTruthy();
  });
});
