// @vitest-environment jsdom
import {
  answerOps,
  OpsRefused,
  parseSource,
  sourceWithIds,
  type DraftEntry,
  type OpsRequest,
} from '@genai/block-ops';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ApiError } from './api/error';
import { blockDraftsApi, type BlockDraftsApi, type BlockDraftView } from './api/block-drafts';
import type { ApiContext } from './api';
import { useBlockDraft } from './block-draft';

afterEach(cleanup);

const text = `apiVersion: genai/v1
kind: Block
metadata:
  tenant: '991825827'
  id: kort
  name: Kort # vises i katalogen
spec:
  tier: declarative
  title: { nb: Kort }
  zones: [main]
  template:
    version: 1
    root:
      type: card
      children: []
`;

const rename = (value: string) => ({ op: 'setField' as const, path: ['metadata', 'name'], value });

const fakeApi = ({ exists = true } = {}) => {
  const parsed = parseSource(text);
  if (!parsed.ok) throw new Error('fixture');
  const state = sourceWithIds({ definition: parsed.definition, source: text });
  let served: { draft: string; revision: number; state: typeof state } | undefined = exists
    ? { draft: 'utkast-1', revision: 0, state }
    : undefined;
  const log: DraftEntry[] = [];
  const requests: OpsRequest[] = [];
  const published: { draft: string; revision: number; reason: string }[] = [];
  let offline = 0;
  let refusing = false;
  const view = (): BlockDraftView => {
    if (!served) throw new ApiError(404, undefined);
    return {
      draft: served.draft,
      block: 'kort',
      revision: served.revision,
      baseVersion: 0,
      source: served.state.source,
      definition: served.state.definition,
      updatedBy: 'person:kari',
      updatedAt: '2026-11-29T08:00:00.000Z',
      problems: [],
    };
  };
  const api: BlockDraftsApi = {
    list: async () => ({ data: [] }),
    get: async () => view(),
    start: async () => {
      served = { draft: 'utkast-1', revision: 0, state };
      return view();
    },
    send: async (_tenant, _id, request) => {
      requests.push(request);
      if (refusing) {
        refusing = false;
        throw new OpsRefused(new ApiError(422, undefined));
      }
      if (offline > 0) {
        offline -= 1;
        throw new TypeError('Failed to fetch');
      }
      if (!served) return { ok: false, reason: 'gone' };
      const answer = answerOps(served, log.slice(request.revision), request, {
        by: 'person:kari',
        at: '2026-11-29T08:00:00.000Z',
      });
      if ('invalid' in answer) throw new OpsRefused(new ApiError(422, undefined));
      if (answer.next && answer.entry) {
        served = answer.next;
        log.push(answer.entry);
      }
      return answer.response;
    },
    since: async () => ({ revision: served?.revision ?? 0, data: [] }),
    publish: async (_tenant, _id, draft, revision, reason) => {
      published.push({ draft, revision, reason });
      served = undefined;
      return { block: 'kort', version: 1, publishedAt: '2026-11-29T08:00:00.000Z', files: [] };
    },
    discard: async () => {
      served = undefined;
      return { block: 'kort', discarded: true };
    },
  };
  return {
    api,
    requests,
    published,
    refuseNext: () => {
      refusing = true;
    },
    goOffline: (times: number) => {
      offline = times;
    },
  };
};

const options = { reason: 'Arbeider med kortet', autosaveMs: 10, retryMs: 20 };

