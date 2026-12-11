import { mayUseModels, withModelAdmission } from '@genai/composition';
import type { Principal } from '@genai/contracts';
import type { Context } from 'hono';
import { demoDirectorServiceId, demoDraftMime, demoWriterServiceId } from '@genai/strategy-builder';
import { z } from 'zod';
import { osloMidnight } from './assistant.js';
import {
  demoApps,
  demoCard,
  demoScene,
  demoSpec,
  demoStep,
  musicBeds,
  type DemoApp,
  type DemoSettings,
  type DemoSpec,
} from './demos.js';
import { draftServiceOf } from './draft-runner.js';
import type { MountDeps } from './platform-modules.js';
import {
  defaultModelOf,
  platformService,
  runPlatformService,
  runsPlatformServices,
} from './platform-services.js';

export const demoScreens: Record<DemoApp, readonly string[]> = {
  portal: [
    '/#/overview',
    '/#/services',
    '/#/services/new',
    '/#/datasets',
    '/#/datasets/new',
    '/#/building-blocks',
    '/#/building-blocks/models',
    '/#/playground',
    '/#/shared-services',
    '/#/statistics',
    '/#/log',
    '/#/log/changes',
    '/#/access',
    '/#/settings',
    '/#/design',
    '/#/data-handling',
    '/#/developer/keys',
    '/#/developer/frontends',
    '/#/developer/step-flows',
    '/#/developer/systems',
    '/#/developer/status',
    '/#/developer/api/reference',
  ],
  console: [
    '/',
    '/#/tenants',
    '/#/onboarding',
    '/#/operations',
    '/#/queue',
    '/#/models',
    '/#/building-blocks',
    '/#/block-reviews',
    '/#/shared-services',
    '/#/search-engines',
    '/#/quality',
    '/#/quality-matrix',
    '/#/quota-requests',
    '/#/tracing',
    '/#/audit',
    '/#/settings',
    '/#/demos',
  ],
  'service-app': ['/', '/innstillinger'],
};

export interface FocusTarget {
  target: string;
  focus: string[];
}

/** What a scene of a service's hosted app can point at, by the names the app gives them in bokmål. */
export const demoFocusTargets: Partial<Record<DemoApp, readonly FocusTarget[]>> = {
  'service-app': [
    { target: 'question field', focus: ['role', 'textbox', 'Spørsmål til'] },
    { target: 'send', focus: ['role', 'button', 'Send spørsmålet'] },
    { target: 'answer', focus: ['text', 'svarte:'] },
    { target: 'first footnote in the answer', focus: ['label', 'Utdrag 1'] },
    { target: 'sources', focus: ['role', 'heading', 'Kilder'] },
    { target: 'figure', focus: ['text', 'Figur 1'] },
    { target: 'figure as a tree', focus: ['text', 'Tre'] },
    { target: 'figure as a table', focus: ['text', 'Tabell'] },
    { target: 'figure as a chart', focus: ['text', 'Diagram'] },
    { target: 'open the figure large', focus: ['label', 'Åpne figuren i stort format'] },
    { target: 'new thread', focus: ['role', 'button', 'Ny tråd'] },
    { target: 'search the threads', focus: ['label', 'Søk i tråder'] },
    { target: 'feedback', focus: ['role', 'group', 'Var svaret nyttig?'] },
    { target: 'useful', focus: ['role', 'button', 'Svaret var nyttig'] },
  ],
};

const linkLike = /https?:|www\.|:\/\//i;
const plain = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !linkLike.test(text), 'a draft has no links');

const textsOf = (value: unknown): string[] =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(textsOf)
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(textsOf)
        : [];

const withoutLinks = <T extends z.ZodType>(schema: T) =>
  schema.refine(
    (value) => !textsOf(value).some((text) => linkLike.test(text)),
    'a draft has no links',
  );

export const demoDraftReply = z.strictObject({
  title: plain(200),
  app: z.enum(demoApps),
  path: z.string().max(500),
  intro: withoutLinks(demoCard).optional(),
  outro: withoutLinks(demoCard).optional(),
  music: z.enum([...musicBeds, 'none']).optional(),
  steps: z
    .array(
      z.strictObject({
        say: plain(1000),
        page: z.string().max(300).optional(),
        chapter: plain(60).optional(),
        keep: z.number().int().min(1).max(50).optional(),
        scene: withoutLinks(demoScene).optional(),
        focus: demoStep.shape.focus.refine((f) => f?.[0] !== 'css', {
          message: 'the writer points at a role, a text or a label, never a selector',
        }),
      }),
    )
    .min(1)
    .max(50),
});

