import { conversionText } from '@genai/port-knowledge';
import { describe, expect, it } from 'vitest';
import { markdownParts } from './markdown-parts.js';
import { partsSectionChunks } from './parts-section.js';

const partsOf = (text: string) => markdownParts(text).flatMap((unit) => unit.parts);

describe('markdownParts', () => {
  it('markdown-parts reads ATX and setext headings and skips headings in code fences', () => {
    const text = [
      'Veileder',
      '========',
      '',
      'Innledning.',
      '',
      '## Ansvar ##',
      '',
      'Den behandlingsansvarlige.',
      '',
      'Behandling',
      '----------',
      '',
      '```md',
      '# Ikke en overskrift',
      '```',
      '',
      '~~~',
      '## Heller ikke',
      '~~~',
      '',
      '#Ingen overskrift uten mellomrom',
      '',
      '### Kontakt',
      'Skriv til oss.',
    ].join('\n');
    const parts = partsOf(text);
    expect(parts.map((p) => [p.kind, p.level, p.text, p.headingPath])).toEqual([
      ['section_header', 1, 'Veileder', []],
      ['text', null, 'Innledning.', ['Veileder']],
      ['section_header', 2, 'Ansvar', ['Veileder']],
      ['text', null, 'Den behandlingsansvarlige.', ['Veileder', 'Ansvar']],
      ['section_header', 2, 'Behandling', ['Veileder']],
      ['code', null, '```md\n# Ikke en overskrift\n```', ['Veileder', 'Behandling']],
      ['code', null, '~~~\n## Heller ikke\n~~~', ['Veileder', 'Behandling']],
      ['text', null, '#Ingen overskrift uten mellomrom', ['Veileder', 'Behandling']],
      ['section_header', 3, 'Kontakt', ['Veileder', 'Behandling']],
      ['text', null, 'Skriv til oss.', ['Veileder', 'Behandling', 'Kontakt']],
    ]);
    expect(parts.map((p) => p.native)).toEqual([
      'line:1',
      'line:4',
      'line:6',
      'line:8',
      'line:10',
      'line:13',
      'line:17',
      'line:21',
      'line:23',
      'line:24',
    ]);
  });

  it('keeps every part in one unit, with offsets into the parts joined by a blank line', () => {
    const units = markdownParts('# Å\n\nÆøå 😀 tekst.\n\n- en\n- to');
    expect(units).toHaveLength(1);
    const [unit] = units;
    expect(unit).toMatchObject({ unit: 1, kind: 'section', label: 'Å', seqFrom: 0, seqTo: 2 });
    const text = conversionText(unit?.parts ?? []);
    expect(text).toBe('Å\n\nÆøå 😀 tekst.\n\n- en\n- to');
    for (const part of unit?.parts ?? [])
      expect([...text].slice(part.start ?? 0, part.end ?? 0).join('')).toBe(part.text);
    expect(unit?.textEnd).toBe([...text].length);
  });

  it('a text with no heading is one part per block under no heading path, and drops thematic breaks', () => {
    const parts = partsOf('Første avsnitt.\n\n---\n\nAndre avsnitt.');
    expect(parts.map((p) => [p.kind, p.text, p.headingPath])).toEqual([
      ['text', 'Første avsnitt.', []],
      ['text', 'Andre avsnitt.', []],
    ]);
  });

  it('a list item ends a paragraph, so a line of dashes under a list is no heading', () => {
    const parts = partsOf('## Krav\nIntro.\n- punkt en\n1. punkt to\n---\n## Neste\n\nTekst.');
    expect(parts.map((p) => [p.kind, p.text, p.headingPath])).toEqual([
      ['section_header', 'Krav', []],
      ['text', 'Intro.', ['Krav']],
      ['text', '- punkt en\n1. punkt to', ['Krav']],
      ['section_header', 'Neste', []],
      ['text', 'Tekst.', ['Neste']],
    ]);
  });

  it('a text that opens with a rule keeps its text, since only YAML is front matter', () => {
    const parts = partsOf('---\n\n# Veileder\n\nFørste avsnitt.\n\n---\n\n## Neste\n\nTekst.');
    expect(parts.map((p) => p.text)).toEqual(['Veileder', 'Første avsnitt.', 'Neste', 'Tekst.']);
  });

  it('a wrapped line that starts with a year, or an empty bullet, does not end a paragraph', () => {
    expect(partsOf('Tilskuddet ble innført i\n2024. Det gjelder alle.').map((p) => p.text)).toEqual(
      ['Tilskuddet ble innført i\n2024. Det gjelder alle.'],
    );
    expect(partsOf('Første linje\n-\nTredje').map((p) => p.kind)).toEqual([
      'section_header',
      'text',
    ]);
    expect(partsOf('Intro.\n1. en\n2. to').map((p) => p.text)).toEqual(['Intro.', '1. en\n2. to']);
  });

  it('skips YAML front matter at the start, so its last line is no heading', () => {
    const parts = partsOf('---\ntitle: Veileder\n---\n\nTekst.\n\n---\n\nMer.');
    expect(parts.map((p) => [p.kind, p.text, p.headingPath])).toEqual([
      ['text', 'Tekst.', []],
      ['text', 'Mer.', []],
    ]);
  });

  it('cuts a paragraph or code block over the longest part at its lines, and a line over it into slices', () => {
    const parts = markdownParts('# Å\n\nen\nto\ntre\n\n😀😀😀', { maxPartLength: 7 }).flatMap(
      (unit) => unit.parts,
    );
    expect(parts.map((p) => [p.text, p.native])).toEqual([
      ['Å', 'line:1'],
      ['en\nto', 'line:3'],
      ['tre', 'line:5'],
      ['😀😀😀', 'line:7'],
    ]);
    expect(
      markdownParts('😀😀😀😀', { maxPartLength: 4 }).flatMap((u) => u.parts.map((p) => p.text)),
    ).toEqual(['😀😀', '😀😀']);
  });

  it('gives no unit for an empty text', () => {
    expect(markdownParts('')).toEqual([]);
    expect(markdownParts('\n  \n')).toEqual([]);
  });

  it('a fence left open runs to the end of the text', () => {
    expect(partsOf('```\n# inne\ntekst').map((p) => p.kind)).toEqual(['code']);
  });

  it('is cut by section by parts-section, each chunk under its heading path', () => {
    const chunks = partsSectionChunks(
      markdownParts('# Veileder\n\nInnledning.\n\n## Ansvar\n\nTekst.\n\n## Kontakt\n\nSkriv.'),
      { splitMaxLength: 4000 },
    );
    expect(chunks.map((c) => [c.text, c.headingPath])).toEqual([
      ['Veileder\n\nInnledning.', ['Veileder']],
      ['Ansvar\n\nTekst.', ['Veileder', 'Ansvar']],
      ['Kontakt\n\nSkriv.', ['Veileder', 'Kontakt']],
    ]);
  });
});
