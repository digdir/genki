import {
  approvalUsd,
  demoBriefMaxChars,
  demoDensities,
  filmCostUsd,
  filmStyles,
  retakeCostUsd,
  type Input,
} from '@genai/contracts';
import type { InvocationContext, Strategy } from '@genai/kernel';
import type { ChatMessage, ModelPort, ToolCall, ToolSpec } from '@genai/port-model';
import { z } from 'zod';
import { untrusted } from './prompt.js';
import { platformModel, type PlatformServiceConfig } from './strategy.js';

export const demoDirectorStrategyId = 'demo-director';
export const demoDirectorServiceId = 'demo-director';
export const demoDirectorTurnMime = 'application/vnd.genai.demo-director-turn+json';

export const directorMaxCalls = 20;
export const directorLastCallNote =
  'Dette er siste svar i denne runden, uten verktøy. Si kort hva du endret og hva som gjenstår, så operatøren kan be deg fortsette.';
export const directorHistory = 20;
export const directorMessageMaxChars = demoBriefMaxChars;

export const sceneFields = [
  'say',
  'spoken',
  'chapter',
  'page',
  'focus',
  'scene',
  'hold',
  'still',
  'music',
  'effect',
  'cardEffect',
] as const;

export const filmFields = [
  'title',
  'intro',
  'outro',
  'respell',
  'style',
  'voice',
  'music',
  'density',
  'exampleData',
] as const;

const textFilmFields = ['title', 'intro', 'outro', 'respell'] as const;

export type SceneField = (typeof sceneFields)[number];
export type FilmField = (typeof filmFields)[number];

const scene = z.looseObject({ id: z.string().min(1), say: z.string() });

export const demoDirectorInput = z.object({
  message: z.string().trim().min(1).max(demoBriefMaxChars),
  sceneId: z.string().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(directorMessageMaxChars),
      }),
    )
    .max(directorHistory)
    .default([]),
  demo: z.looseObject({
    title: z.string(),
    app: z.string(),
    language: z.string(),
    voice: z.string(),
    steps: z.array(scene).min(1).max(50),
  }),
  screens: z.array(z.string()).max(100),
  targets: z
    .array(z.object({ target: z.string(), focus: z.array(z.string()).min(2).max(3) }))
    .max(40)
    .optional(),
  voices: z.array(z.object({ id: z.string(), language: z.string(), needsApproval: z.boolean() })),
});

export type DemoDirectorInput = z.infer<typeof demoDirectorInput>;
export type DirectorDemo = DemoDirectorInput['demo'];
export type DirectorScene = DirectorDemo['steps'][number];

export interface DemoCheck {
  errors: { path: string; message: string }[];
  warnings: { path: string; message: string }[];
}

export interface DemoDirectorDeps {
  checkDemo(demo: DirectorDemo, screens: readonly string[]): DemoCheck;
  sceneSuffix?: () => string;
}

export type DirectorProposal =
  | { kind: 'recording'; silent: boolean; estimateUsd: number; capUsd: number; reason: string }
  | {
      kind: 'retake';
      sceneIds: string[];
      estimateUsd: number;
      capUsd: number;
      reason: string;
    };

export interface DirectorTurn {
  reply: string;
  demo: DirectorDemo;
  proposals: DirectorProposal[];
  calls: number;
  tools: string[];
}

interface RuntimeSkill {
  name: string;
  description: string;
  instructions: string;
  examples?: { input: string; expectedOutput: string }[];
}

const fieldsSchema = {
  type: 'object',
  description:
    'Scene fields to set. null removes a field. say is the spoken line; chapter starts a chapter card; page is a screen path from list_screens; focus is the ring: ["role", <role>, <name>], ["text", <text>] or ["label", <label>]; scene is a template object (title, screen, board, code, close, diagram); hold is seconds to hold the picture after the line (0 to 10); still true keeps the picture without camera moves; music (pulse, lift, silent) and cardEffect (whoosh, none) only on a scene that starts a chapter; effect is click, pop or none.',
  additionalProperties: true,
};

