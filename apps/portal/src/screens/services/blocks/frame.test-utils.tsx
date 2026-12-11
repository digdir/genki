import { LocaleProvider } from '@genai/i18n/react';
import {
  appPreviewProperty,
  Assistant,
  useLogOnly,
  useNotice,
  type AppPreviewBridge,
} from '@genai/ui-assembly';
import { BuiltInTextScope } from '@genai/ui-blocks';
import { act } from '@testing-library/react';
import { useState, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach } from 'vitest';

/** The bridge the page offers the preview frame `frame`. */
export const bridgeOf = (frame: Element | null): AppPreviewBridge => {
  const bridge: unknown = frame && Reflect.get(frame, appPreviewProperty);
  if (!bridge) throw new Error('no preview frame with a bridge');
  return bridge as AppPreviewBridge;
};

/** The preview frame on the page, or `null`. */
export const previewFrame = () =>
  document.querySelector<HTMLIFrameElement>('iframe.service-preview-app');

const sentNowhere = () => undefined;

// What the app's preview build draws from the bridge, in short: jsdom loads no frame.
const StandIn = ({ bridge }: { bridge: AppPreviewBridge }) => {
  const preview = useSyncExternalStore(bridge.subscribe, bridge.current);
  const [say, notice] = useNotice();
  const { onFeedback } = useLogOnly(say, sentNowhere);
  const [openThread] = useState(bridge.thread);
  return (
    <LocaleProvider preference={preview.language}>
      <BuiltInTextScope looks={preview.looks}>
        <Assistant
          api={preview.api}
          layout={preview.layout}
          service={preview.service}
          tenant={preview.tenant}
          refBlocks={preview.refBlocks}
          projects={preview.projects}
          projectGoalInAnswers={false}
          shellSizes={preview.theme?.shell}
          decorations={preview.theme?.decorations}
          language={preview.language}
          onNotice={say}
          onFeedback={onFeedback}
          onThreadChange={bridge.threadChanged}
          openThread={openThread}
        />
      </BuiltInTextScope>
      {notice}
    </LocaleProvider>
  );
};

const ancestors = (node: Node) => {
  const path: Node[] = [];
  for (let at = node.parentNode; at; at = at.parentNode) path.push(at);
  return path;
};

const moved = (was: readonly Node[], now: readonly Node[]) =>
  was.length !== now.length || was.some((node, i) => node !== now[i]);

/** How a browser moves a frame: with `moveBefore` it keeps its page, else the page loads again. */
export type FrameMoves = 'kept' | 'loaded again';

const start = (moves: FrameMoves) => {
  const drawn = new Map<HTMLIFrameElement, { root: Root; beside: HTMLElement; at: Node[] }>();
  const own = Element.prototype.moveBefore;
  if (moves === 'kept')
    Element.prototype.moveBefore = function (this: Element, node: Node, child: Node | null) {
      this.insertBefore(node, child);
      // Moved with its page: the frames inside keep theirs.
      for (const [frame, kept] of drawn) if (node.contains(frame)) kept.at = ancestors(frame);
    };
  else Reflect.deleteProperty(Element.prototype, 'moveBefore');
  const unload = (frame: HTMLIFrameElement) => {
    const found = drawn.get(frame);
    if (!found) return;
    drawn.delete(frame);
    act(() => found.root.unmount());
    found.beside.remove();
  };
  const look = () => {
    for (const [frame, { at }] of drawn)
      if (!frame.isConnected || moved(at, ancestors(frame))) unload(frame);
    for (const frame of document.querySelectorAll<HTMLIFrameElement>(
      'iframe.service-preview-app',
    )) {
      if (drawn.has(frame)) continue;
      const beside = document.createElement('div');
      beside.className = 'frame-stand-in';
      frame.after(beside);
      const root = createRoot(beside);
      drawn.set(frame, { root, beside, at: ancestors(frame) });
      act(() => root.render(<StandIn bridge={bridgeOf(frame)} />));
    }
  };
  const watching = new MutationObserver((changes) => {
    // What the stand-in draws is the frame's own page, not a change of the portal's.
    const inside = (node: Node) => [...drawn.values()].some(({ beside }) => beside.contains(node));
    if (!changes.every((change) => inside(change.target))) look();
  });
  watching.observe(document.body, { childList: true, subtree: true });
  return () => {
    watching.disconnect();
    for (const frame of [...drawn.keys()]) unload(frame);
    if (own) Element.prototype.moveBefore = own;
    else Reflect.deleteProperty(Element.prototype, 'moveBefore');
  };
};

/** Draws a stand-in for the page in each preview frame of this file's tests, from the bridge as the app does. */
export const drawPreviewFrames = (moves: FrameMoves = 'loaded again') => {
  let stop: (() => void) | undefined;
  beforeEach(() => {
    stop = start(moves);
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
  });
};
