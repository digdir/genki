import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import type { JudgeModel } from '@genai/eval';
import { runJudges } from './eval-judges.js';
import type { ModelChoice } from './model-choice.js';

const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' };

const choiceWith = (calls: unknown[][]) =>
  ({
    usable: async (tenant: string) => {
      calls.push(['usable', tenant]);
      return [];
    },
    pickJudge: (_candidates: unknown[], tenant: string, served: string[]) => {
      calls.push(['pickJudge', tenant, served]);
      return served.includes('foundry/claude-sonnet') ? undefined : 'foundry/claude-sonnet';
    },
    meter: () => ({ inputTokens: 12, outputTokens: 3, costMicroNok: () => 40 }),
    judgeModel: (principal: Principal, tenant: string, model: string, origin: string) => {
      calls.push(['judgeModel', principal.subject, tenant, model, origin]);
      return {
        id: model,
        family: 'anthropic',
        complete: async () => '{"scores": {"criteria": 1}, "rationale": "Fristen er nevnt."}',
      } satisfies JudgeModel;
    },
  }) as unknown as ModelChoice;

describe('judges an eval run gets for itself', () => {
  it("picks the criteria judge's model for the run's tenant, from another family than the writers and the service's own models, and charges it there", async () => {
    const calls: unknown[][] = [];
    const judges = runJudges(() => choiceWith(calls))(kari, { avoid: ['foundry/gpt-4o-mini'] });
    const criteria = judges.get('judge:criteria');

    const scores = await criteria?.evaluate(
      {
        id: 'k',
        split: 'train',
        input: 'Når er fristen?',
        type: 'criteria',
        expected: { sources: [], criteria: { criteria: 'Nevner fristen' } },
        grounding: 'answer-only',
        tags: [],
        needsReview: false,
      },
      { answer: '1. mai', retrieved: [], citations: [] },
      { servedModels: ['foundry/gpt-4o'], modelFamily: () => 'openai' },
    );

    expect(calls.slice(0, 3)).toEqual([
      ['usable', '991825827'],
      ['pickJudge', '991825827', ['foundry/gpt-4o', 'foundry/gpt-4o-mini']],
      ['judgeModel', 'kari', '991825827', 'foundry/claude-sonnet', 'builder'],
    ]);
    expect(criteria?.judge).toBe('judge:criteria@2+foundry/claude-sonnet');
    expect(scores).toMatchObject([{ state: 'scored', value: 1, reason: 'Fristen er nevnt.' }]);
    expect(criteria?.usage?.()).toEqual({ inputTokens: 12, outputTokens: 3, costMicroNok: 40 });
  });

  it('gives claim support a judge of its own, picked with the model the test set names, and meters it apart from the criteria judge', async () => {
    const calls: unknown[][] = [];
    const meters: string[] = [];
    const choice = {
      ...choiceWith(calls),
      pickJudge: (_c: unknown[], _t: string, served: string[], requested?: string) => {
        calls.push(['pickJudge', served, requested]);
        return requested;
      },
      meter: () => {
        meters.push(`meter-${meters.length + 1}`);
        const n = meters.length;
        return { inputTokens: n, outputTokens: 0, costMicroNok: () => n };
      },
      judgeModel: (_p: Principal, _t: string, model: string, _o: string, meter: unknown) => {
        calls.push(['judgeModel', model, meter]);
        return {
          id: model,
          family: 'openai',
          complete: async () => JSON.stringify({ units: [{ id: 1, claim: true }] }),
        } satisfies JudgeModel;
      },
    } as unknown as ModelChoice;
    const judges = runJudges(() => choice)(kari, {
      avoid: [],
      judgeModels: { 'claim-support': 'azure/gpt-small' },
    });
    const claims = judges.get('judge:claim-support');

    await claims?.evaluate(
      {
        id: 'k',
        split: 'validation',
        input: 'Når er fristen?',
        expected: { sources: [] },
        grounding: 'answer-only',
        tags: [],
        needsReview: false,
      },
      { answer: 'Fristen er 1. mai.', retrieved: [], citations: [] },
      { servedModels: ['foundry/claude'], modelFamily: () => 'anthropic' },
    );

    expect(calls).toContainEqual(['pickJudge', ['foundry/claude'], 'azure/gpt-small']);
    expect(calls).toContainEqual([
      'judgeModel',
      'azure/gpt-small',
      expect.objectContaining({ inputTokens: 2 }),
    ]);
    expect(claims?.judge).toBe('judge:claim-support@1+azure/gpt-small');
    expect(claims?.usage?.()).toEqual({ inputTokens: 2, outputTokens: 0, costMicroNok: 2 });
    expect(judges.get('judge:criteria')?.usage?.()).toEqual({
      inputTokens: 1,
      outputTokens: 0,
      costMicroNok: 1,
    });
  });

  it('gives a principal without a tenant no criteria judge', () => {
    const operator: Principal = { kind: 'operator', issuer: 'test', subject: 'ops' };

    expect(runJudges(() => choiceWith([]))(operator).has('judge:criteria')).toBe(false);
  });
});
