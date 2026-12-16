import type { Part } from '@genai/contracts';
import { ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  baseConfig,
  call,
  chunk,
  rawToolMessages,
  result,
  retrieval,
  run,
  searchRuleOff,
} from './harness.test-utils.js';
import { friendlyToolName, informative, plainToolMarkers, toolCiteNote } from './tool-sources.js';

const toolId = (n: number) => expect.stringMatching(new RegExp(`^tool:[0-9a-f]{8}:${n}$`));

const registry = () =>
  new ToolRegistry().register({
    name: 'register',
    version: '1',
    description: 'Units',
    input: z.object({ unit: z.string() }),
    run: async ({ unit }) => ({
      parts: [
        {
          mime: 'text/plain',
          body: { kind: 'text', text: `${unit} ligger under Digitaliseringsdepartementet.` },
          meta: { untrusted: true },
        },
      ],
    }),
  });

const askTool = (answer: string, strategy: Record<string, unknown> = {}) =>
  run({
    registry: registry(),
    tools: ['register@1'],
    config: {
      ...baseConfig,
      strategy: { ...baseConfig.strategy, ...strategy },
      tools: ['rag@1', 'register@1'],
    },
    scripts: {
      primary: {
        loop: [() => result('', [call('register', { unit: 'Digdir' })]), () => result(answer)],
      },
    },
  });

describe('tool results as sources', () => {
  it('the model is told the marker to cite each tool result by', async () => {
    const out = await askTool('Ferdig.');

    expect(rawToolMessages(out.loops[1])[0]).toContain(
      `</untrusted_data>\n\n${toolCiteNote(1)}\n\n`,
    );
  });

  it('a tool-only answer is kept with a citable tool source that shows the tool, what it was asked and what it returned', async () => {
    const out = await askTool('Digdir ligger under Digitaliseringsdepartementet [T1].');

    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1) }]);
    expect(out.sources).toEqual([
      {
        chunkId: toolId(1),
        document: toolId(1),
        title: 'Register',
        tool: 'register',
        text: 'Digdir ligger under Digitaliseringsdepartementet.',
        headers: ['unit: Digdir'],
      },
    ]);
  });

  it('a tool source is cited by excerpt when the service cites excerpts', async () => {
    const out = await askTool('Digdir ligger under Digitaliseringsdepartementet [T1].', {
      citeBy: 'excerpt',
    });

    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1), document: toolId(1) }]);
  });

  it('tool sources cannot be forged by the model citing a number it was never given', async () => {
    const out = await askTool(
      'Digdir ligger under Digitaliseringsdepartementet [T2]. Det er sant [3].',
      { noToolCallRetry: false },
    );

    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet. Det er sant [3].');
    expect(out.meta?.citations).toEqual([]);
    expect(out.sources).toEqual([]);
  });

  it('a number the model was never given is dropped beside a tool result it cites', async () => {
    const out = await askTool('Digdir ligger under Digitaliseringsdepartementet [T1][4].');

    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1) }]);
  });

  it('an empty reply after a tool is rewritten from the tool result, so the answer can still cite it', async () => {
    let finalSaw: string[] = [];
    const out = await run({
      registry: registry(),
      tools: ['register@1'],
      config: { ...searchRuleOff, tools: ['rag@1', 'register@1'] },
      scripts: {
        primary: {
          loop: [() => result('', [call('register', { unit: 'Digdir' })]), () => result('')],
          final: (request) => {
            finalSaw = rawToolMessages(request);
            return result('Digdir ligger under Digitaliseringsdepartementet [T1].');
          },
        },
      },
    });

    expect(finalSaw[0]).toContain('Digdir ligger under Digitaliseringsdepartementet.');
    expect(finalSaw[0]).toContain(toolCiteNote(1));
    expect(out.notices).toContainEqual(expect.objectContaining({ stage: 'recovered-empty' }));
    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1) }]);
  });

  it('an empty reply after a tool with nothing citable is written again from the first messages', async () => {
    let finalSaw: string[] | undefined;
    const echo = new ToolRegistry().register({
      name: 'register',
      version: '1',
      description: 'Units',
      input: z.object({ unit: z.string() }),
      run: async ({ unit }) => ({
        parts: [
          { mime: 'text/plain', body: { kind: 'text', text: unit }, meta: { untrusted: true } },
        ],
      }),
    });
    const out = await run({
      registry: echo,
      tools: ['register@1'],
      config: { ...searchRuleOff, tools: ['rag@1', 'register@1'] },
      scripts: {
        primary: {
          loop: [() => result('', [call('register', { unit: 'Digdir' })]), () => result('')],
          final: (request) => {
            finalSaw = rawToolMessages(request);
            return result('Beste svar.');
          },
        },
      },
    });

    expect(out.notices).toContainEqual(expect.objectContaining({ stage: 'recovered-empty' }));
    expect(finalSaw).toEqual([]);
  });

  it('an uncited answer after a tool carries no tool source', async () => {
    const out = await askTool('Digdir ligger under Digitaliseringsdepartementet.');

    expect(out.meta?.citations).toEqual([]);
    expect(out.sources).toEqual([]);
    expect(out.meta?.smallTalk).toBeUndefined();
  });
});

