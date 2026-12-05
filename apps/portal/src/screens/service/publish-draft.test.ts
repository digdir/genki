import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../api';
import type { PublishedDefinition } from '../../types';
import { publishDraft } from './publish';

const definition = (version: number, at: string, instructions = 'Svar kort.') => ({
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: '991825827', id: 'klarsprak', name: 'Klarspråk', version },
  spec: {
    purpose: 'Skriver om tekst til klarspråk',
    riskClass: 'limited',
    riskConfirmation: { by: 'employee:x', at, reasons: ['Ok'], riskClass: 'limited' },
    strategy: { id: 'single-call', version: 1, config: { instructions } },
  },
});

const testEdition: PublishedDefinition = {
  kind: 'Service',
  tenant: '991825827',
  id: 'klarsprak',
  version: 8,
  publishedBy: 'employee:x',
  publishedAt: '2026-12-05T13:36:27.942Z',
  reason: 'Lagret i testutgaven',
  definition: definition(8, '2026-12-05T13:36:27.602Z'),
  files: { 'prompts/a.md': 'A' },
};

const fakeApi = (latest: PublishedDefinition = testEdition) => {
  const publishDefinition = vi.fn(async () => ({ ...testEdition, version: latest.version + 1 }));
  const api = {
    completeDefinition: async (d: Record<string, unknown>) => d,
    validate: async () => ({ valid: true }),
    getDefinition: async () => ({ latest }),
    publishDefinition,
  } as unknown as ApiClient;
  return { api, publishDefinition };
};

describe('publishing a draft', () => {
  it('publishing an unchanged testutgave promotes its version without making a new one', async () => {
    const { api, publishDefinition } = fakeApi();
    const reconfirmed = definition(8, '2026-12-05');
    const outcome = await publishDraft(
      api,
      reconfirmed,
      { 'prompts/a.md': 'A' },
      'Endrer Varianter.',
      3,
      false,
      testEdition,
    );
    expect(publishDefinition).not.toHaveBeenCalled();
    expect(outcome.ok && outcome.published.version).toBe(8);
  });

  it('saves a real edit as a new version before it is promoted', async () => {
    const { api, publishDefinition } = fakeApi();
    const outcome = await publishDraft(
      api,
      definition(8, '2026-12-05', 'Svar langt.'),
      { 'prompts/a.md': 'A' },
      'Endrer Instruksjoner.',
      3,
      false,
      testEdition,
    );
    expect(publishDefinition).toHaveBeenCalledOnce();
    expect(outcome.ok && outcome.published.version).toBe(9);
  });

  it('saves a new version when only a prompt file changed', async () => {
    const { api, publishDefinition } = fakeApi();
    await publishDraft(
      api,
      definition(8, '2026-12-05'),
      { 'prompts/a.md': 'B' },
      'Endrer Instruksjoner.',
      3,
      false,
      testEdition,
    );
    expect(publishDefinition).toHaveBeenCalledOnce();
  });

  it('publishes through the server when a newer version was published since the page loaded', async () => {
    const newer = { ...testEdition, version: 9, definition: definition(9, '2026-12-05T15:00:00Z') };
    const { api, publishDefinition } = fakeApi(newer);
    const outcome = await publishDraft(
      api,
      definition(8, '2026-12-05'),
      { 'prompts/a.md': 'A' },
      'Endrer Varianter.',
      3,
      false,
      testEdition,
    );
    expect(publishDefinition).toHaveBeenCalledOnce();
    expect(outcome.ok && outcome.published.version).toBe(10);
  });
});
