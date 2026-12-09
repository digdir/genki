import { describe, expect, it } from 'vitest';
import { baseConfig, call, result, retrieval, run, systemMessages } from './harness.test-utils.js';
import type { AgentLoopRuntimeConfig } from './index.js';
import { readBeforeDeclineNudge } from './prompts.js';

const noAnswerText = 'Kildene i Kudos dekker ikke dette.';

const declining = (strategy: Partial<AgentLoopRuntimeConfig['strategy']> = {}) => ({
  ...baseConfig,
  strategy: { ...baseConfig.strategy, noAnswerText, ...strategy },
});

const searchThenDecline = [
  () => result('', [call('search', { queries: ['Equinor driftsresultat 2024'] })]),
  () => result(noAnswerText),
  () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
  () => result(noAnswerText),
];

const nudged = (out: Awaited<ReturnType<typeof run>>) =>
  out.seen
    .filter((s) => s.kind === 'loop')
    .some((s) => systemMessages(s.request).includes(readBeforeDeclineNudge));

describe('declining', () => {
  it('asks the agent to read the best hits before it may decline when readBeforeDecline is on', async () => {
    const searched = retrieval();
    const out = await run({
      retrieval: searched.impl,
      config: declining({ readBeforeDecline: true }),
      scripts: { primary: { loop: searchThenDecline } },
    });

    expect(nudged(out)).toBe(true);
    expect(searched.calls.some((c) => c.op === 'read')).toBe(true);
  });

  it('lets the agent decline from search results alone when readBeforeDecline is off, as today', async () => {
    const out = await run({
      retrieval: retrieval().impl,
      config: declining(),
      scripts: { primary: { loop: searchThenDecline } },
    });

    expect(nudged(out)).toBe(false);
    expect(out.text).toBe(noAnswerText);
  });

  it("adds what was searched and the closest documents read to a decline, in the service's words", async () => {
    const out = await run({
      retrieval: retrieval().impl,
      config: declining({
        readBeforeDecline: true,
        declineNote: {
          searched: 'Jeg søkte etter {queries}.',
          closest: 'Det nærmeste Kudos har er {documents}.',
        },
      }),
      scripts: { primary: { loop: searchThenDecline, synth: [() => noAnswerText] } },
    });

    expect(out.text).toBe(
      `${noAnswerText} Jeg søkte etter «Equinor driftsresultat 2024». Det nærmeste Kudos har er «Rapport 1», «Rapport 2».`,
    );
    expect(out.meta?.noAnswer).toBe(true);
  });

  it('leaves an answer that is not a decline without a decline note', async () => {
    const out = await run({
      retrieval: retrieval().impl,
      config: declining({
        declineNote: { searched: 'Jeg søkte etter {queries}.' },
      }),
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['årsrapport'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Svaret står i rapporten [c1].'),
          ],
        },
      },
    });

    expect(out.text).not.toContain('Jeg søkte etter');
  });
});
