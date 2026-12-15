import { randomUUID } from 'node:crypto';
import { hasher } from '@genai/crypto-policy/node';
import {
  demoBriefMaxChars,
  demoVoiceOf,
  demoVoices,
  maxCostCapUsd,
  providerOf,
  secretPathIn,
  voiceNeedsApproval,
  type Principal,
} from '@genai/contracts';
import { latestUsdNok } from '@genai/composition';
import {
  demoDirectorServiceId,
  demoDirectorTurnMime,
  directorHistory,
  directorMessageMaxChars,
  sceneFields,
  type DirectorTurn,
} from '@genai/strategy-builder';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { actorOf, AdminRefused } from './admin.js';
import { isWorkload } from './binder-token.js';
import {
  appendVersion,
  platformScope,
  serialized,
  VersionConflict,
  type ConfigEntry,
} from './config-store.js';
import {
  applyValue,
  ChangeRefused,
  changeKind,
  checkDirectorDemo,
  diffDemos,
  latestChange,
  latestThread,
  rebase,
  sceneTag,
  sceneTags,
  screensOf,
  threadKind,
  threadLimit,
  undoChange,
  withSceneIds,
  type ChangeSpec,
  type DemoChange,
  type SceneStep,
  type SpecWithIds,
  type ThreadMessage,
  type ThreadSpec,
} from './demo-director.js';
import { fileTooLargeType, recorderKeyType, recorderModeOf } from './demo-routes.js';
import { connectorCaller } from './design-connector/acting.js';
import {
  demoAiPrincipal,
  demoAiTokensToday,
  demoFocusTargets,
  demoWriterModel,
} from './demo-writer.js';
import {
  demoKind,
  demoSpec,
  isRecorderKey,
  latestDemo,
  mayEditDemos,
  mayViewDemos,
  problemsOf,
  recorderPrincipal,
  settingsOf,
  voiceSampleCost,
  voiceSampleFailure,
  voiceSampleMaxBytes,
  type DemoProblem,
  type DemoSpec,
} from './demos.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { documentDemoDirectorRoutes } from './openapi/demo-director.js';
import type { MountDeps, PlatformModuleFactory } from './platform-modules.js';
import { runPlatformService } from './platform-services.js';
import { storedSystemReason } from './system-reasons.js';

export const directorUnavailableType = 'urn:genai:problem:demo-director-unavailable';
export const directorFailedType = 'urn:genai:problem:demo-director-failed';
export const directorBudgetType = 'urn:genai:problem:demo-writer-budget';
export const sceneChangedType = 'urn:genai:problem:scene-changed';
export const changeSupersededType = 'urn:genai:problem:change-superseded';
export const previewNotQueuedType = 'urn:genai:problem:line-preview-not-queued';
export const recorderNotSetUpType = 'urn:genai:problem:recorder-not-set-up';

const titles = {
  400: 'Invalid request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  412: 'Precondition failed',
  413: 'Payload too large',
  428: 'Precondition required',
  429: 'Too many requests',
  502: 'Bad gateway',
  503: 'Service unavailable',
} as const;

type Status = keyof typeof titles;

const problem = (c: Context, status: Status, errors: DemoProblem[] = [], type = 'about:blank') =>
  c.json({ type, title: titles[status], status, errors }, status, {
    'content-type': 'application/problem+json',
  });

export const directorRequest = z.strictObject({
  message: z
    .string()
    .trim()
    .min(1)
    .max(demoBriefMaxChars)
    .refine(
      (text) => !secretPathIn(text),
      'this looks like a key or token; keys belong in Key Vault, never in a demo',
    ),
  sceneId: z.string().max(40).optional(),
});

const scenePatch = z
  .strictObject(
    Object.fromEntries(sceneFields.map((f) => [f, z.unknown().optional()])) as Record<
      (typeof sceneFields)[number],
      z.ZodOptional<z.ZodUnknown>
    >,
  )
  .refine((patch) => Object.keys(patch).length > 0, 'name at least one field to change');

