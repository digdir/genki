// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryLine } from './MemoryLine.js';

afterEach(cleanup);

describe('the «Husket» line', () => {
  it('says what the answer saved, and «Angre» forgets it and says so', () => {
    const onUndo = vi.fn();
    render(<MemoryLine memories={[{ id: 'm1', text: 'Jobber med datadeling' }]} onUndo={onUndo} />);
    expect(screen.getByText('Husket: Jobber med datadeling')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Angre: glem «Jobber med datadeling»' }));
    expect(onUndo).toHaveBeenCalledWith('m1');
    expect(screen.getByRole('status').textContent).toBe('Glemt');
  });

  it('draws nothing when the answer saved nothing', () => {
    const { container } = render(<MemoryLine memories={[]} onUndo={() => {}} />);
    expect(container.innerHTML).toBe('');
  });
});
