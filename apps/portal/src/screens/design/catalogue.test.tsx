// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mockFetch } from '../../mock';
import { renderAt } from '../../test-utils';
import { heldStudio, studioAt } from './studio.test-utils';

beforeEach(() => {
  window.location.hash = '';
});
afterEach(cleanup);

const cardNames = () =>
  Array.from(document.querySelectorAll('.design-card strong')).map((h) => h.textContent);

describe('Block Studio’s catalogue at Utforming', () => {
  it('shows every block the organisation may use as a card that opens it', async () => {
    await studioAt('#/design');
    expect(await screen.findByRole('heading', { level: 1, name: 'Utforming' })).toBeTruthy();
    const card = await screen.findByRole('link', { name: /Kildeliste kompakt/ });
    expect(card.getAttribute('href')).toBe('#/design/999888777/kildeliste-kompakt');
    expect(card.textContent).toContain('Egen · v3 · i bruk i 1 tjeneste');
    expect(cardNames()).toContain('Samtale');
    expect(cardNames()).toContain('Kudos-dokumentkort');
  });

  it('groups the cards by where they sit in the app', async () => {
    await studioAt('#/design');
    await screen.findByRole('link', { name: /Samtale/ });
    const groups = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(groups).toEqual(['Venstre panel 3', 'Midten 7', 'Høyre panel 2']);
    const left = screen.getByRole('region', { name: 'Venstre panel 3' });
    expect(within(left).getByRole('link', { name: /Filter/ })).toBeTruthy();
  });

  it('shows a built-in element with our own look once, opening our look', async () => {
    await studioAt('#/design');
    const cards = await screen.findAllByRole('link', { name: /^Kilder/ });
    expect(cards).toHaveLength(1);
    expect(cards[0]?.getAttribute('href')).toBe('#/design/999888777/kilder-testetaten');
    expect(cards[0]?.textContent).toContain('Fra genki, innebygd · eget utseende v1');
  });

  it('links to the theme and to a new design element', async () => {
    await studioAt('#/design');
    expect((await screen.findByRole('link', { name: 'Tema' })).getAttribute('href')).toBe(
      '#/design/theme',
    );
    expect(screen.getByRole('link', { name: 'Nytt designelement' }).getAttribute('href')).toBe(
      '#/design/new',
    );
  });

  it('narrows the cards to genki’s, the organisation’s own or those shared by others', async () => {
    await studioAt('#/design');
    await screen.findByRole('link', { name: /Samtale/ });
    const show = screen.getByRole('group', { name: 'Vis' });
    fireEvent.click(within(show).getByRole('radio', { name: 'Fra genki' }));
    expect(cardNames()).toContain('Samtale');
    expect(cardNames()).toContain('Kilder');
    expect(cardNames()).not.toContain('Kildeliste kompakt');
    fireEvent.click(within(show).getByRole('radio', { name: 'Egne' }));
    expect(cardNames()).toEqual([
      'Kildeliste',
      'Kildeliste kompakt',
      'Figur i svaret',
      'Spørsmålskort',
    ]);
    fireEvent.click(within(show).getByRole('radio', { name: 'Delt' }));
    expect(cardNames()).toEqual(['Kudos-dokumentkort']);
  });

  it('finds a block by a word in its summary or zone, and says so when nothing matches', async () => {
    await studioAt('#/design');
    await screen.findByRole('link', { name: /Samtale/ });
    const search = screen.getByRole('searchbox', { name: 'Søk i designelementene' });
    fireEvent.change(search, { target: { value: 'venstre panel' } });
    expect(cardNames()).not.toContain('Samtale');
    expect(cardNames().length).toBeGreaterThan(0);
    fireEvent.change(search, { target: { value: 'finnes ikke' } });
    expect(cardNames()).toEqual([]);
    expect(screen.getByText(/Ingen designelementer passer/)).toBeTruthy();
  });

  it('says so when the organisation may use no block at all', async () => {
    await studioAt(
      '#/design',
      mockFetch(undefined, undefined, undefined, undefined, {
        features: { design: { blocks: [] } },
      }),
    );
    expect(await screen.findByText(/Ingen designelementer passer/)).toBeTruthy();
  });

  it('never answers the Utforming address with page not found while the flags load', async () => {
    const { fetch, release } = heldStudio();
    await renderAt('#/design', fetch);
    await screen.findByRole('navigation', { name: 'Hovedmeny' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('heading', { name: 'Fant ikke siden' })).toBeNull();
    release();
    expect(await screen.findByRole('heading', { level: 1, name: 'Utforming' })).toBeTruthy();
  });

  it('stands after Prøveområde in the menu', async () => {
    await studioAt('#/design');
    const menu = await screen.findByRole('navigation', { name: 'Hovedmeny' });
    const links = within(menu)
      .getAllByRole('link')
      .map((a) => a.textContent?.trim());
    expect(links.indexOf('Utforming')).toBe(links.indexOf('Prøveområde') + 1);
  });
});

describe('Utforming with blockStudio off', () => {
  it('leaves Utforming out of the menu', async () => {
    await renderAt('#/services');
    const menu = await screen.findByRole('navigation', { name: 'Hovedmeny' });
    await screen.findByRole('heading', { level: 1 });
    expect(within(menu).queryByRole('link', { name: 'Utforming' })).toBeNull();
  });

  it('answers the Utforming address and a block’s address with page not found', async () => {
    await renderAt('#/design');
    expect(await screen.findByRole('heading', { level: 1, name: 'Fant ikke siden' })).toBeTruthy();
    cleanup();
    await renderAt('#/design/999888777/kildeliste-kompakt');
    expect(await screen.findByRole('heading', { level: 1, name: 'Fant ikke siden' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Slett designelementet' })).toBeNull();
  });
});
