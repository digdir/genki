// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FeedbackTab, feedbackFrom } from './FeedbackTab';

document.getAnimations ??= () => [];
afterEach(cleanup);

describe('anonymised feedback from the API', () => {
  it('renders ratings with only a date and no task or comment', () => {
    const items = feedbackFrom(
      Array.from({ length: 5 }, (_, i) => ({ rating: 'down' as const, at: `2026-10-0${i + 1}` })),
      true,
    );
    render(
      <FeedbackTab
        feedback={items}
        added={{}}
        onAdded={() => {}}
        onAddCase={() => 'tc-1'}
        setFlash={() => {}}
      />,
    );

    expect(screen.getAllByText(/2026/).length).toBeGreaterThanOrEqual(5);
    expect(screen.queryByText(/Kjøring/)).toBeNull();
    expect(screen.queryByText(/undefined|Invalid Date/)).toBeNull();
  });

  const twoDown = () =>
    feedbackFrom(
      [
        {
          rating: 'down' as const,
          at: '2026-10-01T08:00:00Z',
          comment: 'Feil årstall',
        },
        {
          rating: 'down' as const,
          at: '2026-10-02T08:00:00Z',
          comment: 'Mangler kilde',
        },
      ],
      true,
    );
  const renderTab = () =>
    render(
      <FeedbackTab
        feedback={twoDown()}
        added={{}}
        onAdded={() => {}}
        onAddCase={() => 'tc-1'}
        setFlash={() => {}}
      />,
    );

  it('shows a type given only twice, with its count, grouped and not grouped', () => {
    renderTab();

    const group = screen.getByRole('region', { name: 'Tommel ned' });
    expect(within(group).getByText('2 tilbakemeldinger')).toBeTruthy();
    expect(within(group).getByText('«Feil årstall»')).toBeTruthy();
    expect(within(group).getByText('«Mangler kilde»')).toBeTruthy();

    fireEvent.click(screen.getByRole('switch', { name: 'Grupper like' }));
    expect(screen.getByText('«Feil årstall»')).toBeTruthy();
    expect(screen.getByText('«Mangler kilde»')).toBeTruthy();
    expect(screen.queryByText(/For få til å vise/)).toBeNull();
  });

  it('shows the day only, never the time', () => {
    renderTab();

    expect(screen.getAllByText(/2026/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/\d{1,2}[:.]\d{2}/)).toBeNull();
  });

  it('says once that feedback is anonymous and names are removed', () => {
    renderTab();

    expect(screen.getAllByText('Anonymt. Navn fjernes fra teksten.')).toHaveLength(1);
  });
});
