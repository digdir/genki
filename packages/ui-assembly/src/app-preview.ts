import type { BuiltInLooks } from '@genai/contracts/block-looks';
import type { Locale } from '@genai/i18n';
import type { AssistantLayout } from '@genai/ui-blocks/builder';
import type { Decorations } from '@genai/ui-blocks/seasonal';
import {
  DocumentUploadError,
  FilterTooLarge,
  HttpError,
  NotAsked,
  type AssistantApi,
  type ProjectsApi,
} from './api.js';
import type { ShellSizes } from './Assistant.js';
import type { RefBlocks } from './registry.js';

/** The property of the frame element a page hands its preview of a service's app over on. */
export const appPreviewProperty = 'genkiAppPreview';

export interface AppPreviewTheme {
  /** The theme's stylesheet itself, for the frame's own `:root`. */
  css?: string | undefined;
  colorScheme?: 'light' | 'dark' | 'auto' | undefined;
  shell?: ShellSizes | undefined;
  decorations?: Decorations | undefined;
}

/** A service's app as its preview draws it, from a draft the framing page holds. */
export interface AppPreview {
  tenant: string;
  service: string;
  /** The layout as the host draws it, in `language`, with every pinned block in its place. */
  layout: AssistantLayout;
  api: AssistantApi;
  /** The visit's projects, one object for as long as the visit lasts. */
  projects?: ProjectsApi | undefined;
  refBlocks?: RefBlocks | undefined;
  looks?: BuiltInLooks | undefined;
  theme?: AppPreviewTheme | undefined;
  language: Locale;
  /** Who tries it: the person signed in to the framing page. */
  person?: string | undefined;
}

/** What the framing page offers its frame; read only from a page of the frame's own origin. */
export interface AppPreviewBridge {
  version: 1;
  /** What to draw now: the same object until something changes. */
  current: () => AppPreview;
  /** Calls `listener` after each change, until the function it gives back is called. */
  subscribe: (listener: () => void) => () => void;
  /** The thread a frame opens when it loads: the last one a frame had on screen. */
  thread: () => string | undefined;
  threadChanged: (id: string | undefined) => void;
  /** The framing page's own error classes, which its api throws. */
  errors: {
    HttpError: typeof HttpError;
    NotAsked: typeof NotAsked;
    TypeError: TypeErrorConstructor;
    /** Optional, so a page loaded before these were added still frames the app. */
    FilterTooLarge?: typeof FilterTooLarge | undefined;
    DocumentUploadError?: typeof DocumentUploadError | undefined;
  };
}

export interface AppPreviewHandle {
  bridge: AppPreviewBridge;
  /** Draws `next` in the frame, without loading it again. */
  show: (next: AppPreview) => void;
  /** Who hears which thread the frame has on screen, in place of the last. */
  hear: (onThreadChange: ((id: string | undefined) => void) | undefined) => void;
}

/** The framing page's side of the bridge, starting from `first` and the thread kept so far. */
export const createAppPreviewBridge = (
  first: AppPreview,
  thread?: string | undefined,
): AppPreviewHandle => {
  let shown = first;
  let kept = thread;
  let heard: ((id: string | undefined) => void) | undefined;
  const listeners = new Set<() => void>();
  return {
    bridge: {
      version: 1,
      current: () => shown,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      thread: () => kept,
      threadChanged: (id) => {
        kept = id;
        heard?.(id);
      },
      errors: { HttpError, NotAsked, TypeError, FilterTooLarge, DocumentUploadError },
    },
    show: (next) => {
      if (next === shown) return;
      shown = next;
      for (const listener of [...listeners])
        try {
          listener();
        } catch {
          // A frame that has gone without saying so.
          listeners.delete(listener);
        }
    },
    hear: (onThreadChange) => {
      heard = onThreadChange;
    },
  };
};

const isBridge = (value: unknown): value is AppPreviewBridge => {
  if (typeof value !== 'object' || value === null) return false;
  const bridge = value as Partial<AppPreviewBridge>;
  return (
    bridge.version === 1 &&
    typeof bridge.current === 'function' &&
    typeof bridge.subscribe === 'function' &&
    typeof bridge.thread === 'function' &&
    typeof bridge.threadChanged === 'function' &&
    typeof bridge.errors?.HttpError === 'function' &&
    typeof bridge.errors.NotAsked === 'function' &&
    typeof bridge.errors.TypeError === 'function' &&
    [bridge.errors.FilterTooLarge, bridge.errors.DocumentUploadError].every(
      (made) => made === undefined || typeof made === 'function',
    )
  );
};

/** The bridge the page framing `view` offers, only when that page is of the frame's own origin. */
export const appPreviewOf = (view: Window): AppPreviewBridge | undefined => {
  try {
    if (view.parent === view) return undefined;
    // `frameElement` is null unless the parent is of the same origin.
    const frame = view.frameElement;
    if (!frame || view.parent.location.origin !== view.location.origin) return undefined;
    const bridge: unknown = Reflect.get(frame, appPreviewProperty);
    return isBridge(bridge) ? bridge : undefined;
  } catch {
    return undefined;
  }
};

type Own = (error: unknown) => unknown;

const ownGenerator = async function* <T, R>(made: AsyncGenerator<T, R>, own: Own) {
  try {
    return yield* made;
  } catch (error) {
    throw own(error);
  }
};

const isGenerator = (value: unknown): value is AsyncGenerator<unknown, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  Symbol.asyncIterator in value &&
  typeof (value as { next?: unknown }).next === 'function';

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { then?: unknown }).then === 'function';

const ownCalls = (target: object, own: Own, depth: number): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(target).map(([key, value]) => {
      if (typeof value === 'function')
        return [
          key,
          (...args: unknown[]) => {
            let made: unknown;
            try {
              made = (value as (...given: unknown[]) => unknown).apply(target, args);
            } catch (error) {
              throw own(error);
            }
            if (isGenerator(made)) return ownGenerator(made, own);
            if (isThenable(made))
              return Promise.resolve(made).then(undefined, (error: unknown) => {
                throw own(error);
              });
            return made;
          },
        ];
      if (depth > 0 && typeof value === 'object' && value !== null && !Array.isArray(value))
        return [key, ownCalls(value, own, depth - 1)];
      return [key, value];
    }),
  );

/** `api` with its errors made this realm's own, so the assembly tells a refusal or a missing thread apart. */
export const inOwnRealm = <A extends object>(api: A, errors: AppPreviewBridge['errors']): A => {
  if (errors.HttpError === HttpError && errors.NotAsked === NotAsked) return api;
  const own: Own = (error) => {
    if (error instanceof errors.NotAsked) return new NotAsked(error.message);
    if (error instanceof errors.HttpError)
      return new HttpError(error.status, error.message, error.code);
    if (error instanceof errors.TypeError) return new TypeError(error.message);
    if (errors.FilterTooLarge && error instanceof errors.FilterTooLarge)
      return new FilterTooLarge(error.field);
    if (errors.DocumentUploadError && error instanceof errors.DocumentUploadError)
      return new DocumentUploadError(error.reason);
    return error;
  };
  return ownCalls(api, own, 1) as A;
};
