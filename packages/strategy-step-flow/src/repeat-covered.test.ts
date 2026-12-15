import { figuresPart, textPart, type Part } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Block } from './blocks.js';
import { builtinBlocks } from './builtins.js';
import { flowFrom, run, steps, tenant, textOf } from './harness.test-utils.js';
import { coverageOf, withGaps } from './runtime.js';
import { checkFlow } from './validate.js';

const questions = [
  'Hvilke tiltak er evaluert?',
  'Hva var effekten for brukerne?',
  'Hvilke anbefalinger gis?',
];

const answers: Record<string, string> = {
  'Hvilke tiltak er evaluert?': 'Tiltak som ble evaluert: chat og veiviser.',
  'Hva var effekten for brukerne?': 'Effekten for brukerne var færre henvendelser.',
  'Hvilke anbefalinger gis?': 'Anbefalinger som gis: mer selvbetjening.',
};

const finder = (
  rounds: string[][],
  options: { microNok?: number; clock?: { ms: number; step: number } } = {},
) => {
  const asked: string[][] = [];
  const block: Block<{ questions: string[] }, Record<string, never>> = {
    name: 'find',
    version: '1',
    description: 'Finds an excerpt for the questions it knows in this round.',
    input: z.looseObject({ questions: z.array(z.string()) }),
    params: z.strictObject({}),
    output: z.looseObject({ chunks: z.array(z.unknown()) }),
    async *run(ctx, input) {
      yield* [];
      const known = rounds[asked.length] ?? [];
      asked.push(input.questions);
      if (options.microNok) await ctx.invocation.budget.charge({ costMicroNok: options.microNok });
      if (options.clock) options.clock.ms += options.clock.step;
      return {
        chunks: input.questions
          .filter((q) => known.includes(q))
          .map((q) => ({ chunkId: `c-${q}`, content: answers[q] })),
      };
    },
  };
  return { asked, blocks: builtinBlocks().register(block) };
};

const reflect = (max: number) => ({
  id: 'reflect',
  repeat: {
    max,
    until: { covered: 'input.subQuestions', sources: 'find.chunks' },
    steps: [{ id: 'find', block: 'find@1', input: { questions: '{{missing}}' } }],
  },
});

const technique = (preset: Record<string, unknown>, max: number) =>
  flowFrom({
    metadata: { tenant, id: 'research' },
    spec: {
      purpose: 'Test',
      technique: { purpose: 'answer', presets: [{ id: 'standard', ...preset }] },
      steps: [reflect(max)],
    },
  });

const ask = (subQuestions: string[] = questions) => ({
  data: { query: 'Hva sier evalueringene?', subQuestions },
  parts: [textPart('Hva sier evalueringene?')],
});

const outputOf = (result: unknown) => {
  const json = (result as Part[]).find((p) => p.body.kind === 'json');
  return (json?.body as { json: Record<string, unknown> }).json;
};