export const directorTools: ToolSpec[] = [
  {
    name: 'read_demo',
    description: 'Read the demo as it is now in this conversation, with every scene and its id.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'list_screens',
    description:
      "List the screens of the app the demo films, and for a service's app the things a focus can point at. A scene page must be one of the screens.",
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'update_scene',
    description:
      'Change fields of one scene. The change is checked against the demo rules and refused whole when it breaks one.',
    parameters: {
      type: 'object',
      properties: { sceneId: { type: 'string' }, fields: fieldsSchema },
      required: ['sceneId', 'fields'],
    },
  },
  {
    name: 'insert_scene',
    description:
      'Insert a new scene after the scene with id after, or first when after is left out. fields needs say. To insert several scenes in order, pass scenes instead of fields; they are added together or not at all.',
    parameters: {
      type: 'object',
      properties: {
        after: { type: 'string' },
        fields: fieldsSchema,
        scenes: { type: 'array', items: fieldsSchema, maxItems: 50 },
      },
    },
  },
  {
    name: 'remove_scene',
    description: 'Remove one scene. A demo keeps at least one scene.',
    parameters: {
      type: 'object',
      properties: { sceneId: { type: 'string' } },
      required: ['sceneId'],
    },
  },
  {
    name: 'set_style_voice_music',
    description:
      'Set the film look: style (digdir or walkthrough), voice (one of the voices for the demo language), music (pulse, or none to remove it), density (default or large) and exampleData (true shows the example data tag).',
    parameters: {
      type: 'object',
      properties: {
        style: { type: 'string' },
        voice: { type: 'string' },
        music: { type: 'string' },
        density: { type: 'string' },
        exampleData: { type: 'boolean' },
      },
    },
  },
  {
    name: 'update_film',
    description:
      'Change the film as a whole: title (at most 200 characters), intro and outro cards ({title, subtitle?}, null removes one) and respell, the pronunciation table per voice provider ({"<provider>": {"<word as written>": "<how it is said>"}}, null removes it).',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        intro: { type: ['object', 'null'] },
        outro: { type: ['object', 'null'] },
        respell: { type: ['object', 'null'] },
      },
    },
  },
  {
    name: 'validate',
    description:
      'Check the whole demo: errors would refuse the save, warnings point at weak spots (an unknown screen, a cue word the line does not say, a claim without a source).',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'estimate_cost',
    description:
      'Estimate what a voiced film of the demo costs in USD, the cap a person would approve, and the length in seconds.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'propose_recording',
    description:
      'Propose a recording for the person to approve. silent true is a free trial without voice. This never starts anything: the person starts it with a priced button.',
    parameters: {
      type: 'object',
      properties: { silent: { type: 'boolean' }, reason: { type: 'string' } },
      required: ['silent', 'reason'],
    },
  },
  {
    name: 'propose_retake',
    description:
      'Propose taking some scenes of the latest film again after their lines changed. This never starts anything: the person starts it with a priced button.',
    parameters: {
      type: 'object',
      properties: {
        sceneIds: { type: 'array', items: { type: 'string' } },
        reason: { type: 'string' },
      },
      required: ['sceneIds', 'reason'],
    },
  },
];

const linkLike = /https?:|www\.|:\/\//i;

const textsOf = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(textsOf)
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(textsOf)
        : [];

const wordsOf = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export const filmSeconds = (demo: DirectorDemo) =>
  Math.round(
    demo.steps.reduce(
      (sum, s) =>
        sum + Math.max(1, wordsOf(s.say) / 2.5) + (typeof s.hold === 'number' ? s.hold : 0.6),
      0,
    ),
  );

const roundUsd = (usd: number) => Math.round(usd * 100) / 100;

class Refused extends Error {}

const merged = (record: object, fields: Record<string, unknown>) => ({
  ...Object.fromEntries(Object.entries(record).filter(([key]) => !(key in fields))),
  ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)),
});

const newSceneId = (demo: DirectorDemo, random: () => string) => {
  const taken = new Set(demo.steps.map((s) => s.id));
  let id = `s${random()}`;
  while (taken.has(id)) id = `s${random()}`;
  return id;
};

const randomSceneSuffix = () => globalThis.crypto.randomUUID().slice(0, 8);

const withFields = (step: DirectorScene, fields: Record<string, unknown>): DirectorScene => {
  for (const key of Object.keys(fields))
    if (!(sceneFields as readonly string[]).includes(key))
      throw new Refused(`${key} is not a scene field the director may set`);
  return merged(step, fields) as DirectorScene;
};

const refuseUnsafe = (fields: Record<string, unknown>) => {
  if (textsOf(fields).some((text) => linkLike.test(text)))
    throw new Refused('a demo has no links in its lines, cards or scenes');
  const focus = fields.focus;
  if (Array.isArray(focus) && focus[0] === 'css')
    throw new Refused('focus is a role, a text or a label, never a selector');
};

