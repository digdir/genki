import type { ChatRequest } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import { baseConfig, call, result, run } from './harness.test-utils.js';
import { segmentAnswer, verifierRequest } from './verifier.js';

const segmentsOf = (request: ChatRequest) =>
  [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩ ([^\n]*)/g)].map((m) => ({
    id: Number(m[1]),
    text: m[2] ?? '',
  }));

/** Supports a segment only when the sources it was given state its key words. */
const honestJudge = (request: ChatRequest) => {
  const sources = String(request.messages[1]?.content).split('Sources:')[1] ?? '';
  const backed = ({ text }: { text: string }) => {
    const words = text.match(/\p{L}{6,}/gu) ?? [];
    return words.length > 0 && words.every((w) => sources.includes(w));
  };
  const segments = segmentsOf(request);
  return JSON.stringify({
    supported: segments.filter(backed).map(({ id }) => ({ id, sources: ['c3'] })),
    unsupported: segments.filter((s) => !backed(s)).map(({ id }) => id),
    notClaims: [],
    gaps: [],
  });
};

describe('memory is never a source', () => {
  it('the verifier call carries no answer purpose, so the guard never gives it the user context', () => {
    const request = verifierRequest('Spørsmål', segmentAnswer('Svar [1].'), [], 0);
    expect(request.purpose).toBeUndefined();
  });

  it('a claim that only memory supports is removed by the verifier', async () => {
    const out = await run({
      config: {
        ...baseConfig,
        strategy: { ...baseConfig.strategy, verification: 'final' as const },
        model: { ...baseConfig.model, roles: { verifier: 'fallback' } },
      },
      scripts: {
        primary: {
          loop: [
            () => result('Søker.', [call('search', { queries: ['tildelingsbrev Digdir 2025'] })]),
            () => result('Leser.', [call('read_chunks', { chunk_ids: ['c1', 'c2', 'c3'] })]),
            () => result('', [call('generate_response', { query: 'tildelingsbrev' })]),
          ],
          synth: [() => 'Brukeren arbeider innenfor datadeling i kommunesektoren [3].'],
        },
        fallback: { loop: [], verify: honestJudge },
      },
    });
    expect(out.text).not.toContain('datadeling');
    expect(out.sources).toEqual([]);
  });
});