export type DemoDraftReply = z.infer<typeof demoDraftReply>;

export type DraftCheck =
  { ok: true; spec: DemoSpec } | { ok: false; errors: { path: string; message: string }[] };

const issuesOf = (error: z.ZodError) =>
  error.issues.map((i) => ({ path: i.path.join('.') || 'draft', message: i.message }));

const spokenWords = (text: string) => text.toLowerCase().match(/[a-zæøå0-9]+/g) ?? [];

const cuesOf = (scene: DemoSpec['steps'][number]['scene']) => {
  const items =
    scene?.template === 'title'
      ? (scene.items ?? []).map((item, i) => ({ item, path: `items.${i}` }))
      : scene?.template === 'board'
        ? scene.columns.flatMap((column, c) =>
            column.items.map((item, i) => ({ item, path: `columns.${c}.items.${i}` })),
          )
        : [];
  return items.flatMap(({ item, path }) =>
    typeof item === 'object' && item.cue ? [{ cue: item.cue, path: `${path}.cue` }] : [],
  );
};

export const unspokenCues = (step: Pick<DemoSpec['steps'][number], 'say' | 'scene'>) => {
  const words = spokenWords(step.say);
  return cuesOf(step.scene).filter(({ cue }) => {
    const wanted = spokenWords(cue)[0] ?? '';
    return !wanted || !words.some((word) => word.startsWith(wanted));
  });
};

export const specFromReply = (
  reply: unknown,
  settings: DemoSettings,
  current: DemoSpec | undefined,
  forced?: { app: DemoApp; service?: string | undefined },
): DraftCheck => {
  const parsed = demoDraftReply.safeParse(reply);
  if (!parsed.success) return { ok: false, errors: issuesOf(parsed.error) };
  const draft = parsed.data;
  const app = current?.app ?? forced?.app ?? draft.app;
  const path = current?.path ?? draft.path;
  if (!current && app === 'service-app' && !forced?.service)
    return {
      ok: false,
      errors: [
        { path: 'app', message: "a demo of a service's app starts in the studio with its service" },
      ],
    };
  const allowed = new Set([
    ...demoScreens[app],
    ...(current ? [current.path, ...current.steps.flatMap((s) => (s.page ? [s.page] : []))] : []),
  ]);
  const errors: { path: string; message: string }[] = [];
  if (!allowed.has(path)) errors.push({ path: 'path', message: 'not a screen of the demo app' });
  const keptIds = new Set<string>();
  const steps = draft.steps.map((step, i) => {
    if (step.page !== undefined && !allowed.has(step.page))
      errors.push({ path: `steps.${i}.page`, message: 'not a screen of the demo app' });
    const kept = step.keep === undefined ? undefined : current?.steps[step.keep - 1];
    if (step.keep !== undefined && !kept)
      errors.push({ path: `steps.${i}.keep`, message: 'not a step of the stored demo' });
    const carried = Object.fromEntries(
      Object.entries(kept ?? {}).filter(
        ([key]) =>
          !['id', 'say', 'spoken', 'chapter', 'page'].includes(key) &&
          (step.chapter !== undefined || !['music', 'cardEffect'].includes(key)),
      ),
    );
    const id = kept?.id && !keptIds.has(kept.id) ? kept.id : undefined;
    if (id) keptIds.add(id);
    const built = {
      ...(id ? { id } : {}),
      ...carried,
      say: step.say,
      ...(kept?.spoken && kept.say === step.say ? { spoken: kept.spoken } : {}),
      ...(step.chapter ? { chapter: step.chapter } : {}),
      ...(step.page ? { page: step.page } : {}),
      ...(step.scene ? { scene: step.scene } : {}),
      ...(step.focus ? { focus: step.focus } : {}),
    } as DemoSpec['steps'][number];
    for (const { cue, path: cuePath } of step.scene ? unspokenCues(built) : [])
      errors.push({
        path: `steps.${i}.scene.${cuePath}`,
        message: `a cue word is a word the step says, and ${JSON.stringify(cue)} is not`,
      });
    return built;
  });
  if (errors.length > 0) return { ok: false, errors };
  const look = {
    ...(draft.intro ? { intro: draft.intro } : {}),
    ...(draft.outro ? { outro: draft.outro } : {}),
    ...(draft.music && draft.music !== 'none' ? { music: draft.music } : {}),
  };
  const kept = current ? { ...current } : undefined;
  if (kept && draft.music === 'none') delete kept.music;
  const spec = demoSpec.safeParse(
    kept
      ? { ...kept, ...look, steps }
      : {
          title: draft.title,
          language: 'nb-NO',
          voice: settings.voice,
          viewport: settings.viewport,
          app,
          ...(app === 'service-app' && forced?.service ? { service: forced.service } : {}),
          path,
          ...look,
          steps,
        },
  );
  return spec.success ? { ok: true, spec: spec.data } : { ok: false, errors: issuesOf(spec.error) };
};