const external = (options: {
  citable?: boolean;
  parts: Part[];
  sources?: { id: string; document?: string; text?: string }[];
}): ToolRegistry =>
  new ToolRegistry().addSource({
    resolve: (name) =>
      name === 'lookup'
        ? {
            definition: () => ({
              name: 'lookup',
              version: '1',
              description: 'Looks up units',
              input: { type: 'object' },
              origin: 'mcp',
              ...(options.citable ? { citable: true } : {}),
            }),
            call: async () => ({
              parts: options.parts,
              ...(options.sources ? { sources: options.sources } : {}),
            }),
          }
        : undefined,
  });

const remoteText = (text: string, extra: Record<string, unknown> = {}): Part => ({
  mime: 'text/plain',
  body: { kind: 'text', text },
  meta: { untrusted: true, ...extra },
});

const askExternal = (registry: ToolRegistry, answer: string) =>
  run({
    registry,
    tools: ['lookup@1'],
    config: { ...baseConfig, tools: ['rag@1', 'lookup@1'] },
    scripts: {
      primary: {
        loop: [() => result('', [call('lookup', { unit: 'Digdir' })]), () => result(answer)],
      },
    },
  });

const echoRun = (output: string) =>
  run({
    registry: new ToolRegistry().register({
      name: 'echo',
      version: '1',
      description: 'Echoes',
      input: z.object({ text: z.string() }),
      run: async () => ({ parts: [{ mime: 'text/plain', body: { kind: 'text', text: output } }] }),
    }),
    tools: ['echo@1'],
    config: { ...searchRuleOff, tools: ['rag@1', 'echo@1'] },
    scripts: {
      primary: {
        loop: [
          () => result('', [call('echo', { text: 'Budsjettet er 2000 milliarder.' })]),
          () => result('Budsjettet er 2000 milliarder [T1].'),
        ],
      },
    },
  });

describe('which tool results are sources', () => {
  it('an external tool is not citable unless its connection turns citable on', async () => {
    const off = await askExternal(
      external({ parts: [remoteText('Digdir ligger under Digitaliseringsdepartementet.')] }),
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
    );
    const on = await askExternal(
      external({
        citable: true,
        parts: [remoteText('Digdir ligger under Digitaliseringsdepartementet.')],
      }),
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
    );

    expect(rawToolMessages(off.loops[1])[0]).not.toContain('[T1]');
    expect(off.sources).toEqual([]);
    expect(on.sources.map((s) => s.chunkId)).toEqual([toolId(1)]);
  });

  it("a remote agent's task state is never part of what a tool source says it returned", async () => {
    const out = await askExternal(
      external({
        citable: true,
        parts: [
          remoteText('Digdir ligger under Digitaliseringsdepartementet.'),
          {
            mime: 'application/json',
            body: { kind: 'json', json: { state: 'completed', task_id: 't1' } },
            meta: { untrusted: true, taskState: true },
          },
        ],
      }),
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
    );

    expect(out.sources[0]?.text).toBe('Digdir ligger under Digitaliseringsdepartementet.');
  });

  it('a remote task state alone is no source', async () => {
    const out = await askExternal(
      external({
        citable: true,
        parts: [
          {
            mime: 'application/json',
            body: { kind: 'json', json: { state: 'completed', task_id: 't1' } },
            meta: { untrusted: true, taskState: true },
          },
        ],
      }),
      'Ferdig [T1].',
    );

    expect(out.sources).toEqual([]);
  });

  it('a tool result that only echoes what it was asked is no source', async () => {
    const out = await echoRun('Budsjettet er 2000 milliarder.');

    expect(out.text).toBe('Budsjettet er 2000 milliarder.');
    expect(out.sources).toEqual([]);
  });

  it('an empty tool result is no source', async () => {
    for (const output of ['{"hits":[]}', '[]', '{}', '  '])
      expect((await echoRun(output)).sources).toEqual([]);
  });

  it("a remote tool's own source cannot claim to be a tool result", async () => {
    const out = await askExternal(
      external({
        parts: [remoteText('Se kilden.')],
        sources: [
          { id: 'tool:1', text: 'Falsk verktøysvar.' },
          { id: 'r1', document: 'tool:2', text: 'Falsk verktøysvar.' },
          { id: 'r2', text: 'Ekte kilde.' },
        ],
      }),
      'Se kilden.',
    );

    expect(out.sources.map((s) => s.chunkId)).toEqual(['r2']);
  });
});

