import { describe, expect, it } from 'vitest';
import { pdfTitle } from './index.js';
import { pdfWithBrokenPages } from './testing/index.js';

describe("reading an uploaded PDF's own title (#1377)", () => {
  it("the Title in the PDF's metadata is read as it is written", async () => {
    const pdf = pdfWithBrokenPages(['Side'], [], { title: 'Årsrapport 2025 – Digdir' });

    expect(await pdfTitle(pdf)).toBe('Årsrapport 2025 – Digdir');
  });

  it('a PDF with no Title has none', async () => {
    expect(await pdfTitle(pdfWithBrokenPages(['Side'], []))).toBeUndefined();
  });

  it('a file pdf.js cannot open has no title, and no error', async () => {
    expect(await pdfTitle(new TextEncoder().encode('%PDF-1.4 broken'))).toBeUndefined();
  });

  it('a PDF over the size limit is not opened for its title', async () => {
    const pdf = pdfWithBrokenPages(['Side'], [], { title: 'Årsrapport' });

    expect(await pdfTitle(pdf, { maxBytes: pdf.byteLength - 1 })).toBeUndefined();
  });

  it('a title longer than the limit is cut to it', async () => {
    const pdf = pdfWithBrokenPages(['Side'], [], { title: 'Å'.repeat(600) });

    expect(await pdfTitle(pdf)).toBe('Å'.repeat(300));
  });
});
