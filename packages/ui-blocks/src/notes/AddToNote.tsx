import { Button } from '@digdir/designsystemet-react';
import { ChatIcon, PlusIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from './i18n.js';

export interface AddToNoteProps {
  /** The text a reader may choose from: a range wholly inside it offers the button. */
  within: () => Element | null | undefined;
  /** The reader chose «Legg til i notat» for the range. */
  onAdd: (range: Range) => void;
  /** The reader chose «Spør om dette»: the range goes to the field, to ask about. */
  onAsk?: ((range: Range) => void) | undefined;
}

interface Place {
  top: number;
  left: number;
  /** Over the choice; under it when there is no room at the top of the window. */
  above: boolean;
  range: Range;
}

// Between the choice and the buttons.
const GAP = 8;
// Room the buttons need over the choice.
const ROOM = 48;
// About the buttons' width, so it never starts off the left edge.
const MIN_RIGHT = 340;

const placeOf = (range: Range): Place | undefined => {
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
  const last = rects.at(-1);
  if (!last) return undefined;
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const above = top >= ROOM;
  // Its right edge at the end (the stylesheet moves it back by its width), never off the left.
  return {
    top: above ? top - GAP : last.bottom + GAP,
    left: Math.max(MIN_RIGHT, above ? right : last.right),
    above,
    range,
  };
};

/** «Spør om dette» and «Legg til i notat» over text chosen in an answer; Escape hides them. */
export const AddToNote = ({ within, onAdd, onAsk }: AddToNoteProps) => {
  const t = useT();
  const [place, setPlace] = useState<Place>();
  const pressing = useRef(false);
  const buttons = useRef<HTMLDivElement>(null);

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
      if (buttons.current?.contains(event.target as Node)) return;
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
  const choose = (then: (range: Range) => void) => {
    then(place.range.cloneRange());
    document.getSelection()?.removeAllRanges();
    setPlace(undefined);
  };
  return createPortal(
    <div
      ref={buttons}
      className="uib-add-to-note"
      data-above={place.above || undefined}
      style={{ top: place.top, left: place.left }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {onAsk ? (
        <Button data-size="sm" data-color="neutral" variant="primary" onClick={() => choose(onAsk)}>
          <ChatIcon aria-hidden />
          {t('notes.askAbout')}
        </Button>
      ) : null}
      <Button
        data-size="sm"
        data-color="neutral"
        variant={onAsk ? 'secondary' : 'primary'}
        onClick={() => choose(onAdd)}
      >
        <PlusIcon aria-hidden />
        {t('notes.addToNote')}
      </Button>
    </div>,
    document.body,
  );
};
