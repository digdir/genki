import { describe, expect, it } from 'vitest';
import type { OwnDocument } from '@genai/ui-blocks';
import type { Turn } from './api.js';
import { cleanOwnName, keptSourceTitle, withOwnNames } from './own-names.js';

const turn = (documentId: string, title = keptSourceTitle): Turn =>
  ({
    id: 't1',
    question: 'Når er ferien?',
    askedAt: 0,
    answer: {
      text: 'I juli [1].',
      sources: [{ index: 1, title, documentId, own: 'kept', excerpts: [] }],
    },
  }) as unknown as Turn;

const row = (id: string, name: string) => ({ id, name }) as unknown as OwnDocument;

describe("a kept document's name on its card in the hosted assistant (#1377 Q6)", () => {
  it("a kept document's card in the hosted assistant shows its cleaned file name", () => {
    const [named] = withOwnNames([turn('@kept::k1')], [[row('k1', 'Ferieplan_juli-2026.pdf')]]);

    expect(named?.answer?.sources?.[0]?.title).toBe('Ferieplan juli 2026');
  });

  it('a kept document the page does not know keeps «Eget dokument»', () => {
    const [named] = withOwnNames([turn('@kept::k9')], [[row('k1', 'Ferieplan.pdf')]]);

    expect(named?.answer?.sources?.[0]?.title).toBe(keptSourceTitle);
  });

  it('cleans a file name as the platform does: no extension, underscores or dashes', () => {
    expect(cleanOwnName('Budsjett__2027-utkast.docx')).toBe('Budsjett 2027 utkast');
    expect(cleanOwnName('notat')).toBe('notat');
    expect(cleanOwnName('.pdf')).toBe('.pdf');
  });
});
