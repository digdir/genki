// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Threads, type ThreadsProps } from './Threads.js';
import type { ThreadItem } from './types.js';

document.getAnimations ??= () => [];

const long =
  'Hva rapporteres om regnskap, kostnader og bevilgning i årsrapportene for 2022 og 2023, og hvordan forklarer virksomhetene avvikene fra budsjett?';
const now = new Date(2026, 11, 8, 14);
const threads: ThreadItem[] = [
  { id: 'a', title: 'Hindre for KI i staten', updatedAt: new Date(2026, 11, 8, 13) },
  { id: 'long', title: long, updatedAt: new Date(2026, 11, 8, 12) },
  { id: 'b', title: 'Retningslinjer for generativ KI', updatedAt: new Date(2026, 11, 8, 11) },
  { id: 'c', title: 'Tildelingsbrev og mål for 2024', updatedAt: new Date(2026, 11, 8, 10) },
];

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date'] });
});

const windowSize = {
  innerWidth: Object.getOwnPropertyDescriptor(window, 'innerWidth'),
  innerHeight: Object.getOwnPropertyDescriptor(window, 'innerHeight'),
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const name of ['scrollWidth', 'clientWidth', 'scrollHeight', 'clientHeight'])
    Reflect.deleteProperty(HTMLElement.prototype, name);
  for (const [name, descriptor] of Object.entries(windowSize))
    if (descriptor) Object.defineProperty(window, name, descriptor);
  Reflect.deleteProperty(document.documentElement, 'clientWidth');
  document.documentElement.removeAttribute('dir');
  document.documentElement.style.direction = '';
});

/** A right-to-left page, whose window is 1440 wide whatever a test set every element's width to. */
const rightToLeft = () => {
  document.documentElement.setAttribute('dir', 'rtl');
  document.documentElement.style.direction = 'rtl';
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    value: 1440,
  });
};

/** jsdom lays nothing out, so this sets what a browser measured at 1440 × 900, before the render. */
const layOut = ({
  width = 1440,
  height = 900,
  listStart = 28,
  listEnd = 256,
  firstTop = 222,
  boxHeight = 104,
  linkEnd = listEnd,
  cutAtEnd = false,
}: Partial<
  Record<
    'width' | 'height' | 'listStart' | 'listEnd' | 'firstTop' | 'boxHeight' | 'linkEnd',
    number
  > & { cutAtEnd: boolean }
> = {}) => {
  // Every title is cut below its line, or at its end in the one-line list, so each row has a box.
  const sizes = cutAtEnd
    ? { scrollWidth: 420, clientWidth: 300 }
    : { scrollHeight: 72, clientHeight: 24 };
  for (const [name, value] of Object.entries(sizes))
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
  const rect = (index: number) =>
    new DOMRect(listStart, firstTop + index * 36, listEnd - listStart, 32);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.classList.contains('uib-threads-overlay')) return new DOMRect(0, 0, 404, boxHeight);
    // Where the list scrolls, from under «Ny tråd» to over the panel's foot.
    if (this.classList.contains('scroller')) return new DOMRect(16, 112, 240, 688);
    const lines = [...document.querySelectorAll<HTMLElement>('.uib-threads-row')];
    const line = lines.indexOf(this.closest<HTMLElement>('.uib-threads-row') as HTMLElement);
    if (line < 0) return new DOMRect();
    // The link ends before its line where the «…» stands beside it, as where nothing can hover.
    if (this.classList.contains('uib-threads-thread'))
      return new DOMRect(listStart, rect(line).top, linkEnd - listStart, 32);
    return rect(line);
  });
  return () => [...document.querySelectorAll('.uib-threads-row')].map((_, index) => rect(index));
};

const draw = (props: Partial<ThreadsProps> = {}) =>
  render(
    <Threads
      threads={threads}
      threadHref={(thread) => `/threads/${thread.id}`}
      newThreadHref="/"
      variant="nav"
      onRename={() => {}}
      onDelete={() => {}}
      {...props}
    />,
  );
const row = (title: string) => screen.getByRole('link', { name: title });
const lineOf = (title: string) => row(title).closest('.uib-threads-row') as HTMLElement;
const box = () => document.querySelector<HTMLElement>('.uib-threads-overlay');
const px = (value: string | undefined) => Number.parseFloat(value ?? '');

