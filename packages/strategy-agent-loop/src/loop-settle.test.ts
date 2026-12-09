import type { ChatRequest, ChatResult } from '@genai/port-model';
import { describe, expect, it } from 'vitest';
import {
  baseConfig,
  call,
  chunk,
  decision,
  readSignal,
  result,
  retrieval,
  run,
  systemMessages,
  type Script,
} from './harness.test-utils.js';
import { agentLoopConfig, threadEvidenceTitle, type AgentLoopRuntimeConfig } from './index.js';
import { excerptCitationInstruction, readUnreadHitsNudge } from './prompts.js';

const noAnswerText = 'Kildene i Kudos dekker ikke dette.';

type Mode = 'cascade' | 'final';

const configFor = (mode: Mode, strategy: Partial<AgentLoopRuntimeConfig['strategy']> = {}) => ({
  ...baseConfig,
  strategy: {
    ...baseConfig.strategy,
    ...(mode === 'final' ? { verification: 'final' as const } : {}),
    ...strategy,
  },
  model: { ...baseConfig.model, roles: { verifier: 'fallback' } },
});

const final = (strategy: Partial<AgentLoopRuntimeConfig['strategy']> = {}) =>
  configFor('final', strategy);

const segmentIds = (request: ChatRequest) =>
  [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩/g)].map((m) => Number(m[1]));

const judge =
  (support: Record<number, string[] | 'no-claim'>, gaps: string[] = []) =>
  (request: ChatRequest) =>
    JSON.stringify({
      supported: segmentIds(request).flatMap((id) => {
        const s = support[id] ?? [];
        return Array.isArray(s) && s.length > 0 ? [{ id, sources: s }] : [];
      }),
      unsupported: segmentIds(request).filter((id) => {
        const s = support[id];
        return s === undefined || (Array.isArray(s) && s.length === 0);
      }),
      notClaims: segmentIds(request).filter((id) => support[id] === 'no-claim'),
      gaps,
    });

const searchAndRead: Script['loop'] = [
  () => result('', [call('search', { queries: ['årsverk Digdir'] })]),
  () => result('', [call('read_chunks', { chunk_ids: ['c1', 'c2'] })]),
];

const down = () => {
  throw new Error('writer down');
};

const notice = (out: Awaited<ReturnType<typeof run>>, stage: string) =>
  out.notices.find((n) => n.stage === stage);

const deltas = (out: Awaited<ReturnType<typeof run>>) =>
  out.events
    .filter((e) => e.type === 'kernel.part.delta')
    .map((e) => (e.data as { text: string }).text);

describe.each<Mode>(['cascade', 'final'])('settling the answer in %s mode', (mode) => {
  it('never rewrites an answer that is exactly the service no-answer text', async () => {
    const out = await run({
      config: configFor(mode, { noAnswerText }),
      scripts: {
        primary: { loop: [...searchAndRead, () => result(noAnswerText)] },
        fallback: { loop: [], verify: judge({}) },
      },
    });

    expect(out.seen.filter((s) => s.kind === 'synth')).toEqual([]);
    expect(out.text).toBe(noAnswerText);
    expect(notice(out, 'citations')).toMatchObject({ action: 'keep', reason: 'no-answer-text' });
  });

  it('never shows a failed write as the answer', async () => {
    const out = await run({
      config: configFor(mode, { maxIterations: 5 }),
      scripts: {
        primary: {
          loop: [...searchAndRead, () => result('', [call('generate_response', { query: 'x' })])],
          synth: [down],
        },
        fallback: { loop: [], verify: judge({ 1: ['c1'] }) },
      },
    });

    expect(out.text).not.toContain('Error executing');
    expect(out.text).not.toContain('writer down');
    expect(out.notices.some((n) => n.stage === 'exhausted' || n.stage === 'recovered-empty')).toBe(
      true,
    );
  });

  it('fails the run instead of publishing an earlier draft when every write fails', async () => {
    const out = await run({
      config: configFor(mode, { maxIterations: 6 }),
      scripts: {
        primary: {
          loop: [
            ...searchAndRead,
            () => result('', [call('generate_response', { query: 'x' })]),
            () => result('', [call('generate_response', { query: 'x' })]),
          ],
          synth: [() => 'Første utkast: ikke nok informasjon i kildene [1].', down],
          read: [() => readSignal('gap-remaining')],
          sufficiency: [() => decision('insufficient', 're-search')],
          get final(): string {
            throw new Error('writer down');
          },
        },
        fallback: { loop: [], verify: judge({ 1: ['c1'] }) },
      },
    });

    expect(out.text ?? '').not.toContain('Første utkast');
  });

  it('reports a citation backfill that failed in the citations step', async () => {
    const out = await run({
      config: configFor(mode),
      scripts: {
        primary: {
          loop: [...searchAndRead, () => result('Digdir hadde 1000 årsverk.')],
          synth: [down],
        },
        fallback: { loop: [], verify: judge({ 1: ['c1'] }) },
      },
    });

    expect(notice(out, 'citations')).toMatchObject({ action: 'backfill', error: 'writer down' });
  });
});

