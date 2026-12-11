// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RefineChips, refineScope } from './RefineChips.js';

afterEach(cleanup);

describe('the refine chips', () => {
  it('raise the rewrite the person chose', () => {
    const onRefine = vi.fn();
    render(<RefineChips onRefine={onRefine} scope="Årsrapport" />);
    fireEvent.click(screen.getByRole('button', { name: 'Kortere' }));
    fireEvent.click(screen.getByRole('button', { name: 'Bare årsrapport' }));
    expect(onRefine.mock.calls).toEqual([['shorter'], ['scope', 'Årsrapport']]);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Kortere',
      'Mer utfyllende',
      'Som punktliste',
      'Som tabell',
      'Bare årsrapport',
    ]);
  });

  it('offer a scope only when the sources hold two document types, and then the commonest', () => {
    expect(refineScope([{ documentType: 'Årsrapport' }, { documentType: 'Årsrapport' }])).toBe(
      undefined,
    );
    expect(
      refineScope([
        { documentType: 'Tildelingsbrev' },
        { documentType: 'Årsrapport' },
        { documentType: 'Årsrapport' },
        {},
      ]),
    ).toBe('Årsrapport');
    expect(refineScope([{}, { documentType: undefined }])).toBe(undefined);
    render(<RefineChips onRefine={() => {}} />);
    expect(screen.queryByRole('button', { name: /^Bare/ })).toBeNull();
  });
});
