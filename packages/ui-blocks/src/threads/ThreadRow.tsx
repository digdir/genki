import { Badge, Link } from '@digdir/designsystemet-react';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { plainClick } from '../dom.js';
import type { RowTime } from './grouping.js';

export interface ThreadRowProps {
  title: string;
  href: string;
  /** The conversation on screen. */
  current: boolean;
  time: RowTime | undefined;
  dataset: string | undefined;
  /** A plain click, for a host with its own router. Clicks that open a new tab are the browser's. */
  onOpen: (() => void) | undefined;
  /** The title wraps, up to the lines its style allows, at the panel's size (the `nav` variant). */
  wrap?: boolean | undefined;
  /** A finished answer the person has not opened yet: a dot after the title, named by this text. */
  done?: string | undefined;
}

/** Where the hover box is drawn, in viewport coordinates. */
interface Anchor {
  top: number;
  /** From the window's inline-start edge to the box's, so it mirrors in a right-to-left page. */
  start: number;
}

/** The width a fixed box's insets are measured in. */
const viewportWidth = () => document.documentElement.clientWidth || window.innerWidth;

/** A box's top, and its edges along the line, each measured from the window's inline-start edge. */
const edgesOf = (element: Element) => {
  const box = element.getBoundingClientRect();
  if (getComputedStyle(element).direction !== 'rtl')
    return { top: box.top, start: box.left, end: box.right, size: box.width };
  const width = viewportWidth();
  return { top: box.top, start: width - box.right, end: width - box.left, size: box.width };
};

/** The row's whole line, its «…» included, which the pointer crosses on its way to the box. */
const lineOf = (row: HTMLElement) => row.closest<HTMLElement>('.uib-threads-row') ?? row;

/** One thread: a link named by its title alone, with a box showing what its lines cut off. */
export const ThreadRow = ({
  title,
  href,
  current,
  time,
  dataset,
  onOpen,
  wrap = false,
  done,
}: ThreadRowProps) => {
  const titleId = useId();
  const doneId = useId();
  const titleRef = useRef<HTMLSpanElement>(null);
  const rowRef = useRef<HTMLAnchorElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  const [anchor, setAnchor] = useState<Anchor | undefined>(undefined);

  useEffect(() => {
    const element = titleRef.current;
    if (!element) return;
    // A pixel of slack absorbs sub-pixel rounding on rows where nothing is hidden. A wrapping title
    // is cut below its last line, not at its end.
    const measure = () =>
      setClipped(
        element.scrollWidth - element.clientWidth > 1 ||
          (wrap && element.scrollHeight - element.clientHeight > 1),
      );
    measure();
    // Again once the web font has loaded: a title that fits only in the fallback face needs a box.
    let live = true;
    const fonts: FontFaceSet | undefined = document.fonts;
    void fonts?.ready.then(() => {
      if (live) measure();
    });
    if (typeof ResizeObserver === 'undefined')
      return () => {
        live = false;
      };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      live = false;
      observer.disconnect();
    };
    // `current` too: the open row is bolder, which widens the title without resizing its box.
  }, [title, current, wrap]);

  const show = useCallback(() => {
    const row = rowRef.current;
    // Only when something is hidden: a box repeating a title already seen whole gives nothing.
    if (!row || !clipped) return;
    if (!wrap) {
      const edges = edgesOf(row);
      setAnchor({ top: edges.top, start: edges.start });
      return;
    }
    // Beside the line, outside the list, so every row stays where it can be clicked.
    const edges = edgesOf(lineOf(row));
    // A narrow window has less room beside the list than a row is wide: no box, and no row covered.
    if (viewportWidth() - edges.end < edges.size) return;
    setAnchor({ top: edges.top, start: edges.end });
  }, [clipped, wrap]);

  const hide = useCallback(() => setAnchor(undefined), []);

  // The box hangs past the row's edge, so moving onto it is not a leave (WCAG 1.4.13, hoverable).
  const leave = useCallback(
    (event: { relatedTarget: EventTarget | null }) => {
      const to = event.relatedTarget;
      const node = to instanceof Node ? to : null;
      const row = rowRef.current;
      const held = row && wrap ? lineOf(row) : row;
      if (node && (held?.contains(node) || overlayRef.current?.contains(node))) return;
      setAnchor(undefined);
    },
    [wrap],
  );

  // On its way to the box beside it the pointer crosses the row's «…», which is outside the link.
  const open = anchor !== undefined;
  useEffect(() => {
    const row = rowRef.current;
    if (!open || !wrap || !row) return;
    const line = lineOf(row);
    if (line === row) return;
    line.addEventListener('pointerleave', leave);
    return () => line.removeEventListener('pointerleave', leave);
  }, [open, wrap, leave]);

  const meta = (withTime: boolean) =>
    time || dataset ? (
      <span className="uib-threads-meta">
        {time ? (
          withTime ? (
            <time className="uib-threads-time" dateTime={time.dateTime} title={time.title}>
              {time.text}
            </time>
          ) : (
            <span className="uib-threads-time">{time.text}</span>
          )
        ) : null}
        {dataset ? <span className="uib-threads-dataset">{dataset}</span> : null}
      </span>
    ) : null;

  return (
    <Link
      ref={rowRef}
      href={href}
      // A wrapping row keeps the panel's size, so its spacing is the panel's tokens, not a small link's.
      data-size={wrap ? undefined : 'sm'}
      className="uib-threads-thread"
      aria-current={current ? 'page' : undefined}
      // The title alone: with the time in it, the name would change with the clock.
      aria-labelledby={titleId}
      aria-describedby={done ? doneId : undefined}
      onClick={(event) => {
        if (!onOpen || !plainClick(event)) return;
        event.preventDefault();
        onOpen();
      }}
      onPointerEnter={show}
      onPointerLeave={leave}
      onFocus={show}
      onBlur={hide}
    >
      {/* The dot right after the title's text, so it takes no line of its own under the title. */}
      <span className="uib-threads-thread-line">
        <span className="uib-threads-thread-title" id={titleId} ref={titleRef}>
          {title}
        </span>
        {done ? (
          <span className="uib-threads-done">
            <Badge data-color="accent" data-size="sm" aria-hidden />
            <span className="ds-sr-only" id={doneId}>
              {done}
            </span>
          </span>
        ) : null}
      </span>
      {meta(true)}
      {/* Inside the link, so a click on the box is a click on the row, middle click included. */}
      {anchor ? (
        <RowOverlay
          ref={overlayRef}
          anchor={anchor}
          wrap={wrap}
          onDismiss={hide}
          onPointerLeave={leave}
        >
          <span className="uib-threads-overlay-title">
            {title}
            {/* The box covers the row's dot where it stands over the row, so it repeats it. */}
            {done ? (
              <Badge className="uib-threads-overlay-done" data-color="accent" data-size="sm" />
            ) : null}
          </span>
          {meta(false)}
        </RowOverlay>
      ) : null}
    </Link>
  );
};

