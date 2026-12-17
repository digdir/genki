// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DatasetDetailView } from '../api/datasets';
import { App } from '../App';
import { mockAnsattporten } from '../auth';
import { mockFetch } from '../mock';
import { kari, renderAt } from '../test-utils';

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const sharedExternal: DatasetDetailView = {
  id: 'kudos',
  fullId: 'digdir/kudos',
  name: 'Kudos',
  scope: 'platform',
  editable: false,
  source: 'kudos',
  state: 'external',
  documents: 10064,
  chunks: null,
  lastExecution: null,
  nextRunAt: null,
};

const renderLive = async (path: string) => {
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = path;
  render(
    <App
      auth={auth}
      fetch={mockFetch(undefined, undefined, undefined, undefined, {
        features: { datasets: { datasets: [sharedExternal] } },
      })}
      live
    />,
  );
};

describe('Dokumentsamlinger: delte dokumentsamlinger lest inn utenfor plattformen', () => {
  it('does not tell the overview there are no datasets when only shared ones exist', async () => {
    await renderLive('#/overview');
    await screen.findByRole('heading', { level: 1, name: 'Oversikt' });
    await screen.findByRole('region', { name: 'Det som trenger din oppmerksomhet' });
    await waitFor(() => expect(screen.queryByLabelText('Sjekker hva som trenger deg')).toBeNull());
    expect(screen.queryByText(/Vi fikk ikke sjekket dokumentsamlingene/)).toBeNull();
  });
});

describe('Dokumentsamlinger in the mock: the live screens users get', () => {
  it('offers no example wizard, OCR or linked-PDF controls', async () => {
    await renderAt('#/datasets/new');
    await screen.findByRole('heading', { level: 1, name: 'Ny dokumentsamling' });
    expect(screen.queryByText(/Velg kilde/)).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /tekstgjenkjenning|PDF/i })).toBeNull();
  });

  it('shows the Innhold and Brukes av tabs on a dataset', async () => {
    await renderAt(`#/datasets/${encodeURIComponent('999888777/veiledere')}/content`);
    await screen.findByRole('heading', { level: 1, name: 'Veiledere og rundskriv' });
    expect(screen.getByRole('tab', { name: 'Innhold' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Brukes av' })).toBeTruthy();
  });

  it('says the dataset was not found for an unknown id', async () => {
    await renderAt(`#/datasets/${encodeURIComponent('999888777/ukjent')}/content`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Fant ikke dokumentsamlingen' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Gå til Dokumentsamlinger' })).toBeTruthy();
  });
});