const previewRequest = z.strictObject({
  say: z.string().trim().min(1).optional(),
  costCapUsd: z.number().positive().max(maxCostCapUsd).optional(),
});

export const directorReason = 'Ba regissøren om en endring';
export const previewReason = 'Prøvelytting av en replikk';

export const previewKind = 'demo-line-preview';
export const previewStatuses = ['queued', 'ready', 'failed'] as const;
export const previewMaxChars = 300;

export interface PreviewSpec {
  voice: string;
  language: string;
  text: string;
  respell?: Record<string, string>;
  status: (typeof previewStatuses)[number];
  requestedBy: string;
  requestedAt: string;
  costCapUsd?: number;
  costUsd?: number;
  size?: number;
  finishedAt?: string;
  failure?: string;
}

export const previewIdOf = (voice: string, text: string, respell?: Record<string, string>) =>
  hasher('content')
    .update(JSON.stringify([voice, text, respell ?? {}]))
    .digest('hex')
    .slice(0, 16);

export const previewBlobPath = (id: string) => `demos/line-previews/${id}.mp3`;

const previewView = (entry: ConfigEntry<PreviewSpec>) => ({
  id: entry.id,
  voice: entry.spec.voice,
  text: entry.spec.text,
  status: entry.spec.status,
  needsApproval: voiceNeedsApproval(entry.spec.voice),
  ...(entry.spec.costCapUsd !== undefined ? { costCapUsd: entry.spec.costCapUsd } : {}),
  ...(entry.spec.costUsd !== undefined ? { costUsd: entry.spec.costUsd } : {}),
  ...(entry.spec.failure ? { failure: entry.spec.failure } : {}),
  ...(entry.spec.status === 'ready'
    ? { audio: `/operator/demo-line-previews/${entry.id}/audio` }
    : {}),
});

type TurnValue =
  { kind: 'budget' | 'failed' } | { kind: 'answered'; body: Record<string, unknown> };

type PatchValue =
  | { kind: 'missing' }
  | { kind: 'changed'; tag: string }
  | { kind: 'invalid'; errors: DemoProblem[] }
  | { kind: 'saved'; scene: SceneStep; changes: DemoChange[]; version: number };

const toUsd = (nok: number, rate: number | undefined) =>
  rate ? Math.round((nok / rate) * 10_000) / 10_000 : null;

export interface DemoDirectorOptions {
  now?: () => Date;
  sendRecording?: (recording: string) => Promise<void>;
}