describe('the box a cut title shows in the design’s list, `variant="nav"`', () => {
  it('opens beside the row, level with its top and outside the list, so it covers no other row', () => {
    const rows = layOut();
    draw();
    fireEvent.pointerEnter(row(long));
    const shown = box() as HTMLElement;
    expect(shown.textContent).toContain(long);
    expect(shown.getAttribute('aria-hidden')).toBe('true');
    expect(shown.style.insetBlockStart).toBe('258px');
    expect(shown.style.insetInlineStart).toBe('256px');
    for (const other of rows())
      expect(px(shown.style.insetInlineStart)).toBeGreaterThanOrEqual(other.right);
    // Its width is the room beside the list and the line length the stylesheet allows, not the row's.
    expect(shown.style.inlineSize).toBe('');
    expect(shown.style.maxInlineSize).toBe('');
    expect(shown.hasAttribute('data-size')).toBe(false);
  });

  it('keeps the box inside the link, so a click on it opens the thread it names', () => {
    layOut();
    draw();
    fireEvent.pointerEnter(row(long));
    expect(box()?.parentElement).toBe(row(long));
  });

  it('stays open while the pointer crosses the row’s «…» on its way to the box, and closes when it leaves the row', () => {
    layOut();
    draw();
    fireEvent.pointerEnter(row(long));
    const menu = screen.getByRole('button', { name: `Flere valg for ${long}` });
    fireEvent.pointerLeave(row(long), { relatedTarget: menu });
    expect(box()).toBeTruthy();
    fireEvent.pointerLeave(lineOf(long), {
      relatedTarget: lineOf('Retningslinjer for generativ KI'),
    });
    expect(box()).toBeNull();
  });

  it('stays open while the pointer is on the box, and closes when it leaves the box for the page', () => {
    layOut();
    draw();
    fireEvent.pointerEnter(row(long));
    const shown = box() as HTMLElement;
    fireEvent.pointerLeave(row(long), { relatedTarget: shown });
    expect(box()).toBeTruthy();
    fireEvent.pointerLeave(shown, { relatedTarget: row(long) });
    expect(box()).toBeTruthy();
    fireEvent.pointerLeave(shown, { relatedTarget: document.body });
    expect(box()).toBeNull();
  });

  it('closes when the pointer leaves the row for the next one', () => {
    layOut();
    draw();
    fireEvent.pointerEnter(row(long));
    fireEvent.pointerLeave(row(long), { relatedTarget: row('Retningslinjer for generativ KI') });
    expect(row(long).querySelector('.uib-threads-overlay')).toBeNull();
  });

  it('opens on keyboard focus, and closes with Escape', () => {
    layOut();
    draw();
    fireEvent.focus(row(long));
    expect(box()?.style.insetInlineStart).toBe('256px');
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
    expect(box()).toBeNull();
  });

  it('moves up from a row near the window’s foot, so the whole box stays in the window', () => {
    layOut({ height: 900, firstTop: 760, boxHeight: 104 });
    draw();
    // The row's top is 832, so the box would end at 936, past the window's foot at 900.
    fireEvent.pointerEnter(row('Retningslinjer for generativ KI'));
    expect(box()?.style.insetBlockStart).toBe(`${900 - 104}px`);
    expect(box()?.style.maxBlockSize).toBe('900px');
  });

  it('moves up only at the window’s foot, not at the foot of where the list scrolls, since beside the list it covers nothing pinned under it', () => {
    layOut({ height: 900, firstTop: 688 });
    render(
      <div className="scroller" style={{ overflowY: 'auto' }}>
        <Threads
          threads={threads}
          threadHref={(thread) => `/threads/${thread.id}`}
          newThreadHref="/"
          variant="nav"
        />
      </div>,
    );
    // The row from 760: the box ends at 864, past the list's region at 800 but inside the window.
    fireEvent.pointerEnter(row('Retningslinjer for generativ KI'));
    expect(box()?.style.insetBlockStart).toBe('760px');
  });

  it('is never taller than the window, from its top edge', () => {
    layOut({ height: 80, firstTop: 10, boxHeight: 104 });
    draw();
    fireEvent.pointerEnter(row(long));
    expect(box()?.style.insetBlockStart).toBe('0px');
    expect(box()?.style.maxBlockSize).toBe('80px');
  });

  it('shows no box when the window has less room beside the list than a row is wide, so no row is covered', () => {
    // The list fills a narrow window, as in the shell's drawer.
    layOut({ width: 420, listStart: 20, listEnd: 400 });
    draw();
    fireEvent.pointerEnter(row(long));
    expect(box()).toBeNull();
    fireEvent.focus(row(long));
    expect(box()).toBeNull();
  });

  it('shows the box when the room beside the list is just a row wide', () => {
    layOut({ width: 256 + 228, listStart: 28, listEnd: 256 });
    draw();
    fireEvent.pointerEnter(row(long));
    expect(box()?.style.insetInlineStart).toBe('256px');
  });

  it('opens beside the whole line, past the «…» that stands beside the link where nothing can hover', () => {
    layOut({ listEnd: 256, linkEnd: 220 });
    draw();
    fireEvent.pointerEnter(row(long));
    expect(box()?.style.insetInlineStart).toBe('256px');
  });

  it('opens to the left of the row in a right-to-left page', () => {
    rightToLeft();
    // The list at the window's right edge, from 1184 to 1412 of 1440.
    layOut({ listStart: 1184, listEnd: 1412 });
    draw();
    fireEvent.pointerEnter(row(long));
    // Measured from the right edge, the inline start in this direction: it ends where the row begins.
    expect(box()?.style.insetInlineStart).toBe(`${1440 - 1184}px`);
  });
});

describe('the box a cut title shows in kunnskapsassistenten’s list, the default', () => {
  it('still opens over its own row, one line, to the window’s edge', () => {
    layOut({ cutAtEnd: true });
    draw({ variant: undefined });
    fireEvent.pointerEnter(row(long));
    const shown = box() as HTMLElement;
    expect(shown.style.insetInlineStart).toBe('28px');
    expect(shown.style.insetBlockStart).toBe('258px');
    expect(shown.style.maxInlineSize).toContain('calc(100vw - 28px');
    expect(shown.getAttribute('data-size')).toBe('sm');
  });

  it('measures its box from the right edge in a right-to-left page, so it opens over its own row', () => {
    rightToLeft();
    layOut({ cutAtEnd: true, listStart: 1184, listEnd: 1412 });
    draw({ variant: undefined });
    fireEvent.pointerEnter(row(long));
    expect(box()?.style.insetInlineStart).toBe('28px');
    expect(box()?.style.maxInlineSize).toContain('calc(100vw - 28px');
  });

  it('closes when the pointer moves onto the row’s «…», which stands over the box', () => {
    layOut({ cutAtEnd: true });
    draw({ variant: undefined });
    fireEvent.pointerEnter(row(long));
    const menu = screen.getByRole('button', { name: `Flere valg for ${long}` });
    fireEvent.pointerLeave(row(long), { relatedTarget: menu });
    expect(box()).toBeNull();
  });
});