describe('useBlockDraft', () => {
  it('reports no draft on a 404 and opens the one it starts', async () => {
    const { api } = fakeApi({ exists: false });
    const view = renderHook(() => useBlockDraft(api, '991825827', 'kort', options));
    await waitFor(() => expect(view.result.current.load.status).toBe('none'));

    await act(() => view.result.current.start());

    expect(view.result.current.load.status).toBe('ready');
    expect(view.result.current.state?.source).toContain('id: card-1');
  });

  it('saves edits made close together in one request after the pause', async () => {
    const { api, requests } = fakeApi();
    const view = renderHook(() => useBlockDraft(api, '991825827', 'kort', options));
    await waitFor(() => expect(view.result.current.status).toBe('saved'));

    act(() => {
      view.result.current.apply([rename('A')]);
      view.result.current.apply([rename('B')]);
    });
    expect(view.result.current.status).toBe('saving');
    await waitFor(() => expect(view.result.current.status).toBe('saved'));

    expect(requests).toHaveLength(1);
    expect(requests[0]?.ops).toEqual([rename('A'), rename('B')]);
    expect(view.result.current.revision).toBe(1);
    expect(view.result.current.state?.source).toContain('name: B # vises i katalogen');
  });

  it('keeps the edits while offline and sends them again later', async () => {
    const { api, requests, goOffline } = fakeApi();
    goOffline(1);
    const seen: (string | undefined)[] = [];
    const view = renderHook(() => {
      const draft = useBlockDraft(api, '991825827', 'kort', options);
      seen.push(draft.status);
      return draft;
    });
    await waitFor(() => expect(view.result.current.status).toBe('saved'));

    act(() => view.result.current.apply([rename('A')]));
    await waitFor(() => expect(requests).toHaveLength(2));
    await waitFor(() => expect(view.result.current.status).toBe('saved'));

    expect(seen).toContain('offline');

    expect(requests.map((r) => r.ops)).toEqual([[rename('A')], [rename('A')]]);
    expect(view.result.current.revision).toBe(1);
  });

  it('saves what is pending before it publishes from the latest revision', async () => {
    const { api, published } = fakeApi();
    const view = renderHook(() =>
      useBlockDraft(api, '991825827', 'kort', { ...options, autosaveMs: 60_000 }),
    );
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    act(() => view.result.current.apply([rename('A')]));

    const edition = await act(() => view.result.current.publish());

    expect(edition?.version).toBe(1);
    expect(published).toEqual([{ draft: 'utkast-1', revision: 1, reason: options.reason }]);
    expect(view.result.current.load.status).toBe('none');
  });

  it('stops saving an edit the server refuses instead of retrying it', async () => {
    const { api, requests, refuseNext } = fakeApi();
    refuseNext();
    const view = renderHook(() => useBlockDraft(api, '991825827', 'kort', options));
    await waitFor(() => expect(view.result.current.status).toBe('saved'));

    act(() => view.result.current.apply([rename('A')]));
    await waitFor(() => expect(view.result.current.status).toBe('refused'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));

    expect(requests).toHaveLength(1);
    expect(view.result.current.state?.source).toContain('name: Kort #');
  });

  it('undoes to the exact text it had before the edit', async () => {
    const { api } = fakeApi();
    const view = renderHook(() => useBlockDraft(api, '991825827', 'kort', options));
    await waitFor(() => expect(view.result.current.status).toBe('saved'));
    const before = view.result.current.state?.source;

    act(() => view.result.current.apply([rename('A')]));
    act(() => view.result.current.undo());

    expect(view.result.current.state?.source).toBe(before);
    expect(view.result.current.canRedo).toBe(true);
  });
});

describe('api.blockDrafts.send', () => {
  const sentHeaders: Record<string, string>[] = [];
  const answering = (status: number, body: unknown) => {
    const ctx: ApiContext = {
      get: () => Promise.reject(new Error('unused')),
      request: () => Promise.reject(new Error('unused')),
      tenantPath: (tenant) => `/tenants/${tenant}`,
      send: async (_method, _path, _body, headers) => {
        sentHeaders.push(headers ?? {});
        return new Response(JSON.stringify(body), { status });
      },
    };
    return blockDraftsApi(ctx).send('991825827', 'kort', { draft: 'd', revision: 0, ops: [] });
  };

  it('hands back a conflict as an answer, a gone draft as gone, and refuses an invalid edit', async () => {
    const conflict = {
      type: 'urn:genai:problem:block-draft-conflict',
      ok: false,
      reason: 'conflict',
    };

    expect(await answering(409, conflict)).toEqual(conflict);
    expect(await answering(410, { type: 'urn:genai:problem:block-draft-gone' })).toEqual({
      ok: false,
      reason: 'gone',
    });
    await expect(answering(422, { title: 'ugyldig' })).rejects.toBeInstanceOf(OpsRefused);
  });

  it('sends edits without a change reason, since a draft is not live', async () => {
    sentHeaders.length = 0;
    await answering(200, { ok: true });

    expect(sentHeaders).toEqual([{}]);
  });

  it('lets a lost race or a server error be retried instead of refused', async () => {
    const stale = answering(409, { type: 'urn:genai:problem:block-draft-stale' });
    const failing = answering(503, {});

    await expect(stale).rejects.toBeInstanceOf(ApiError);
    await expect(stale).rejects.not.toBeInstanceOf(OpsRefused);
    await expect(failing).rejects.not.toBeInstanceOf(OpsRefused);
  });
});
