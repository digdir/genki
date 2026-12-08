// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari } from '../../test-utils';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';

const v3On = { features: { flags: { tenant: { serviceV3: true as const } } } };

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  forgetChosenEditions();
  forgetSetupNotices();
});

describe('Publiser for a service never published', () => {
  it(
    'says it is the first publish, never that the test edition equals the one in use, and has no Kvalitet section before the first publish',
    {
      timeout: 60_000,
    },
    async () => {
      const auth = mockAnsattporten(kari);
      await auth.login();
      window.location.hash = '#/services/new';
      render(
        <App
          auth={auth}
          fetch={mockFetch(undefined, undefined, undefined, undefined, v3On)}
          live
        />,
      );
      await waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/?]+\/setup$/), {
        timeout: 20_000,
      });
      window.location.hash = `${window.location.hash}/publish`;
      expect(
        await screen.findByText('Første publisering. Alt i testutgaven tas i bruk.', undefined, {
          timeout: 12_000,
        }),
      ).toBeTruthy();
      expect(screen.queryByText('Testutgaven er lik den i bruk.')).toBeNull();
      expect(screen.queryByRole('heading', { level: 2, name: 'Kvalitet' })).toBeNull();
      expect(screen.queryByText(/Målt før siste endring/)).toBeNull();
    },
  );
});
