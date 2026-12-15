import { describe, expect, it, vi } from 'vitest';
import { keptPlacesOf, loadLayout } from './host.js';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const layout = { zones: { primary: [], main: [], secondary: [] } };

const genki = (shown: Record<string, unknown>) =>
  vi.fn(async (url: string | URL | Request) =>
    String(url) === '/api/v1/models'
      ? json({ data: [{ id: 'ka__default' }] })
      : json({ layout, ...shown }),
  ) as unknown as typeof fetch;

describe('the interface the host reads', () => {
  it('reads «Egne dokumenter» and its limit where the service and the environment keep them', async () => {
    const shown = await loadLayout(genki({ ownDocuments: { maxBytes: 10_485_760 } }), 'ka', {});
    expect(shown?.ownDocuments).toEqual({ maxBytes: 10_485_760 });
  });

  it('leaves «Egne dokumenter» out where the interface does not give it, or gives no limit', async () => {
    expect((await loadLayout(genki({}), 'ka', {}))?.ownDocuments).toBeUndefined();
    expect(
      (await loadLayout(genki({ ownDocuments: { maxBytes: 'mye' } }), 'ka', {}))?.ownDocuments,
    ).toBeUndefined();
  });

  it("the hosted app shows «Dine dokumenter» and a project's «Egne dokumenter» each from its own key", async () => {
    const limit = { maxBytes: 10_485_760 };
    const projectsOnly = await loadLayout(genki({ projectDocuments: limit }), 'ka', {});
    expect(projectsOnly?.projectDocuments).toEqual(limit);
    expect(projectsOnly?.ownDocuments).toBeUndefined();

    const api = {
      projects: { list: 'projects' },
      projectDocuments: (l: { maxBytes: number }) => ({ project: l.maxBytes }),
      keptDocuments: (l: { maxBytes: number }) => ({ own: l.maxBytes }),
    };
    expect(keptPlacesOf(api, { projectDocuments: limit })).toEqual({
      projects: { list: 'projects', documents: { project: limit.maxBytes } },
      keptDocuments: undefined,
    });
    expect(keptPlacesOf(api, { ownDocuments: limit })).toEqual({
      projects: { list: 'projects' },
      keptDocuments: { own: limit.maxBytes },
    });
  });
});
