// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Threads } from './Threads.js';
import type { ThreadItem } from './types.js';

document.getAnimations ??= () => [];

const thread: ThreadItem = {
  id: 'dss-regnskap',
  title:
    'Hva rapporteres om regnskap, kostnader og bevilgning i DSS sine årsrapporter for 2022 og 2023?',
  updatedAt: Date.now(),
};

/** jsdom lays nothing out, so these tests set what a browser would have measured. */
const withWidths = (scrollWidth: number, clientWidth: number) => {
  for (const [name, value] of [
    ['scrollWidth', scrollWidth],
    ['clientWidth', clientWidth],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
};

afterEach(() => {
  cleanup();
  for (const name of ['scrollWidth', 'clientWidth'])
    Reflect.deleteProperty(HTMLElement.prototype, name);
  Reflect.deleteProperty(document, 'fonts');
});

const view = (currentId?: string) => (
  <Threads threads={[thread]} threadHref={(t) => `/threads/${t.id}`} currentId={currentId} />
);
const link = () => screen.getByRole('link', { name: thread.title });
const overlay = () => document.querySelector<HTMLElement>('.uib-threads-overlay');

describe('a row whose title is cut off', () => {
  it('has the whole title as its name, whatever is shown', () => {
    render(view());
    expect(link()).toBeTruthy();
  });

  it('gets no tooltip when the title fits', () => {
    render(view());
    expect(link().getAttribute('title')).toBeNull();
  });

  it('shows the whole row in a box when the title is cut, hidden from screen readers', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.pointerEnter(link());
    expect(overlay()?.textContent).toContain(thread.title);
    expect(overlay()?.getAttribute('aria-hidden')).toBe('true');
  });

  it('closes the box when the pointer leaves the row', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.pointerEnter(link());
    fireEvent.pointerLeave(link());
    expect(overlay()).toBeNull();
  });

  it('puts the box inside the link, so a click on it opens the thread', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.pointerEnter(link());
    expect(overlay()?.parentElement).toBe(link());
  });

  it('stays while the pointer moves from the row onto the box, and closes when it leaves the box', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.pointerEnter(link());
    const box = overlay() as HTMLElement;
    fireEvent.pointerLeave(link(), { relatedTarget: box });
    expect(overlay()).toBeTruthy();
    fireEvent.pointerLeave(box, { relatedTarget: document.body });
    expect(overlay()).toBeNull();
  });

  it('opens the box on focus, and closes it with Escape', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.focus(link());
    expect(overlay()).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(overlay()).toBeNull();
  });

  it('takes the first Escape for the box and lets the second through, to a dialog around the panel', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.focus(link());
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true);
  });

  it('lets other keys through while the box is open', () => {
    withWidths(420, 300);
    render(view());
    fireEvent.focus(link());
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(true);
    expect(overlay()).toBeTruthy();
  });

  it('shows no box when the whole title fits', () => {
    withWidths(300, 300);
    render(view());
    fireEvent.pointerEnter(link());
    expect(overlay()).toBeNull();
  });

  it('does not count half a pixel as a cut', () => {
    withWidths(300.5, 300);
    render(view());
    fireEvent.pointerEnter(link());
    expect(overlay()).toBeNull();
  });

  it('measures again when the row becomes the open one, which draws the title bolder', () => {
    withWidths(300, 300);
    const { rerender } = render(view());
    fireEvent.pointerEnter(link());
    expect(overlay()).toBeNull();
    withWidths(420, 300);
    rerender(view(thread.id));
    fireEvent.pointerEnter(link());
    expect(overlay()).toBeTruthy();
  });

  it('measures again once the web font has loaded', async () => {
    let arrive = () => {};
    const ready = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready } });
    withWidths(300, 300);
    render(view());
    fireEvent.pointerEnter(link());
    expect(overlay()).toBeNull();
    withWidths(420, 300);
    await act(async () => {
      arrive();
      await ready;
    });
    fireEvent.pointerEnter(link());
    expect(overlay()).toBeTruthy();
  });
});

describe('a row whose answer is done', () => {
  it('marks it with a dot on the title line instead of a tag, described by «Ferdig» for a screen reader', () => {
    render(
      <Threads threads={[{ ...thread, done: true }]} threadHref={(t) => `/threads/${t.id}`} />,
    );
    const line = link().querySelector('.uib-threads-thread-line');
    expect(line?.querySelector('.ds-badge')?.getAttribute('aria-hidden')).toBe('true');
    expect(link().querySelector('.ds-tag')).toBeNull();
    const label = screen.getByText('Ferdig');
    expect(label.classList.contains('ds-sr-only')).toBe(true);
    expect(link().getAttribute('aria-describedby')).toBe(label.id);
  });

  it('puts the dot right after the title, and repeats it in the box that shows a cut title', () => {
    withWidths(420, 300);
    render(
      <Threads threads={[{ ...thread, done: true }]} threadHref={(t) => `/threads/${t.id}`} />,
    );
    const title = link().querySelector('.uib-threads-thread-title');
    expect(title?.nextElementSibling?.querySelector('.ds-badge')).toBeTruthy();
    fireEvent.pointerEnter(link());
    // After the title, outside its clamp of a few lines, so a long title cannot cut it off.
    const boxTitle = overlay()?.querySelector('.uib-threads-overlay-title');
    expect(boxTitle?.nextElementSibling?.classList.contains('ds-badge')).toBe(true);
  });

  it('shows nothing extra for a row that is not done', () => {
    render(view());
    expect(link().textContent).not.toContain('Ferdig');
    expect(link().getAttribute('aria-describedby')).toBeNull();
  });
});