export const createDirectorSession = (deps: DemoDirectorDeps, input: DemoDirectorInput) => {
  let demo = structuredClone(input.demo);
  const proposals: DirectorProposal[] = [];
  const voiceOf = (id: string) => input.voices.find((v) => v.id === id);

  const commit = (candidate: DirectorDemo) => {
    const checked = deps.checkDemo(candidate, input.screens);
    if (checked.errors.length > 0)
      return { ok: false, refused: 'the demo rules refuse this change', errors: checked.errors };
    demo = candidate;
    return { ok: true, warnings: checked.warnings };
  };

  const sceneIndex = (id: unknown) => {
    const index = demo.steps.findIndex((s) => s.id === id);
    if (index < 0) throw new Refused(`no scene ${String(id)}`);
    return index;
  };

  const linesOf = (ids?: readonly string[]) =>
    demo.steps.filter((s) => !ids || ids.includes(s.id)).map((s) => s.say);

  const run = (name: string, args: Record<string, unknown>): unknown => {
    switch (name) {
      case 'read_demo':
        return demo;
      case 'list_screens':
        return {
          app: demo.app,
          screens: input.screens,
          ...(input.targets?.length ? { targets: input.targets } : {}),
        };
      case 'update_scene': {
        const fields = (args.fields ?? {}) as Record<string, unknown>;
        refuseUnsafe(fields);
        const index = sceneIndex(args.sceneId);
        const steps = [...demo.steps];
        steps[index] = withFields(steps[index] as DirectorScene, fields);
        return commit({ ...demo, steps });
      }
      case 'insert_scene': {
        const many = Array.isArray(args.scenes)
          ? (args.scenes as Record<string, unknown>[])
          : [(args.fields ?? {}) as Record<string, unknown>];
        if (many.length === 0) throw new Refused('scenes needs at least one scene');
        many.forEach(refuseUnsafe);
        if (demo.steps.length + many.length > 50) throw new Refused('a demo has at most 50 scenes');
        const at = args.after === undefined || args.after === null ? 0 : sceneIndex(args.after) + 1;
        const added: DirectorScene[] = [];
        for (const fields of many)
          added.push(
            withFields(
              {
                id: newSceneId(
                  { ...demo, steps: [...demo.steps, ...added] },
                  deps.sceneSuffix ?? randomSceneSuffix,
                ),
                say: '',
              },
              fields,
            ),
          );
        const steps = [...demo.steps.slice(0, at), ...added, ...demo.steps.slice(at)];
        const result = commit({ ...demo, steps });
        const ids = added.map((s) => s.id);
        return result.ok
          ? { ...result, ...(Array.isArray(args.scenes) ? { sceneIds: ids } : { sceneId: ids[0] }) }
          : result;
      }
      case 'remove_scene': {
        const index = sceneIndex(args.sceneId);
        if (demo.steps.length === 1) throw new Refused('a demo keeps at least one scene');
        return commit({ ...demo, steps: demo.steps.filter((_, i) => i !== index) });
      }
      case 'set_style_voice_music': {
        const next: Record<string, unknown> = { ...demo };
        if (args.style !== undefined) {
          if (!(filmStyles as readonly unknown[]).includes(args.style))
            throw new Refused(`style is one of ${filmStyles.join(', ')}`);
          next.style = args.style;
        }
        if (args.density !== undefined) {
          if (!(demoDensities as readonly unknown[]).includes(args.density))
            throw new Refused(`density is one of ${demoDensities.join(', ')}`);
          next.density = args.density;
        }
        if (args.voice !== undefined) {
          const voice = voiceOf(String(args.voice));
          if (!voice) throw new Refused('not a demo voice');
          if (voice.language !== demo.language)
            throw new Refused(`the voice reads ${voice.language}, the demo is ${demo.language}`);
          next.voice = voice.id;
        }
        if (args.music !== undefined) {
          if (args.music === 'none') delete next.music;
          else if (args.music === 'pulse') next.music = 'pulse';
          else throw new Refused('music is pulse or none');
        }
        if (args.exampleData !== undefined) {
          if (typeof args.exampleData !== 'boolean')
            throw new Refused('exampleData is true or false');
          next.exampleData = args.exampleData;
        }
        return commit(next as DirectorDemo);
      }
      case 'update_film': {
        const fields = Object.fromEntries(
          Object.entries(args).filter(([key]) =>
            (textFilmFields as readonly string[]).includes(key),
          ),
        );
        refuseUnsafe(fields);
        if (fields.title === null) throw new Refused('a film keeps its title');
        return commit(merged(demo, fields) as DirectorDemo);
      }
      case 'validate':
        return deps.checkDemo(demo, input.screens);
      case 'estimate_cost': {
        const filmUsd = roundUsd(filmCostUsd(linesOf(), demo.voice));
        return {
          filmUsd,
          capUsd: approvalUsd(filmUsd),
          seconds: filmSeconds(demo),
          voiceNeedsApproval: voiceOf(demo.voice)?.needsApproval ?? false,
        };
      }
      case 'propose_recording': {
        const silent = args.silent === true;
        const estimateUsd = silent ? 0 : roundUsd(filmCostUsd(linesOf(), demo.voice));
        const proposal: DirectorProposal = {
          kind: 'recording',
          silent,
          estimateUsd,
          capUsd: silent ? 0 : approvalUsd(estimateUsd),
          reason: String(args.reason ?? '').slice(0, 300),
        };
        proposals.push(proposal);
        return { proposed: proposal, note: 'the person approves it with a priced button' };
      }
      case 'propose_retake': {
        const ids = Array.isArray(args.sceneIds) ? args.sceneIds.map(String) : [];
        if (ids.length === 0) throw new Refused('name the scenes to take again');
        for (const id of ids) sceneIndex(id);
        const estimateUsd = roundUsd(retakeCostUsd(linesOf(ids), demo.voice));
        const proposal: DirectorProposal = {
          kind: 'retake',
          sceneIds: [...new Set(ids)],
          estimateUsd,
          capUsd: approvalUsd(estimateUsd),
          reason: String(args.reason ?? '').slice(0, 300),
        };
        proposals.push(proposal);
        return { proposed: proposal, note: 'the person approves it with a priced button' };
      }
      default:
        throw new Refused(`no tool ${name}`);
    }
  };

  const call = (tool: ToolCall): string => {
    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(tool.arguments || '{}') as unknown;
      args = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return untrusted(tool.name, { ok: false, refused: 'the arguments are not JSON' });
    }
    try {
      const result = run(tool.name, args);
      return untrusted(tool.name === 'read_demo' ? 'demo' : tool.name, result);
    } catch (error) {
      if (error instanceof Refused)
        return untrusted(tool.name, { ok: false, refused: error.message });
      throw error;
    }
  };

  return { call, demo: () => demo, proposals: () => proposals };
};

