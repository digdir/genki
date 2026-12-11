import { catalogueProblems } from '@genai/i18n';
import { attachedMeta } from './attached.js';
import type { LookupSource } from '@genai/port-tools';
import { ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  baseConfig,
  call,
  chunk,
  decision,
  readSignal,
  result,
  retrieval,
  run,
} from './harness.test-utils.js';
import {
  lookupCatalogues,
  noToolCallNudge,
  readBeforeAnswerNudge,
  type AgentLoopRuntimeConfig,
} from './index.js';

// A data tool as state-accounts@1 answers: JSON for the model, and one lookup per call.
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

// Two calls give two lookups, titled by their year.
const yearly = () =>
  new ToolRegistry().register({
    name: 'accounts',
    version: '1',
    description: 'Sum the state accounts',
    input: z.object({ year: z.number() }),
    run: async ({ year }) => ({
      parts: [
        {
          mime: 'application/json',
          body: { kind: 'json', json: { year, expenses: '428682.00' } },
          meta: { untrusted: true },
        },
      ],
      sources: [
        {
          id: `accounts:${year}`,
          lookup: { ...julebord, title: { nb: `År ${year}`, en: `Year ${year}` } },
        },
      ],
    }),
  });

const withTool = (config: AgentLoopRuntimeConfig = baseConfig): AgentLoopRuntimeConfig => ({
  ...config,
  tools: ['rag@1', 'accounts@1'],
});

const toolId = (n: number) => expect.stringMatching(new RegExp(`^tool:[0-9a-f]{8}:${n}$`));

const strict: AgentLoopRuntimeConfig = {
  ...baseConfig,
  strategy: { ...baseConfig.strategy, strictAnswers: true },
};