describe('a repeat until the sub-questions are covered', () => {
  it('searches again only for the sub-questions that still have no source', async () => {
    const { asked, blocks } = finder([[questions[0] as string], questions]);

    const out = await run({ flows: [steps('r', [reflect(3)])], entry: 'r@1', blocks }, ask());

    expect(asked).toEqual([questions, questions.slice(1)]);
    expect(outputOf(out.result)).toMatchObject({ rounds: 2, missing: [], stopped: 'covered' });
  });

  it('stops early when nothing is missing', async () => {
    const { asked, blocks } = finder([questions]);

    const out = await run({ flows: [steps('r', [reflect(3)])], entry: 'r@1', blocks }, ask());

    expect(asked).toHaveLength(1);
    expect(outputOf(out.result)).toMatchObject({ rounds: 1, stopped: 'covered', exhausted: false });
  });

  it('runs no round when there are no sub-questions', async () => {
    const { asked, blocks } = finder([]);

    await run({ flows: [steps('r', [reflect(3)])], entry: 'r@1', blocks }, ask([]));

    expect(asked).toEqual([]);
  });

  it('never runs more rounds than its max', async () => {
    const { asked, blocks } = finder([]);

    const out = await run({ flows: [steps('r', [reflect(3)])], entry: 'r@1', blocks }, ask());

    expect(asked).toHaveLength(3);
    expect(outputOf(out.result)).toMatchObject({ rounds: 3, stopped: 'max', exhausted: true });
  });

  it('never runs more rounds than the preset allows, even when its own max is higher', async () => {
    const { asked, blocks } = finder([]);

    await run({ flows: [technique({ rounds: 2 }, 5)], entry: 'research@1', blocks }, ask());

    expect(asked).toHaveLength(2);
  });

  it('starts no round that the kroner left would not cover', async () => {
    const { asked, blocks } = finder([], { microNok: 400 });

    const out = await run(
      {
        flows: [steps('r', [reflect(5)])],
        entry: 'r@1',
        blocks,
        budget: { costMicroNok: 1000 },
      },
      ask(),
    );

    expect(out.task.status).toBe('completed');
    expect(asked).toHaveLength(2);
    expect(outputOf(out.result)).toMatchObject({ stopped: 'budget' });
  });

  it('starts no round that would pass the preset time budget', async () => {
    const clock = { ms: Date.parse('2026-12-05T10:00:00Z'), step: 4000 };
    const { asked, blocks } = finder([], { clock });

    await run(
      {
        flows: [technique({ budget: { seconds: 10 } }, 5)],
        entry: 'research@1',
        blocks,
        now: () => new Date(clock.ms),
      },
      ask(),
    );

    expect(asked).toHaveLength(2);
  });

  it('names the sub-questions still missing after the last round in the answer', async () => {
    const { blocks } = finder([[questions[0] as string]]);

    const out = await run({ flows: [steps('r', [reflect(1)])], entry: 'r@1', blocks }, ask());

    expect(outputOf(out.result)).toMatchObject({ missing: questions.slice(1) });
    const text = textOf(out.result);
    expect(text).toContain('Kildene dekket ikke disse delspørsmålene i planen:');
    expect(text).toContain(`- ${questions[1]}`);
    expect(text).toContain(`- ${questions[2]}`);
    expect(text).not.toContain(`- ${questions[0]}`);
  });

  it('keeps the sources of every round, not only the last', async () => {
    const { blocks } = finder([[questions[0] as string], questions]);

    const out = await run({ flows: [steps('r', [reflect(3)])], entry: 'r@1', blocks }, ask());

    expect((outputOf(out.result).sources as unknown[]).length).toBe(3);
  });

  it('does not name a gap again that the answer already names', () => {
    const named = withGaps(
      [textPart(`Ikke funnet: ${questions[1]}`)],
      [questions[1] as string],
      'en',
    );

    expect(named).toHaveLength(1);
  });

  it('names no gap on a declining answer', () => {
    const declined: Part = { ...textPart('Kildene dekker ikke dette.'), meta: { noAnswer: true } };

    expect(withGaps([declined], [questions[1] as string], 'nb')).toEqual([declined]);
  });

  it('names no gap a source the answer cites covers', () => {
    const cited: Part = {
      mime: 'application/vnd.genai.sources+json',
      body: {
        kind: 'json',
        json: { sources: [{ chunkId: 'a', text: answers[questions[1] as string] }] },
      },
    };

    expect(withGaps([textPart('Svaret [1].'), cited], [questions[1] as string], 'nb')).toHaveLength(
      2,
    );
  });

  it('names no gap a filled table column answers', () => {
    const risks = 'Hvilke risikoer, utfordringer og hensyn til etikk og personvern omtales?';
    const table = figuresPart([
      {
        title: { nb: 'Funn per dokument', en: 'Findings per document' },
        origin: 'extracted',
        table: {
          columns: [
            { key: 'document', label: { nb: 'Dokument', en: 'Document' } },
            { key: 'c5', label: { nb: 'Risikoer og utfordringer', en: 'Risks and challenges' } },
          ],
          rows: [
            { document: 'Årsrapport NAV 2024', c5: null },
            { document: 'Skatteetatens årsrapport 2024', c5: 'Ansvarlig bruk og cybersikkerhet' },
          ],
        },
        source: { cite: { nb: 'Kilde: 2 dokumenter.', en: 'Source: 2 documents.' } },
      },
    ]);

    expect(withGaps([textPart('Oppsummeringen [1].'), table], [risks], 'nb')).toHaveLength(2);
  });

  const filledWith = (column: { key: string; label: { nb: string; en: string } }, value: string) =>
    figuresPart([
      {
        title: { nb: 'Funn per dokument', en: 'Findings per document' },
        origin: 'extracted',
        table: { columns: [column], rows: [{ [column.key]: value }] },
        source: { cite: { nb: 'Kilde: 1 dokument.', en: 'Source: 1 document.' } },
      },
    ]);

  it('still names a gap when only the document column is filled', () => {
    const gap = 'Hvilke dokumenter omtaler kunstig intelligens?';
    const table = filledWith(
      { key: 'document', label: { nb: 'Dokument', en: 'Document' } },
      'Årsrapport NAV 2024',
    );

    expect(withGaps([textPart('Oppsummeringen [1].'), table], [gap], 'nb')).toHaveLength(3);
  });

  it('still names a gap when only the year column is filled', () => {
    const gap = 'Hvilke risikoer omtales?';
    const table = filledWith({ key: 'c1', label: { nb: 'År', en: 'Year' } }, '2024');

    expect(withGaps([textPart('Oppsummeringen [1].'), table], [gap], 'nb')).toHaveLength(3);
  });

  it('still names a gap when the column that would answer it is empty in every row', () => {
    const risks = 'Hvilke risikoer, utfordringer og hensyn til etikk og personvern omtales?';
    const table = figuresPart([
      {
        title: { nb: 'Funn per dokument', en: 'Findings per document' },
        origin: 'extracted',
        table: {
          columns: [
            { key: 'c5', label: { nb: 'Risikoer og utfordringer', en: 'Risks and challenges' } },
          ],
          rows: [{ c5: null }, { c5: '' }],
        },
        source: { cite: { nb: 'Kilde: 2 dokumenter.', en: 'Source: 2 documents.' } },
      },
    ]);

    expect(withGaps([textPart('Oppsummeringen [1].'), table], [risks], 'nb')).toHaveLength(3);
  });

  it('names the gaps in the language of the question, not the service’s first language', async () => {
    const { blocks } = finder([[]]);

    const out = await run(
      {
        flows: [steps('r', [reflect(1)])],
        entry: 'r@1',
        blocks,
        config: { languages: ['nb', 'en'] },
      },
      {
        data: {
          query: 'What do the evaluations say about the effect on users?',
          subQuestions: questions,
        },
        parts: [textPart('What do the evaluations say about the effect on users?')],
      },
    );

    expect(textOf(out.result)).toContain(
      'The sources did not cover these sub-questions of the plan:',
    );
  });

  it('puts the gap footer in its own paragraph, not glued to the last sentence of the answer', () => {
    const parts = withGaps([textPart('Svaret står her [5].')], [questions[1] as string], 'nb');
    const text = parts.flatMap((p) => (p.body.kind === 'text' ? [p.body.text] : [])).join('');

    expect(text).toBe(
      `Svaret står her [5].\n\nKildene dekket ikke disse delspørsmålene i planen:\n- ${questions[1]}`,
    );
  });

  it('calls a sub-question thin with one document behind it and covered with two or more', () => {
    const one = { chunkId: 'a', document: 'd1', content: answers[questions[0] as string] };
    const two = [
      { chunkId: 'b', document: 'd1', content: answers[questions[1] as string] },
      { chunkId: 'c', document: 'd2', content: answers[questions[1] as string] },
    ];

    expect(coverageOf(questions, [one, ...two]).map((c) => c.status)).toEqual([
      'thin',
      'covered',
      'missing',
    ]);
  });

  it('lets the steps inside it read the missing sub-questions', () => {
    const { blocks } = finder([]);

    expect(checkFlow(steps('r', [reflect(2)]), blocks)).toEqual([]);
  });
});
