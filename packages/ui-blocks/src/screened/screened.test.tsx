// @vitest-environment jsdom
import { catalogueProblems } from '@genai/i18n';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DroppedDocuments, type DroppedDocument } from './DroppedDocuments.js';
import { en, nb } from './i18n.js';

afterEach(cleanup);

const documents: DroppedDocument[] = [
  { id: 'a', title: 'Veiledning av nyutdannede lærere', reason: 'Annet tema.' },
  { id: 'b', title: 'Årsrapport 2019', url: 'https://example.org/b', reason: 'Utenfor årene.' },
];

describe('Valgt bort', () => {
  it('lists each dropped document with its reason under a count', () => {
    render(<DroppedDocuments documents={documents} />);

    expect(screen.getByText('Valgt bort (2)')).toBeTruthy();
    expect(screen.getByText('Annet tema.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Årsrapport 2019' }).getAttribute('href')).toBe(
      'https://example.org/b',
    );
  });

  it('shows nothing when screening dropped nothing', () => {
    const { container } = render(<DroppedDocuments documents={[]} />);

    expect(container.innerHTML).toBe('');
  });

  it('lets the user add a dropped document back and shows it as added', () => {
    const onAddBack = vi.fn();
    render(<DroppedDocuments documents={documents} addedBack={['b']} onAddBack={onAddBack} />);

    const first = screen.getByRole('button', {
      name: 'Ta med Veiledning av nyutdannede lærere neste gang',
    });
    fireEvent.click(first);

    expect(onAddBack).toHaveBeenCalledWith(documents[0]);
    expect(first.getAttribute('aria-pressed')).toBe('false');
    expect(
      screen
        .getByRole('button', { name: 'Ta med Årsrapport 2019 neste gang' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('offers no add-back without a handler', () => {
    render(<DroppedDocuments documents={documents} />);

    expect(screen.queryByRole('button', { name: /Ta med/ })).toBeNull();
  });

  it('has the same words in bokmål and English', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });
});
