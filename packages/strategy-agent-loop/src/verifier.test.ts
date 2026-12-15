import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { chunk } from './harness.test-utils.js';
import {
  capEvidence,
  evidenceChars,
  joinAnswer,
  parseVerdict,
  runEvidence,
  segmentAnswer,
  verdictBatches,
  verifiedAnswer,
  type Verdict,
} from './verifier.js';
import { Workspace } from './workspace.js';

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

  it('a page reference or abbreviation does not end a sentence', () => {
    expect(texts('Over halvparten bruker batteri [2] (p. 38). Se f.eks. kap. 3 [1].')).toEqual([
      ['Over halvparten bruker batteri [2] (p. 38).', true],
      ['Se f.eks. kap. 3 [1].', true],
    ]);
  });

  it('removing a claim leaves no stray fragment or empty bullet behind', () => {
    const lines = segmentAnswer('- Tall [1].\n- Ny rapport [3] (ref. 15).');
    expect(joinAnswer(lines, (s) => !s.text.startsWith('Ny rapport'))).toBe('- Tall [1].');
  });

  it('a sentence that says the answer used the profile is not a claim to check', () => {
    expect(
      texts(
        'Ut fra profilen din har jeg sett på helsesektoren. **Based on your profile** I used 2025.',
      ),
    ).toEqual([
      ['Ut fra profilen din har jeg sett på helsesektoren.', false],
      ['**Based on your profile** I used 2025.', false],
    ]);
  });

  it('a long sentence that opens with the profile is still checked as a claim', () => {
    const long = `Ut fra profilen din ${'steg driftsutgiftene kraftig, '.repeat(8)}til 7,3 mrd.`;
    expect(texts(long)).toEqual([[long, true]]);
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
        verdict([
          { id: 1, claim: true, supported: false, excerpts: [] },
          { id: 2, claim: true, supported: false, excerpts: [] },
        ]),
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

  it('a removed claim is no gap: the gap list names only parts of the question', () => {
    const out = verifiedAnswer(
      'Over halvparten bruker batteri [1]. 29 av 44 fartøy brukte batteri ved utgangen av 2025 [2]. Du jobber mest med helsesektoren.',
      verdict(
        [
          { id: 1, claim: true, supported: true, excerpts: ['c1'] },
          { id: 2, claim: true, supported: false, excerpts: [] },
          { id: 3, claim: true, supported: false, excerpts: [] },
        ],
        [
          '29 av 44 fartøy med batteri ved utgangen av 2025',
          'at brukeren jobber mest med helsesektoren',
          'elferjer i årsrapporten for 2023',
        ],
      ),
      rules,
      'Hva sier årsrapportene for 2023 og 2024 om elferjer?',
    );
    expect(out).toMatchObject({ removed: 2, gaps: ['elferjer i årsrapporten for 2023'] });
  });

  it('keeps a gap that restates a removed claim when it is part of the question', () => {
    const out = verifiedAnswer(
      'A [1]. Budsjettet for 2025 er 300 mill [2].',
      verdict(
        [
          { id: 1, claim: true, supported: true, excerpts: ['c1'] },
          { id: 2, claim: true, supported: false, excerpts: [] },
        ],
        ['budsjettet for 2025'],
      ),
      rules,
      'Hva er budsjettet for 2025?',
    );
    expect(out.gaps).toEqual(['budsjettet for 2025']);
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

const splitterCorpus = [
  'Fra 1. januar 2025 gjelder nye regler [1].',
  'Ifølge Prop. 1 S (2024-2025) er rammen 300 mill. kroner [1].',
  'Dette står i Meld. St. 7 (2023-2024) om digitalisering [2].',
  'Veksten var 3,2 pst. fra 2023 til 2024 [1].',
  'Skoler, barnehager mv. er med i ordningen [1].',
  'Det gjelder kommuner, fylker osv. i hele landet [1].',
  'Innst. 12 S (2024-2025) ble vedtatt 15. mars [2].',
  'Fristen er kl. 12 den 3. april [1].',
  'Ordningen ble innført i 2019, jfr. kap. 4 [1].',
  'Den 17. mai og 1. juni er fridager [1].',
  'Tallene gjelder bl.a. Digdir, dvs. etaten selv [2].',
];

describe('the splitter corpus', () => {
  it.each(splitterCorpus)('keeps «%s» as one segment', (sentence) => {
    expect(texts(sentence)).toEqual([[sentence, true]]);
  });

  it('splits the whole corpus into exactly its sentences', () => {
    expect(texts(splitterCorpus.join(' ')).map(([text]) => text)).toEqual(splitterCorpus);
  });

  it('still ends a sentence at pst., mv. or osv. before a capital letter', () => {
    expect(texts('Veksten var 3 pst. Det er lite [1].')).toEqual([
      ['Veksten var 3 pst.', true],
      ['Det er lite [1].', true],
    ]);
  });

  it('takes a page note after a marker with the sentence before it', () => {
    const lines = segmentAnswer(
      'Over halvparten bruker batteri. [2] (p. 58) Andelen er stabil [1].',
    );
    expect(lines[0]?.segments.map((s) => s.text)).toEqual([
      'Over halvparten bruker batteri. [2] (p. 58)',
      'Andelen er stabil [1].',
    ]);
    expect(joinAnswer(lines, (s) => s.id !== 1)).toBe('Andelen er stabil [1].');
  });
});

describe('removing claims', () => {
  const without = (answer: string, ...gone: string[]) =>
    joinAnswer(segmentAnswer(answer), (s) => !gone.some((g) => s.text.startsWith(g)));

  it('drops a heading whose whole section was removed', () => {
    expect(without('## Budsjett\n\nA [2].\n\n## Mål\n\nB [1].', 'A')).toBe('## Mål\n\nB [1].');
  });

  it('keeps a heading while any of its section is left', () => {
    expect(without('## Tall\n\nA [2]. B [1].', 'A')).toBe('## Tall\n\nB [1].');
  });

  it('keeps a heading that had no body to begin with', () => {
    expect(without('# Svar\n\n## Del\n\nB [1].\n\nA [2].', 'A')).toBe('# Svar\n\n## Del\n\nB [1].');
  });

  it('drops a bold heading whose section was removed', () => {
    expect(without('**Budsjett**\nA [2].\n\n**Mål**\nB [1].', 'A')).toBe('**Mål**\nB [1].');
  });

  it('drops a lead-in whose list was removed', () => {
    expect(without('Tallene er:\n\n- A [2].\n- Ab [2].\n\nC [1].', 'A')).toBe('C [1].');
  });

  it('drops only the lead-in sentence when the rest of its line stays', () => {
    expect(without('C [1]. Det gjelder disse:\n- A [2].', 'A')).toBe('C [1].');
  });

  it('keeps a lead-in while any of its list is left', () => {
    expect(without('Tallene er:\n- A [2].\n- B [1].', 'A')).toBe('Tallene er:\n- B [1].');
  });

  it('drops a table with no data rows left, and the lead-in to it', () => {
    expect(without('Tabell:\n\n| År | Kr |\n|---|---|\n| 2024 | 5 [2] |\n\nC [1].', '| 2024')).toBe(
      'C [1].',
    );
  });

  it('never reads a hash line in a code block as a heading', () => {
    expect(without('```\n# kommentar\n```\nA [2]. B [1].', 'A')).toBe(
      '```\n# kommentar\n```\nB [1].',
    );
  });

  it('names every removed claim', () => {
    const out = verifiedAnswer(
      'A er 5 [1]. B er 6 [2].',
      {
        segments: [
          { id: 1, claim: true, supported: true, excerpts: ['c1'] },
          { id: 2, claim: true, supported: false, excerpts: [] },
        ],
        gaps: [],
      },
      rules,
    );
    expect(out).toMatchObject({ removed: 1, removedClaims: ['B er 6 [2].'] });
  });

  it('counts a claim the verifier leaves out of its verdict as unchecked, never as removed', () => {
    const out = verifiedAnswer(
      'A er 5 [1]. B er 6 [2].',
      { segments: [{ id: 1, claim: true, supported: true, excerpts: ['c1'] }], gaps: [] },
      rules,
    );
    expect(out).toMatchObject({
      outcome: 'partial',
      text: 'A er 5 [1]. B er 6 [2].',
      claims: 2,
      checked: 1,
      removed: 0,
      removedClaims: [],
    });
  });
});

describe('the evidence cap', () => {
  it('never cuts a cited excerpt, however much evidence comes before it', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ size: fc.nat(20000), cited: fc.boolean() }), { maxLength: 30 }),
        (items) => {
          const evidence = items.map((item, i) => ({
            id: `c${i}`,
            text: 'x'.repeat(item.size),
            markers: item.cited ? [i + 1] : [],
          }));
          const whole = new Set(evidence.filter((e) => e.markers.length).map((e) => e.id));
          const capped = capEvidence(evidence, { whole });
          for (const e of evidence.filter((e) => whole.has(e.id)))
            expect(capped.find((c) => c.id === e.id)?.text).toBe(e.text);
          const rest = capped.filter((c) => !whole.has(c.id));
          expect(rest.reduce((n, c) => n + c.text.length, 0)).toBeLessThanOrEqual(evidenceChars);
        },
      ),
    );
  });

  it('puts cited excerpts first and gives the rest at least the read budget', () => {
    const w = new Workspace({ searches: 4, reads: 20, readChars: 90000 });
    const chunks = Array.from({ length: 14 }, (_, i) =>
      chunk(i + 1, { content: `${i + 1}`.repeat(9000), score: 20 - i }),
    );
    w.recordRead({ chunkIds: chunks.map((c) => c.chunkId) }, chunks);
    w.addChunks(chunks);
    w.citationIndex = new Map([[1, 'c14']]);

    const { evidence } = runEvidence(w, 'document', [], [{ id: 'tool-1', text: 'T', markers: [] }]);

    expect(evidence[0]).toMatchObject({ id: 'c14', markers: [1] });
    expect(evidence[0]?.text).toHaveLength(9000 * 2);
    expect(evidence[1]?.id).toBe('tool-1');
    const rest = evidence.slice(1).reduce((n, e) => n + e.text.length, 0);
    expect(rest).toBe(90000);
  });
});