export const demoAiPrincipal = (
  person: Principal,
  tenant: string,
  subject: string = demoWriterServiceId,
): Principal => {
  const system: Principal = {
    kind: 'agency-system',
    issuer: 'platform',
    subject,
    tenant,
    scopes: ['legacy:query'],
    actor: person,
  };
  return mayUseModels(person) ? withModelAdmission(system) : system;
};

export const demoWriterModel = async (deps: MountDeps, id: string = demoWriterServiceId) => {
  const service = await platformService(deps, id);
  const model = defaultModelOf(service);
  return model &&
    deps.models.describe().some((m) => m.id === model) &&
    runsPlatformServices(deps, model)
    ? model
    : undefined;
};

const tokensOf = (usage: { inputTokens?: number; outputTokens?: number } | undefined) =>
  (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);

export const demoAiTokensToday = async (deps: MountDeps, now: Date) => {
  const since = osloMidnight(now).toISOString();
  let used = 0;
  for (const tracked of await deps.tasks.all(deps.platformTenant)) {
    if (tracked.at < since) continue;
    const task = await deps.task(tracked.task);
    if (!task || task.createdAt < since) continue;
    const service = draftServiceOf(task.service.capability.id);
    if (service !== demoWriterServiceId && service !== demoDirectorServiceId) continue;
    used += tokensOf(task.usage);
  }
  return used;
};

export interface WriterRequest {
  description: string;
  app?: DemoApp | undefined;
  service?: string | undefined;
  minutes?: number | undefined;
  current?: DemoSpec | undefined;
}

export type WriterOutcome =
  | {
      kind: 'drafted';
      spec: DemoSpec;
      model: string;
      tokens: number;
      costNok: number;
      rounds: number;
    }
  | { kind: 'budget'; daily: number }
  | { kind: 'invalid'; errors: { path: string; message: string }[]; tokens: number; rounds: number }
  | { kind: 'failed'; tokens: number };

type DraftError = { path: string; message: string };

const writerData = (request: WriterRequest, repair?: { draft: unknown; errors: DraftError[] }) => ({
  description: request.description,
  ...(request.app ? { app: request.app } : {}),
  ...(request.minutes ? { minutes: request.minutes } : {}),
  screens: demoScreens,
  targets: demoFocusTargets,
  ...(request.current
    ? {
        current: {
          title: request.current.title,
          app: request.current.app,
          path: request.current.path,
          ...(request.current.intro ? { intro: request.current.intro } : {}),
          ...(request.current.outro ? { outro: request.current.outro } : {}),
          ...(request.current.music ? { music: request.current.music } : {}),
          steps: request.current.steps.map((s) => ({
            say: s.say,
            ...(s.chapter ? { chapter: s.chapter } : {}),
            ...(s.page ? { page: s.page } : {}),
            ...(s.scene ? { scene: s.scene } : {}),
            ...(s.focus ? { focus: s.focus } : {}),
          })),
        },
      }
    : {}),
  ...(repair ? { repair: { draft: repair.draft, errors: repair.errors.slice(0, 50) } } : {}),
});

type WriterRound =
  | { ok: true; task: string; tokens: number; costNok: number; draft: unknown }
  | { ok: false; task?: string; tokens: number; budget: boolean };

const writerRound = async (
  deps: MountDeps,
  principal: Principal,
  model: string,
  data: ReturnType<typeof writerData>,
  left: number,
): Promise<WriterRound> => {
  const outcome = await runPlatformService(deps, {
    principal: demoAiPrincipal(principal, deps.platformTenant),
    tenant: deps.platformTenant,
    service: demoWriterServiceId,
    model,
    data,
    budget: { inputTokens: left, outputTokens: left },
  });
  if (!outcome?.ok) {
    const task = outcome?.task;
    return {
      ok: false,
      tokens: task ? tokensOf((await deps.task(task))?.usage) : 0,
      budget: outcome?.code === 'budget_exceeded',
      ...(task ? { task } : {}),
    };
  }
  const part = outcome.parts.find((p) => p.mime === demoDraftMime);
  return {
    ok: true,
    task: outcome.task,
    tokens: outcome.usage.inputTokens + outcome.usage.outputTokens,
    costNok: outcome.costNok,
    draft: part?.body.kind === 'json' ? (part.body.json as { draft?: unknown }).draft : null,
  };
};