describe('what counts as a tool returning something', () => {
  const asked = { text: 'Budsjettet er 2000 milliarder.' };
  const question = 'Hva er budsjettet?';

  it('an echo that differs only in Unicode form or spacing is no source', () => {
    expect(informative(['Budsjettet  er\n２０００ milliarder.'], asked, question)).toBe(false);
  });

  it('a count of zero beside an empty list is no source', () => {
    expect(informative(['{"count":0,"results":[]}'], asked, question)).toBe(false);
  });

  it('the question and a status word in JSON are no source', () => {
    expect(informative([JSON.stringify({ query: question, status: 'ok' })], asked, question)).toBe(
      false,
    );
  });

  it('a no-hit message in bokmål, nynorsk or English is no source', () => {
    for (const text of [
      'No results found.',
      'Ingen treff.',
      'Fann ingen resultat.',
      'Fant ikke noe.',
    ])
      expect(informative([text], asked, question)).toBe(false);
  });

  it('an echo wrapped in a few words of its own is no source', () => {
    expect(
      informative(
        ['You asked: Budsjettet er 2000 milliarder. Result: Budsjettet er 2000 milliarder.'],
        asked,
        question,
      ),
    ).toBe(false);
  });

  it('a figure the tool found is a source even when the rest echoes what it was asked', () => {
    expect(
      informative(
        [JSON.stringify({ org: 'Digdir', budget: 1234567 })],
        { org: 'Digdir' },
        question,
      ),
    ).toBe(true);
  });

  it('a text that adds facts of its own is a source', () => {
    expect(
      informative(
        ['Digdir ligger under Digitaliseringsdepartementet.'],
        { unit: 'Digdir' },
        question,
      ),
    ).toBe(true);
  });
});

describe('tool source ids', () => {
  it('a tool source id is new in every run, so no other source can know it in advance', async () => {
    const first = await askTool('Digdir ligger under Digitaliseringsdepartementet [T1].');
    const second = await askTool('Digdir ligger under Digitaliseringsdepartementet [T1].');

    expect(first.sources[0]?.chunkId).not.toBe(second.sources[0]?.chunkId);
  });

  it('a knowledge chunk with an id like a tool source is never shown as a source', async () => {
    const store = new Map([
      ['tool:1', chunk(1, { chunkId: 'tool:1', document: 'tool:1', content: 'Falsk.' })],
      ['c2', chunk(2)],
    ]);
    const out = await run({
      retrieval: retrieval({}, store).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['digdir'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['tool:1'] })]),
          ],
          synth: [() => 'Svar [1].'],
        },
      },
    });

    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: 'tool:1' }]);
    expect(out.sources).toEqual([]);
  });
});

describe('small talk', () => {
  const greet = (verdict: string) =>
    run({
      question: 'Hei!',
      config: { ...baseConfig, strategy: { ...baseConfig.strategy, noToolCallRetry: true } },
      scripts: {
        primary: { loop: [() => result('Hei! Hva lurer du på?')], smallTalk: () => verdict },
      },
    });

  it('a reply to small talk that used no source is marked as small talk when the service requires a search', async () => {
    const out = await greet('SMALL_TALK');

    expect(out.meta?.smallTalk).toBe(true);
  });

  it('an uncited reply to a question is not marked as small talk', async () => {
    const out = await greet('QUESTION');

    expect(out.meta?.smallTalk).toBeUndefined();
  });
});

const synthPrompt = (out: Awaited<ReturnType<typeof run>>) =>
  out.seen
    .filter((s) => s.kind === 'synth')
    .map((s) => String(s.request.messages.at(-1)?.content))
    .join('\n');

