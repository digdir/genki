// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from '../../api';
import { mockFetch } from '../../mock';
import type { ScreenProps } from '../../screen';
import { SettingsSection } from './SettingsSection';

afterEach(cleanup);

const tenant = '999888777';

const limitsWith = (caps: Record<string, number | null>, spentKr: Record<string, number>) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, {
    features: { costCap: { caps, spentKr } },
  });
  const sent: { body: unknown; reason: string }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (init?.method === 'PUT')
      sent.push({
        body: JSON.parse(String(init.body)) as unknown,
        reason: decodeURIComponent(new Headers(init.headers).get('change-reason') ?? ''),
      });
    return base(input, init);
  };
  const api = createApiClient({ baseUrl: '/api', fetch, token: () => 'test' });
  const props = { api, tenant, tenantName: 'Testetaten', live: true } as Omit<ScreenProps, 'route'>;
  render(
    <SettingsSection
      {...(props as ScreenProps)}
      id="rapportassistenten"
      limits={{ logMasked: true, own: {}, onLogging: () => undefined }}
    />,
  );
  return sent;
};

describe('the cost cap on Begrensninger', () => {
  it('shows what the service has spent this month against its cap', async () => {
    limitsWith({ rapportassistenten: 500 }, { rapportassistenten: 120 });
    expect(await screen.findByText(/120 kr av 500 kr brukt denne måneden/)).toBeTruthy();
  });

  it('shows the spend and no cap for a service without one', async () => {
    limitsWith({}, { rapportassistenten: 3 });
    expect(await screen.findByText(/Ingen tak\. 3 kr brukt denne måneden/)).toBeTruthy();
  });

  it('sets the cap only with a reason, and shows the new cap', async () => {
    const sent = limitsWith({}, {});
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Kostnadstak per måned' }));
    fireEvent.change(screen.getByLabelText('Tak i kroner'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    expect(sent).toEqual([]);

    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Holder piloten innenfor budsjettet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));

    await waitFor(() =>
      expect(sent).toEqual([
        { body: { krPerMonth: 250 }, reason: 'Holder piloten innenfor budsjettet' },
      ]),
    );
    expect(await screen.findByText(/av 250 kr brukt denne måneden/)).toBeTruthy();
  });

  it('removes the cap with a reason', async () => {
    const sent = limitsWith({ rapportassistenten: 500 }, { rapportassistenten: 10 });
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Kostnadstak per måned' }));
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Piloten trenger ikke tak lenger' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Fjern taket' }));

    await waitFor(() =>
      expect(sent).toEqual([
        { body: { krPerMonth: null }, reason: 'Piloten trenger ikke tak lenger' },
      ]),
    );
    expect(await screen.findByText(/Ingen tak\. 10 kr brukt denne måneden/)).toBeTruthy();
  });

  it('refuses an amount that is not above 0 without sending it', async () => {
    const sent = limitsWith({}, {});
    fireEvent.click(await screen.findByRole('button', { name: 'Endre Kostnadstak per måned' }));
    fireEvent.change(screen.getByLabelText('Tak i kroner'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Holder piloten innenfor budsjettet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));

    expect(await screen.findByText('Skriv et beløp over 0, høyst 1 000 000.')).toBeTruthy();
    expect(sent).toEqual([]);
  });
});