interface RowOverlayProps {
  anchor: Anchor;
  /** A wrapping row's box: beside the row, outside the list, at the panel's size. */
  wrap: boolean;
  /** Escape, a scroll, a resize: anything that ends the hover from outside. */
  onDismiss: () => void;
  onPointerLeave: (event: PointerEvent<Element>) => void;
  ref: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

/** The whole row again, over it or, when it wraps, beside it (WCAG 1.4.13: dismissible, hoverable, persistent). */
const RowOverlay = ({
  anchor,
  wrap,
  onDismiss,
  onPointerLeave,
  ref,
  children,
}: RowOverlayProps) => {
  useEffect(() => {
    // Captured and prevented, so the first Escape closes the box and not a dialog around the panel.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onDismiss();
    };
    document.addEventListener('keydown', onKeyDown, true);
    // Captured, so a scroll inside the panel closes it too.
    window.addEventListener('scroll', onDismiss, true);
    window.addEventListener('resize', onDismiss);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onDismiss, true);
      window.removeEventListener('resize', onDismiss);
    };
  }, [onDismiss]);

  // Up from the window's foot and never taller than the window, before the paint, so it is never cut.
  const [fit, setFit] = useState<{ top: number; room: number }>();
  useLayoutEffect(() => {
    const box = ref.current;
    if (!wrap || !box) return;
    const room = window.innerHeight;
    const height = Math.min(box.getBoundingClientRect().height, room);
    setFit({ top: Math.max(Math.min(anchor.top, room - height), 0), room });
  }, [anchor, wrap, ref]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="uib-threads-overlay"
      onPointerLeave={onPointerLeave}
      data-size={wrap ? undefined : 'sm'}
      style={{
        insetBlockStart: `${fit?.top ?? anchor.top}px`,
        insetInlineStart: `${anchor.start}px`,
        ...(wrap
          ? fit
            ? { maxBlockSize: `${fit.room}px` }
            : {}
          : {
              maxInlineSize: `calc(100vw - ${anchor.start}px - var(--genai-threads-overlay-edge-gap, var(--ds-size-4)))`,
            }),
      }}
    >
      {children}
    </div>
  );
};
