import { catalogueProblems } from '@genai/i18n';
import type { ChatRequest } from '@genai/port-model';
import { ToolRegistry } from '@genai/port-tools';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { baseConfig, call, result, run, type Script } from './harness.test-utils.js';
import { agentLoopConfig, type AgentLoopRuntimeConfig } from './index.js';
import { verifierCatalogues } from './verifier-text.js';

const finalConfig = (strategy: Partial<AgentLoopRuntimeConfig['strategy']> = {}) => ({
  ...baseConfig,
  strategy: { ...baseConfig.strategy, verification: 'final' as const, ...strategy },
  model: { ...baseConfig.model, roles: { verifier: 'fallback' } },
});

const segmentIds = (request: ChatRequest) =>
  [...String(request.messages[1]?.content).matchAll(/⟨(\d+)⟩/g)].map((m) => Number(m[1]));

const judge =
  (support: Record<number, string[] | 'no-claim' | 'skip'>, gaps: string[] = []) =>
  (request: ChatRequest) =>
    JSON.stringify({
      supported: segmentIds(request).flatMap((id) => {
        const s = support[id] ?? [];
        return Array.isArray(s) && s.length > 0 ? [{ id, sources: s }] : [];
      }),
      unsupported: segmentIds(request).filter((id) => (support[id] ?? []).length === 0),
      notClaims: segmentIds(request).filter((id) => support[id] === 'no-claim'),
      gaps,
    });

const allBackedBy = (chunk: string, count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, [chunk]]));

const twoClaims = 'Digdir skal digitalisere [3]. Budsjettet er 300 millioner kroner [2].';

const researched = (answer = twoClaims): Script['loop'] => [
  () => result('Søker.', [call('search', { queries: ['tildelingsbrev Digdir 2025'] })]),
  () => result('Leser.', [call('read_chunks', { chunk_ids: ['c1', 'c2', 'c3'] })]),
  () => result('', [call('generate_response', { query: 'tildelingsbrev' })]),
  () => result(answer),
];

const runFinal = (opts: {
  verify?: (request: ChatRequest) => string;
  strategy?: Partial<AgentLoopRuntimeConfig['strategy']>;
  answer?: string;
  question?: string;
}) =>
  run({
    config: finalConfig(opts.strategy),
    ...(opts.question ? { question: opts.question } : {}),
    scripts: {
      primary: { loop: researched(), synth: [() => opts.answer ?? twoClaims] },
      fallback: { loop: [], ...(opts.verify ? { verify: opts.verify } : {}) },
    },
  });

const verifierNotice = (notices: Record<string, unknown>[]) =>
  notices.find((n) => n.stage === 'verifier');