describe('settling the answer', () => {
  it('keeps a decline as written in final mode instead of writing an answer about something nearby', async () => {
    const decline = 'Jeg fant ikke tall for 2026 i kildene.';
    const out = await run({
      config: final(),
      question: 'Hvor mange årsverk hadde Digdir i 2026?',
      scripts: {
        primary: {
          loop: [...searchAndRead, () => result(decline)],
          synth: [() => 'Digdir hadde 1000 årsverk i 2024 [1].'],
        },
        fallback: { loop: [], verify: judge({ 1: 'no-claim' }) },
      },
    });

    expect(out.seen.filter((s) => s.kind === 'synth')).toEqual([]);
    expect(out.text).toBe(decline);
    expect(notice(out, 'citations')).toMatchObject({ action: 'keep', reason: 'declined' });
  });

  it('a failed forced write falls through to the exhaustion answer with the error in its notice', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: [...searchAndRead],
          synth: [down],
          sufficiency: [() => decision('sufficient', 'finalize')],
          final: 'Beste svar.',
        },
      },
    });

    expect(out.text).not.toContain('Error executing');
    expect(out.notices).toContainEqual(
      expect.objectContaining({
        stage: 'recovered-empty',
        error: expect.stringContaining('writer down'),
      }),
    );
  });

  it('marks a gate whose judge failed as degraded', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: [...searchAndRead, () => result('', [call('generate_response', { query: 'x' })])],
          read: [() => readSignal('gap-remaining')],
          sufficiency: [
            () => {
              throw new Error('judge down');
            },
          ],
        },
      },
    });

    expect(out.notices).toContainEqual(expect.objectContaining({ stage: 'gate', degraded: true }));
  });

  it('never asks a clarifying question the judge did not write', async () => {
    const out = await run({
      question: 'Hvordan setter jeg opp Altinn 3?',
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['altinn 3'] })]),
            () => result('', [call('generate_response', { query: 'altinn 3' })]),
            () => result('Svar etter nytt søk.'),
          ],
          sufficiency: [() => decision('insufficient', 'ask-clarification')],
        },
      },
    });

    expect(out.clarification).toBeUndefined();
    expect(out.loops.length).toBeGreaterThan(2);
  });
});

