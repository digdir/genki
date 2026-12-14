// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockFetch } from '../../mock';
import { renderAt, renderLive } from '../../test-utils';
import { showsPublishedTest } from './TryPane';

const quality = { features: { quality: { example: true } } };

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(cleanup);

describe('features of the old service page on the new one', () => {
  it('opens batch runs under Kvalitet from an old batch address', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/batch', quality);
    expect(
      await screen.findByRole('button', { name: /Ny massekjøring/ }, { timeout: 12000 }),
    ).toBeTruthy();
    expect(window.location.hash).toBe('#/services/rapportassistenten/quality/batch');
  });

  it(
    'offers AI-suggested test questions beside the test set on Kvalitet',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/quality', quality);
      expect(
        await screen.findByRole(
          'button',
          { name: 'Be assistenten foreslå testtilfeller' },
          { timeout: 12000 },
        ),
      ).toBeTruthy();
    },
  );

  it(
    'asks to share the service with other organisations from Oversikt',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten', quality);
      expect(
        await screen.findByRole(
          'button',
          { name: 'Be om deling med alle virksomheter' },
          { timeout: 12000 },
        ),
      ).toBeTruthy();
    },
  );

  it(
    'copies and pastes the layout as JSON from a ⋯ menu in Utforming',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/interface', quality);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Oppsettet som JSON' }, { timeout: 12000 }),
      );
      fireEvent.click(await screen.findByText('Oppsettet som JSON', { selector: 'button' }));
      expect(await screen.findByRole('button', { name: 'Kopier oppsettet' })).toBeTruthy();
    },
  );

  it('tests the edition in use with files only for a service with operation steps', () => {
    expect(showsPublishedTest('inUse', true)).toBe(true);
    expect(showsPublishedTest('test', true)).toBe(false);
    expect(showsPublishedTest('inUse', false)).toBe(false);
    expect(showsPublishedTest('inUse', undefined)).toBe(false);
  });
});

describe('Prøveområde', () => {
  it('links to Frontend, which tries a layout without a service', { timeout: 30000 }, async () => {
    await renderAt('#/playground', mockFetch());
    const link = await screen.findByRole('link', { name: 'Frontend' }, { timeout: 12000 });
    expect(link.getAttribute('href')).toBe('#/playground/frontend');
    window.location.hash = '#/playground/frontend';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    const main = await screen.findByRole('main');
    expect(await within(main).findByRole('heading', { level: 1, name: 'Frontend' })).toBeTruthy();
  });

  it(
    'opens the old Prøveområde preview as Frontend in full screen',
    { timeout: 30000 },
    async () => {
      await renderAt('#/playground/preview', mockFetch());
      const back = await screen.findByRole(
        'link',
        { name: /Frontend|Tilbake/ },
        { timeout: 12000 },
      );
      expect(back.getAttribute('href')).toBe('#/playground/frontend');
    },
  );
});
