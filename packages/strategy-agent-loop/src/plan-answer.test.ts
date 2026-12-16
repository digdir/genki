import { describe, expect, it } from 'vitest';
import { ToolRegistry } from '@genai/port-tools';
import { z } from 'zod';
import { baseConfig, call, readSignal, result, run, systemMessages } from './harness.test-utils.js';
import {
  exhaustionNudge,
  honestMisses,
  noToolCallNudge,
  planTextNudge,
  type AgentLoopRuntimeConfig,
} from './index.js';
import { announcesSearch, writesToolCall } from './plan-text.js';

const withSearchRule = (value: boolean | undefined): AgentLoopRuntimeConfig => ({
  ...baseConfig,
  strategy: {
    ...baseConfig.strategy,
    ...(value === undefined ? {} : { noToolCallRetry: value }),
  },
});

const nudges = (out: Awaited<ReturnType<typeof run>>, text: string) =>
  systemMessages(out.loops.at(-1)).filter((m) => m === text).length;

const fromMemory = { loop: [() => result('Brunost lages av myse.')] };

// The answers the copy returned on the Kudos golden set, 15 Dec 2026 (#1652).
const recorded = {
  '005':
    'Jeg vil nå lese de mest relevante dokumentene som ble funnet i søket: DFØs rapport om Datatilsynet og Riksrevisjonens rapport om politiet. Deretter vil jeg sammenligne funnene.',
  '012':
    'Søket ga treff i rapporten om produktutvikling, så vil jeg nå lese de første 10 chunkene av den.\n\n```\nread_chunks(doc_num="kudos:018e14b7", chunk_range={"from": 0, "to": 9})\n```',
  '013':
    'Disse virksomhetene ligger under Arbeids- og inkluderingsdepartementet: Arbeidstilsynet, NAV, Petroleumstilsynet [T1].\n\nJeg vil nå søke etter relevante dokumenter for hver virksomhet.',
  '016':
    'Rapporten viser andelen for første halvår, men ikke for hele 2023. Jeg vil derfor søke etter og lese de resterende delene av rapporten.',
  '015':
    'Basert på oppslaget i Enhetsregisteret [T1] ser det ut til at kildene i Kudos ikke inneholder informasjon om lønn for kvinner i Helsedirektoratet.',
  '023':
    'Kildene i Kudos dekker ikke dette. Det nyeste tilgjengelige dokumentet av samme type er «Fylkesmannens årsrapport 2025».',
};

// A lookup tool like state-organisation@1: a citable result, no dataset search.
const registry = () =>
  new ToolRegistry().register({
    name: 'organisations',
    version: '1',
    description: 'Look up state organisations',
    input: z.object({ name: z.string() }),
    run: async ({ name }) => ({
      parts: [
        {
          mime: 'application/json',
          body: { kind: 'json', json: { name, orgnr: '983544622' } },
          meta: { untrusted: true },
        },
      ],
      sources: [
        {
          id: `org:${name}`,
          lookup: {
            source: 'Enhetsregisteret',
            title: { nb: `Enhetsregisteret: ${name}`, en: `Central Register: ${name}` },
            text: { nb: name, en: name },
            cite: { nb: 'Kilde: Enhetsregisteret.', en: 'Source: Central Register.' },
            credit: {
              text: { nb: 'Data fra Enhetsregisteret.', en: 'Data from the Central Register.' },
              licence: 'https://data.norge.no/nlod/no/2.0',
            },
          },
        },
      ],
    }),
  });
const lookups = {
  registry: registry(),
  tools: ['organisations@1'],
  config: { ...baseConfig, tools: ['rag@1', 'organisations@1'] },
};

describe('search before answering, on by default (#1652)', () => {
  it('asks for a search when a service with a dataset leaves the search rule unset', async () => {
    const out = await run({
      question: 'Hva er oppskriften på tradisjonell brunost?',
      config: withSearchRule(undefined),
      scripts: { primary: fromMemory },
    });

    expect(nudges(out, noToolCallNudge)).toBe(2);
    expect(out.text).toBe(honestMisses.nb);
  });

  it('lets a service turn the search rule off with noToolCallRetry false', async () => {
    const out = await run({
      question: 'Hva er oppskriften på tradisjonell brunost?',
      config: withSearchRule(false),
      scripts: { primary: fromMemory },
    });

    expect(nudges(out, noToolCallNudge)).toBe(0);
    expect(out.text).toBe('Brunost lages av myse.');
  });

  it('does not apply the search rule to a service with no dataset', async () => {
    const out = await run({
      withoutDataset: true,
      question: 'Hva er oppskriften på tradisjonell brunost?',
      config: withSearchRule(undefined),
      scripts: { primary: fromMemory },
    });

    expect(nudges(out, noToolCallNudge)).toBe(0);
    expect(out.text).toBe('Brunost lages av myse.');
  });

  it('nudges a decline that cites only a lookup tool to search the datasets first (015 R3)', async () => {
    const out = await run({
      ...lookups,
      question: 'Hva var gjennomsnittslønnen for kvinner i Helsedirektoratet i 2023?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('organisations', { name: 'Helsedirektoratet' })]),
            () => result(recorded['015']),
          ],
        },
      },
    });

    expect(nudges(out, noToolCallNudge)).toBe(2);
    expect(out.text).toBe(honestMisses.nb);
  });

  it('lets an answer from a data tool through without a dataset search', async () => {
    const answer = 'Helsedirektoratet har organisasjonsnummer 983544622 [T1].';
    const out = await run({
      ...lookups,
      question: 'Hva er organisasjonsnummeret til Helsedirektoratet?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('organisations', { name: 'Helsedirektoratet' })]),
            () => result(answer),
          ],
        },
      },
    });

    expect(nudges(out, noToolCallNudge)).toBe(0);
    expect(out.loops).toHaveLength(2);
  });

  it('returns the honest miss, naming no document, for a first question still unsearched after two nudges (023)', async () => {
    const out = await run({
      question: 'Hva sier Fylkesmannens årsrapport om reindrift?',
      scripts: { primary: { loop: [() => result(recorded['023'])] } },
    });

    expect(out.text).toBe(honestMisses.nb);
    expect(out.text).not.toContain('Fylkesmannens');
  });
});

