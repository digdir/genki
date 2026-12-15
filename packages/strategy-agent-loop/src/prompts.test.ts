import { describe, expect, it } from 'vitest';
import { searchPromptSections, toolsOnlyPromptSections } from './prompts.js';
import { call, result, retrieval, run } from './harness.test-utils.js';

// Opus 5.5 refuses a turn whose prompt asks it to write out its reasoning
// (stop_reason refusal, category reasoning_extraction), with 0 output tokens.
const asksForReasoning =
  /\b(reason\w*|explain\w*|explanation|why|think\w*|thought\w*|rationale|justif\w*)\b/i;

describe('built-in prompt sections', () => {
  it.each([
    ['search', searchPromptSections],
    ['tools-only', toolsOnlyPromptSections],
  ])('the %s sections never ask the model to explain or include its reasoning', (_, sections) => {
    for (const section of sections) expect(section.text).not.toMatch(asksForReasoning);
  });

  it("the agent prompt names only offered tools and never 'helpful assistant'", async () => {
    const out = await run({
      retrieval: retrieval({ reranks: false }).impl,
      scripts: {
        primary: {
          loop: [
            () => result('', [call('search', { queries: ['tildelingsbrev'] })]),
            () => result('', [call('read_chunks', { chunk_ids: ['c1'] })]),
            () => result('', [call('generate_response', { query: 'tildelingsbrev' })]),
          ],
        },
      },
    });

    const turns = out.seen.filter((s) => s.kind === 'loop');
    const offered = turns[0]?.request.tools?.map((t) => t.name) ?? [];
    const system = turns[0]?.request.messages[0]?.content ?? '';
    expect(offered).not.toContain('rerank_results');
    expect(system.slice(system.indexOf('Workflow'), system.indexOf('\n\nAfter each tool call')))
      .toMatchInlineSnapshot(`
        "Workflow (repeat as needed):
        1. SEARCH: Use search with diverse queries. Returns metadata only, no content.
        2. READ: Use read_chunks to fetch full content of promising results.
        3. GENERATE: Use generate_response to produce an answer."
      `);
    for (const name of ['rerank_results', 'RERANK']) expect(system).not.toContain(name);
    for (const request of out.seen.map((s) => s.request))
      expect(JSON.stringify(request.messages)).not.toMatch(/helpful assistant|RAG coding/i);
  });
});
