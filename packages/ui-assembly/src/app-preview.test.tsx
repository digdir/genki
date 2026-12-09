// @vitest-environment jsdom
import type { StreamEvent } from '@genai/client';
import { fromTemplate } from '@genai/ui-blocks';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DocumentUploadError,
  FilterTooLarge,
  HttpError,
  NotAsked,
  type AssistantApi,
} from './api.js';
import {
  appPreviewOf,
  appPreviewProperty,
  createAppPreviewBridge,
  inOwnRealm,
  type AppPreview,
} from './app-preview.js';
import { Assistant } from './Assistant.js';

const api: AssistantApi = {
  loadModels: vi.fn(async () => []),
  loadThreads: vi.fn(async () => [
    { id: 't-kept', title: 'Tråden fra før', updatedAt: Date.now(), service: 'ka' },
  ]),
  loadThread: vi.fn(async () => ({ title: 'Tråden fra før', turns: [] })),
  loadCorpora: vi.fn(async () => []),
  loadFields: vi.fn(async () => []),
  loadFacets: vi.fn(async () => []),
  loadAbout: vi.fn(async () => undefined),
  // eslint-disable-next-line require-yield -- nothing is asked in these tests
  ask: async function* (): AsyncGenerator<StreamEvent, void> {
    return;
  },
};

const preview = (over: Partial<AppPreview> = {}): AppPreview => ({
  tenant: 'digdir',
  service: 'ka',
  layout: fromTemplate('knowledge-assistant').layout,
  api,
  language: 'nb',
  ...over,
});

// A window as `appPreviewOf` reads it: its parent, its origin and the element it is framed by.
const windowOf = (over: {
  parent?: unknown;
  origin?: string;
  parentOrigin?: string | (() => string);
  frame?: object | null;
}) => {
  const view = {
    location: { origin: over.origin ?? 'https://portal.example' },
    frameElement: over.frame ?? null,
    parent: over.parent,
  } as unknown as Window & { parent: unknown };
  if (over.parent === undefined) {
    const parentOrigin = over.parentOrigin ?? 'https://portal.example';
    view.parent = {
      location: {
        get origin() {
          return typeof parentOrigin === 'function' ? parentOrigin() : parentOrigin;
        },
      },
    };
  }
  return view as unknown as Window;
};

const offering = (bridge: unknown) => ({ [appPreviewProperty]: bridge });