describe('a plan is never the answer (#1652)', () => {
  const searched = (...after: (() => ReturnType<typeof result>)[]) => [
    () => result('', [call('search', { queries: ['produktutvikling 2022'] })]),
    ...after,
  ];

  it("does not return a final turn that writes an offered tool's call as text (012 R1, recorded)", async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: searched(
            () => result(recorded['012']),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Åtte virksomheter drev produktutvikling i 2022 [c1].'),
          ),
        },
      },
    });

    expect(nudges(out, planTextNudge)).toBe(1);
    expect(out.text).not.toContain('read_chunks');
    expect(out.text).toContain('Åtte virksomheter');
  });

  it('does not return a final turn that announces a search or read in the first person (005, 013, 016, recorded)', async () => {
    for (const plan of [recorded['005'], recorded['013'], recorded['016']]) {
      const out = await run({
        scripts: {
          primary: {
            loop: searched(
              () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
              () => result(plan),
              () => result('Svaret står i rapporten [c1].'),
            ),
          },
        },
      });

      expect(nudges(out, planTextNudge)).toBe(1);
      expect(out.text).toContain('Svaret står i rapporten');
    }
  });

  it('returns an answer that only says it will summarise', async () => {
    const answer =
      'Jeg vil nå oppsummere: tildelingsbrevet ber Digdir styrke fellesløsningene [c1].';
    const out = await run({
      scripts: {
        primary: {
          loop: searched(
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result(answer),
          ),
        },
      },
    });

    expect(nudges(out, planTextNudge)).toBe(0);
    expect(out.text).toContain('Jeg vil nå oppsummere');
  });

  it('writes the answer from what was read when the model keeps writing a plan after two nudges', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: searched(
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result(recorded['016']),
          ),
          synth: [() => 'Andelen var 12 prosent [c1].'],
        },
      },
    });

    expect(nudges(out, planTextNudge)).toBe(2);
    const answerTurn = out.seen.find((s) =>
      s.request.messages.some((m) => m.content === exhaustionNudge),
    );
    expect(answerTurn).toBeDefined();
    expect(out.text).not.toContain('Jeg vil derfor søke');
  });

  it('returns the honest miss when the model keeps writing a plan after two nudges and read nothing (005)', async () => {
    const out = await run({
      scripts: { primary: { loop: searched(() => result(recorded['005'])) } },
    });

    expect(nudges(out, planTextNudge)).toBe(2);
    expect(out.text).toBe(honestMisses.nb);
  });

  it('returns the answer from before the range-read hint when the next turn makes no tool call (012 R1)', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: searched(
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Åtte virksomheter drev produktutvikling i 2022 [c1].'),
            () => result(recorded['012']),
          ),
          read: [() => readSignal('gap-remaining')],
        },
      },
    });

    expect(out.loops).toHaveLength(4);
    expect(out.text).toContain('Åtte virksomheter');
    expect(out.text).not.toContain('read_chunks');
  });
});

describe('the plan check', () => {
  const tools = ['search', 'read_chunks', 'mcp.server/find-thing'];

  it('finds an offered tool written as a call or in a code block, and not a word in prose', () => {
    expect(writesToolCall('read_chunks(doc_num="d1")', tools)).toBe(true);
    expect(writesToolCall('mcp.server/find-thing{"q":1}', tools)).toBe(true);
    expect(writesToolCall('```\nsearch\n```', tools)).toBe(true);
    expect(writesToolCall('Et søk (search) i Kudos ga ingen treff.', tools)).toBe(false);
    expect(writesToolCall('research(2022) viser', tools)).toBe(false);
  });

  it('finds a first-person search or read in nb, nn and en, but not an offer or a summary', () => {
    expect(announcesSearch('Jeg skal nå lese rapporten.')).toBe(true);
    expect(announcesSearch('Eg vil søkje etter fleire dokument.')).toBe(true);
    expect(announcesSearch('I will now search for the annual reports.')).toBe(true);
    expect(announcesSearch('Let me read the rest of the report.')).toBe(true);
    expect(announcesSearch('Skal jeg søke etter flere dokumenter?')).toBe(false);
    expect(announcesSearch('Jeg vil nå oppsummere funnene.')).toBe(false);
    expect(announcesSearch('Vil du at jeg skal lese mer? Jeg kan søke videre.')).toBe(false);
  });
});
