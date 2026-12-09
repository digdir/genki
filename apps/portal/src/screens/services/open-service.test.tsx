// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari } from '../../test-utils';
import type { ClientSpec, ClientView, HostnameView } from '../../types';
import { serviceAddress } from '../service/service-address';

afterEach(cleanup);

const client = (id: string, spec: Partial<ClientSpec>): ClientView => ({
  definition: {
    apiVersion: 'genai.digdir.no/v1',
    kind: 'Client',
    metadata: { tenant: '991825827', id },
    spec: {
      service: 'rapportassistenten',
      kind: 'browser',
      channels: [],
      allowedOrigins: [],
      ...spec,
    },
  },
  version: 1,
  updatedAt: '2026-11-25T10:00:00Z',
  updatedBy: 'kari',
  deliveries: [],
});

const withClients = (
  clients: ClientView[],
  claimed: HostnameView[] = [],
  base: typeof globalThis.fetch = mockFetch(),
) => {
  const answered = { clients: false };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if ((init?.method ?? 'GET') === 'GET' && /\/services\/[^/]+\/hostnames$/.test(url))
      return new Response(JSON.stringify({ client: null, hostnames: claimed, assigns: true }), {
        headers: { 'content-type': 'application/json' },
      });
    if ((init?.method ?? 'GET') === 'GET' && /\/clients\?service=/.test(url)) {
      answered.clients = true;
      return new Response(JSON.stringify({ clients, endpoints: {}, oidc: {} }), {
        headers: { 'content-type': 'application/json' },
      });
    }
    return base(input, init);
  };
  return { fetch, answered };
};

const header = () =>
  screen.getByRole('heading', { level: 1, name: 'Rapportassistenten' }).closest('header');

describe('the service address', () => {
  it('is the production hostname of a hosted client for the service', () => {
    expect(
      serviceAddress(
        [
          client('api', { kind: 'server' }),
          client('other', {
            service: 'annen',
            hosted: true,
            hostnames: [{ hostname: 'annen.apps.genki-test.digdir.cloud' }],
          }),
          client('web', {
            hosted: true,
            hostnames: [
              { hostname: 'test.rapport.apps.genki-test.digdir.cloud', environment: 'test' },
              { hostname: 'rapport.apps.genki-test.digdir.cloud', environment: 'prod' },
            ],
          }),
        ],
        'rapportassistenten',
      ),
    ).toBe('https://rapport.apps.genki-test.digdir.cloud/');
  });

  it('counts a hostname without an environment as production', () => {
    expect(
      serviceAddress(
        [
          client('web', {
            hosted: true,
            hostnames: [
              { hostname: 'test.rapport.apps.genki-test.digdir.cloud', environment: 'test' },
              { hostname: 'rapport.apps.genki-test.digdir.cloud' },
            ],
          }),
        ],
        'rapportassistenten',
      ),
    ).toBe('https://rapport.apps.genki-test.digdir.cloud/');
  });

  it('is missing when the service has no hosted browser client', () => {
    expect(
      serviceAddress(
        [
          client('api', {
            kind: 'server',
            hosted: true,
            hostnames: [{ hostname: 'api.rapport.apps.genki-test.digdir.cloud' }],
          }),
          client('web', {}),
        ],
        'rapportassistenten',
      ),
    ).toBeUndefined();
  });
});

describe('Åpne tjenesten i bruk in the service header', () => {
  it('is not shown for a published service without a hosted address', async () => {
    const auth = mockAnsattporten(kari);
    await auth.login();
    window.location.hash = '#/services/rapportassistenten';
    const { fetch, answered } = withClients([client('api', { kind: 'server' })]);
    render(<App auth={auth} fetch={fetch} live />);
    await waitFor(() => expect(header()?.textContent).toMatch(/Publiser/), { timeout: 8000 });
    await waitFor(() => expect(answered.clients).toBe(true), { timeout: 8000 });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByRole('link', { name: /Åpne tjenesten i bruk/ })).toBeNull();
  }, 20000);
});

describe('the no-address note in the service header', () => {
  it('shows no address note on a published service without an interface', async () => {
    const auth = mockAnsattporten(kari);
    await auth.login();
    window.location.hash = '#/services/rapportassistenten';
    const { fetch, answered } = withClients([client('api', { kind: 'server' })]);
    render(<App auth={auth} fetch={fetch} live />);
    await waitFor(() => expect(header()?.textContent).toMatch(/Publiser/), { timeout: 15000 });
    await waitFor(() => expect(answered.clients).toBe(true), { timeout: 8000 });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByText(/Ingen adresse ennå/)).toBeNull();
  }, 30000);
});
