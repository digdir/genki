import { describe, expect, it } from 'vitest';
import { buildEvidencePlan, evaluateRead, readSignalSchema } from './read-signals.js';
import { inferQueryIntent } from './intent.js';
import type { JudgeSchema } from './structured.js';
import { buildEvidenceSummary, evaluateSufficiency, sufficiencySchema } from './sufficiency.js';
import { Workspace, type Chunk } from './workspace.js';

const chunk = (n: number): Chunk => ({
  chunkId: `c${n}`,
  document: 'd1',
  position: n,
  content: `Innhold ${n}`,
});

describe('evidence summary', () => {
  it('keeps the most recently read chunks when more than eight are readable, in reading order', () => {
    const w = new Workspace({ searches: 4, reads: 6, readChars: 12000 });
    w.addChunks(Array.from({ length: 11 }, (_, i) => chunk(i)));

    const ids = buildEvidenceSummary(w, 'spørsmål')['readable-chunks'].map((c) => c['chunk-id']);

    expect(ids).toEqual(['c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10']);
  });

  it('still ranks higher-scored chunks first', () => {
    const w = new Workspace({ searches: 4, reads: 6, readChars: 12000 });
    w.addChunks([...Array.from({ length: 9 }, (_, i) => chunk(i)), { ...chunk(9), score: 1 }]);

    const ids = buildEvidenceSummary(w, 'spørsmål')['readable-chunks'].map((c) => c['chunk-id']);

    expect(ids[0]).toBe('c9');
    expect(ids).toHaveLength(8);
    expect(ids).not.toContain('c0');
    expect(ids).not.toContain('c1');
  });
});

describe('judge verdicts', () => {
  const signal = new AbortController().signal;
  const verdict = JSON.stringify({
    status: 'sufficient',
    reasoning: 'Kildene oppgir tallet.',
    missing_info: [],
    contradiction_detected: false,
    suggested_strategy: 'finalize',
    clarification_question: '',
    options: [],
    context_summary: '',
  });

  it('a judge verdict is read from structured output, and malformed output is treated as no verdict, not as a pass', async () => {
    const w = new Workspace({ searches: 4, reads: 6, readChars: 12000 });
    w.addChunks([chunk(1)]);
    const summary = buildEvidenceSummary(w, 'Hvor mange?');
    const schemas: (JudgeSchema | undefined)[] = [];
    const judge = (content: string) => async (_s: string, _u: string, schema?: JudgeSchema) => {
      schemas.push(schema);
      return content;
    };

    const read = await evaluateSufficiency('Hvor mange?', summary, judge(verdict), signal);
    const fenced = await evaluateSufficiency(
      'Hvor mange?',
      summary,
      judge(`\`\`\`json\n${verdict}\n\`\`\``),
      signal,
    );
    const prose = await evaluateSufficiency(
      'Hvor mange?',
      summary,
      judge(`Svaret er godt nok. ${verdict}`),
      signal,
    );
    const unknownStatus = await evaluateSufficiency(
      'Hvor mange?',
      summary,
      judge(verdict.replace('"sufficient"', '"pass"')),
      signal,
    );
    const intent = inferQueryIntent('Hvor mange?', []);
    const readCheck = await evaluateRead({
      query: 'Hvor mange?',
      intent,
      plan: buildEvidencePlan('Hvor mange?', intent),
      openClaims: [],
      chunks: [chunk(1)],
      llm: judge('{"status": "support-found"'),
      signal,
    });

    expect(read).toMatchObject({ status: 'sufficient', degraded: false });
    expect([fenced, prose, unknownStatus]).toEqual([undefined, undefined, undefined]);
    expect(readCheck).toMatchObject({
      status: 'unclear',
      degraded: true,
      degradedReason: 'malformed-verdict',
    });
    expect(schemas).toEqual([
      sufficiencySchema,
      sufficiencySchema,
      sufficiencySchema,
      sufficiencySchema,
      readSignalSchema,
    ]);
  });
});