describe('the bridge a page offers its preview of a service’s app', () => {
  it('draws each change of the draft in the frame without loading it again', () => {
    const first = preview();
    const handle = createAppPreviewBridge(first);
    const heard = vi.fn();
    const stop = handle.bridge.subscribe(heard);
    expect(handle.bridge.current()).toBe(first);
    handle.show(first);
    expect(heard).not.toHaveBeenCalled();
    const next = preview({ language: 'en' });
    handle.show(next);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(handle.bridge.current()).toBe(next);
    stop();
    handle.show(preview());
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('keeps the thread a frame had on screen for the frame that loads next', () => {
    const handle = createAppPreviewBridge(preview(), 't-1');
    const onThreadChange = vi.fn();
    handle.hear(onThreadChange);
    expect(handle.bridge.thread()).toBe('t-1');
    handle.bridge.threadChanged('t-2');
    expect(handle.bridge.thread()).toBe('t-2');
    expect(onThreadChange).toHaveBeenCalledWith('t-2');
    handle.hear(undefined);
    handle.bridge.threadChanged(undefined);
    expect(handle.bridge.thread()).toBeUndefined();
    expect(onThreadChange).toHaveBeenCalledTimes(1);
  });

  it('stops calling a frame that went without saying so', () => {
    const handle = createAppPreviewBridge(preview());
    const gone = vi.fn(() => {
      throw new TypeError("can't access dead object");
    });
    const alive = vi.fn();
    handle.bridge.subscribe(gone);
    handle.bridge.subscribe(alive);
    handle.show(preview());
    handle.show(preview());
    expect(gone).toHaveBeenCalledTimes(1);
    expect(alive).toHaveBeenCalledTimes(2);
  });
});

describe('the preview mode of a service’s app', () => {
  const { bridge } = createAppPreviewBridge(preview());

  it('reads the bridge from the element it is framed by, on a page of its own origin', () => {
    expect(appPreviewOf(windowOf({ frame: offering(bridge) }))).toBe(bridge);
  });

  it('refuses the preview mode at the top level', () => {
    const top = windowOf({ frame: offering(bridge) });
    (top as unknown as { parent: unknown }).parent = top;
    expect(appPreviewOf(top)).toBeUndefined();
  });

  it('refuses the preview mode in a frame of a page of another origin', () => {
    // The browser gives no frame element to a page of another origin, and throws on its address.
    expect(appPreviewOf(windowOf({}))).toBeUndefined();
    const refused = () => {
      throw new DOMException(
        'Blocked a frame from accessing a cross-origin frame',
        'SecurityError',
      );
    };
    expect(appPreviewOf(windowOf({ frame: offering(bridge), parentOrigin: refused }))).toBe(
      undefined,
    );
    expect(
      appPreviewOf(windowOf({ frame: offering(bridge), parentOrigin: 'https://other.example' })),
    ).toBeUndefined();
  });

  it('reads nothing from its frame element that is not a bridge of this version', () => {
    expect(appPreviewOf(windowOf({ frame: {} }))).toBeUndefined();
    expect(appPreviewOf(windowOf({ frame: offering({ ...bridge, version: 2 }) }))).toBeUndefined();
    expect(appPreviewOf(windowOf({ frame: offering(() => bridge) }))).toBeUndefined();
  });

  it('reads a bridge from a page loaded before it offered its filter and upload errors', () => {
    const older = {
      HttpError: bridge.errors.HttpError,
      NotAsked: bridge.errors.NotAsked,
      TypeError: bridge.errors.TypeError,
    };
    const earlier = { ...bridge, errors: older };
    expect(appPreviewOf(windowOf({ frame: offering(earlier) }))).toBe(earlier);
    const wrong = { ...bridge, errors: { ...older, FilterTooLarge: 'not a class' } };
    expect(appPreviewOf(windowOf({ frame: offering(wrong) }))).toBeUndefined();
  });
});

// The framing page's error classes, as they are to a frame: other classes with the same shape.
class TheirHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
class TheirNotAsked extends Error {}
class TheirTypeError extends TypeError {}
class TheirFilterTooLarge extends Error {
  constructor(readonly field: string) {
    super(field);
  }
}
class TheirDocumentUploadError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
const theirs = {
  HttpError: TheirHttpError as unknown as typeof HttpError,
  NotAsked: TheirNotAsked as unknown as typeof NotAsked,
  TypeError: TheirTypeError as unknown as TypeErrorConstructor,
  FilterTooLarge: TheirFilterTooLarge as unknown as typeof FilterTooLarge,
  DocumentUploadError: TheirDocumentUploadError as unknown as typeof DocumentUploadError,
};

describe('the framing page’s api, in the frame', () => {
  it('makes the page’s errors the frame’s own, so a refusal and a missing thread are told apart', async () => {
    const their = {
      loadThread: async () => {
        throw new TheirHttpError(404, 'Conversation not found', 'conversation_not_found');
      },
      cutOff: () => {
        throw new TheirTypeError('Failed to fetch');
      },
      // eslint-disable-next-line require-yield -- refused before anything is said
      ask: async function* (): AsyncGenerator<StreamEvent, void> {
        throw new TheirNotAsked('Spørsmålet ble avvist');
      },
      projects: {
        load: async () => {
          throw new TheirHttpError(403, 'Forbidden');
        },
      },
      other: async () => {
        throw new RangeError('kept as it is');
      },
    };
    const own = inOwnRealm(their, theirs);
    const missing = await own.loadThread().catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(HttpError);
    expect(missing).toMatchObject({ status: 404, code: 'conversation_not_found' });
    expect(() => own.cutOff()).toThrow(TypeError);
    expect(() => own.cutOff()).not.toThrow(TheirTypeError);
    const refused = await own
      .ask()
      .next()
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(NotAsked);
    expect(refused).toMatchObject({ message: 'Spørsmålet ble avvist' });
    await expect(own.projects.load()).rejects.toBeInstanceOf(HttpError);
    await expect(own.other()).rejects.toBeInstanceOf(RangeError);
  });

  it('makes a filter with too many values and a refused upload the frame’s own, so the reader is told why', async () => {
    const their = {
      loadFacets: async () => {
        throw new TheirFilterTooLarge('type');
      },
      documents: {
        upload: async () => {
          throw new TheirDocumentUploadError('too_large');
        },
      },
    };
    const own = inOwnRealm(their, theirs);
    const tooLarge = await own.loadFacets().catch((error: unknown) => error);
    expect(tooLarge).toBeInstanceOf(FilterTooLarge);
    expect(tooLarge).toMatchObject({ field: 'type' });
    const refused = await own.documents.upload().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DocumentUploadError);
    expect(refused).toMatchObject({ reason: 'too_large' });
  });

  it('streams what the page’s api says, and passes an api of its own realm through untouched', async () => {
    const said = { type: 'delta', text: 'Hei' } as unknown as StreamEvent;
    const their = {
      ask: async function* (): AsyncGenerator<StreamEvent, string> {
        yield said;
        return 'ferdig';
      },
    };
    const own = inOwnRealm(their, theirs).ask();
    expect(await own.next()).toEqual({ value: said, done: false });
    expect(await own.next()).toEqual({ value: 'ferdig', done: true });
    expect(inOwnRealm(api, { HttpError, NotAsked, TypeError })).toBe(api);
  });
});

describe('a preview that loads again', () => {
  beforeEach(() => {
    window.matchMedia = ((media: string) => ({
      media,
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    Element.prototype.scrollIntoView ??= () => {};
    Element.prototype.scrollTo ??= () => {};
    document.getAnimations ??= () => [];
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    history.replaceState(null, '', '/');
  });
  afterEach(cleanup);

  it('opens the thread it had on screen, where the address names none', async () => {
    const onThreadChange = vi.fn();
    render(
      <Assistant
        api={api}
        layout={fromTemplate('knowledge-assistant').layout}
        service="ka"
        tenant="digdir"
        openThread="t-kept"
        onThreadChange={onThreadChange}
      />,
    );
    await waitFor(() => expect(api.loadThread).toHaveBeenCalledWith('t-kept'));
  });
});