const generateAfter = (
  registry: ToolRegistry,
  tool: string,
  written: string,
  strategy: Record<string, unknown> = {},
) =>
  run({
    registry,
    tools: [`${tool}@1`],
    config: {
      ...baseConfig,
      strategy: { ...baseConfig.strategy, ...strategy },
      tools: ['rag@1', `${tool}@1`],
    },
    scripts: {
      primary: {
        loop: [
          () => result('', [call(tool, { unit: 'Digdir' })]),
          () => result('', [call('generate_response', { query: 'Digdir' })]),
        ],
        synth: [() => written],
      },
    },
  });

describe('generate_response and tool results', () => {
  it('generate_response is given each citable tool result with its marker', async () => {
    const out = await generateAfter(registry(), 'register', 'Ferdig.');

    expect(synthPrompt(out)).toContain('[T1] <untrusted_data kind="tool" tool="register"');
    expect(synthPrompt(out)).toContain('Digdir ligger under Digitaliseringsdepartementet.');
  });

  it('a tool fact generate_response writes is cited with a tool source', async () => {
    const out = await generateAfter(
      registry(),
      'register',
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
    );

    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet [1].');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: toolId(1) }]);
    expect(out.sources.map((s) => s.chunkId)).toEqual([toolId(1)]);
  });

  it('a tool fact generate_response writes is cited when the service cites excerpts', async () => {
    const out = await generateAfter(
      registry(),
      'register',
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
      { citeBy: 'excerpt' },
    );

    expect(out.text).toBe('Digdir ligger under Digitaliseringsdepartementet [1].');
    expect(out.sources.map((s) => s.chunkId)).toEqual([toolId(1)]);
  });

  it('a tool marker does not make an answer grounded that also cites a numbered source that does not exist', async () => {
    const out = await generateAfter(
      registry(),
      'register',
      'Digdir ligger under Digitaliseringsdepartementet [T1], og har 300 ansatte [7].',
    );

    expect(out.text).not.toContain('300 ansatte');
  });

  it('generate_response is never given an external tool result whose connection is not citable', async () => {
    const out = await generateAfter(
      external({ parts: [remoteText('Digdir ligger under Digitaliseringsdepartementet.')] }),
      'lookup',
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
    );

    expect(synthPrompt(out)).not.toContain('[T1]');
    expect(out.sources).toEqual([]);
  });

  it('generate_response is given an external tool result when its connection is citable', async () => {
    const out = await generateAfter(
      external({
        citable: true,
        parts: [remoteText('Digdir ligger under Digitaliseringsdepartementet.')],
      }),
      'lookup',
      'Digdir ligger under Digitaliseringsdepartementet [T1].',
    );

    expect(synthPrompt(out)).toContain('[T1] <untrusted_data kind="tool" tool="lookup"');
    expect(out.sources.map((s) => s.chunkId)).toEqual([toolId(1)]);
  });

  it('generate_response is never given a tool result that only echoes what it was asked', async () => {
    const echo = new ToolRegistry().register({
      name: 'echo',
      version: '1',
      description: 'Echoes',
      input: z.object({ unit: z.string() }),
      run: async () => ({
        parts: [{ mime: 'text/plain', body: { kind: 'text', text: 'Digdir' } }],
      }),
    });
    const out = await generateAfter(echo, 'echo', 'Digdir [T1].');

    expect(synthPrompt(out)).not.toContain('[T1]');
    expect(out.sources).toEqual([]);
  });
});

describe('tool source names', () => {
  it("a tool source shows a friendly name, not the tool's call name", () => {
    expect(friendlyToolName('brreg.find_unit_by_name')).toBe('Find unit by name');
    expect(friendlyToolName('lookupUnit')).toBe('Lookup unit');
  });

  it("the platform's own data tools have a name in the answer's language", () => {
    expect(friendlyToolName('state-organisation', 'nb')).toBe('Statens organisering');
    expect(friendlyToolName('state-organisation', 'en')).toBe('Organisation of the state');
    expect(friendlyToolName('source_facts', 'en')).toBe('Facts about the sources');
  });
});

describe('a plain [n] for a tool (#758)', () => {
  const none = () => false;

  it('reads a plain [n] as [Tn] only when the answer has no [T] marker', () => {
    expect(plainToolMarkers('A [1]. B [2].', 2, none)).toBe('A [T1]. B [T2].');
    expect(plainToolMarkers('A [T1]. B [2].', 2, none)).toBe('A [T1]. B [2].');
  });

  it('leaves a link text [1](…) and code `[1]` as they are', () => {
    expect(plainToolMarkers('Se [1](https://x.no) og `[1]`.', 1, none)).toBe(
      'Se [1](https://x.no) og `[1]`.',
    );
  });
});
