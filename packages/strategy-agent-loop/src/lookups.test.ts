import type { LookupSource } from '@genai/port-tools';
import { ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { baseConfig, call, chunk, result, retrieval, run } from './harness.test-utils.js';
import { noToolCallNudge, type AgentLoopRuntimeConfig } from './index.js';

// A data tool as state-accounts@1 answers: JSON for the model, and one lookup source per call.
const julebord: LookupSource = {
  source: 'Statsregnskapet (DFØ)',
  title: {
    nb: 'Statsregnskapet (DFØ), 2022: Digdir, artskonto 596',
    en: 'State accounts (DFØ), 2022: Digdir, account type 596',
  },
  text: { nb: 'Utgifter: **428 682 kr**', en: 'Expenses: **NOK 428,682**' },
  cite: {
    nb: 'Kilde: Statsregnskapet (DFØ), 2022.',
    en: 'Source: Statsregnskapet (DFØ), 2022.',
  },
  credit: {
    text: {
      nb: 'Inneholder data under norsk lisens for offentlige data (NLOD) tilgjengeliggjort av DFØ.',
      en: 'Contains data under the Norwegian licence for Open Government data (NLOD) distributed by DFØ.',
    },
    licence: 'https://data.norge.no/nlod/no/2.0',
  },
};

const accounts = () => {
  let calls = 0;
  const registry = new ToolRegistry().register({
    name: 'accounts',
    version: '1',
    description: 'Sum the state accounts',
    input: z.object({ year: z.number() }),
    run: async ({ year }) => {
      calls += 1;
      return {
        parts: [
          {
            mime: 'application/json',
            body: { kind: 'json', json: { year, expenses: '428682.00' } },
            meta: { untrusted: true },
          },
        ],
        sources: [{ id: `accounts:${year}`, lookup: julebord }],
      };
    },
  });
  return { registry, calls: () => calls };
};

const withTool = (config: AgentLoopRuntimeConfig = baseConfig): AgentLoopRuntimeConfig => ({
  ...config,
  tools: ['rag@1', 'accounts@1'],
});

const strict: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, strictAnswers: true },
};

describe('sources from a tool with its own data (#758)', () => {
  it('lists a tool source in the sources without a number for the answer to cite', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      question: 'Hvor mye brukte digdir på julebord i 2022?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('generate_response', { query: 'julebord 2022' })]),
            () => result('Ferdig.'),
          ],
          synth: [() => 'Digdir brukte 428 682 kroner.'],
        },
      },
    });
    const synth = out.seen.find((s) => s.kind === 'synth')?.request;

    expect(String(synth?.messages.at(-1)?.content)).not.toContain('Utgifter: **428 682 kr**');
    expect(out.meta?.citations).toEqual([]);
    expect(out.sources).toEqual([
      expect.objectContaining({
        chunkId: 'accounts:2022',
        kind: 'lookup',
        title: 'Statsregnskapet (DFØ), 2022: Digdir, artskonto 596',
      }),
    ]);
  });

  it('keeps one source for the same tool call made twice in a run', async () => {
    const tool = accounts();
    const out = await run({
      registry: tool.registry,
      tools: ['accounts@1'],
      config: withTool(),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('generate_response', { query: 'julebord' })]),
            () => result('Ferdig.'),
          ],
          synth: [() => 'Summen var 428 682 kroner [1].'],
        },
      },
    });

    expect(tool.calls()).toBe(2);
    expect(out.sources.filter((s) => s.chunkId === 'accounts:2022')).toHaveLength(1);
  });

  it('lists a tool source the answer does not cite, in strict answers too', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(strict),
      retrieval: retrieval({}, new Map([['c1', chunk(1)]])).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['julebord'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('generate_response', { query: 'julebord' })]),
            () => result('Ferdig.'),
          ],
          synth: [() => 'Rapporten nevner julebord [1].'],
        },
      },
    });

    expect(out.sources.map((s) => s.chunkId)).toEqual(['c1', 'accounts:2022']);
  });

  it('gives an answer from a data tool alone a source and no «ingen kilder» warning', async () => {
    const out = await run({
      withoutDataset: true,
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: { ...baseConfig, tools: ['accounts@1'] },
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Digdir brukte 428 682 kroner.'),
          ],
        },
      },
    });

    expect(out.sources).toEqual([expect.objectContaining({ chunkId: 'accounts:2022' })]);
    expect(out.meta).not.toMatchObject({ noAnswer: true });
  });

  it('ends a tool source text with its cite line and credit, in the answer language', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      question: 'How much did Digdir spend on Christmas parties in 2022?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('generate_response', { query: 'christmas 2022' })]),
            () => result('Done.'),
          ],
          synth: [() => 'Digdir spent NOK 428,682 [1].'],
        },
      },
    });

    expect(out.sources[0]).toMatchObject({
      title: 'State accounts (DFØ), 2022: Digdir, account type 596',
      text: `Expenses: **NOK 428,682**\n\nSource: Statsregnskapet (DFØ), 2022.\n${julebord.credit.text.en}`,
      credit: { text: julebord.credit.text.en, licence: 'https://data.norge.no/nlod/no/2.0' },
    });
  });

  it('labels a data tool step «Slo opp i {source}» in the answer language', async () => {
    const ask = (question: string) =>
      run({
        registry: accounts().registry,
        tools: ['accounts@1'],
        config: withTool(),
        question,
        scripts: {
          primary: {
            loop: [() => result('', [call('accounts', { year: 2022 })]), () => result('Ok.')],
          },
        },
      });
    const nb = await ask('Hvor mye brukte digdir på julebord i 2022?');
    const en = await ask('How much did Digdir spend on Christmas parties in 2022?');

    expect(nb.notices).toContainEqual(
      expect.objectContaining({
        event: 'tool/looked-up',
        tool: 'accounts',
        label: 'Slo opp i Statsregnskapet (DFØ)',
      }),
    );
    expect(en.notices).toContainEqual(
      expect.objectContaining({
        event: 'tool/looked-up',
        label: 'Looked up Statsregnskapet (DFØ)',
      }),
    );
  });

  it('does not send the model to search the documents when a data tool answered', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool({
        ...baseConfig,
        strategy: { ...baseConfig.strategy, noToolCallRetry: true },
      }),
      question: 'Hvor mye brukte digdir på julebord i 2022?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Digdir brukte 428 682 kroner.'),
          ],
          synth: [() => 'Digdir brukte 428 682 kroner [1].'],
        },
      },
    });

    expect(out.loops.flatMap((l) => l.messages).map((m) => m.content)).not.toContain(
      noToolCallNudge,
    );
    expect(out.loops).toHaveLength(2);
  });
});