const skillText = (skill: RuntimeSkill) =>
  [
    `## ${skill.name}`,
    skill.description,
    skill.instructions,
    ...(skill.examples ?? []).map(
      (e) => `Eksempel\nInn: ${e.input}\nForventet resultat: ${e.expectedOutput}`,
    ),
  ].join('\n\n');

export const directorSystem = (instructions: string, skills: readonly RuntimeSkill[] = []) =>
  [instructions, ...(skills.length ? ['# Arbeidsinstrukser', ...skills.map(skillText)] : [])].join(
    '\n\n',
  );

export const directorRequest = (input: DemoDirectorInput) =>
  [
    `Demoen slik den er nå:\n${untrusted('demo', input.demo)}`,
    ...(input.sceneId ? [`Operatøren ser på scenen med id ${input.sceneId}.`] : []),
    `Meldingen fra operatøren:\n${untrusted('message', input.message)}`,
  ].join('\n\n');

export const runDirectorTurn = async (
  model: Pick<ModelPort, 'chat'>,
  deps: DemoDirectorDeps,
  input: DemoDirectorInput,
  system: string,
): Promise<DirectorTurn> => {
  const session = createDirectorSession(deps, input);
  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    ...input.history.map((m) => ({ role: m.role, content: m.content }) as ChatMessage),
    { role: 'user', content: directorRequest(input) },
  ];
  const used: string[] = [];
  for (let calls = 1; calls <= directorMaxCalls; calls++) {
    const last = calls === directorMaxCalls;
    if (last) messages.push({ role: 'system', content: directorLastCallNote });
    const result = await model.chat({
      messages,
      ...(last ? {} : { tools: directorTools }),
      temperature: 0.3,
    });
    if (result.toolCalls.length === 0 || last)
      return {
        reply: result.content.trim(),
        demo: session.demo(),
        proposals: session.proposals(),
        calls,
        tools: used,
      };
    messages.push({ role: 'assistant', content: result.content, toolCalls: result.toolCalls });
    for (const tool of result.toolCalls) {
      used.push(tool.name);
      messages.push({ role: 'tool', toolCallId: tool.id, content: session.call(tool) });
    }
  }
  throw new Error('unreachable');
};

const configSkills = (config: unknown): RuntimeSkill[] => {
  const skills = (config as { skills?: unknown }).skills;
  return Array.isArray(skills) ? (skills as RuntimeSkill[]) : [];
};

export const createDemoDirector = (deps: DemoDirectorDeps): Strategy<PlatformServiceConfig> => ({
  id: demoDirectorStrategyId,
  version: '1',
  requires: { kernel: 1, ports: ['model'], features: [] },
  run: async function* (ctx: InvocationContext, input: Input, config: PlatformServiceConfig) {
    const data = demoDirectorInput.parse(input.data);
    const model = await platformModel(ctx, config);
    const turn = await runDirectorTurn(
      model,
      deps,
      data,
      directorSystem(config.strategy.instructions, configSkills(config)),
    );
    yield {
      type: 'kernel.result',
      data: [
        { mime: demoDirectorTurnMime, body: { kind: 'json', json: turn } },
        { mime: 'text/plain', body: { kind: 'text', text: turn.reply } },
      ],
    };
  },
});
