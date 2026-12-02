import { describe, expect, it } from 'vitest';
import { claimCoverage } from './claim-coverage.js';

const sources = (n: number) => n >= 1 && n <= 5;

describe('claim coverage', () => {
  it('counts each sentence of a paragraph as its own claim, so one marker covers one sentence', () => {
    const text =
      'Juss er den største hindringen [1]. Mange er usikre på hjemmel. Begge må ha hjemmel [2].';
    expect(claimCoverage(text, sources)).toEqual({ claims: 3, cited: 2 });
  });

  it('gives a marker written after the full stop to the sentence before it', () => {
    expect(claimCoverage('Tallet er 65 prosent. [1]\n\nDet er mange.', sources)).toEqual({
      claims: 2,
      cited: 1,
    });
  });

  it('counts a marker that leads to no source as no citation', () => {
    expect(claimCoverage('Tallet er 65 prosent [9].', sources)).toEqual({ claims: 1, cited: 0 });
  });

  it('leaves headings, lead-ins, emphasis-only lines and table headers out of the claims', () => {
    const text = [
      '# Hindringer',
      '',
      '**Kort sagt**',
      '',
      'Det er tre hindringer:',
      '- Juss [1]',
      '- Penger',
      '',
      '| Kilde | Anslag |',
      '|---|---|',
      '| Utredningen | 2,6 mrd. kr [3] |',
    ].join('\n');
    expect(claimCoverage(text, sources)).toEqual({ claims: 3, cited: 2 });
  });

  it('leaves code blocks and a closing italic note out of the claims, but counts a cited italic line', () => {
    const text = [
      'Juss er hindringen [1].',
      '```',
      'Dette er kode. Det er ikke en påstand.',
      '```',
      '*Svaret ble kuttet. Be om en kortere oppsummering.*',
      '*Fristen er 1. mai [2].*',
    ].join('\n\n');
    expect(claimCoverage(text, sources)).toEqual({ claims: 2, cited: 2 });
  });

  it('finds no claims in an empty answer', () => {
    expect(claimCoverage('', sources)).toEqual({ claims: 0, cited: 0 });
  });

  it('counts claims in linear time on adversarial input', () => {
    const started = performance.now();
    claimCoverage('[1]'.repeat(50_000), sources);
    claimCoverage(`**${'a'.repeat(100_000)}`, sources);
    claimCoverage('Setning [1]. '.repeat(20_000), sources);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