export const writeDemo = async (
  deps: MountDeps,
  principal: Principal,
  model: string,
  request: WriterRequest,
  settings: DemoSettings,
  left: number,
): Promise<{ outcome: WriterOutcome; task?: string }> => {
  const check = (draft: unknown) =>
    specFromReply(
      draft,
      settings,
      request.current,
      request.app ? { app: request.app, service: request.service } : undefined,
    );
  const first = await writerRound(deps, principal, model, writerData(request), left);
  if (!first.ok)
    return {
      outcome: first.budget
        ? { kind: 'budget', daily: settings.writerDailyTokens }
        : { kind: 'failed', tokens: first.tokens },
      ...(first.task ? { task: first.task } : {}),
    };
  const checked = check(first.draft);
  if (checked.ok)
    return {
      task: first.task,
      outcome: {
        kind: 'drafted',
        spec: checked.spec,
        model,
        tokens: first.tokens,
        costNok: first.costNok,
        rounds: 1,
      },
    };
  const refused = { kind: 'invalid' as const, errors: checked.errors };
  if (left - first.tokens <= 0)
    return { task: first.task, outcome: { ...refused, tokens: first.tokens, rounds: 1 } };
  const second = await writerRound(
    deps,
    principal,
    model,
    writerData(request, { draft: first.draft, errors: checked.errors }),
    left - first.tokens,
  );
  const tokens = first.tokens + second.tokens;
  if (!second.ok) return { task: first.task, outcome: { ...refused, tokens, rounds: 2 } };
  const repaired = check(second.draft);
  return {
    task: second.task,
    outcome: repaired.ok
      ? {
          kind: 'drafted',
          spec: repaired.spec,
          model,
          tokens,
          costNok: first.costNok + second.costNok,
          rounds: 2,
        }
      : { kind: 'invalid', errors: repaired.errors, tokens, rounds: 2 },
  };
};

export const demoWriterBudgetType = 'urn:genai:problem:demo-writer-budget';
export const demoDraftInvalidType = 'urn:genai:problem:demo-draft-invalid';
export const demoWriterFailedType = 'urn:genai:problem:demo-writer-failed';

const draftTitles = { 429: 'Too many requests', 502: 'Bad gateway' } as const;

const draftProblem = (
  c: Context,
  status: keyof typeof draftTitles,
  type: string,
  errors: { path: string; message: string }[],
) =>
  c.json({ type, title: draftTitles[status], status, errors }, status, {
    'content-type': 'application/problem+json',
  });

const budgetSpent = (c: Context, daily: number) =>
  draftProblem(c, 429, demoWriterBudgetType, [
    { path: 'writerDailyTokens', message: `the demo writer has used its ${daily} tokens today` },
  ]);

export const answerWithModel = async (
  c: Context,
  deps: MountDeps,
  principal: Principal,
  model: string,
  request: WriterRequest,
  settings: DemoSettings,
  now: Date,
) => {
  const daily = settings.writerDailyTokens;
  const used = await demoAiTokensToday(deps, now);
  if (used >= daily) return budgetSpent(c, daily);
  const { value: outcome } = await deps.admin.within<WriterOutcome>(
    { ...principal, tenant: deps.platformTenant },
    'platform.demo.draft',
    { tenant: deps.platformTenant, reason: 'Utkast til en demo fra en beskrivelse' },
    async () => {
      const written = await writeDemo(deps, principal, model, request, settings, daily - used);
      const result = written.outcome;
      return {
        value: result,
        target: written.task ? `demo-draft:${written.task}` : 'demo-draft',
        audit: {
          model,
          outcome: result.kind,
          tokens: 'tokens' in result ? result.tokens : 0,
          ...('rounds' in result ? { rounds: result.rounds } : {}),
          ...(result.kind === 'drafted' ? { costNok: result.costNok } : {}),
        },
      };
    },
  );
  if (outcome.kind === 'budget') return budgetSpent(c, daily);
  if (outcome.kind === 'invalid') return draftProblem(c, 502, demoDraftInvalidType, outcome.errors);
  if (outcome.kind === 'failed')
    return draftProblem(c, 502, demoWriterFailedType, [
      { path: 'model', message: 'the demo writer did not answer' },
    ]);
  return c.json({
    drafter: 'model' as const,
    model: outcome.model,
    spec: outcome.spec,
    usage: {
      tokens: outcome.tokens,
      costNok: outcome.costNok,
      budgetLeftToday: Math.max(0, daily - used - outcome.tokens),
      dailyBudget: daily,
    },
  });
};
