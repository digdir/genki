// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Threads, type ThreadsProps } from './Threads.js';
import type { ThreadItem } from './types.js';

document.getAnimations ??= () => [];

// A fixed clock, with one thread from today and one from last week, so the rows fall in two groups.
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 10, 11, 14), toFake: ['Date'] });
});
const threads: ThreadItem[] = [
  { id: 'a', title: 'Hindre for KI i staten', updatedAt: new Date(2026, 10, 11, 9) },
  {
    id: 'b',
    title: 'Retningslinjer for generativ KI',
    updatedAt: new Date(2026, 10, 8, 9),
    dataset: 'Kudos',
  },
];

const draw = (props: Partial<ThreadsProps> = {}) =>
  render(
    <Threads
      threads={threads}
      threadHref={(thread) => `/threads/${thread.id}`}
      newThreadHref="/"
      onRename={() => {}}
      onDelete={() => {}}
      {...props}
    />,
  );
const root = () => document.querySelector<HTMLElement>('.uib-threads');
const newThread = () => screen.getByRole('link', { name: 'Ny tråd' });
const row = (title: string) => screen.getByRole('link', { name: title });

/** jsdom lays nothing out, so these tests set what a browser would have measured. */
const withSizes = (
  sizes: Record<'scrollWidth' | 'clientWidth' | 'scrollHeight' | 'clientHeight', number>,
) => {
  for (const [name, value] of Object.entries(sizes))
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  for (const name of ['scrollWidth', 'clientWidth', 'scrollHeight', 'clientHeight'])
    Reflect.deleteProperty(HTMLElement.prototype, name);
});

describe('kunnskapsassistenten’s list, the default', () => {
  it('keeps the search, a time under each title, the pencil on «Ny tråd» and small links', () => {
    draw();
    expect(screen.getByRole('searchbox', { name: 'Søk i tråder' })).toBeTruthy();
    expect(document.querySelectorAll('.uib-threads time')).toHaveLength(2);
    expect(newThread().querySelector('svg')).toBeTruthy();
    expect(row('Hindre for KI i staten').getAttribute('data-size')).toBe('sm');
    expect(root()?.hasAttribute('data-variant')).toBe(false);
    expect(document.querySelector('.uib-threads-groups')).toBeNull();
  });

  it('counts only a title cut at its end, not one taller than its line', () => {
    withSizes({ scrollWidth: 300, clientWidth: 300, scrollHeight: 60, clientHeight: 24 });
    draw();
    fireEvent.pointerEnter(row('Hindre for KI i staten'));
    expect(document.querySelector('.uib-threads-overlay')).toBeNull();
  });
});

describe('the list without its search, `search={false}`', () => {
  it('draws no «Søk i tråder» and no count of matches', () => {
    draw({ search: false });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(document.querySelector('.uib-threads-search-status')).toBeNull();
    expect(row('Hindre for KI i staten')).toBeTruthy();
  });
});

describe('the design’s list, `variant="nav"`', () => {
  it('draws no time under a title, and the collection only when the host names one', () => {
    draw({ variant: 'nav' });
    expect(document.querySelector('.uib-threads time, .uib-threads-time')).toBeNull();
    expect(row('Hindre for KI i staten').querySelector('.uib-threads-meta')).toBeNull();
    expect(row('Retningslinjer for generativ KI').textContent).toContain('Kudos');
  });

  it('names each row by its title alone, as before', () => {
    draw({ variant: 'nav' });
    expect(row('Retningslinjer for generativ KI').getAttribute('aria-labelledby')).toBeTruthy();
  });

  it('draws «Ny tråd» with a plus before its words', () => {
    draw({ variant: 'nav' });
    expect(newThread().textContent).toBe('Ny tråd');
    expect(newThread().firstElementChild?.tagName.toLowerCase()).toBe('svg');
    expect(newThread().querySelectorAll('svg')).toHaveLength(1);
  });

  it('keeps «Ny tråd» in a row of its own above the list, which the list scrolls under', () => {
    draw({ variant: 'nav' });
    expect(newThread().parentElement?.className).toBe('uib-threads-top');
    expect(newThread().parentElement?.parentElement).toBe(root());
    cleanup();
    draw();
    expect(newThread().parentElement).toBe(root());
  });

  it('puts the host’s shortcuts, such as «Prosjekter», under «Ny tråd» and above the list', () => {
    draw({ variant: 'nav', shortcuts: <button type="button">Prosjekter</button> });
    const shortcut = screen.getByRole('button', { name: 'Prosjekter' });
    const box = shortcut.closest('.uib-threads-shortcuts') as HTMLElement;
    expect(box.parentElement).toBe(root());
    expect(
      newThread().compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const firstRow = row('Hindre for KI i staten');
    expect(box.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    draw({ variant: 'nav' });
    expect(document.querySelector('.uib-threads-shortcuts')).toBeNull();
  });

  it('holds the groups in one list, in order, each with its heading over its rows', () => {
    draw({ variant: 'nav' });
    expect(root()?.getAttribute('data-variant')).toBe('nav');
    const list = document.querySelector<HTMLElement>('.uib-threads-groups') as HTMLElement;
    expect(
      within(list)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['I dag', 'Siste 7 dager']);
  });

  it('keeps the rows at the panel’s size, not a small link’s, so the spacing is the panel’s', () => {
    draw({ variant: 'nav' });
    expect(row('Hindre for KI i staten').hasAttribute('data-size')).toBe(false);
  });

  it('keeps each row’s «…» menu, by its title, for the keyboard and screen readers', () => {
    draw({ variant: 'nav' });
    expect(
      screen.getByRole('button', { name: 'Flere valg for Hindre for KI i staten' }),
    ).toBeTruthy();
  });

  it('marks the open row as the page, as before', () => {
    draw({ variant: 'nav', currentId: 'a' });
    expect(row('Hindre for KI i staten').getAttribute('aria-current')).toBe('page');
  });

  it('shows no box when the title fits in its lines', () => {
    withSizes({ scrollWidth: 172, clientWidth: 172, scrollHeight: 48, clientHeight: 48 });
    draw({ variant: 'nav' });
    fireEvent.pointerEnter(row('Hindre for KI i staten'));
    expect(document.querySelector('.uib-threads-overlay')).toBeNull();
  });

  it('keeps the search when the host asks for both', () => {
    draw({ variant: 'nav', search: true });
    expect(screen.getByRole('searchbox', { name: 'Søk i tråder' })).toBeTruthy();
  });
});
