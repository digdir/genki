// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderAt } from '../../test-utils';

beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

const open = async (hash: string) => {
  await renderAt(hash);
  await screen.findByRole('heading', { level: 1, name: 'Rapportassistenten' }, { timeout: 5000 });
};

describe('Avansert → API-nøkler og kanaler of a published service', () => {
  it('shows API keys and clients under Avansert → Kanaler for a published service, and no own web page without an interface', async () => {
    await open('#/services/rapportassistenten/advanced/channels');
    expect(
      await screen.findByRole('button', { name: 'Lag API-nøkkel' }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'API-nøkler' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Egne løsninger' })).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 3, name: 'Egen nettside' })).toBeNull();
  });
});