describe('final verification', () => {
  it('runs no per-round judge and calls the verifier once on its own role model', async () => {
    const out = await runFinal({ verify: judge({ 1: ['c3'], 2: ['c2'] }) });

    expect(out.seen.filter((s) => s.kind === 'read' || s.kind === 'sufficiency')).toEqual([]);
    expect(out.notices.filter((n) => n.stage === 'gate' || n.stage === 'read-signal')).toEqual([]);
    const verifiers = out.seen.filter((s) => s.kind === 'verifier');
    expect(verifiers).toHaveLength(1);
    expect(verifiers[0]?.model).toBe('fallback');
    expect(verifiers[0]?.request.jsonSchema?.schema).toMatchObject({
      required: ['supported', 'unsupported', 'notClaims', 'gaps'],
    });
  });

  it('gives the verifier only what was read, as untrusted data with the markers that point to it', async () => {
    const out = await runFinal({ verify: judge({ 1: ['c3'], 2: ['c2'] }) });

    const prompt = String(
      out.seen.find((s) => s.kind === 'verifier')?.request.messages[1]?.content,
    );
    expect(prompt).toContain(
      '<untrusted_data kind="source" id="S3" title="Rapport 3" markers="[3]">',
    );
    expect(prompt).toContain('⟨2⟩ Budsjettet er 300 millioner kroner [2].');
    expect(prompt).not.toContain('title="Rapport 4"');
  });

  it('keeps an answer whose every claim a read excerpt supports', async () => {
    const out = await runFinal({ verify: judge({ 1: ['c3'], 2: ['c2'] }) });

    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'answer', claims: 2, removed: 0 });
    expect(out.text).toBe('Digdir skal digitalisere [2]. Budsjettet er 300 millioner kroner [1].');
    expect(out.sources.map((s) => s.chunkId)).toEqual(['c2', 'c3']);
  });

  it('removes an unsupported claim and names what is missing', async () => {
    const out = await runFinal({
      verify: judge({ 1: ['c3'], 2: [] }, ['budsjettet for 2025']),
    });

    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'partial',
      removed: 1,
      gaps: ['budsjettet for 2025'],
    });
    expect(out.text).toBe(
      'Digdir skal digitalisere [1].\n\nKildene dekker ikke alt du spør om. Dette mangler:\n- budsjettet for 2025\n\nÉn påstand uten støtte i kildene er tatt ut av svaret.',
    );
    expect(out.notices).toContainEqual({ stage: 'answer-discarded', reason: 'unsupported-claims' });
    expect(out.sources.map((s) => s.chunkId)).toEqual(['c3']);
  });

  it('never shows an unsupported claim as supported: a source that was not read does not count', async () => {
    const out = await runFinal({
      answer: 'Digdir skal digitalisere [3]. Budsjettet er 300 millioner kroner.',
      verify: judge({ 1: ['c3'], 2: ['c5'] }),
    });

    expect(out.text).not.toContain('300 millioner');
    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'partial', removed: 1 });
  });

  it('never shows an unsupported claim as supported: its marker must point to a source that states it', async () => {
    const out = await runFinal({ verify: judge({ 1: ['c3'], 2: ['c3'] }) });

    expect(out.text).not.toContain('300 millioner');
    expect(out.meta?.citations).toEqual([{ index: 1, chunkId: 'c3' }]);
  });

  it('ends the loop on an uncited answer and leaves it to the verifier instead of the grounding gate', async () => {
    const out = await runFinal({
      answer: 'Digdir skal digitalisere.',
      verify: judge({ 1: ['c3'] }),
    });

    expect(out.loops).toHaveLength(3);
    expect(out.text).toBe('Digdir skal digitalisere.');
    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'answer' });
  });

  it('keeps a claim the verifier leaves out as unchecked and says how many claims were checked', async () => {
    const out = await runFinal({ verify: judge({ 1: ['c3'], 2: 'skip' }) });

    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'partial',
      claims: 2,
      checked: 1,
      removed: 0,
    });
    expect(out.text).toContain('Budsjettet er 300 millioner kroner');
    expect(out.text).toContain('1 av 2 påstander ble kontrollert mot kildene.');
  });

  it('keeps a segment the verifier says is no claim, without a source', async () => {
    const out = await runFinal({
      answer: 'Her er det jeg fant. Digdir skal digitalisere [3].',
      verify: judge({ 1: 'no-claim', 2: ['c3'] }),
    });

    expect(out.text).toBe('Her er det jeg fant. Digdir skal digitalisere [1].');
    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'answer', claims: 1 });
  });

  it('answers not covered, with no sources or citations, when no claim is supported', async () => {
    const out = await runFinal({ verify: judge({ 1: [], 2: [] }) });

    expect(out.text).toBe(
      'Kildene dekker ikke dette spørsmålet, så jeg kan ikke svare på det med kilder.',
    );
    expect(out.sources).toEqual([]);
    expect(out.meta).toMatchObject({ citations: [], noAnswer: true });
    expect(out.notices).toContainEqual({ stage: 'answer-discarded', reason: 'not-covered' });
  });

  it("says not covered in the service's own words when it has them", async () => {
    const out = await runFinal({
      verify: judge({ 1: [], 2: [] }),
      strategy: { noAnswerText: 'Det finner du ikke i våre dokumenter.' },
    });

    expect(out.text).toBe('Det finner du ikke i våre dokumenter.');
    expect(out.sources).toEqual([]);
  });

  it('adds the gaps after a supported answer without sending it again', async () => {
    const out = await runFinal({
      verify: judge({ 1: ['c3'], 2: ['c2'] }, ['tall for 2024']),
    });

    expect(out.text).toBe(
      'Digdir skal digitalisere [2]. Budsjettet er 300 millioner kroner [1].\n\nKildene dekker ikke alt du spør om. Dette mangler:\n- tall for 2024',
    );
    expect(out.notices.filter((n) => n.reason === 'unsupported-claims')).toEqual([]);
  });

  it('turns a partial answer into not covered when the service does not show partial answers', async () => {
    const out = await runFinal({
      verify: judge({ 1: ['c3'], 2: [] }, ['budsjettet']),
      strategy: { abstain: { partial: 'not-covered' } },
    });

    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'not-covered',
      verdict: 'partial',
    });
    expect(out.sources).toEqual([]);
    expect(out.text).not.toContain('digitalisere');
  });

  it('marks the answer as unchecked when the verifier gives no usable verdict', async () => {
    const out = await runFinal({ verify: () => 'not json' });

    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'partial', degraded: true });
    expect(out.text).toContain(
      'Svaret kunne ikke kontrolleres mot kildene. Les kildene selv før du bruker det.',
    );
  });

  it('keeps why the verifier failed in its notice, so an unchecked answer is never silent', async () => {
    const out = await run({
      config: {
        ...finalConfig(),
        model: { ...baseConfig.model, roles: { verifier: 'not-granted' } },
      },
      scripts: { primary: { loop: researched(), synth: [() => twoClaims] } },
    });

    const notice = verifierNotice(out.notices);
    expect(notice).toMatchObject({ outcome: 'partial', degraded: true });
    expect(notice?.errors).toEqual([expect.stringContaining('not-granted')]);
  });

  it('a long answer with 40 claims is checked in full', async () => {
    const answer = Array.from(
      { length: 40 },
      (_, i) => `Funn nummer ${i + 1} står i rapporten [1].`,
    ).join(' ');
    const out = await runFinal({ answer, verify: judge(allBackedBy('c1', 40)) });

    expect(out.seen.filter((s) => s.kind === 'verifier')).toHaveLength(1);
    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'answer',
      claims: 40,
      checked: 40,
      removed: 0,
    });
  });

  it('an answer longer than one check is checked in batches, every claim once', async () => {
    const answer = Array.from(
      { length: 200 },
      (_, i) => `Funn ${i + 1} står i rapporten [1].`,
    ).join('\n');
    const out = await runFinal({ answer, verify: judge(allBackedBy('c1', 200)) });

    const sent = out.seen
      .filter((s) => s.kind === 'verifier')
      .flatMap((s) => segmentIds(s.request));
    expect(sent).toHaveLength(200);
    expect(new Set(sent).size).toBe(200);
    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'answer',
      claims: 200,
      checked: 200,
    });
  });

  it('never shows an unsupported claim as supported: a batch cannot overrule a segment it was not sent', async () => {
    const answer = Array.from(
      { length: 100 },
      (_, i) => `Funn ${i + 1} står i rapporten [1].`,
    ).join(' ');
    const out = await runFinal({
      answer,
      verify: (request) => {
        const ids = segmentIds(request);
        const reply = JSON.parse(judge(allBackedBy('c1', 100))(request)) as {
          supported: { id: number; sources: string[] }[];
          unsupported: number[];
        };
        if (ids.includes(1))
          return JSON.stringify({
            ...reply,
            supported: reply.supported.filter((s) => s.id !== 1),
            unsupported: [1],
          });
        return JSON.stringify({
          ...reply,
          supported: [...reply.supported, { id: 1, sources: ['c1'] }],
        });
      },
    });

    expect(out.seen.filter((s) => s.kind === 'verifier')).toHaveLength(2);
    expect(out.text).not.toContain('Funn 1 står');
    expect(verifierNotice(out.notices)).toMatchObject({ claims: 100, checked: 100, removed: 1 });
  });

  it('a cut check reports how many claims it covered', async () => {
    const answer = Array.from(
      { length: 100 },
      (_, i) => `Funn ${i + 1} står i rapporten [1].`,
    ).join(' ');
    const out = await runFinal({
      answer,
      verify: (request) =>
        segmentIds(request).includes(100)
          ? '{"supported":[{"id":81,"sources":["S1"]},{"id":82,"sou'
          : judge(allBackedBy('c1', 100))(request),
    });

    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'partial',
      claims: 100,
      checked: 80,
      removed: 0,
    });
    expect(verifierNotice(out.notices)?.degraded).toBeUndefined();
    expect(out.text).toContain('Funn 100 står i rapporten');
    expect(out.text).toContain(
      '80 av 100 påstander ble kontrollert mot kildene. Les kildene selv for resten.',
    );
  });

  it('never reports 0 of 0 claims when the check failed on an answer with claims', async () => {
    const out = await runFinal({ verify: () => '{"supported":[' });

    expect(verifierNotice(out.notices)).toMatchObject({
      outcome: 'partial',
      degraded: true,
      claims: 2,
      checked: 0,
    });
  });

  it('words the outcome in English for an English question', async () => {
    const out = await runFinal({
      question: 'What does the allocation letter say about the budget?',
      verify: judge({ 1: [], 2: [] }),
    });

    expect(out.text).toBe(
      'The sources do not cover this question, so I cannot answer it with sources.',
    );
  });

  it('treats an answer that already says nothing was found as not covered without a verifier call', async () => {
    const out = await run({
      config: finalConfig({ noAnswerText: 'Fant ikke noe om dette.' }),
      scripts: {
        primary: {
          loop: [
            () => result('Søker.', [call('search', { queries: ['tildelingsbrev'] })]),
            () => result('Fant ikke noe om dette.'),
          ],
        },
        fallback: { loop: [] },
      },
    });

    expect(out.seen.filter((s) => s.kind === 'verifier')).toEqual([]);
    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'not-covered', called: false });
    expect(out.text).toBe('Fant ikke noe om dette.');
    expect(out.sources).toEqual([]);
  });

  it('runs the verifier on the judge role without a verifier role, and on the primary model without either', async () => {
    const withJudge = await run({
      config: { ...finalConfig(), model: { ...baseConfig.model, roles: { judge: 'fallback' } } },
      scripts: {
        primary: { loop: researched(), synth: [() => twoClaims] },
        fallback: { loop: [], verify: judge({ 1: ['c3'], 2: ['c2'] }) },
      },
    });
    const plain = await run({
      config: { ...finalConfig(), model: baseConfig.model },
      scripts: {
        primary: {
          loop: researched(),
          synth: [() => twoClaims],
          verify: judge({ 1: ['c3'], 2: ['c2'] }),
        },
      },
    });
    const own = await run({
      config: {
        ...finalConfig(),
        model: { ...baseConfig.model, roles: { judge: 'fallback', verifier: 'primary' } },
      },
      scripts: {
        primary: {
          loop: researched(),
          synth: [() => twoClaims],
          verify: judge({ 1: ['c3'], 2: ['c2'] }),
        },
        fallback: { loop: [] },
      },
    });

    expect(withJudge.seen.find((s) => s.kind === 'verifier')?.model).toBe('fallback');
    expect(plain.seen.find((s) => s.kind === 'verifier')?.model).toBe('primary');
    expect(own.seen.find((s) => s.kind === 'verifier')?.model).toBe('primary');
  });

  it("treats the platform's own fallback answer as not covered without a verifier call", async () => {
    const out = await run({
      config: finalConfig({ maxIterations: 2 }),
      scripts: {
        primary: {
          loop: [() => result('Søker.', [call('search', { queries: ['tildelingsbrev'] })])],
          final: '',
        },
        fallback: { loop: [] },
      },
    });

    expect(out.seen.filter((s) => s.kind === 'verifier')).toEqual([]);
    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'not-covered', called: false });
    expect(out.sources).toEqual([]);
  });

  it('never shows an unsupported claim as supported when footnotes point to excerpts', async () => {
    const out = await run({
      config: finalConfig({ citeBy: 'excerpt' }),
      scripts: {
        primary: { loop: researched(), synth: [() => twoClaims] },
        fallback: { loop: [], verify: judge({ 1: ['c3'], 2: ['c3'] }) },
      },
    });

    expect(out.text).not.toContain('300 millioner');
    expect(out.text).toContain('Digdir skal digitalisere');
  });

  it('words the outcome in bokmål for a nynorsk question', async () => {
    const out = await runFinal({
      question: 'Kva seier tildelingsbrevet om budsjettet, og korleis er det fordelt?',
      verify: judge({ 1: [], 2: [] }),
    });

    expect(out.text).toBe(
      'Kildene dekker ikke dette spørsmålet, så jeg kan ikke svare på det med kilder.',
    );
  });

  it('lets a result from an extra tool back a claim, and not a tool call that failed', async () => {
    const registry = new ToolRegistry().register({
      name: 'register',
      version: '1',
      description: 'Slå opp i registeret',
      input: z.object({ org: z.string() }),
      run: async ({ org }) => ({
        parts: [{ mime: 'text/plain', body: { kind: 'text', text: `${org} har 1200 ansatte.` } }],
      }),
    });
    const out = await run({
      registry,
      tools: ['register@1'],
      config: { ...finalConfig({ noToolCallRetry: false }), tools: ['rag@1', 'register@1'] },
      scripts: {
        primary: {
          loop: [
            () => result('', [call('register', { org: 'Digdir' }), call('nothing', {})]),
            () => result('Digdir har 1200 ansatte.'),
          ],
        },
        fallback: { loop: [], verify: judge({ 1: ['tool-1'] }) },
      },
    });

    const prompt = String(
      out.seen.find((s) => s.kind === 'verifier')?.request.messages[1]?.content,
    );
    expect(prompt).toContain('id="S1" title="register"');
    expect(prompt).not.toContain('id="S2"');
    expect(out.text).toBe('Digdir har 1200 ansatte.');
    expect(verifierNotice(out.notices)).toMatchObject({ outcome: 'answer' });
  });

  it('leaves the cascade as the default: the read check runs and no verifier is called', async () => {
    const out = await run({
      scripts: {
        primary: {
          loop: researched().slice(0, 2),
          synth: [() => twoClaims],
        },
      },
    });

    expect(out.seen.some((s) => s.kind === 'read')).toBe(true);
    expect(out.seen.some((s) => s.kind === 'verifier')).toBe(false);
    expect(verifierNotice(out.notices)).toBeUndefined();
  });

  it('refuses an unknown verification mode and partial policy', () => {
    expect(agentLoopConfig.safeParse({ verification: 'sometimes' }).success).toBe(false);
    expect(agentLoopConfig.safeParse({ abstain: { partial: 'hide' } }).success).toBe(false);
    expect(
      agentLoopConfig.safeParse({ verification: 'final', abstain: { partial: 'gaps' } }).success,
    ).toBe(true);
  });

  it('has every verifier text in bokmål and English', () => {
    expect(catalogueProblems(verifierCatalogues.nb, verifierCatalogues.en)).toEqual([]);
  });
});