describe('the final check', () => {
  const researched = (answer: string | ChatResult): Script => ({
    loop: [...searchAndRead, () => result('', [call('generate_response', { query: 'x' })])],
    synth: [() => answer],
  });

  it('lets a follow-up that restates the earlier answer stand, checked against the thread', async () => {
    const out = await run({
      config: final({ noAnswerText }),
      question: 'Oppsummer det',
      history: [
        { role: 'user', text: 'Hvor mange årsverk hadde Digdir i 2024?' },
        { role: 'assistant', text: 'Digdir hadde 1000 årsverk i 2024 [1].' },
      ],
      scripts: {
        primary: { loop: [() => result('Digdir hadde 1000 årsverk i 2024.')] },
        fallback: { loop: [], verify: judge({ 1: ['turn-2'] }) },
      },
    });

    const prompt = String(
      out.seen.find((s) => s.kind === 'verifier')?.request.messages[1]?.content,
    );
    expect(prompt).toContain(`title="${threadEvidenceTitle}"`);
    expect(prompt).toContain('Digdir hadde 1000 årsverk i 2024 [1].');
    expect(out.sources).toEqual([]);
    expect(out.text).toBe(
      'Digdir hadde 1000 årsverk i 2024.\n\nSvaret bygger på det som står tidligere i samtalen, ikke på nye kilder.',
    );
    expect(notice(out, 'verifier')).toMatchObject({ outcome: 'answer', removed: 0 });
  });

  it('removes a follow-up claim neither the thread nor a source supports and keeps the rest', async () => {
    const out = await run({
      config: final({ noAnswerText }),
      question: 'Oppsummer det',
      history: [
        { role: 'user', text: 'Hvor mange årsverk hadde Digdir i 2024?' },
        { role: 'assistant', text: 'Digdir hadde 1000 årsverk i 2024 [1].' },
      ],
      scripts: {
        primary: {
          loop: [() => result('Digdir hadde 1000 årsverk i 2024. Budsjettet var 300 millioner.')],
        },
        fallback: { loop: [], verify: judge({ 1: ['turn-2'], 2: [] }) },
      },
    });

    expect(out.text).not.toContain('300 millioner');
    expect(out.text).toContain('Digdir hadde 1000 årsverk i 2024.');
    expect(notice(out, 'verifier')).toMatchObject({ outcome: 'partial', removed: 1 });
  });

  it('declines a follow-up answered without searching when nothing in the thread supports it', async () => {
    const out = await run({
      config: final({ noAnswerText }),
      question: 'Kortere',
      history: [
        { role: 'user', text: 'Hva er Digdirs oppdrag?' },
        { role: 'assistant', text: 'Digdir skal digitalisere offentlig sektor [1].' },
      ],
      scripts: {
        primary: { loop: [() => result('Digdir digitaliserer.')] },
        fallback: { loop: [], verify: judge({ 1: [] }) },
      },
    });

    expect(out.text).toBe(noAnswerText);
    expect(notice(out, 'verifier')).toMatchObject({ outcome: 'not-covered' });
  });

  it('adds no gap note to an answer with no claims', async () => {
    const decline = 'Rapportene sier ikke noe om budsjettet for 2026.';
    const out = await run({
      config: final(),
      scripts: {
        primary: { loop: [...searchAndRead, () => result(decline)] },
        fallback: { loop: [], verify: judge({ 1: 'no-claim' }, ['budsjettet for 2026']) },
      },
    });

    expect(out.text).toBe(decline);
  });

  it('adds no gap list when the answer already says what the sources do not cover', async () => {
    const out = await run({
      config: final(),
      scripts: {
        primary: researched('Digdir skal digitalisere [1].\n\nKildene dekker ikke budsjettet.'),
        fallback: {
          loop: [],
          verify: judge({ 1: ['c1'], 2: 'no-claim', 3: 'no-claim' }, ['budsjettet']),
        },
      },
    });

    expect(out.text).not.toContain('Dette mangler');
    expect(out.text).toContain('Kildene dekker ikke budsjettet.');
  });

  it('writes the notes in the language of the answer when the question has no language markers', async () => {
    const out = await run({
      config: final(),
      question: 'Summarise Digdir 2025',
      scripts: {
        primary: researched('The report says that Digdir has a plan for the year [1].'),
        fallback: { loop: [], verify: judge({ 1: ['c1'] }, ['the budget']) },
      },
    });

    expect(out.text).toContain('The sources do not cover everything you ask about.');
  });

  it("never answers an English question with the service's Norwegian no-answer text", async () => {
    const out = await run({
      config: final({ noAnswerText }),
      question: 'What does the allocation letter say about the budget?',
      scripts: {
        primary: researched('Digdir skal digitalisere [1].'),
        fallback: { loop: [], verify: judge({ 1: [] }) },
      },
    });

    expect(out.text).toBe(
      'The sources do not cover this question, so I cannot answer it with sources.',
    );
  });

  it('names no removed claims when nothing was removed', async () => {
    const out = await run({
      config: final({ citeBy: 'excerpt' }),
      scripts: {
        primary: researched('Digdir skal digitalisere.'),
        fallback: { loop: [], verify: judge({ 1: ['c1'] }, ['budsjettet']) },
      },
    });

    expect(out.notices.filter((n) => n.reason === 'unsupported-claims')).toEqual([]);
  });

  it('marks an answer cut only when its cut end survives the check', async () => {
    const cut = (content: string): ChatResult => ({ ...result(content), finishReason: 'length' });
    const removed = await run({
      config: final(),
      scripts: {
        primary: researched(cut('Digdir skal digitalisere [1]. Budsjettet er 300 mill')),
        fallback: { loop: [], verify: judge({ 1: ['c1'], 2: [] }) },
      },
    });
    const kept = await run({
      config: final(),
      scripts: {
        primary: researched(cut('Digdir skal digitalisere [1]. Budsjettet er 300 mill')),
        fallback: { loop: [], verify: judge({ 1: ['c1'], 2: ['c1'] }) },
      },
    });

    expect(removed.meta?.truncated).toBeUndefined();
    expect(kept.meta?.truncated).toBe(true);
  });

  it('streams only the checked answer, once, in final mode', async () => {
    const out = await run({
      stream: true,
      config: final(),
      scripts: {
        primary: researched(
          'Digdir skal digitalisere [1]. Budsjettet er 300 millioner kroner [1].',
        ),
        fallback: { loop: [], verify: judge({ 1: ['c1'], 2: [] }) },
      },
    });

    expect(deltas(out)).toEqual([out.text]);
  });

  it('asks the agent to read a document it names from the search results alone', async () => {
    const store = new Map(
      [1, 2, 3].map((n) => [`c${n}`, chunk(n, { title: `Årsrapport for virksomhet ${n}` })]),
    );
    const out = await run({
      retrieval: retrieval({}, store).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['årsrapport'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('Årsrapport for virksomhet 3 viser 1000 årsverk.'),
            () => result('', [call('read_chunks', { chunk_ids: ['c3'] })]),
            () => result('Virksomhet 3 hadde 1000 årsverk.'),
          ],
        },
      },
    });

    expect(
      out.loops.some((r) =>
        systemMessages(r).includes(readUnreadHitsNudge(['Årsrapport for virksomhet 3'])),
      ),
    ).toBe(true);
  });
});

