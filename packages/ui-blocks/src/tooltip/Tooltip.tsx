import { Tooltip as DsTooltip } from '@digdir/designsystemet-react';
import { useEffect, type ComponentPropsWithRef } from 'react';

// Designsystemet draws every tooltip in a document as one manual popover of this class.
const drawnTooltips = '.ds-tooltip[popover]';

const held = new WeakMap<Window, { count: number; stop: () => void }>();

/** Closes the window's open tooltip when it loses focus or the pointer leaves, until released. */
export const holdTooltipsClosing = (view: Window): (() => void) => {
  let hold = held.get(view);
  if (!hold) {
    const close = () => {
      // A move off every anchor is Designsystemet's own close: it also drops a tooltip about to show.
      view.document.documentElement.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
      for (const tip of view.document.querySelectorAll<HTMLElement>(drawnTooltips))
        if (tip.matches(':popover-open')) tip.hidePopover();
    };
    // A pointer that leaves the document, for the page around a frame too, goes to no element here.
    const left = (event: MouseEvent) => {
      if (!event.relatedTarget) close();
    };
    view.addEventListener('blur', close);
    view.document.addEventListener('mouseout', left);
    hold = {
      count: 0,
      stop: () => {
        view.removeEventListener('blur', close);
        view.document.removeEventListener('mouseout', left);
      },
    };
    held.set(view, hold);
  }
  const kept = hold;
  kept.count += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    kept.count -= 1;
    if (kept.count > 0) return;
    kept.stop();
    held.delete(view);
  };
};

/** Designsystemet's tooltip, closed also when its window loses focus or the pointer leaves it. */
export const Tooltip = (props: ComponentPropsWithRef<typeof DsTooltip>) => {
  useEffect(() => holdTooltipsClosing(window), []);
  return <DsTooltip {...props} />;
};
