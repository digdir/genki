// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../../api';
import {
  applySpec,
  type ServiceDefinition,
  type ServiceSpec,
  type SpecEdit,
} from '../../data/service-definition';
import { exampleDefinitions } from '../../data/services';
import { withChannel, type ChannelKey } from '../../data/service-form';
import { mockFetch } from '../../mock';
import type { ScreenProps } from '../../screen';
import { RightsProvider } from '../../Shell';
import { ChannelChoices, ServiceChannels } from './Channels';
import { SettingsSection } from './SettingsSection';

afterEach(cleanup);

const base = exampleDefinitions.rapportassistenten as ServiceDefinition;

const specWith = (...on: ChannelKey[]): ServiceSpec => {
  let spec: ServiceSpec = { ...base.spec, exposure: {}, triggers: [] };
  delete spec.batch;
  for (const key of on) spec = applySpec({ ...base, spec }, withChannel(spec, key, true)).spec;
  return spec;
};

const choices = (spec: ServiceSpec, published: boolean, patch = vi.fn<(e: SpecEdit) => void>()) => {
  render(
    <ChannelChoices spec={spec} service="rapportassistenten" patch={patch} published={published} />,
  );
  return patch;
};

describe('channel choices in Avansert', () => {
  it('locks the public name once the service is published, and shows the name systems use', () => {
    choices(specWith('api'), true);
    const field = screen.getByLabelText('Offentlig navn') as HTMLInputElement;
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe('rapportassistenten__default');
  });

  it('lets a never published service choose its public name', () => {
    const patch = choices(specWith('api'), false);
    const field = screen.getByLabelText('Offentlig navn') as HTMLInputElement;
    expect(field.readOnly).toBe(false);
    fireEvent.change(field, { target: { value: 'rapport' } });
    expect(patch).toHaveBeenCalled();
  });

  it('explains Utløser and Massekjøring in one line each', () => {
    choices(specWith(), true);
    expect(screen.getByText('Starter tjenesten av seg selv, uten at noen spør.')).toBeTruthy();
    expect(
      screen.getByText('Kjører tjenesten på mange dokumenter på en gang, fra ⋯-menyen.'),
    ).toBeTruthy();
  });

  it('explains A2A plainly, without an undecided login tag', () => {
    choices(specWith('a2a'), true);
    expect(screen.getByText(/Andre KI-agenter kan finne tjenesten/)).toBeTruthy();
    expect(screen.queryByText(/Ikke bestemt/)).toBeNull();
    expect(screen.queryByText(/Maskinporten/)).toBeNull();
  });

  it('never lists the registered own solutions', () => {
    render(
      <ChannelChoices
        spec={specWith('api')}
        service="rapportassistenten"
        patch={vi.fn()}
        published
        frontends={['Intranettet', 'rapportassistenten-host']}
      />,
    );
    expect(screen.queryByText(/Registrerte egne løsninger/)).toBeNull();
  });

  it('turns a channel on through the spec', () => {
    const patch = choices(specWith(), false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'MCP' }));
    const [edit] = patch.mock.calls[0] ?? [];
    if (!edit) throw new Error('no edit');
    const next = applySpec({ ...base, spec: specWith() }, edit);
    expect(next.spec.exposure?.mcp).toBe(true);
  });
});

const channels = (props: Partial<Parameters<typeof ServiceChannels>[0]>) => {
  const api = createApiClient({ baseUrl: '/api', fetch: mockFetch(), token: () => 'test' });
  render(
    <RightsProvider value={['manage-services']}>
      <main>
        <h1>Rapportassistenten</h1>
        <ServiceChannels
          api={api}
          tenant="999888777"
          service="rapportassistenten"
          apiBase="https://api.example.no"
          {...props}
        />
      </main>
    </RightsProvider>,
  );
};

