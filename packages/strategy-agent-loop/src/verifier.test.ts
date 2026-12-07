import { describe, expect, it } from 'vitest';
import {
  capEvidence,
  joinAnswer,
  parseVerdict,
  segmentAnswer,
  verdictBatches,
  verifiedAnswer,
  type Verdict,
} from './verifier.js';

const texts = (answer: string) =>
  segmentAnswer(answer).flatMap((l) => l.segments.map((s) => [s.text, s.claimable]));

const rules = {
  evidence: new Set(['c1', 'c2']),
  keyOf: (id: string) => id,
  markerKeys: (text: string) => [...text.matchAll(/\[(\d+)\]/g)].map((m) => `c${m[1]}`),
};

describe('answer segments', () => {
  it('splits sentences after their citation markers', () => {
    expect(texts('Første [1]. Andre [2][1]! Tredje?')).toEqual([
      ['Første [1].', true],
      ['Andre [2][1]!', true],
      ['Tredje?', true],
    ]);
  });

  it('takes a marker after a space with the sentence before it', () => {
    expect(texts('Foo. [1] Bar.')).toEqual([
      ['Foo. [1]', true],
      ['Bar.', true],
    ]);
  });

  it('keeps headings, blank lines and table rules out of the claims and a table row whole', () => {
    expect(texts('## Tall\n\n| År | Kr. |\n|---|---|\n| 2025 | 3. mill. |')).toEqual([
      ['## Tall', false],
      ['', false],
      ['| År | Kr. |', true],
      ['|---|---|', false],
      ['| 2025 | 3. mill. |', true],
    ]);
  });

  it('keeps a list marker on its line when the first sentence is removed', () => {
    const lines = segmentAnswer('- Ett. To.\n- Tre.');
    expect(joinAnswer(lines, (s) => s.id !== 1)).toBe('- To.\n- Tre.');
  });

  it('drops a line whose every sentence is removed and the blank lines it leaves behind', () => {
    const lines = segmentAnswer('Ett.\n\nTo.\n\nTre.');
    expect(joinAnswer(lines, (s) => s.text !== 'To.')).toBe('Ett.\n\nTre.');
  });

  it('segments a long adversarial answer in linear time', () => {
    const answer = `${'a.[1'.repeat(50000)}\n${'. '.repeat(50000)}`;
    const started = performance.now();
    segmentAnswer(answer);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('the verdict', () => {
  const verdict = (segments: Verdict['segments'], gaps: string[] = []): Verdict => ({
    segments,
    gaps,
  });

  it('is not covered when every claim lacks support', () => {
    expect(
      verifiedAnswer(
        'A [1]. B [2].',
        verdict([{ id: 1, claim: true, supported: false, excerpts: [] }]),
        rules,
      ).outcome,
    ).toBe('not-covered');
  });

  it('is an answer when there are no claims to check', () => {
    expect(
      verifiedAnswer(
        'Hei!',
        verdict([{ id: 1, claim: false, supported: false, excerpts: [] }]),
        rules,
      ),
    ).toMatchObject({ outcome: 'answer', claims: 0, text: 'Hei!' });
  });

  it('does not count a claim as supported when the verifier names no excerpt', () => {
    expect(
      verifiedAnswer(
        'A. B [1].',
        verdict([
          { id: 1, claim: true, supported: true, excerpts: [] },
          { id: 2, claim: true, supported: true, excerpts: ['c1'] },
        ]),
        rules,
      ),
    ).toMatchObject({ outcome: 'partial', text: 'B [1].', removed: 1 });
  });

  it('removes a claim the verifier marks unsupported even when it lists excerpts for it', () => {
    expect(
      verifiedAnswer(
        'A [1]. B [1].',
        verdict([
          { id: 1, claim: true, supported: true, excerpts: ['c1'] },
          { id: 2, claim: true, supported: false, excerpts: ['c1'] },
        ]),
        rules,
      ),
    ).toMatchObject({ outcome: 'partial', text: 'A [1].', removed: 1 });
  });

  it('never shows an unsupported claim as supported: a marker in a gap is no citation', () => {
    const out = verifiedAnswer(
      'A [1]. B [2].',
      verdict(
        [
          { id: 1, claim: true, supported: true, excerpts: ['c1'] },
          { id: 2, claim: true, supported: false, excerpts: [] },
        ],
        ['budsjettet [2]', '[1, 2]'],
      ),
      rules,
    );
    expect(out.gaps).toEqual(['budsjettet']);
  });

  it('treats a segment with a marker as a claim whatever the verifier says', () => {
    const out = verifiedAnswer(
      '## Budsjett 300 mill [2]\nBudsjettet er 300 mill [2]. Digdir digitaliserer [1].',
      verdict([
        { id: 1, claim: false, supported: false, excerpts: [] },
        { id: 2, claim: false, supported: false, excerpts: [] },
        { id: 3, claim: true, supported: true, excerpts: ['c1'] },
      ]),
      rules,
    );
    expect(out).toMatchObject({ text: 'Digdir digitaliserer [1].', claims: 3, removed: 2 });
  });

  it('keeps at most five short gaps', () => {
    const gaps = ['  en  ', 'en', ...'abcdefg'.split(''), 'x'.repeat(300)];
    const out = verifiedAnswer(
      'A [1].',
      verdict([{ id: 1, claim: true, supported: true, excerpts: ['c1'] }], gaps),
      rules,
    );
    expect(out.gaps).toEqual(['en', 'a', 'b', 'c', 'd']);
  });
});

describe('the compact verdict', () => {
  const evidence = [
    { id: 'chunk-a', text: 'A', markers: [] },
    { id: 'chunk-b', text: 'B', markers: [] },
  ];

  it('maps source refs back to the ids of the sources sent, and an unknown ref backs nothing', () => {
    const verdict = parseVerdict(
      JSON.stringify({
        supported: [
          { id: 1, sources: ['S2'] },
          { id: 2, sources: ['S9'] },
        ],
        unsupported: [3],
        notClaims: [4],
        gaps: [],
      }),
      evidence,
    );
    expect(verdict.segments).toEqual([
      { id: 4, claim: false, supported: false, excerpts: [] },
      { id: 1, claim: true, supported: true, excerpts: ['chunk-b'] },
      { id: 2, claim: true, supported: true, excerpts: [] },
      { id: 3, claim: true, supported: false, excerpts: [] },
    ]);
  });

  it('never shows an unsupported claim as supported: a segment in two lists counts as unsupported', () => {
    const verdict = parseVerdict(
      JSON.stringify({
        supported: [{ id: 1, sources: ['S1'] }],
        unsupported: [1],
        notClaims: [1],
        gaps: [],
      }),
      [{ id: 'c1', text: 'A', markers: [1] }],
    );
    expect(verifiedAnswer('A [1].', verdict, rules)).toMatchObject({ removed: 1 });
  });

  it('splits a long line across checks without losing or repeating a segment', () => {
    const lines = segmentAnswer(`${'Ja. '.repeat(5)}\n${'Nei. '.repeat(4)}`);
    const batches = verdictBatches(lines, 3);
    expect(batches.map((b) => b.flatMap((l) => l.segments.map((s) => s.id)))).toEqual([
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ]);
  });
});

describe('the evidence the verifier sees', () => {
  it('gives the verifier at most 8000 characters of a source and 60000 in all', () => {
    const capped = capEvidence(
      Array.from({ length: 10 }, (_, i) => ({ id: `c${i}`, text: 'x'.repeat(9000), markers: [] })),
    );
    expect(capped.map((e) => e.text.length)).toEqual([
      8000, 8000, 8000, 8000, 8000, 8000, 8000, 4000,
    ]);
  });
});
