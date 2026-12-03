// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inChristmasSeason, saveChristmas } from './christmas';
import { ChristmasLights, Snow } from './components/ChristmasDecor';
import { renderAt } from './test-utils';

const prefersReducedMotion = (reduced: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: reduced && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList,
  );

const julepyntRow = async () => {
  const features = await screen.findByRole('region', { name: 'Nye funksjoner' });
  const heading = await within(features).findByRole('heading', { name: 'Julepynt' });
  return heading.closest('li') as HTMLElement;
};

const julepynt = async () =>
  within(await julepyntRow()).getByRole('switch', { name: 'Slå på for meg' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 10, 12));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.localStorage.clear();
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
  saveChristmas(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Christmas theme', () => {
  it('the Christmas theme is off until the person turns it on', async () => {
    await renderAt('#/profile');

    const choice = await julepynt();
    expect((choice as HTMLInputElement).checked).toBe(false);
    expect(document.documentElement.hasAttribute('data-christmas')).toBe(false);
    expect(document.querySelector('.christmas-snow, .christmas-lights')).toBeNull();

    fireEvent.click(choice);

    expect(document.documentElement.hasAttribute('data-christmas')).toBe(true);
    expect(window.localStorage.getItem('genai.christmas')).toBe('on');
    expect(document.querySelector('.christmas-lights')).not.toBeNull();
    expect(within(await julepyntRow()).getByText('På for deg')).toBeTruthy();
  });

  it('turning it off restores the normal theme', async () => {
    saveChristmas(true);
    await renderAt('#/profile');
    const choice = await julepynt();
    expect((choice as HTMLInputElement).checked).toBe(true);

    fireEvent.click(choice);

    expect(document.documentElement.hasAttribute('data-christmas')).toBe(false);
    expect(window.localStorage.getItem('genai.christmas')).toBeNull();
    expect(document.querySelector('.christmas-snow, .christmas-lights')).toBeNull();
  });

  it('snow does not fall when the person prefers reduced motion', () => {
    prefersReducedMotion(true);
    render(<Snow />);
    expect(document.querySelector('.christmas-snow')).toBeNull();
  });

  it('snow falls when the person has not asked for reduced motion', () => {
    prefersReducedMotion(false);
    render(<Snow />);
    expect(document.querySelector('.christmas-snow')).not.toBeNull();
  });

  it('the lights do not twinkle when the person prefers reduced motion', () => {
    vi.useFakeTimers();
    prefersReducedMotion(true);
    render(<ChristmasLights />);
    vi.advanceTimersByTime(5000);
    expect(document.querySelector('.christmas-lights')?.hasAttribute('data-phase')).toBe(false);
  });

  it('the lights twinkle when the person has not asked for reduced motion', () => {
    vi.useFakeTimers();
    prefersReducedMotion(false);
    render(<ChristmasLights />);
    vi.advanceTimersByTime(5000);
    expect(document.querySelector('.christmas-lights')?.hasAttribute('data-phase')).toBe(true);
  });

  it('greets with God jul on Oversikt only while the theme is on', async () => {
    await renderAt('#/overview');
    const lead = await screen.findByText(/^Testetaten · /);
    expect(lead.textContent).not.toContain('God jul');

    saveChristmas(true);

    expect(await screen.findByText('God jul')).toBeTruthy();
    expect(lead.textContent).toMatch(/ · God jul$/);
  });

  it('offers Julepynt only from 1 December to 6 January, and a saved choice lapses after', async () => {
    expect(inChristmasSeason(new Date(2026, 11, 1))).toBe(true);
    expect(inChristmasSeason(new Date(2027, 0, 6))).toBe(true);
    expect(inChristmasSeason(new Date(2027, 0, 7))).toBe(false);
    expect(inChristmasSeason(new Date(2026, 10, 30))).toBe(false);

    saveChristmas(true);
    vi.setSystemTime(new Date(2027, 6, 1, 12));
    await renderAt('#/profile');
    await screen.findByRole('radio', { name: 'Mørkt' });
    expect(screen.queryByRole('heading', { name: 'Julepynt' })).toBeNull();
    expect(document.querySelector('.christmas-lights')).toBeNull();
  });

  it('shows the Julepynt switch on Nye funksjoner only in season', async () => {
    await renderAt('#/profile');
    expect(await julepynt()).toBeTruthy();
    cleanup();

    vi.setSystemTime(new Date(2027, 0, 7, 12));
    await renderAt('#/profile');
    await screen.findByRole('radio', { name: 'Mørkt' });
    expect(screen.queryByRole('heading', { name: 'Julepynt' })).toBeNull();
  });

  it('no longer shows Julepynt under Tema on Profil', async () => {
    await renderAt('#/profile');
    await julepynt();
    const theme = screen.getByRole('region', { name: 'Tema' });
    expect(within(theme).queryByRole('switch')).toBeNull();
    expect(within(theme).queryByText('Julepynt')).toBeNull();
  });
});
