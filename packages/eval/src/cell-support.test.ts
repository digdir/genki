import { figuresPart, textPart, type Figure } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { cellSupportJudge } from './cell-support.js';
import type { JudgeMessage, JudgeModel } from './evaluators.js';
import type { Observation } from './observe.js';
import { testCase } from './schema.js';

const context = { servedModels: ['writer'], modelFamily: () => 'openai' };

const question = testCase.parse({
  id: 'ki',
  split: 'validation',
  input: 'Hva sier årsrapportene om KI?',
  type: 'criteria',
  expected: { criteria: { criteria: 'En rad per rapport' } },
});

const figure = (cites: Record<string, Record<string, string[]>>): Figure => ({
  title: { nb: 'KI', en: 'AI' },
  origin: 'extracted',
  table: {
    columns: [
      { key: 'document', label: { nb: 'Dokument', en: 'Document' } },
      { key: 'goal', label: { nb: 'Mål', en: 'Goal' } },
      { key: 'result', label: { nb: 'Resultat', en: 'Result' } },
    ],
    rows: [{ document: 'Nav', goal: 'Mer deling', result: '90 prosent' }],
    cites,
  },
  source: { cite: { nb: 'Kilde: 1 dokument.', en: 'Source: 1 document.' } },
});

const observed = (f: Figure): Observation => ({
  answer: 'Oppsummert [1].',
  retrieved: [],
  returned: [
    { chunkId: 'c1', text: 'Målet er mer deling.' },
    { chunkId: 'c2', text: 'Resultatet ble 90 prosent.' },
  ],
  citations: [],
  parts: [textPart('Oppsummert [1].'), figuresPart([f])],
});

const judge = (supported: (unit: string) => boolean) => {
  const seen: JudgeMessage[][] = [];
  const model: JudgeModel = {
    id: 'judge',
    family: 'anthropic',
    complete: async (messages) => {
      seen.push(messages);
      const units = [...(messages[1]?.content ?? '').matchAll(/^(\d+)\. (.*)$/gm)].map((m) => ({
        id: Number(m[1]),
        claim: true,
        verdict: supported(m[2] ?? '') ? 'supported' : 'not-supported',
      }));
      return JSON.stringify({ units });
    },
  };
  return { model, seen };
};

describe('cell support', () => {
  it('scores the share of filled cells their own excerpts support', async () => {
    const { model, seen } = judge((unit) => unit.startsWith('Mål'));
    const scores = await cellSupportJudge(async () => model).evaluate(
      question,
      observed(figure({ '0': { goal: ['c1'], result: ['c2'] } })),
      context,
    );
    expect(scores[0]).toMatchObject({ metric: 'judge.cell-support', value: 0.5, state: 'scored' });
    expect(seen[0]?.[1]?.content).toContain('Mål (Nav): Mer deling [1]');
    expect(seen[0]?.[1]?.content).toContain('Målet er mer deling.');
  });

  it('counts a filled cell without a source as unsupported', async () => {
    const { model } = judge(() => true);
    const scores = await cellSupportJudge(async () => model).evaluate(
      question,
      observed(figure({ '0': { goal: ['c1'] } })),
      context,
    );
    expect(scores[0]?.value).toBe(0.5);
  });

  it('is not applicable to an answer without an extracted table', async () => {
    const { model, seen } = judge(() => true);
    const scores = await cellSupportJudge(async () => model).evaluate(
      question,
      { answer: 'Hei', retrieved: [], citations: [], parts: [textPart('Hei')] },
      context,
    );
    expect(scores[0]).toMatchObject({ applicable: false, state: 'not-applicable' });
    expect(seen).toEqual([]);
  });
});
