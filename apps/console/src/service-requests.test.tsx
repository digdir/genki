// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { inEnglish } from '@genai/i18n/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { mockEntra, operatorRole } from './auth';
import { mockFetch } from './mock';

document.getAnimations ??= () => [];
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};

interface Sent {
  path: string;
  body: unknown;
  reason: string | null;
}

const recording = (
  hold?: Promise<void>,
  answer?: (path: string, response: () => Promise<Response>) => Promise<Response>,
) => {
  const mocked = mockFetch();
  const base: typeof globalThis.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, 'http://x').pathname.replace(/^\/api/, '');
    return answer ? answer(path, () => mocked(input, init)) : mocked(input, init);
  };
  const sent: Sent[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (hold && url.includes('/operator/inbox')) await hold;
    if (init?.method && init.method !== 'GET') {
      const reason = new Headers(init.headers).get('change-reason');
      sent.push({
        path: new URL(url, 'http://x').pathname.replace(/^\/api/, ''),
        body: init.body ? JSON.parse(String(init.body)) : undefined,
        reason: reason === null ? null : decodeURIComponent(reason),
      });
    }
    return base(input, init);
  };
  return { fetch, sent };
};

const signedIn = async (path: string, fetch: typeof globalThis.fetch) => {
  const auth = mockEntra({ name: 'Lise Dahl', roles: [operatorRole] });
  await auth.login();
  window.location.hash = path;
  render(<App auth={auth} fetch={fetch} />);
};

const requests = async () => {
  const region = await screen.findByRole('region', { name: 'Forespørsler' });
  return within(region).getAllByRole('row').slice(1);
};

const openService = async (what: RegExp) => {
  fireEvent.click(await screen.findByRole('button', { name: what }));
  return within(await screen.findByRole('dialog'));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-26T12:00:00+01:00'));
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('service requests in Til behandling', () => {
  it('lists an address request and a share request under Tjenester', async () => {
    const { fetch } = recording();
    await signedIn('#/queue?type=service', fetch);

    const rows = await requests();

    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Gi «klagesaker» en adresse'),
      expect.stringContaining('Del «veileder» med alle virksomheter'),
    ]);
  });

  it('gives the address only with a reason, through the approve route', async () => {
    const { fetch, sent } = recording();
    await signedIn('#/queue?type=service', fetch);

    const panel = await openService(/^Behandle: .*klagesaker/);
    expect(panel.getByText('«Testerne trenger en adresse før pilot»')).toBeTruthy();
    fireEvent.click(panel.getByRole('button', { name: 'Godkjenn og gi adresse' }));
    expect(panel.getByRole('textbox', { name: 'Begrunnelse' }).getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(sent).toHaveLength(0);

    fireEvent.change(panel.getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Godkjent for piloten' },
    });
    fireEvent.click(panel.getByRole('button', { name: 'Godkjenn og gi adresse' }));

    expect((await screen.findByRole('status')).textContent).toContain('«klagesaker» hos');
    expect(sent).toEqual([
      {
        path: '/operator/service-requests/983555666/addr-klagesaker/approve',
        body: undefined,
        reason: 'Godkjent for piloten',
      },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('declines a share request with a reason, through the decline route', async () => {
    const { fetch, sent } = recording();
    await signedIn('#/queue?type=service', fetch);

    const panel = await openService(/^Behandle: .*veileder/);
    fireEvent.click(panel.getByRole('radio', { name: 'Avslå' }));
    fireEvent.change(panel.getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Tjenesten er ikke klar for andre ennå' },
    });
    fireEvent.click(panel.getByRole('button', { name: 'Avslå' }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      path: '/operator/service-requests/910111222/share-veileder/decline',
      body: undefined,
      reason: 'Tjenesten er ikke klar for andre ennå',
    });
  });

  it('says in bokmål that the service is gone instead of the API’s English text', async () => {
    const { fetch } = recording(undefined, async (path, response) =>
      path.endsWith('/approve')
        ? new Response(
            JSON.stringify({
              type: 'about:blank',
              title: 'Unprocessable',
              status: 422,
              errors: [{ path: 'service', message: 'the service is gone' }],
            }),
            { status: 422, headers: { 'content-type': 'application/problem+json' } },
          )
        : response(),
    );
    await signedIn('#/queue?type=service', fetch);

    const panel = await openService(/^Behandle: .*klagesaker/);
    fireEvent.change(panel.getByRole('textbox', { name: 'Begrunnelse' }), {
      target: { value: 'Godkjent for piloten' },
    });
    fireEvent.click(panel.getByRole('button', { name: 'Godkjenn og gi adresse' }));

    expect((await panel.findByRole('alert')).textContent).toBe('Tjenesten finnes ikke lenger.');
  });

  it('names the organisations a share request asks for', async () => {
    const { fetch } = recording(undefined, async (path, response) => {
      const answered = await response();
      if (path !== '/operator/inbox') return answered;
      const body = (await answered.json()) as {
        data: { id: string; detail?: Record<string, unknown> }[];
      };
      const data = body.data.map((item) =>
        item.id === 'share-veileder'
          ? { ...item, detail: { ...item.detail, availableTo: ['889640782', '974760673'] } }
          : item,
      );
      return new Response(JSON.stringify({ ...body, data }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    await signedIn('#/queue?type=service', fetch);

    const panel = await openService(/^Behandle: .*veileder/);

    expect(panel.getByText('889640782, 974760673')).toBeTruthy();
  });

  it('shows the requester’s login id beside the name they gave, so a made-up name cannot pass as someone else', async () => {
    const { fetch } = recording();
    await signedIn('#/queue?type=service', fetch);

    const panel = await openService(/^Behandle: .*klagesaker/);

    expect(panel.getByText(/^Arne Holm,/)).toBeTruthy();
    expect(panel.getByText('employee:ansattporten:arne-holm')).toBeTruthy();
  });

  it('shows the service request panel in English', async () => {
    const { fetch } = recording();
    const auth = mockEntra({ name: 'Lise Dahl', roles: [operatorRole] });
    await auth.login();
    window.location.hash = '#/queue?type=service';
    render(inEnglish(<App auth={auth} fetch={fetch} />));

    const panel = await openService(/^Handle: .*veileder/);
    expect(panel.getByText('Share «veileder» with every organisation')).toBeTruthy();
    expect(panel.getByRole('button', { name: 'Approve and share' })).toBeTruthy();
  });
});
