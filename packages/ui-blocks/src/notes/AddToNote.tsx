import { Button } from '@digdir/designsystemet-react';
import { PlusIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from './i18n.js';

export interface AddToNoteProps {
  /** The text a reader may choose from: a range wholly inside it offers the button. */
  within: () => Element | null | undefined;
  /** The reader chose «Legg til i notat» for the range. */
  onAdd: (range: Range) => void;
}

interface Place {
  top: number;
  left: number;
  range: Range;
}

// Under the chosen text's last line, its right edge at the text's end: the browser's own menu for
// chosen text, as Edge's, stands over it or at its start, so the two do not cover each other.
const GAP = 8;
// About the button's width, so it never starts off the left edge.
const MIN_RIGHT = 180;

const placeOf = (range: Range): Place | undefined => {
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
  const last = rects.at(-1) ?? range.getBoundingClientRect();
  if (!last || (last.width === 0 && last.height === 0)) return undefined;
  // Its right edge at the end (the stylesheet moves it back by its width), never off the left.
  return { top: last.bottom + GAP, left: Math.max(MIN_RIGHT, last.right), range };
};

/**
 * «Legg til i notat», under text the reader has chosen in an answer: a button of the service's own,
 * drawn once the choosing is done, and gone when the choice is. Mousedown on it keeps the text
 * chosen; Escape puts it away.
 */
export const AddToNote = ({ within, onAdd }: AddToNoteProps) => {
  const t = useT();
  const [place, setPlace] = useState<Place>();
  const pressing = useRef(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const read = () => {
      const root = within();
      const selection = document.getSelection();
      if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
        setPlace(undefined);
        return;
      }
      const range = selection.getRangeAt(0);
      const inside =
        root.contains(range.startContainer) &&
        root.contains(range.endContainer) &&
        selection.toString().trim() !== '';
      setPlace(inside ? placeOf(range) : undefined);
    };
    // While the mouse is down the text is still being chosen.
    const changed = () => {
      if (!pressing.current) read();
    };
    const down = (event: PointerEvent) => {
      if (button.current?.contains(event.target as Node)) return;
      pressing.current = true;
      setPlace(undefined);
    };
    const up = () => {
      pressing.current = false;
      // After the browser has settled the choice.
      requestAnimationFrame(read);
    };
    const away = () => setPlace(undefined);
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPlace(undefined);
    };
    document.addEventListener('selectionchange', changed);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    document.addEventListener('keydown', key);
    addEventListener('scroll', away, true);
    addEventListener('resize', away);
    return () => {
      document.removeEventListener('selectionchange', changed);
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('keydown', key);
      removeEventListener('scroll', away, true);
      removeEventListener('resize', away);
    };
  }, [within]);

  if (!place) return null;
  return createPortal(
    <div className="uib-add-to-note" style={{ top: place.top, left: place.left }}>
      <Button
        ref={button}
        data-size="sm"
        variant="primary"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          onAdd(place.range.cloneRange());
          document.getSelection()?.removeAllRanges();
          setPlace(undefined);
        }}
      >
        <PlusIcon aria-hidden />
        {t('notes.addToNote')}
      </Button>
    </div>,
    document.body,
  );
};
