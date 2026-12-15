import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { hasSettingPath, type Principal } from '@genai/contracts';
import {
  agentLoopPhases,
  datedSystemPromptTemplate,
  defaultSystemPrompt,
  systemPromptWithDate,
} from '@genai/strategy-agent-loop';
import { pipelineOf, strategyCatalogue, type StrategyEntry } from './strategy-catalogue.js';
import { bootPlatform, digdir } from './testkit.js';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
};

const path = `/tenants/${digdir}/definitions/strategies`;

const listed = async () => {
  const { send } = await bootPlatform({ people });
  const res = await send(path, 'kari');
  return { status: res.status, body: (await res.json()) as { data: StrategyEntry[] } };
};

const portalMock = (file: string) =>
  JSON.parse(
    readFileSync(join(import.meta.dirname, '..', '..', 'portal', 'src', 'mock', file), 'utf8'),
  ) as unknown;

interface Listed {
  kind: string;
  uses: { kind: string; href: string }[];
}

describe('the strategy catalogue', () => {
  it('lists every strategy a service definition may use, and no platform-internal one', async () => {
    const { status, body } = await listed();

    expect(status).toBe(200);
    expect(body.data.map((s) => s.id).sort()).toEqual(
      [
        'agent-loop',
        'live-session',
        'rag-single-shot',
        'remote-agent',
        'single-call',
        'step-flow',
      ].sort(),
    );
  });

  it('names exactly one default strategy for each way of working', async () => {
    const { body } = await listed();
    const defaults = body.data.filter((s) => s.default).map((s) => [s.how, s.id]);

    expect(Object.fromEntries(defaults)).toEqual({
      single: 'single-call',
      agent: 'agent-loop',
      flow: 'step-flow',
    });
    expect(defaults).toHaveLength(3);
  });

  it('gives every text in bokmål and English', async () => {
    const { body } = await listed();
    const texts = body.data.flatMap((s) => [
      s.title,
      s.description,
      ...s.pipeline.flatMap((p) => [p.title, p.description]),
      ...s.phases.flatMap((p) => [p.title, p.description]),
    ]);

    expect(texts.every((x) => x.nb.length > 0 && x.en.length > 0)).toBe(true);
  });

  it('reads from the config schema whether a strategy takes the instructions and examples', async () => {
    const { body } = await listed();
    const takes = Object.fromEntries(body.data.map((s) => [s.id, s.takes]));

    expect(takes['single-call']).toEqual({ instructions: 'required', examples: 'optional' });
    expect(takes['agent-loop']).toEqual({ instructions: 'optional', examples: 'no' });
    expect(takes['step-flow']).toEqual({ instructions: 'no', examples: 'no' });
  });

  it('exposes the default instructions of each strategy that has them, per answer language', async () => {
    const { body } = await listed();
    const defaults = Object.fromEntries(body.data.map((s) => [s.id, s.defaultInstructions]));

    expect(defaults['agent-loop']?.text).toEqual({
      nb: defaultSystemPrompt,
      en: defaultSystemPrompt,
    });
    expect(defaults['rag-single-shot']?.text.nb).toBe(datedSystemPromptTemplate);
    expect(defaults['rag-single-shot']?.note?.nb).toContain('{date}');
    expect(defaults['agent-loop']?.note?.en).toContain('work instructions');
    expect(defaults['single-call']).toBeUndefined();
    expect(defaults['step-flow']).toBeUndefined();
    expect(defaults['remote-agent']).toBeUndefined();
  });

  it('lists each section of the agent instructions with a reason, in the order the agent gets them', async () => {
    const { body } = await listed();
    const agent = body.data.find((s) => s.id === 'agent-loop')?.defaultInstructions;

    expect(agent?.layered).toBe(true);
    expect(agent?.sections?.map((s) => s.id)).toEqual(['role', 'reasoning', 'workflow', 'gate']);
    expect(agent?.sections?.map((s) => s.text).join('\n\n')).toBe(defaultSystemPrompt);
    for (const section of agent?.sections ?? []) {
      expect(section.title.nb).not.toBe('');
      expect(section.reason.en).toMatch(/keep/i);
    }
  });

  it('labels the reasoning section by what it lets the agent say, not as a request for reasoning', async () => {
    const { body } = await listed();
    const section = body.data
      .find((s) => s.id === 'agent-loop')
      ?.defaultInstructions?.sections?.find((s) => s.id === 'reasoning');

    expect(section?.title.en).not.toMatch(/reason/i);
    expect(section?.title.nb).not.toMatch(/begrunn/i);
    expect(section?.reason.en).not.toMatch(/each step|traceable/i);
  });

  it('gives the rag default the same text the strategy sends, with the date filled in', () => {
    const sent = systemPromptWithDate(new Date('2026-10-20T10:00:00Z'));

    expect(sent).toBe(datedSystemPromptTemplate.replace('{date}', '20. oktober 2026'));
  });

  it("the catalogue's phase titles come from the strategy, so the pipeline cannot drift from the phases", async () => {
    const { body } = await listed();
    const agent = body.data.find((s) => s.id === 'agent-loop');

    expect(agent?.phases).toEqual(agentLoopPhases);
    expect(agent?.pipeline.map((p) => p.title)).toEqual(agentLoopPhases.map((p) => p.title));
    for (const entry of body.data)
      expect(entry.pipeline, entry.id).toEqual(pipelineOf(entry.phases));
  });

  it('names in each phase only settings the config schema of its strategy has', async () => {
    const { send } = await bootPlatform({ people });
    const { body } = await listed();

    for (const entry of body.data) {
      const schema = (await (await send(entry.schema, 'kari')).json()) as Record<string, unknown>;
      const missing = entry.phases
        .flatMap((p) => p.settings)
        .filter((s) => !hasSettingPath(schema, s));
      expect(missing, entry.id).toEqual([]);
      for (const phase of entry.phases.filter((p) => p.instructions))
        expect(phase.settings, `${entry.id} ${phase.id}`).toContain(phase.instructions);
    }
  });

  it('starts an agent with eight rounds when a service switches to it', async () => {
    const { body } = await listed();

    expect(body.data.find((s) => s.id === 'agent-loop')?.newConfig).toEqual({ maxIterations: 8 });
  });

  it('links each strategy to its config schema under /schemas', async () => {
    const { send } = await bootPlatform({ people });
    const { body } = await listed();
    const single = body.data.find((s) => s.id === 'single-call');

    expect(single?.schema).toBe('/schemas/Strategy.single-call%401');
    expect((await send(single?.schema ?? '', 'kari')).status).toBe(200);
  });

  it('lists a strategy a plug-in adds, with its id as title until it brings texts', () => {
    const entries = strategyCatalogue(
      new Map<string, z.ZodType>([['tolk@2', z.strictObject({ instructions: z.string() })]]),
    );

    expect(entries).toEqual([
      expect.objectContaining({
        id: 'tolk',
        version: 2,
        how: 'single',
        default: false,
        title: { nb: 'tolk', en: 'tolk' },
        takes: { instructions: 'required', examples: 'no' },
      }),
    ]);
  });

  it('refuses a caller who is not signed in', async () => {
    const { send } = await bootPlatform({ people });

    expect((await send(path, 'nobody')).status).toBe(401);
  });

  it('matches the snapshot the portal mock serves', async () => {
    const { body } = await listed();

    expect(portalMock('strategies.json')).toEqual(body);
  });

  it('serves the strategy config schemas the portal mock serves', async () => {
    const { send } = await bootPlatform({ people });
    const listing = (await (await send('/schemas', 'kari')).json()) as { data: Listed[] };
    const service = listing.data.find((e) => e.kind === 'Service') as Listed;
    const uses = service.uses.filter((u) => u.kind.startsWith('Strategy.'));
    const schemas = Object.fromEntries(
      await Promise.all(
        uses.map(async (u) => [u.href, await (await send(u.href, 'kari')).json()] as const),
      ),
    );

    expect(portalMock('strategy-schemas.json')).toEqual({ list: [{ ...service, uses }], schemas });
  });
});
