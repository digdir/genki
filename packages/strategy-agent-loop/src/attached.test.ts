import type { Input } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { attachedChunks, attachedMeta, attachedNote, searchedMeta } from './attached.js';

const attached = (name: string, text: string, page?: number) => ({
  mime: 'text/markdown',
  body: { kind: 'text' as const, text },
  meta: { [attachedMeta]: true, name, sha256: name, ...(page ? { page } : {}) },
});

describe('files attached to a question', () => {
  it('no file is ever cut short', () => {
    // More than the old 100,000 characters: the intake let it through whole, so all of it is read.
    const long = 'x'.repeat(150_000);
    const input: Input = {
      parts: [attached('rapport.pdf', long, 1), attached('vedlegg.txt', 'slutt')],
    };
    const chunks = attachedChunks(input);

    expect(
      chunks
        .filter((c) => c.title === 'rapport.pdf')
        .map((c) => c.content)
        .join(''),
    ).toBe(long);
    expect(chunks.find((c) => c.title === 'vedlegg.txt')?.content).toBe('slutt');
  });

  it('a file too big for the prompt is named to the model as one to search', () => {
    const input: Input = {
      parts: [
        {
          mime: 'text/plain',
          body: { kind: 'text', text: '' },
          meta: { [searchedMeta]: true, name: 'arsrapport-2024.pdf' },
        },
      ],
    };

    expect(attachedChunks(input)).toEqual([]);
    const note = attachedNote([], true, input);
    expect(note).toContain('arsrapport-2024.pdf');
    expect(note).toMatch(/too long to read whole.*search/s);
  });
});