describe('the time budget', () => {
  it('stops a final write still running when budget.seconds runs out and answers anyway', async () => {
    let now = Date.parse('2026-10-06T10:00:00Z');
    const out = await run({
      now: () => new Date(now),
      config: {
        ...baseConfig,
        strategy: {
          maxIterations: 6,
          budget: { searches: 10, reads: 6, readChars: 12000, seconds: 100 },
        },
      },
      scripts: {
        primary: {
          loop: [
            () => {
              now += 100_000;
              return result('', [call('search', { queries: ['x'] })]);
            },
          ],
          final: (_request, signal) =>
            new Promise<never>((_, reject) =>
              signal.addEventListener('abort', () => reject(new Error('stopped'))),
            ),
        },
      },
    });

    expect(out.task.status).toBe('completed');
    expect(out.notices).toContainEqual(
      expect.objectContaining({
        stage: 'time-budget',
        reason: 'finalize',
        skipped: ['answer'],
        stopped: 'model-call',
      }),
    );
    expect(out.text).toBeTruthy();
  });

  it('refuses budget.seconds above the 300 seconds every run stops at, with a clear message', () => {
    const parsed = agentLoopConfig.safeParse({ budget: { seconds: 400 } });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toBe(
      'budget.seconds can be at most 300: every run stops after 300 seconds',
    );
    expect(agentLoopConfig.safeParse({ budget: { seconds: 300 } }).success).toBe(true);
  });
});

describe('the writer prompt', () => {
  it('tells the writer never to name an excerpt by its number in the text', () => {
    expect(excerptCitationInstruction).toContain('never name it in the text');
  });
});
