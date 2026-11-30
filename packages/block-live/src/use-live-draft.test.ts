// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { LiveSession } from './live-draft.js';
import { useLiveDraft } from './use-live-draft.js';

afterEach(cleanup);

const encoder = new TextEncoder();

describe('useLiveDraft', () => {
  it('opens the stream on mount, shows who is here and closes it on unmount', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let aborted = false;
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') return new Response(null, { status: 204 });
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
      });
      return new Response(
        new ReadableStream<Uint8Array>({
          start: (c) => {
            controller = c;
          },
        }),
      );
    };
    const session: LiveSession<unknown> = {
      revision: 0,
      receive: () => undefined,
      applyAt: async () => ({ ok: true }),
    };
    const { result, unmount } = renderHook(() =>
      useLiveDraft({
        tenant: '991825827',
        block: 'kort',
        draft: 'draft-0001',
        session,
        fetch: fetch as typeof globalThis.fetch,
        id: () => 'tab-00001',
      }),
    );
    expect(result.current.state.status).toBe('connecting');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'hello',
            peer: 'owner-a.tab-00001',
            presence: [
              { peer: 'owner-b.tab-00002', name: 'Per', kind: 'person', selection: [], at: 1 },
            ],
            proposals: [],
          })}\n\n`,
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(result.current.state).toMatchObject({ status: 'live', others: [{ name: 'Per' }] });
    unmount();
    expect(aborted).toBe(true);
  });

  it('opens nothing while there is no draft and starts once one is open', async () => {
    const opened: string[] = [];
    const fetch = async (input: RequestInfo | URL) => {
      opened.push(String(input));
      return new Response(new ReadableStream<Uint8Array>());
    };
    const session: LiveSession<unknown> = {
      revision: 0,
      receive: () => undefined,
      applyAt: async () => ({ ok: true }),
    };
    const { result, rerender, unmount } = renderHook(
      ({ draft }: { draft: string | undefined }) =>
        useLiveDraft({
          tenant: '991825827',
          block: 'kort',
          draft,
          session: draft ? session : undefined,
          fetch: fetch as typeof globalThis.fetch,
          id: () => 'tab-00001',
        }),
      { initialProps: { draft: undefined as string | undefined } },
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(result.current.live).toBeUndefined();
    expect(opened).toEqual([]);
    rerender({ draft: 'draft-0001' });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(opened).toHaveLength(1);
    unmount();
  });
});