export const createDemoDirectorModule =
  (options: DemoDirectorOptions = {}): PlatformModuleFactory =>
  (deps) => {
    const now = options.now ?? (() => new Date());
    const store = deps.configEntries;
    const tenant = deps.platformTenant;
    const one = serialized();
    const sendRecording = options.sendRecording ?? deps.demoRecorderJob;
    const mode = recorderModeOf(sendRecording, deps);

    const editor = async (c: Context, mounted: MountDeps, edit = true) => {
      const principal = await mounted.authenticate(c.req.raw);
      if (!principal) return { response: problem(c, 401) };
      if (!(edit ? mayEditDemos(principal) : mayViewDemos(principal)) || connectorCaller(c.req.raw))
        return { response: problem(c, 403) };
      return { principal };
    };

    const recorder = async (c: Context) =>
      isRecorderKey(c.req.header('x-recorder-key'), deps.demoRecorderKeyDigest) ||
      (await isWorkload(deps.demoRecorderTrust, c.req.header('authorization')))
        ? recorderPrincipal(tenant)
        : undefined;

    const conflictOr = (c: Context, error: unknown) => {
      if (error instanceof VersionConflict)
        return problem(c, 409, [{ path: 'version', message: error.message }]);
      if (error instanceof ChangeRefused)
        return problem(c, 409, [{ path: 'change', message: error.message }], changeSupersededType);
      if (error instanceof AdminRefused)
        return problem(c, error.status === 403 ? 403 : 400, error.errors);
      throw error;
    };

    const saveDemo = (
      current: ConfigEntry<DemoSpec>,
      spec: SpecWithIds,
      by: string,
      reason: string,
    ) => {
      const parsed = demoSpec.safeParse(spec);
      if (!parsed.success) throw new ChangeRefused(problemsOf(parsed.error)[0]?.message ?? '');
      return appendVersion<DemoSpec>(store, {
        kind: demoKind,
        scope: platformScope,
        id: current.id,
        spec: parsed.data,
        deleted: false,
        by,
        reason,
        ifVersion: current.version,
      });
    };

    const recordChanges = async (
      demo: string,
      demoVersion: number,
      changes: readonly DemoChange[],
      source: ChangeSpec['source'],
      by: string,
      reason: string,
    ) => {
      const at = now().toISOString();
      for (const change of changes)
        await appendVersion<ChangeSpec>(store, {
          kind: changeKind,
          scope: platformScope,
          id: change.id,
          spec: { ...change, demo, demoVersion, source, by, at },
          deleted: false,
          by,
          reason,
        });
    };

    const appendThread = async (demo: string, messages: ThreadMessage[], by: string) => {
      const current = await latestThread(store, demo);
      const spec: ThreadSpec = {
        threadId: current?.spec.threadId ?? randomUUID(),
        demo,
        messages: [...(current?.spec.messages ?? []), ...messages].slice(-threadLimit),
      };
      await appendVersion<ThreadSpec>(store, {
        kind: threadKind,
        scope: platformScope,
        id: demo,
        spec,
        deleted: false,
        by,
        reason: 'demo director conversation',
        ifVersion: current?.version ?? 0,
      });
      return spec;
    };

    const runDirector = async (
      mounted: MountDeps,
      principal: Principal,
      model: string,
      data: Record<string, unknown>,
      left: number,
    ) =>
      runPlatformService(mounted, {
        principal: demoAiPrincipal(principal, tenant, demoDirectorServiceId),
        tenant,
        service: demoDirectorServiceId,
        model,
        data,
        budget: { inputTokens: left, outputTokens: left },
      });

    return {
      id: 'demo-director',
      mount: (app, mounted) => {
        app.get('/operator/demos/:id/director', async (c) => {
          const g = await editor(c, mounted, false);
          if ('response' in g) return g.response;
          const demo = await latestDemo(store, c.req.param('id') ?? '');
          if (!demo) return problem(c, 404);
          const thread = await latestThread(store, demo.id);
          return c.json({
            threadId: thread?.spec.threadId ?? null,
            demoVersion: demo.version,
            sceneTags: sceneTags(withSceneIds(demo.spec)),
            messages: await Promise.all(
              (thread?.spec.messages ?? []).map(async (m) =>
                m.changes?.length &&
                (await Promise.all(m.changes.map((ch) => latestChange(store, ch.id)))).every(
                  (ch) => ch?.spec.undone,
                )
                  ? { ...m, undone: true }
                  : m,
              ),
            ),
          });
        });

        app.post('/operator/demos/:id/director', async (c) => {
          const g = await editor(c, mounted);
          if ('response' in g) return g.response;
          const body = directorRequest.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const demo = await latestDemo(store, c.req.param('id') ?? '');
          if (!demo) return problem(c, 404);
          const base = withSceneIds(demo.spec);
          const { message, sceneId } = body.data;
          if (sceneId && !base.steps.some((s) => s.id === sceneId))
            return problem(c, 400, [{ path: 'sceneId', message: 'not a scene of the demo' }]);
          const found = await demoWriterModel(mounted, demoDirectorServiceId);
          const model = mounted.models
            .describe()
            .some((m) => m.id === found && m.capabilities.includes('tools'))
            ? found
            : undefined;
          if (!model)
            return problem(
              c,
              503,
              [{ path: 'model', message: 'the demo director is not set up' }],
              directorUnavailableType,
            );
          const settings = await settingsOf(store);
          const daily = settings.writerDailyTokens;
          const used = await demoAiTokensToday(mounted, now());
          const spent = () =>
            problem(
              c,
              429,
              [
                {
                  path: 'writerDailyTokens',
                  message: `the demo AI has used its ${daily} tokens today`,
                },
              ],
              directorBudgetType,
            );
          if (used >= daily) return spent();
          const thread = await latestThread(store, demo.id);
          const history = (thread?.spec.messages ?? []).slice(-directorHistory).map((m) => ({
            role: m.role === 'director' ? ('assistant' as const) : ('user' as const),
            content: m.text.slice(0, directorMessageMaxChars),
          }));
          const screens = screensOf(demo.spec);
          const actor = actorOf(g.principal);
          const reason = changeReasonOf(c) ?? directorReason;
          try {
            const done = await mounted.admin.within<TurnValue>(
              { ...g.principal, tenant },
              'platform.demo.draft',
              { tenant, reason, target: `demo-director:${demo.id}` },
              async () => {
                const outcome = await runDirector(
                  mounted,
                  g.principal,
                  model,
                  {
                    message,
                    ...(sceneId ? { sceneId } : {}),
                    history,
                    demo: base,
                    screens,
                    targets: [...(demoFocusTargets[demo.spec.app] ?? [])],
                    voices: demoVoices.map((v) => ({
                      id: v.id,
                      language: v.language,
                      needsApproval: voiceNeedsApproval(v.id),
                    })),
                  },
                  daily - used,
                );
                if (!outcome?.ok)
                  return {
                    value: { kind: outcome?.code === 'budget_exceeded' ? 'budget' : 'failed' },
                    target: `demo-director:${demo.id}`,
                    audit: { model, outcome: 'failed' },
                  } as const;
                const part = outcome.parts.find((p) => p.mime === demoDirectorTurnMime);
                const turn = (part?.body.kind === 'json' ? part.body.json : undefined) as
                  DirectorTurn | undefined;
                if (!turn)
                  return {
                    value: { kind: 'failed' },
                    target: `demo-director:${demo.id}`,
                    audit: { model, outcome: 'failed', task: outcome.task },
                  } as const;
                const checked = checkDirectorDemo(turn.demo, screens);
                const final =
                  checked.errors.length === 0 ? withSceneIds(demoSpec.parse(turn.demo)) : base;
                const proposals = checked.errors.length === 0 ? turn.proposals : [];
                const proposed = diffDemos(base, final, randomUUID);
                const committed = await one(async () => {
                  if (proposed.length === 0)
                    return { applied: [], skipped: [], version: demo.version };
                  const latest = (await latestDemo(store, demo.id)) ?? demo;
                  const merged = rebase(base, withSceneIds(latest.spec), proposed);
                  if (merged.applied.length === 0)
                    return { applied: [], skipped: merged.skipped, version: latest.version };
                  const saved = await saveDemo(latest, merged.spec, actor, reason);
                  await recordChanges(
                    demo.id,
                    saved.version,
                    merged.applied,
                    'director',
                    actor,
                    reason,
                  );
                  return {
                    applied: merged.applied,
                    skipped: merged.skipped,
                    version: saved.version,
                  };
                });
                const rate = (await latestUsdNok(store).catch(() => undefined))?.rate;
                const costUsd = toUsd(outcome.costNok, rate);
                const at = now().toISOString();
                const saved = await one(() =>
                  appendThread(
                    demo.id,
                    [
                      {
                        id: randomUUID(),
                        role: 'user',
                        text: message,
                        at,
                        by: actor,
                        ...(sceneId ? { sceneId } : {}),
                      },
                      {
                        id: randomUUID(),
                        role: 'director',
                        text: turn.reply,
                        at,
                        runId: outcome.task,
                        costNok: outcome.costNok,
                        costUsd,
                        changes: committed.applied,
                        ...(proposals.length ? { proposals } : {}),
                      },
                    ],
                    actor,
                  ),
                );
                const tokens = outcome.usage.inputTokens + outcome.usage.outputTokens;
                return {
                  value: {
                    kind: 'answered',
                    body: {
                      threadId: saved.threadId,
                      reply: turn.reply,
                      changes: committed.applied,
                      skipped: committed.skipped,
                      proposals,
                      ...(checked.errors.length ? { refused: checked.errors } : {}),
                      runId: outcome.task,
                      usage: {
                        inputTokens: outcome.usage.inputTokens,
                        outputTokens: outcome.usage.outputTokens,
                      },
                      costUsd,
                      costNok: outcome.costNok,
                      demoVersion: committed.version,
                    },
                  },
                  target: `demo-director:${demo.id}`,
                  audit: {
                    model,
                    outcome: 'answered',
                    task: outcome.task,
                    tokens,
                    costNok: outcome.costNok,
                    changes: committed.applied.length,
                  },
                };
              },
            );
            const value = done.value;
            c.header('genai-task', done.task);
            if (value.kind !== 'answered')
              return value.kind === 'budget'
                ? spent()
                : problem(
                    c,
                    502,
                    [{ path: 'model', message: 'the demo director did not answer' }],
                    directorFailedType,
                  );
            return c.json(value.body);
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.patch('/operator/demos/:id/scenes/:sceneId', async (c) => {
          const g = await editor(c, mounted);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const ifMatch = c.req.header('if-match');
          if (!ifMatch)
            return problem(c, 428, [
              { path: 'if-match', message: 'if-match is the scene tag you changed' },
            ]);
          const patch = scenePatch.safeParse(await c.req.json().catch(() => undefined));
          if (!patch.success) return problem(c, 400, problemsOf(patch.error));
          const id = c.req.param('id') ?? '';
          const sceneId = c.req.param('sceneId') ?? '';
          if (!(await latestDemo(store, id))) return problem(c, 404);
          const actor = actorOf(g.principal);
          try {
            const done = await mounted.admin.within<PatchValue>(
              { ...g.principal, tenant },
              'platform.demo.save',
              { tenant, reason, target: `demo:${id}` },
              () =>
                one(async () => {
                  const latest = await latestDemo(store, id);
                  if (!latest) throw new ChangeRefused('the demo is gone');
                  const spec = withSceneIds(latest.spec);
                  const step = spec.steps.find((s) => s.id === sceneId);
                  if (!step) return { value: { kind: 'missing' as const }, target: `demo:${id}` };
                  if (sceneTag(step) !== ifMatch)
                    return {
                      value: { kind: 'changed' as const, tag: sceneTag(step) },
                      target: `demo:${id}`,
                    };
                  let next: SpecWithIds = spec;
                  for (const [field, value] of Object.entries(patch.data))
                    next = applyValue(next, { sceneId, field }, value);
                  const parsed = demoSpec.safeParse(next);
                  if (!parsed.success)
                    return {
                      value: { kind: 'invalid' as const, errors: problemsOf(parsed.error) },
                      target: `demo:${id}`,
                    };
                  const changes = diffDemos(spec, withSceneIds(parsed.data), randomUUID);
                  const saved = await saveDemo(latest, next, actor, reason);
                  await recordChanges(id, saved.version, changes, 'scene', actor, reason);
                  const scene =
                    withSceneIds(saved.spec).steps.find((s) => s.id === sceneId) ?? step;
                  return {
                    value: { kind: 'saved' as const, scene, changes, version: saved.version },
                    target: `demo:${id}`,
                  };
                }),
            );
            const value = done.value;
            c.header('genai-task', done.task);
            if (value.kind === 'missing') return problem(c, 404);
            if (value.kind === 'changed') {
              c.header('etag', value.tag);
              return problem(
                c,
                409,
                [{ path: 'if-match', message: 'the scene has changed since you read it' }],
                sceneChangedType,
              );
            }
            if (value.kind === 'invalid') return problem(c, 400, value.errors);
            const scene = value.scene;
            c.header('etag', sceneTag(scene));
            return c.json({
              scene,
              etag: sceneTag(scene),
              changes: value.changes,
              demoVersion: value.version,
            });
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.post('/operator/demos/:id/changes/:changeId/undo', async (c) => {
          const g = await editor(c, mounted);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const id = c.req.param('id') ?? '';
          const asked = c.req.param('changeId') ?? '';
          const single = await latestChange(store, asked);
          const ids =
            single?.spec.demo === id
              ? [asked]
              : ((await latestThread(store, id))?.spec.messages
                  .find((m) => m.role === 'director' && m.runId === asked)
                  ?.changes?.map((ch) => ch.id) ?? []);
          if (ids.length === 0 || !(await latestDemo(store, id))) return problem(c, 404);
          const actor = actorOf(g.principal);
          try {
            const done = await mounted.admin.within(
              { ...g.principal, tenant },
              'platform.demo.save',
              { tenant, reason, target: `demo:${id}` },
              () =>
                one(async () => {
                  const latest = await latestDemo(store, id);
                  if (!latest) throw new ChangeRefused('the demo is gone');
                  const changes = [];
                  for (const changeId of ids) {
                    const current = await latestChange(store, changeId);
                    if (!current || current.spec.demo !== id || current.spec.undone)
                      throw new ChangeRefused('the change is already undone');
                    changes.push(current);
                  }
                  let spec = withSceneIds(latest.spec);
                  for (const current of [...changes].reverse())
                    spec = undoChange(spec, current.spec);
                  const saved = await saveDemo(latest, spec, actor, reason);
                  const at = now().toISOString();
                  for (const current of changes)
                    await appendVersion<ChangeSpec>(store, {
                      kind: changeKind,
                      scope: platformScope,
                      id: current.id,
                      spec: {
                        ...current.spec,
                        undone: { by: actor, at, demoVersion: saved.version },
                      },
                      deleted: false,
                      by: actor,
                      reason,
                      ifVersion: current.version,
                    });
                  return { value: saved, target: `demo:${id}` };
                }),
            );
            c.header('genai-task', done.task);
            return c.json({
              undone: ids,
              demoVersion: done.value.version,
              sceneTags: sceneTags(withSceneIds(done.value.spec)),
            });
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.post('/operator/demos/:id/scenes/:sceneId/preview-line', async (c) => {
          const g = await editor(c, mounted);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? previewReason;
          const body = previewRequest.safeParse(await c.req.json().catch(() => ({})));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const demo = await latestDemo(store, c.req.param('id') ?? '');
          if (!demo) return problem(c, 404);
          const step = withSceneIds(demo.spec).steps.find((s) => s.id === c.req.param('sceneId'));
          if (!step) return problem(c, 404);
          const voice = demoVoiceOf(demo.spec.voice);
          if (!voice)
            return problem(c, 400, [{ path: 'voice', message: 'the demo voice is not known' }]);
          const provider = providerOf(voice.id);
          const asked = body.data.say;
          const spoken = provider && !asked ? step.spoken?.[provider] : undefined;
          const text = (asked ?? spoken ?? step.say).trim();
          if (text.length > previewMaxChars)
            return problem(c, 400, [
              { path: 'say', message: `a preview reads at most ${previewMaxChars} characters` },
            ]);
          const { costCapUsd } = body.data;
          if (costCapUsd === undefined && voiceNeedsApproval(voice.id))
            return problem(c, 400, [
              {
                path: 'costCapUsd',
                message: 'the voice is read by a model and needs costCapUsd, the approved cost',
              },
            ]);
          const respell = provider && !spoken ? demo.spec.respell?.[provider] : undefined;
          const previewId = previewIdOf(voice.id, text, respell);
          const found = (await store.history(previewKind, platformScope, previewId)).at(-1) as
            ConfigEntry<PreviewSpec> | undefined;
          if (found && found.spec.status !== 'failed')
            return c.json(previewView(found), found.spec.status === 'ready' ? 200 : 202);
          if (mode === 'workflow')
            return problem(
              c,
              503,
              [{ path: 'recorder', message: 'previews are made by the demo recorder' }],
              recorderNotSetUpType,
            );
          try {
            const done = await mounted.admin.within(
              { ...g.principal, tenant },
              'platform.demo.recording.start',
              { tenant, reason, target: `demo-line-preview:${previewId}` },
              () =>
                one(async () => {
                  const current = (await store.history(previewKind, platformScope, previewId)).at(
                    -1,
                  ) as ConfigEntry<PreviewSpec> | undefined;
                  if (current && current.spec.status !== 'failed')
                    return { value: current, target: `demo-line-preview:${previewId}` };
                  const saved = await appendVersion<PreviewSpec>(store, {
                    kind: previewKind,
                    scope: platformScope,
                    id: previewId,
                    spec: {
                      voice: voice.id,
                      language: voice.language,
                      text,
                      ...(respell ? { respell } : {}),
                      status: 'queued',
                      requestedBy: actorOf(g.principal),
                      requestedAt: now().toISOString(),
                      ...(costCapUsd !== undefined ? { costCapUsd } : {}),
                    },
                    deleted: false,
                    by: actorOf(g.principal),
                    reason,
                    ifVersion: current?.version ?? 0,
                  });
                  return { value: saved, target: `demo-line-preview:${previewId}` };
                }),
            );
            c.header('genai-task', done.task);
            try {
              await sendRecording?.(`demo-line-preview:${previewId}`);
            } catch {
              await one(() =>
                appendVersion<PreviewSpec>(store, {
                  kind: previewKind,
                  scope: platformScope,
                  id: previewId,
                  spec: {
                    ...done.value.spec,
                    status: 'failed',
                    failure: 'the recorder job did not start',
                    finishedAt: now().toISOString(),
                  },
                  deleted: false,
                  by: actorOf(g.principal),
                  reason,
                  ifVersion: done.value.version,
                }),
              ).catch(() => undefined);
              return problem(
                c,
                503,
                [{ path: 'recorder', message: 'the preview could not be queued' }],
                recorderNotSetUpType,
              );
            }
            return c.json(previewView(done.value), 202);
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        const preview = async (id: string) =>
          (await store.history(previewKind, platformScope, id)).at(-1) as
            ConfigEntry<PreviewSpec> | undefined;

        app.get('/operator/demo-line-previews/:previewId', async (c) => {
          const g = await editor(c, mounted, false);
          if ('response' in g) return g.response;
          const found = await preview(c.req.param('previewId') ?? '');
          return found ? c.json(previewView(found)) : problem(c, 404);
        });

        app.get('/operator/demo-line-previews/:previewId/audio', async (c) => {
          const g = await editor(c, mounted, false);
          if ('response' in g) return g.response;
          const found = await preview(c.req.param('previewId') ?? '');
          if (found?.spec.status !== 'ready') return problem(c, 404);
          const blob = await deps.blobs.get({ tenant, path: previewBlobPath(found.id) });
          if (!blob) return problem(c, 404);
          return c.body(blob.body as Uint8Array<ArrayBuffer>, 200, {
            'content-type': 'audio/mpeg',
            'content-length': String(blob.body.byteLength),
            'cache-control': 'private, max-age=300',
          });
        });

        app.get('/recorder/line-previews', async (c) => {
          if (!(await recorder(c))) return problem(c, 401, [], recorderKeyType);
          if (c.req.query('status') !== 'queued')
            return problem(c, 400, [{ path: 'status', message: 'status must be queued' }]);
          const data = (
            (await store.latest({
              kind: previewKind,
              scope: platformScope,
            })) as ConfigEntry<PreviewSpec>[]
          )
            .filter((e) => !e.deleted && e.spec.status === 'queued')
            .sort((a, b) => a.spec.requestedAt.localeCompare(b.spec.requestedAt))
            .map((e) => ({
              id: e.id,
              voice: e.spec.voice,
              language: e.spec.language,
              text: e.spec.text,
              ...(e.spec.respell ? { respell: e.spec.respell } : {}),
              ...(e.spec.costCapUsd !== undefined ? { costCapUsd: e.spec.costCapUsd } : {}),
            }));
          return c.json({ data });
        });

        const finishPreview = async (
          c: Context,
          principal: Principal,
          id: string,
          finish: (current: ConfigEntry<PreviewSpec>) => Promise<PreviewSpec>,
        ) => {
          try {
            const done = await mounted.admin.within(
              principal,
              'platform.demo.recording.finish',
              {
                tenant,
                reason: storedSystemReason('demoRecorder'),
                target: `demo-line-preview:${id}`,
              },
              () =>
                one(async () => {
                  const current = await preview(id);
                  if (current?.spec.status !== 'queued')
                    throw new ChangeRefused('no preview of this line is queued');
                  const spec = await finish(current);
                  const saved = await appendVersion<PreviewSpec>(store, {
                    kind: previewKind,
                    scope: platformScope,
                    id,
                    spec,
                    deleted: false,
                    by: `platform:${principal.subject}`,
                    reason: spec.status,
                    ifVersion: current.version,
                  });
                  return { value: saved, target: `demo-line-preview:${id}` };
                }),
            );
            c.header('genai-task', done.task);
            return c.json(previewView(done.value));
          } catch (error) {
            if (error instanceof ChangeRefused)
              return problem(
                c,
                409,
                [{ path: 'status', message: error.message }],
                previewNotQueuedType,
              );
            return conflictOr(c, error);
          }
        };

        app.put('/recorder/line-previews/:previewId', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const id = c.req.param('previewId') ?? '';
          if (!(await preview(id))) return problem(c, 404);
          const cost = voiceSampleCost.optional().safeParse(c.req.query('costUsd'));
          if (!cost.success) return problem(c, 400, problemsOf(cost.error));
          const tooLarge = (ctx: Context) =>
            problem(
              ctx,
              413,
              [{ path: 'body', message: `a preview is at most ${voiceSampleMaxBytes} bytes` }],
              fileTooLargeType,
            );
          if (Number(c.req.header('content-length')) > voiceSampleMaxBytes) return tooLarge(c);
          let answer: Response | undefined;
          const refused = await bodyLimit({ maxSize: voiceSampleMaxBytes, onError: tooLarge })(
            c,
            async () => {
              const bytes = new Uint8Array(await c.req.arrayBuffer());
              if (bytes.byteLength === 0) {
                answer = problem(c, 400, [{ path: 'body', message: 'the file is empty' }]);
                return;
              }
              answer = await finishPreview(c, principal, id, async (current) => {
                const info = await deps.blobs.put(
                  { tenant, path: previewBlobPath(id) },
                  bytes,
                  'audio/mpeg',
                );
                return {
                  ...current.spec,
                  status: 'ready',
                  size: info.size,
                  finishedAt: now().toISOString(),
                  ...(cost.data !== undefined ? { costUsd: cost.data } : {}),
                };
              });
            },
          );
          return refused ?? answer ?? problem(c, 400);
        });

        app.post('/recorder/line-previews/:previewId/fail', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const id = c.req.param('previewId') ?? '';
          if (!(await preview(id))) return problem(c, 404);
          const body = voiceSampleFailure.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          return finishPreview(c, principal, id, async (current) => ({
            ...current.spec,
            status: 'failed',
            finishedAt: now().toISOString(),
            failure: body.data.message,
          }));
        });

        documentDemoDirectorRoutes(app);
      },
    };
  };

export const demoDirectorModule: PlatformModuleFactory = createDemoDirectorModule();
