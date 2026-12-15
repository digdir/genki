import { describe, expect, it } from 'vitest';
import { exampleElement } from './context.js';
import { runTool, type Call } from './tools.js';

const tenant = '991825827';

const detail = {
  editions: [{ version: 1, publishedAt: '2026-11-29T00:00:00Z', reason: 'Første' }],
  edition: { version: 1, definition: exampleElement(tenant) },
  usedIn: [],
};

const contextWhere = (published: Response): { call: Call; tenant: string; portal: string } => ({
  tenant,
  portal: 'https://portal.example',
  call: async (method, path) => {
    if (method === 'GET') return Response.json(detail);
    if (path === '/definitions/validate') return Response.json({ valid: true });
    return published.clone();
  },
});

const edit = {
  element: 'kildeliste',
  baseEdition: 1,
  patch: [{ op: 'replace', path: '/spec/texts/nb/heading', value: 'Kildene' }],
  summary: 'Kortere overskrift på kildelista',
};

describe('an edit genki refuses for another reason than a newer edition', () => {
  it('says what genki answered and never that someone saved a newer edition', async () => {
    const archived = Response.json(
      { type: 'urn:genai:problem:service-archived', title: 'Arkivert', status: 409 },
      { status: 409 },
    );

    const result = await runTool(contextWhere(archived), 'edit_design_element', edit);

    expect(result?.isError).toBe(true);
    expect(result?.content[0]).toMatchObject({ text: expect.stringContaining('Arkivert') });
    expect(JSON.stringify(result)).not.toContain('is newer than edition');
  });

  it('answers a stale refusal with the newer edition', async () => {
    const stale = Response.json(
      { type: 'urn:genai:problem:definition-stale', title: 'Nyere', status: 409 },
      { status: 409 },
    );

    const result = await runTool(contextWhere(stale), 'edit_design_element', edit);

    expect(JSON.stringify(result)).toContain('is newer than edition');
  });
});
