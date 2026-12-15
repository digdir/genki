import { describe, expect, it } from 'vitest';
import { dropClosingSourceList, sourceListFilter, stripSourceLists } from './citations.js';

describe('source list lines', () => {
  it.each(['Kilder: [1]-[9]', '**Kilder:** [1], [2] og [3]', 'Kjelder: [2]', 'Sources: [1], [4].'])(
    'drops "%s" at the end of an answer',
    (line) => {
      expect(stripSourceLists(`Det kan jeg ikke svare på.\n\n${line}`)).toBe(
        'Det kan jeg ikke svare på.',
      );
    },
  );

  it.each([
    'Kilder: [1] s. 4',
    'Kilder: [1] s. 4–5, [2] s. 9',
    '**Kilder:** [1] s. 4 og [2] s. 7',
    'Kilder: [1] s. 5, 34 og 42',
    'Kilder: [1] s. 61 - 62 og [2] s. 3',
    'Kilder: [1, s. 5, 34 og 42], [2, s. 61 - 62]',
  ])('drops a source list line with pages, "%s", at the end of an answer', (line) => {
    expect(stripSourceLists(`Det kan jeg ikke svare på.\n\n${line}`)).toBe(
      'Det kan jeg ikke svare på.',
    );
  });

  it('recognises a source list line with pages in linear time', () => {
    const started = performance.now();
    stripSourceLists(`kilder: ${'[1, s. 1] s. 1–2 og '.repeat(20_000)}x`);
    stripSourceLists(`kilder: ${'[1 s. 1'.repeat(30_000)}`);
    stripSourceLists(`kilder: [1] s. 1${', 1 og 1 - 1'.repeat(20_000)}x`);
    stripSourceLists(`kilder: ${'[1, s. 1, 1 og 1] s. 1 og '.repeat(10_000)}[`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(stripSourceLists('Svar.\nKilder: [1, s. 4], [2, s. 9]')).toBe('Svar.');
  });

  it('keeps citations in the text and lines that say more than the numbers', () => {
    const text = 'Fristen er 1. mars [1].\nKildene viser at fristen gjelder alle [2].';
    expect(stripSourceLists(text)).toBe(text);
  });

  it('holds back a streamed source list line and lets other text through', () => {
    const out: string[] = [];
    const filter = sourceListFilter((t) => out.push(t));
    for (const piece of ['Fristen ', 'er 1. mars [1].\n\nKil', 'der: [1]', '-[9]'])
      filter.push(piece);
    filter.end();
    expect(out.join('')).toBe('Fristen er 1. mars [1].\n\n');

    const kept: string[] = [];
    const other = sourceListFilter((t) => kept.push(t));
    for (const piece of ['Kildene ', 'viser [1].']) other.push(piece);
    other.end();
    expect(kept.join('')).toBe('Kildene viser [1].');
  });
});

describe('a closing source list', () => {
  it('drops a source list the answer closes with, heading and entries', () => {
    expect(
      dropClosingSourceList(
        'Digdir hadde 394 ansatte [1].\n\n**Kilder:**\n[1] Årsrapport 2024 - https://kudos.dfo.no/d1\n- [2] Tildelingsbrev 2024\n',
      ),
    ).toBe('Digdir hadde 394 ansatte [1].');
  });

  it('keeps a source heading that more answer text follows, and an answer without one', () => {
    const middle = 'Svar [1].\n\n## Kilder\nKildene er uenige om fristen [2].';
    expect(dropClosingSourceList(middle)).toBe(middle);
    expect(dropClosingSourceList('Svar [1].\n[2] gjelder også.')).toBe(
      'Svar [1].\n[2] gjelder også.',
    );
  });

  it('drops a closing source list in linear time even on a heading followed by many tabs', () => {
    const started = performance.now();
    dropClosingSourceList(`Svar [1].\nkilde${'\t'.repeat(100_000)}x\n[1] Rapport`);
    dropClosingSourceList(`Svar [1].\nkilde${'\t:'.repeat(50_000)}\n[1] Rapport`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(dropClosingSourceList(`Svar [1].\n**Kilde:**${'\t'.repeat(1_000)}\n[1] Rapport`)).toBe(
      'Svar [1].',
    );
  });

  it('reads a long answer in linear time', () => {
    const started = performance.now();
    dropClosingSourceList(`${'[1] x\n'.repeat(50_000)}Svar.`);
    dropClosingSourceList(`Kilder\n${' '.repeat(50_000)}[1]`);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