describe('sources from a tool with its own data (#758)', () => {
  it('cites a data tool by its lookup: what was looked up, its figures and its credit', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      question: 'Hvor mye brukte digdir på julebord i 2022?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Digdir brukte 428 682 kroner [T1].'),
          ],
        },
      },
    });

    expect(out.text).toBe('Digdir brukte 428 682 kroner [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1) }]);
    expect(out.sources).toEqual([
      {
        chunkId: toolId(1),
        document: toolId(1),
        tool: 'accounts',
        kind: 'lookup',
        title: 'Statsregnskapet (DFØ), 2022: Digdir, artskonto 596',
        text: `Utgifter: **428 682 kr**\n\nKilde: Statsregnskapet (DFØ), 2022.\n${julebord.credit.text.nb}`,
        credit: { text: julebord.credit.text.nb, licence: 'https://data.norge.no/nlod/no/2.0' },
      },
    ]);
  });

  it('reads a plain [1] that names no excerpt as the data tool it stands for', async () => {
    const out = await run({
      withoutDataset: true,
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: { ...baseConfig, tools: ['accounts@1'] },
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Digdir brukte 428 682 kroner [1].'),
          ],
        },
      },
    });

    expect(out.text).toBe('Digdir brukte 428 682 kroner [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1) }]);
    expect(out.sources).toEqual([expect.objectContaining({ kind: 'lookup', chunkId: toolId(1) })]);
  });

  it('keeps a plain [1] that names an excerpt as that excerpt, beside a data tool', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      retrieval: retrieval({}, new Map([['c1', chunk(1)]])).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['julebord'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Rapporten nevner julebord [1].'),
          ],
        },
      },
    });

    expect(out.meta?.citations).toEqual([expect.objectContaining({ index: 1, chunkId: 'c1' })]);
    expect(out.sources.map((s) => s.chunkId)).toEqual(['c1', toolId(1)]);
  });

  it('lists the same lookup made twice in a run once when the answer cites neither', async () => {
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
            () => result('Summen var 428 682 kroner.'),
          ],
        },
      },
    });

    expect(tool.calls()).toBe(2);
    expect(out.sources).toEqual([expect.objectContaining({ kind: 'lookup', chunkId: toolId(1) })]);
  });

  it('lists a lookup the answer does not cite after its cited sources, in strict answers too', async () => {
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

    expect(out.sources.map((s) => s.chunkId)).toEqual(['c1', toolId(1)]);
    expect(out.meta?.citations).toEqual([expect.objectContaining({ index: 1, chunkId: 'c1' })]);
  });

  it('gives an answer from a data tool alone a source and no «ingen kilder» warning, cited or not', async () => {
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

    expect(out.sources).toEqual([expect.objectContaining({ kind: 'lookup', chunkId: toolId(1) })]);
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

  it('counts a sentence cited only by a data tool as cited in the per-sentence check', async () => {
    const out = await run({
      registry: yearly(),
      tools: ['accounts@1'],
      config: withTool({
        ...strict,
        strategy: { ...strict.strategy, citeBy: 'excerpt' },
      }),
      question: 'Hvor mye brukte digdir på julebord i 2022 og 2023?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 }), call('accounts', { year: 2023 })]),
            () => result('Digdir brukte 428 682 kroner i 2022 [T1]. Året etter var det likt [T2].'),
          ],
        },
      },
    });

    expect(out.notices).toContainEqual(
      expect.objectContaining({ stage: 'sentence-citations', claims: 2, uncitedClaims: 0 }),
    );
  });

  it('does not send the model to search the documents when the answer cites a data tool', async () => {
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
            () => result('Digdir brukte 428 682 kroner [T1].'),
          ],
        },
      },
    });

    expect(out.loops.flatMap((l) => l.messages).map((m) => m.content)).not.toContain(
      noToolCallNudge,
    );
    expect(out.loops).toHaveLength(2);
  });

  it('lists no lookup for an answer the verifier finds not covered, as it shows no figures', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: {
        ...withTool(),
        strategy: {
          ...baseConfig.strategy,
          verification: 'final' as const,
          noAnswerText: 'Fant ikke noe om dette.',
        },
        model: { ...baseConfig.model, roles: { verifier: 'fallback' } },
      },
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('search', { queries: ['julebord'] })]),
            () => result('Fant ikke noe om dette.'),
          ],
        },
        fallback: { loop: [] },
      },
    });

    expect(out.notices).toContainEqual(expect.objectContaining({ outcome: 'not-covered' }));
    expect(out.sources).toEqual([]);
  });
  it('sends the model to search when it answers beside a lookup without citing it', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool({
        ...baseConfig,
        strategy: { ...baseConfig.strategy, noToolCallRetry: true },
      }),
      question: 'Hva er Digdirs mål for 2025?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Digdir skal digitalisere Norge.'),
            () => result('Digdir skal digitalisere Norge.'),
            () => result('Digdir skal digitalisere Norge.'),
          ],
        },
      },
    });

    expect(out.loops.flatMap((l) => l.messages).map((m) => m.content)).toContain(noToolCallNudge);
  });

  it('asks to read the excerpts when the answer leans on search snippets beside an uncited lookup', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['julebord'] })]),
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Rapporten nevner julebord.'),
            () => result('Rapporten nevner julebord.'),
            () => result('Rapporten nevner julebord.'),
          ],
        },
      },
    });

    expect(out.loops.flatMap((l) => l.messages).map((m) => m.content)).toContain(
      readBeforeAnswerNudge,
    );
  });

  it('keeps a plain [1] for a read document when the model answered directly beside a tool', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      retrieval: retrieval({}, new Map([['c1', chunk(1)]])).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['julebord'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Rapporten nevner julebord [1].'),
          ],
          read: [() => readSignal('partial-support')],
          sufficiency: [() => decision('insufficient', 're-search')],
        },
      },
    });

    expect(out.meta?.citations).not.toContainEqual(expect.objectContaining({ chunkId: toolId(1) }));
  });

  it('keeps a [2] the written answer has no excerpt for off the second lookup', async () => {
    const out = await run({
      registry: yearly(),
      tools: ['accounts@1'],
      config: withTool(),
      retrieval: retrieval({}, new Map([['c1', chunk(1)]])).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 }), call('accounts', { year: 2023 })]),
            () => result('', [call('search', { queries: ['julebord'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
          ],
          synth: [() => 'Rapporten nevner julebord [1]. Summen gikk opp [2].'],
        },
      },
    });

    expect(out.meta?.citations).not.toContainEqual(expect.objectContaining({ chunkId: toolId(2) }));
  });

  it('keeps a plain [1] for an attached file beside a data tool', async () => {
    const out = await run({
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: withTool(),
      parts: [
        {
          mime: 'text/markdown',
          body: { kind: 'text', text: 'Budsjettet for julebord er 500 000 kroner.' },
          meta: { [attachedMeta]: true, name: 'budsjett.md', sha256: 'budsjett.md' },
        },
      ],
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Budsjettet var 500 000 kroner [1].'),
          ],
        },
      },
    });

    expect(out.meta?.citations).not.toContainEqual(expect.objectContaining({ chunkId: toolId(1) }));
  });

  it('keeps a plain [1] in a written answer with nothing read off the data tool', async () => {
    const out = await run({
      withoutDataset: true,
      registry: accounts().registry,
      tools: ['accounts@1'],
      config: { ...baseConfig, tools: ['accounts@1'] },
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('', [call('generate_response', { query: 'julebord' })]),
            () => result('Ferdig.'),
          ],
          synth: [() => 'Rapporten nevner julebord [1].'],
        },
      },
    });

    expect(out.meta?.citations).not.toContainEqual(expect.objectContaining({ chunkId: toolId(1) }));
  });

  it('does not list a lookup from a tool the service may not cite', async () => {
    const registry = new ToolRegistry().addSource({
      resolve: (name) =>
        name === 'accounts'
          ? {
              definition: () => ({
                name: 'accounts',
                version: '1',
                description: 'Sum the state accounts',
                input: { type: 'object' },
                origin: 'mcp',
              }),
              call: async () => ({
                parts: [
                  {
                    mime: 'application/json',
                    body: { kind: 'json', json: { expenses: '428682.00' } },
                    meta: { untrusted: true },
                  },
                ],
                sources: [{ id: 'accounts:2022', lookup: julebord }],
              }),
            }
          : undefined,
    });
    const out = await run({
      registry,
      tools: ['accounts@1'],
      config: withTool(),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('accounts', { year: 2022 })]),
            () => result('Digdir brukte 428 682 kroner.'),
          ],
        },
      },
    });

    expect(out.sources).toEqual([]);
    expect(out.notices).not.toContainEqual(expect.objectContaining({ event: 'tool/looked-up' }));
  });

  it('gives the lookup step a title in both languages with the same placeholders', () => {
    expect(catalogueProblems(lookupCatalogues.nb, lookupCatalogues.en)).toEqual([]);
  });
});