describe('keys and endpoints in Avansert', () => {
  it('warns when a key is made while no system channel is on', async () => {
    channels({ noSystemChannel: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Lag API-nøkkel' }));
    expect(
      screen.getByText('Ingen kanal fra et system er på, så nøkkelen når ikke tjenesten ennå.'),
    ).toBeTruthy();
  });

  it('does not warn about the key when a system channel is on', async () => {
    channels({ noSystemChannel: false });
    fireEvent.click(await screen.findByRole('button', { name: 'Lag API-nøkkel' }));
    expect(screen.queryByText(/nøkkelen når ikke tjenesten/)).toBeNull();
  });

  it('lists endpoints only for the channels that are on', async () => {
    channels({ channelsOn: ['mcp'] });
    const endpoints = await screen.findByRole('region', { name: 'Endepunkter' });
    expect(within(endpoints).getAllByText('POST /api/mcp').length).toBeGreaterThan(0);
    expect(within(endpoints).queryByText(/\/v1\/chat\/completions/)).toBeNull();
    expect(within(endpoints).queryByText(/\/api\/tools\/call/)).toBeNull();
  });

  it('leaves the address card out when the page shows it elsewhere', async () => {
    channels({ address: false, hasApp: true });
    await screen.findByRole('region', { name: 'Endepunkter' });
    expect(screen.queryByRole('heading', { name: 'Adresse' })).toBeNull();
  });
});

describe('Egne løsninger in Avansert', () => {
  it("leaves the platform's own app host out of Egne løsninger", async () => {
    const base = mockFetch();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const response = await base(input, init);
      if (!new URL(url, 'http://test').pathname.endsWith('/clients')) return response;
      const view = (await response.json()) as { clients: unknown[] };
      const hosted = {
        definition: {
          apiVersion: 'genai/v1',
          kind: 'Client',
          metadata: { tenant: '999888777', id: 'rapportassistenten-host' },
          spec: {
            service: 'rapportassistenten',
            kind: 'browser',
            channels: ['openai'],
            allowedOrigins: [],
            hosted: true,
            hostnames: [],
          },
        },
        version: 1,
        updatedAt: '2026-10-01T13:40:00Z',
        updatedBy: 'platform:hostnames',
        deliveries: [],
      };
      return Response.json({ ...view, clients: [...view.clients, hosted] });
    };
    const api = createApiClient({ baseUrl: '/api', fetch, token: () => 'test' });
    render(
      <RightsProvider value={['manage-services']}>
        <ServiceChannels api={api} tenant="999888777" service="rapportassistenten" />
      </RightsProvider>,
    );
    const own = await screen.findByRole('list', { name: 'Egne løsninger' });
    expect(within(own).getByText('Intranettet')).toBeTruthy();
    expect(within(own).queryByText('rapportassistenten-host')).toBeNull();
  });
});

describe('Begrensninger', () => {
  const usage = {
    from: '2026-11-05',
    to: '2026-12-05',
    priced: true,
    totals: { inputTokens: 0, outputTokens: 0, requests: 0, costMicroNok: 0 },
    daily: [],
    byService: [
      {
        service: 'rapportassistenten',
        usage: {
          inputTokens: 1000,
          outputTokens: 500,
          requests: 12,
          runs: 12,
          costMicroNok: 42_000_000,
        },
      },
    ],
    byModel: [],
    quota: {
      usedTokens: 1500,
      monthlyTokens: 50_000_000,
      usedPercent: 0,
      alertPercent: 80,
      alert: false,
    },
  };

  const limits = (onLogging = vi.fn<(masked: boolean) => void>()) => {
    const base = mockFetch();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, 'http://test').pathname.endsWith('/usage')) return Response.json(usage);
      return base(input, init);
    };
    const api = createApiClient({ baseUrl: '/api', fetch, token: () => 'test' });
    const props = { api, tenant: '999888777', tenantName: 'Testetaten', live: true } as Omit<
      ScreenProps,
      'route'
    >;
    render(
      <SettingsSection
        {...(props as ScreenProps)}
        id="rapportassistenten"
        limits={{ logMasked: true, own: {}, onLogging }}
      />,
    );
    return onLogging;
  };

  it("shows this service's use and the organisation's monthly quota", async () => {
    limits();
    expect(await screen.findByText(/12 kjøringer/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/tokens brukt/)).toBeTruthy());
  });

  it('changes the logging right where it is shown', () => {
    const onLogging = limits();
    fireEvent.click(screen.getByRole('switch', { name: 'Masker personopplysninger i loggen' }));
    expect(onLogging).toHaveBeenCalledWith(false);
  });
});
