import { describe, expect, it } from 'vitest';
import {
  gapNote,
  mergeVerdicts,
  parseVerdict,
  segmentAnswer,
  verdictBatches,
  verifiedAnswer,
  type Evidence,
} from './verifier.js';
import { verifierText } from './verifier-text.js';

interface Reply {
  supported?: { id: number; sources: string[] }[];
  unsupported?: number[];
  notClaims?: number[];
  gaps?: string[];
}

interface Recorded {
  name: string;
  question: string;
  answer: string;
  reply: Reply;
  removed: number;
}

const evidence: Evidence[] = [
  { id: 'c1', title: 'Rapport 1', text: 'Kilde 1.', markers: [1] },
  { id: 'c2', title: 'Rapport 2', text: 'Kilde 2.', markers: [2] },
];

const rules = {
  evidence: new Set(evidence.map((e) => e.id)),
  keyOf: (id: string) => id,
  markerKeys: (text: string) => [...text.matchAll(/\[(\d+)\]/g)].map((m) => `c${m[1]}`),
};

const recorded: Recorded[] = [
  {
    name: 'a removed date claim leaves no ordinal fragment',
    question: 'Når endret ordningen seg?',
    answer:
      'Fra 1. januar 2025 ble ordningen endret [1]. Tilskuddet økte med 3 pst. fra året før [2].',
    reply: { supported: [{ id: 1, sources: ['S1'] }], unsupported: [2] },
    removed: 1,
  },
  {
    name: 'a removed claim about a white paper leaves no dangling «Meld.»',
    question: 'Hva er rammen?',
    answer:
      'Ifølge Prop. 1 S (2024-2025) er rammen 300 mill. kroner [1]. Meld. St. 7 (2023-2024) sier noe annet [2].',
    reply: { supported: [{ id: 1, sources: ['S1'] }], unsupported: [2] },
    removed: 1,
  },
  {
    name: 'a section whose every claim is removed loses its heading',
    question: 'Hvor mange årsverk hadde Digdir?',
    answer:
      '## Kort svar\n\nDigdir hadde 1000 årsverk i 2024 [1].\n\n## Detaljer\n\nAntallet økte med 5 pst. fra 2023 [2]. Veksten kom i IT [2].',
    reply: {
      supported: [{ id: 3, sources: ['S1'] }],
      unsupported: [7, 8],
      notClaims: [1, 5],
    },
    removed: 2,
  },
  {
    name: 'a lead-in whose list is removed goes with it',
    question: 'Hva anbefaler DFØ?',
    answer:
      'Rapporten peker på tre tiltak:\n\n- Felles løsninger [2].\n- Bedre data [2].\n- Mer opplæring [2].\n\nDFØ anbefaler felles løsninger [1].',
    reply: {
      supported: [{ id: 7, sources: ['S1'] }],
      unsupported: [3, 4, 5],
      notClaims: [1],
    },
    removed: 3,
  },
  {
    name: 'a table with every data row removed goes, header and all',
    question: 'Hvor mange årsverk har etatene?',
    answer:
      '| Etat | Årsverk |\n|---|---|\n| Digdir | 1000 [2] |\n| DFØ | 500 [2] |\n\nTallene gjelder 2024 [1].',
    reply: {
      supported: [{ id: 6, sources: ['S1'] }],
      unsupported: [3, 4],
      notClaims: [1],
    },
    removed: 2,
  },
  {
    name: 'a removed claim takes its page note with it',
    question: 'Hvor mange bruker batteri?',
    answer: 'Over halvparten bruker batteri. [2] (p. 58) Andelen er stabil [1].',
    reply: { supported: [{ id: 2, sources: ['S1'] }], unsupported: [1] },
    removed: 1,
  },
  {
    name: 'a claim the verifier leaves out stays, unchecked',
    question: 'Hva sier rapporten?',
    answer: 'Rapporten sier A [1]. Den sier også B [2].',
    reply: { supported: [{ id: 1, sources: ['S1'] }] },
    removed: 0,
  },
  {
    name: 'a partial answer says once what the sources do not cover',
    question: 'Hva var budsjettet og målene?',
    answer: 'Målene er digitalisering [1].\n\nOppsummert:\n\n- Budsjettet var 300 millioner [2].',
    reply: {
      supported: [{ id: 1, sources: ['S1'] }],
      unsupported: [5],
      gaps: ['budsjettet'],
    },
    removed: 1,
  },
];

const shown = (c: Recorded) => {
  const lines = segmentAnswer(c.answer);
  const checks = verdictBatches(lines).map((batch) => ({
    lines: batch,
    verdict: parseVerdict(JSON.stringify(c.reply), evidence),
  }));
  const verification = verifiedAnswer(c.answer, mergeVerdicts(checks), rules, c.question);
  const t = verifierText('nb');
  const note = gapNote(
    t('verifier.partialLead'),
    verification.gaps,
    verification.removed ? t('verifier.removedClaims', { count: verification.removed }) : undefined,
  );
  return {
    verification,
    text:
      verification.outcome === 'partial' && note
        ? `${verification.text}\n\n${note}`
        : verification.text,
  };
};

const nonBlank = (text: string) => text.split('\n').filter((l) => l.trim() !== '');
const isHeading = (line: string) => /^#{1,6}\s|^(\*\*|__)[^*_]+\1:?$/.test(line.trim());
const listPrefix = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/;

describe('the answer shape after the verifier, on recorded replies', () => {
  it.each(recorded)('$name: removes what the recorded reply says', (c) => {
    const { verification } = shown(c);
    expect(verification.removed).toBe(c.removed);
    expect(verification.removedClaims).toHaveLength(c.removed);
  });

  it.each(recorded)('$name: no line starts with a lowercase fragment', (c) => {
    for (const line of nonBlank(shown(c).text).filter((l) => !listPrefix.test(l)))
      expect(line.trim()).not.toMatch(/^\p{Ll}/u);
  });

  it.each(recorded)('$name: no heading or lead-in is left without a body', (c) => {
    const lines = nonBlank(shown(c).text);
    lines.forEach((line, i) => {
      if (!isHeading(line) && !/:(?:\*\*|__)?\s*$/.test(line)) return;
      const next = lines[i + 1];
      expect(next, line).toBeDefined();
      expect(isHeading(next as string), line).toBe(false);
    });
  });

  it.each(recorded)('$name: no table is left without data rows', (c) => {
    const lines = nonBlank(shown(c).text);
    lines.forEach((line, i) => {
      if (!/^\|[\s|:-]*$/.test(line.trim())) return;
      expect(lines[i + 1]?.trim().startsWith('|')).toBe(true);
    });
  });

  it.each(recorded)('$name: no page note is left without a marker', (c) => {
    for (const m of shown(c).text.matchAll(/\((?:s|p|side|sidene)\.?\s?\d[^()\n]{0,30}\)/gu))
      expect(shown(c).text.slice(0, m.index).trimEnd()).toMatch(/\]$/);
  });

  it.each(recorded)('$name: says «dekker ikke» at most once', (c) => {
    expect(shown(c).text.match(/dekker ikke/g)?.length ?? 0).toBeLessThanOrEqual(1);
  });
});
