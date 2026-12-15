// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { V3Layout, V3Section } from './layout';

describe('v3 page layout', () => {
  it('labels a section by its heading and keeps its action in the head', () => {
    render(
      <V3Section title="Kilder" action={<button type="button">Spør</button>}>
        <p>innhold</p>
      </V3Section>,
    );
    const section = screen.getByRole('region', { name: 'Kilder' });
    const head = section.querySelector('.v3-section-head') as HTMLElement;
    expect(within(head).getByRole('button', { name: 'Spør' })).toBeTruthy();
  });

  it('renders the side column only when there is side content', () => {
    const { container, rerender } = render(<V3Layout>main</V3Layout>);
    expect(container.querySelector('.v3-layout-side')).toBeNull();
    expect(container.firstElementChild?.hasAttribute('data-side')).toBe(false);
    rerender(
      <V3Layout side={<p>fakta</p>} sideLabel="Status">
        main
      </V3Layout>,
    );
    expect(screen.getByRole('group', { name: 'Status' })).toBeTruthy();
    expect(container.firstElementChild?.hasAttribute('data-side')).toBe(true);
  });
});
