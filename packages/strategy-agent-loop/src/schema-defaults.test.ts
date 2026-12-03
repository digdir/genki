import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { call, decision, readSignal, result, run } from './harness.test-utils.js';
import { agentLoopConfig } from './index.js';

const schemaDefault = (key: string) =>
  (z.toJSONSchema(agentLoopConfig).properties?.[key] as { 'x-fallback'?: unknown } | undefined)?.[
    'x-fallback'
  ];

describe('agent-loop schema fallbacks', () => {
  it('are the values the loop runs with when the config leaves them out', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['x'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('generate_response', { query: 'x' })]),
            () => result('', [call('generate_response', { query: 'x' })]),
          ],
          read: [() => readSignal('gap-remaining', { scope_assessment: 'ambiguous' })],
          sufficiency: [() => decision('insufficient', 're-search')],
          synth: [() => 'Første utkast [1].', () => 'Bedre svar [1].'],
        },
      },
    });

    const of = (kind: string) => out.seen.find((s) => s.kind === kind)?.request;
    expect(of('loop')?.temperature).toBe(schemaDefault('temperature'));
    expect(of('sufficiency')?.temperature).toBe(schemaDefault('evaluatorTemperature'));
    expect(of('synth')?.temperature).toBe(schemaDefault('synthesisTemperature'));
    expect(of('synth')?.maxTokens).toBe(schemaDefault('synthesisMaxTokens'));
  });

  it('gives the model the schema fallback for maxIterations turns when the config leaves it out', async () => {
    const out = await run({
      config: {
        strategy: { budget: { searches: 100, reads: 100, readChars: 1_000_000 } },
        model: { primary: 'primary', fallback: 'fallback', tenant: '991825827' },
      },
      scripts: {
        primary: {
          loop: Array.from(
            { length: 40 },
            (_, i) => () => result('', [call('search', { queries: [`spørsmål ${i}`] })]),
          ),
        },
      },
    });

    const turns = out.seen.filter((s) => s.kind === 'loop' || s.kind === 'final');
    expect(turns).toHaveLength(schemaDefault('maxIterations') as number);
  });
});
