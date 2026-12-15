import {
  claimsWithoutSource,
  demoVoiceOf,
  demoVoices,
  voiceNeedsApproval,
  type Principal,
} from '@genai/contracts';
import { mayUseModels } from '@genai/composition';
import { isDeepStrictEqual } from 'node:util';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { actorOf, AdminRefused, routeOnlyActions } from './admin.js';
import { isWorkload } from './binder-token.js';
import {
  appendVersion,
  platformScope,
  serialized,
  VersionConflict,
  type ConfigEntry,
  type ConfigEntryStore,
} from './config-store.js';
import {
  demoDraftRequest,
  demoIdPattern,
  demoKind,
  demoSettings,
  demoSpec,
  draftDemo,
  isEditSource,
  isOpen,
  isRecorderKey,
  latestSettings,
  latestDemo,
  latestDemos,
  latestRecording,
  latestRecordings,
  latestVoiceSample,
  mayEditDemos,
  mayViewDemos,
  problemsOf,
  readDemo,
  recorderPrincipal,
  recordingBlobPath,
  recordingFileType,
  recordingFinish,
  recordingKind,
  recordingRequest,
  recordingStart,
  settingsId,
  settingsKind,
  settingsOf,
  voiceSampleBlobPath,
  voiceSampleCost,
  voiceSampleFailure,
  voiceSampleKind,
  voiceSampleMaxBytes,
  voiceSampleRequest,
  type DemoProblem,
  type DemoSettings,
  type DemoSpec,
  type RecordingSpec,
  type VoiceSampleSpec,
} from './demos.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { answerWithModel, demoScreens, demoWriterModel, unspokenCues } from './demo-writer.js';
import {
  latestStoryboard,
  storyboardKind,
  storyboardNotApprovedType,
  claimWithoutSourceType,
  storyboardOf,
  type StoryboardSpec,
} from './demo-storyboard.js';
import { sceneTag, sceneTags, withSceneIds } from './demo-director.js';
import { connectorCaller } from './design-connector/acting.js';
import { serviceAppProblems, type ServiceAppTarget } from './demo-service-apps.js';
import { documentDemoRoutes } from './openapi/demos.js';
import type { MountDeps, PlatformModuleFactory } from './platform-modules.js';
import { storedSystemReason } from './system-reasons.js';

export const demoActions = [
  'platform.demo.save',
  'platform.demo.recording.start',
  'platform.demo.recording.finish',
  'platform.demo.draft',
  'platform.demo.delete',
  'platform.demo.app-session',
] as const;

const titles = {
  400: 'Invalid request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  413: 'Payload too large',
  503: 'Service unavailable',
} as const;

type Status = keyof typeof titles;

export const recorderKeyType = 'urn:genai:problem:recorder-key';
export const recordingFinishedType = 'urn:genai:problem:recording-finished';
export const fileTooLargeType = 'urn:genai:problem:file-too-large';
export const recorderNotSetUpType = 'urn:genai:problem:recorder-not-set-up';
export const recordingOpenType = 'urn:genai:problem:recording-open';
export const voiceSampleExistsType = 'urn:genai:problem:voice-sample-exists';
export const voiceSampleNotRequestedType = 'urn:genai:problem:voice-sample-not-requested';
export const serviceAppSignInOffType = 'urn:genai:problem:demo-service-app-sign-in-off';

export type RecorderMode = 'job' | 'scheduled' | 'workflow';

class DemoRefused extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

const problem = (c: Context, status: Status, errors: DemoProblem[] = [], type = 'about:blank') =>
  c.json({ type, title: titles[status], status, errors }, status, {
    'content-type': 'application/problem+json',
  });

const recordingView = (entry: ConfigEntry<RecordingSpec>) => ({ id: entry.id, ...entry.spec });

const demoView = (entry: ConfigEntry<DemoSpec>) => ({
  id: entry.id,
  version: entry.version,
  updatedBy: entry.by,
  updatedAt: entry.at,
  ...entry.spec,
});

const newestFirst = (a: ConfigEntry<RecordingSpec>, b: ConfigEntry<RecordingSpec>) =>
  b.spec.startedAt.localeCompare(a.spec.startedAt);

const isTrial = (r: ConfigEntry<RecordingSpec>) => r.spec.upTo !== undefined;

const textOf = (step: DemoSpec['steps'][number] | undefined) =>
  step ? { say: step.say, spoken: step.spoken ?? {} } : undefined;

export const changedStepsOf = (recorded: DemoSpec | undefined, current: DemoSpec) =>
  recorded
    ? current.steps.flatMap((step, i) =>
        isDeepStrictEqual(textOf(step), textOf(recorded.steps[i])) ? [] : [i + 1],
      )
    : [];

export const recorderModeOf = (
  sendRecording: DemosOptions['sendRecording'],
  deps: { demoRecorder?: 'scheduled'; demoRecorderKeyDigest?: string },
): RecorderMode =>
  sendRecording
    ? 'job'
    : deps.demoRecorder === 'scheduled' && /^[0-9a-f]{64}$/.test(deps.demoRecorderKeyDigest ?? '')
      ? 'scheduled'
      : 'workflow';

const recordingsOf = async (store: ConfigEntryStore, demo?: string) =>
  (await latestRecordings(store))
    .filter((r) => demo === undefined || r.spec.demo === demo)
    .sort(newestFirst);

const withoutStepVersions = (body: unknown) => {
  const steps = (body as { steps?: unknown } | undefined)?.steps;
  return Array.isArray(steps)
    ? {
        ...(body as object),
        steps: steps.map((step: unknown) =>
          step && typeof step === 'object'
            ? Object.fromEntries(Object.entries(step).filter(([key]) => key !== 'version'))
            : step,
        ),
      }
    : body;
};

const bodyOf = async (c: Context) => {
  if ((c.req.header('content-type') ?? '').includes('yaml')) {
    const read = readDemo(await c.req.text());
    return read.ok ? { ok: true as const, spec: read.spec } : read;
  }
  const parsed = demoSpec.safeParse(withoutStepVersions(await c.req.json().catch(() => undefined)));
  return parsed.success
    ? { ok: true as const, spec: parsed.data }
    : { ok: false as const, errors: problemsOf(parsed.error) };
};

export interface DemosOptions {
  now?: () => Date;
  /** Hands a queued recording to the recorder job; without it the scheduled workflow or nobody picks it up. */
  sendRecording?: (recording: string) => Promise<void>;
}

export const createDemosModule =
  (options: DemosOptions = {}): PlatformModuleFactory =>
  (deps) => {
    const now = options.now ?? (() => new Date());
    const store = deps.configEntries;
    const tenant = deps.platformTenant;
    const one = serialized();
    const sendRecording = options.sendRecording ?? deps.demoRecorderJob;
    const mode = recorderModeOf(sendRecording, deps);

    const viewer = async (c: Context, mounted: MountDeps, edit = false) => {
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

    const update = (
      current: ConfigEntry<RecordingSpec>,
      spec: RecordingSpec,
      by: string,
      reason: string,
    ) =>
      appendVersion<RecordingSpec>(store, {
        kind: recordingKind,
        scope: platformScope,
        id: current.id,
        spec,
        deleted: false,
        by,
        reason,
        ifVersion: current.version,
      });

    const refuseOpen = async (demo: string | undefined, except?: string) => {
      const open = (await recordingsOf(store, demo)).find((r) => r.id !== except && isOpen(r.spec));
      if (open) throw new DemoRefused('recording', `recording ${open.id} has not finished`);
    };
    const finished = (c: Context) =>
      problem(
        c,
        409,
        [{ path: 'status', message: 'the recording has finished' }],
        recordingFinishedType,
      );

    const running = async (c: Context) => {
      const found = await latestRecording(store, c.req.param('id') ?? '');
      if (!found) return { response: problem(c, 404) };
      if (found.spec.status !== 'running') return { response: finished(c) };
      return { found };
    };

    const demoVersions = async (id: string) =>
      (await store.history(demoKind, platformScope, id)) as ConfigEntry<DemoSpec>[];

    const storyboardFor = async (id: string, actor: string) =>
      storyboardOf(await demoVersions(id), await latestStoryboard(store, id), actor);

    /** Where a demo of a service's app records, for the demo settings' test organisation; undefined for the portal and console. */
    const appTarget = async (spec: {
      app?: DemoSpec['app'] | undefined;
      service?: string | undefined;
    }): Promise<ServiceAppTarget | undefined> => {
      if (spec.app !== 'service-app') return undefined;
      const tenantOfDemos = (await settingsOf(store)).tenant;
      if (!deps.demoServiceApps)
        return {
          ok: false,
          problem: {
            code: 'demo-service-not-hosted',
            message: 'this genki hosts no service apps to record',
          },
        };
      return deps.demoServiceApps.target(tenantOfDemos, spec.service ?? '');
    };

    const targetProblem = (c: Context, target: Extract<ServiceAppTarget, { ok: false }>) =>
      problem(
        c,
        409,
        [{ path: 'service', message: target.problem.message }],
        serviceAppProblems[target.problem.code],
      );

    const serviceAppView = (target: ServiceAppTarget | undefined) =>
      target === undefined
        ? {}
        : {
            serviceApp: target.ok
              ? {
                  hostname: target.app.hostname,
                  origin: target.app.origin,
                  environment: target.app.environment,
                }
              : {
                  problem: serviceAppProblems[target.problem.code],
                  message: target.problem.message,
                },
          };

    const conflictOr = (c: Context, error: unknown) => {
      if (error instanceof VersionConflict)
        return problem(c, 409, [{ path: 'version', message: error.message }]);
      if (error instanceof AdminRefused)
        return problem(c, error.status === 403 ? 403 : 400, error.errors);
      throw error;
    };

    return {
      id: 'demos',
      handlers: routeOnlyActions(demoActions),
      mount: (app, mounted) => {
        const audited = <T>(
          principal: Principal,
          action: (typeof demoActions)[number],
          reason: string,
          target: string,
          work: () => Promise<T>,
        ) =>
          mounted.admin.within(
            { ...principal, tenant },
            action,
            { tenant, reason, target },
            async () => ({ value: await work(), target }),
          );

        app.get('/operator/demos', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          const recordings = await recordingsOf(store);
          const actor = actorOf(g.principal);
          const demos = await latestDemos(store);
          const storyboards = new Map(
            await Promise.all(
              demos.map(async (d) => [d.id, await storyboardFor(d.id, actor)] as const),
            ),
          );
          const data = demos
            .sort((a, b) => a.spec.title.localeCompare(b.spec.title, 'nb'))
            .map((demo) => {
              const own = recordings.filter((r) => r.spec.demo === demo.id);
              const full = own.filter((r) => !isTrial(r) && r.spec.status !== 'cancelled');
              const latest = full.find((r) => !isOpen(r.spec));
              const recorded = full.find((r) => r.spec.status === 'recorded');
              const open = own.find((r) => isOpen(r.spec));
              return {
                ...demoView(demo),
                storyboard: storyboards.get(demo.id),
                editions: full.filter((r) => r.spec.status === 'recorded').length,
                ...(latest ? { latest: recordingView(latest) } : {}),
                ...(recorded ? { recorded: recordingView(recorded) } : {}),
                ...(open ? { open: recordingView(open) } : {}),
              };
            });
          return c.json({ genkiVersion: deps.appVersion ?? null, recorder: mode, data });
        });

        app.get('/operator/demos/:id', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          const demo = await latestDemo(store, c.req.param('id') ?? '');
          if (!demo) return problem(c, 404);
          const versions = await demoVersions(demo.id);
          const recordedSpec = (r: ConfigEntry<RecordingSpec>) =>
            versions.find((v) => v.version === r.spec.demoVersion)?.spec;
          const recordings = await recordingsOf(store, demo.id);
          const changedOf = (r: ConfigEntry<RecordingSpec>, depth = 0): number[] => {
            const own = changedStepsOf(recordedSpec(r), demo.spec);
            const retaken = r.spec.retakeSteps;
            const source = recordings.find((s) => s.id === r.spec.retakeOf);
            if (!retaken) return own;
            const kept = source && depth < 50 ? changedOf(source, depth + 1) : [];
            return [
              ...own.filter((n) => retaken.includes(n)),
              ...kept.filter((n) => !retaken.includes(n)),
            ].sort((a, b) => a - b);
          };
          const scenes = withSceneIds(demo.spec);
          return c.json({
            ...demoView({
              ...demo,
              spec: { ...scenes, steps: scenes.steps.map((s) => ({ ...s, version: sceneTag(s) })) },
            }),
            sceneTags: sceneTags(scenes),
            ...serviceAppView(await appTarget(demo.spec)),
            genkiVersion: deps.appVersion ?? null,
            recorder: mode,
            storyboard: storyboardOf(
              versions,
              await latestStoryboard(store, demo.id),
              actorOf(g.principal),
            ),
            recordings: recordings.map((r) =>
              r.spec.status === 'recorded' && !isTrial(r)
                ? { ...recordingView(r), changedSteps: changedOf(r) }
                : recordingView(r),
            ),
          });
        });

        app.get('/operator/demo-service-apps', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          const tenantOfDemos = (await settingsOf(store)).tenant;
          return c.json({
            tenant: tenantOfDemos,
            signIn: deps.demoServiceApps?.signIn !== undefined,
            data: (await deps.demoServiceApps?.list(tenantOfDemos)) ?? [],
          });
        });

        app.post('/operator/demos/validate', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const body = await bodyOf(c);
          if (!body.ok) return c.json({ valid: false, errors: body.errors, warnings: [] });
          const spec = body.spec;
          const target = await appTarget(spec);
          if (target && !target.ok && target.problem.code !== 'demo-service-not-hosted')
            return c.json({
              valid: false,
              errors: [{ path: 'service', message: target.problem.message }],
              warnings: [],
            });
          const screens = new Set(demoScreens[spec.app]);
          const warnings: DemoProblem[] = [
            ...(target && !target.ok ? [{ path: 'service', message: target.problem.message }] : []),
            ...(screens.has(spec.path)
              ? []
              : [{ path: 'path', message: 'not a known screen of the demo app' }]),
            ...spec.steps.flatMap((step, i) => [
              ...(step.page && !screens.has(step.page)
                ? [{ path: `steps.${i}.page`, message: 'not a known screen of the demo app' }]
                : []),
              ...unspokenCues(step).map((cue) => ({
                path: `steps.${i}.scene.${cue.path}`,
                message: 'a cue word is a word the step says',
              })),
            ]),
            ...claimsWithoutSource(spec.claims).map((i) => ({
              path: `claims.${i}.source`,
              message: 'a claim needs a source',
            })),
          ];
          return c.json({ valid: true, spec, warnings });
        });

        app.post('/operator/demos/:id/storyboard', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const id = c.req.param('id') ?? '';
          const ifMatch = Number(c.req.header('if-match')?.replace(/"/g, ''));
          if (!Number.isInteger(ifMatch) || ifMatch < 1)
            return problem(c, 400, [
              { path: 'if-match', message: 'if-match is the demo version you approve' },
            ]);
          if (!(await latestDemo(store, id))) return problem(c, 404);
          try {
            const done = await audited(
              g.principal,
              'platform.demo.save',
              reason,
              `demo-storyboard:${id}`,
              () =>
                one(async () => {
                  const latest = await latestDemo(store, id);
                  if (latest?.version !== ifMatch)
                    throw new VersionConflict(latest?.version ?? 0, ifMatch);
                  const approval = await latestStoryboard(store, id);
                  if (approval?.spec.demoVersion !== ifMatch)
                    await appendVersion<StoryboardSpec>(store, {
                      kind: storyboardKind,
                      scope: platformScope,
                      id,
                      spec: { demoVersion: ifMatch },
                      deleted: false,
                      by: actorOf(g.principal),
                      reason,
                      ifVersion: approval?.version ?? 0,
                    });
                  return storyboardFor(id, actorOf(g.principal));
                }),
            );
            c.header('genai-task', done.task);
            return c.json(done.value);
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.put('/operator/demos/:id', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const id = c.req.param('id') ?? '';
          if (!demoIdPattern.test(id))
            return problem(c, 400, [{ path: 'id', message: 'a demo id is a lowercase slug' }]);
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const body = await bodyOf(c);
          if (!body.ok) return problem(c, 400, body.errors);
          const target = await appTarget(body.spec);
          if (target && !target.ok && target.problem.code !== 'demo-service-not-hosted')
            return targetProblem(c, target);
          const ifMatch = c.req.header('if-match')?.replace(/"/g, '');
          const expected = ifMatch === undefined ? undefined : Number(ifMatch);
          if (expected !== undefined && !Number.isInteger(expected))
            return problem(c, 400, [{ path: 'if-match', message: 'if-match is a version number' }]);
          const existed = (await store.history(demoKind, platformScope, id)).length > 0;
          try {
            const done = await audited(
              g.principal,
              'platform.demo.save',
              reason,
              `demo:${id}`,
              () =>
                one(() =>
                  appendVersion<DemoSpec>(store, {
                    kind: demoKind,
                    scope: platformScope,
                    id,
                    spec: body.spec,
                    deleted: false,
                    by: actorOf(g.principal),
                    reason,
                    ...(expected !== undefined ? { ifVersion: expected } : {}),
                  }),
                ),
            );
            c.header('genai-task', done.task);
            return c.json(demoView(done.value), existed ? 200 : 201);
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.delete('/operator/demos/:id', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const id = c.req.param('id') ?? '';
          const ifMatch = c.req.header('if-match')?.replace(/"/g, '');
          const expected = ifMatch === undefined ? undefined : Number(ifMatch);
          if (expected !== undefined && !Number.isInteger(expected))
            return problem(c, 400, [{ path: 'if-match', message: 'if-match is a version number' }]);
          if (!(await latestDemo(store, id))) return problem(c, 404);
          const by = actorOf(g.principal);
          try {
            const done = await audited(
              g.principal,
              'platform.demo.delete',
              reason,
              `demo:${id}`,
              () =>
                one(async () => {
                  const current = await latestDemo(store, id);
                  if (!current) throw new DemoRefused('id', 'no such demo');
                  if (expected !== undefined && current.version !== expected)
                    throw new VersionConflict(current.version, expected);
                  await refuseOpen(id);
                  await appendVersion<DemoSpec>(store, {
                    kind: demoKind,
                    scope: platformScope,
                    id,
                    spec: current.spec,
                    deleted: true,
                    by,
                    reason,
                    ifVersion: current.version,
                  });
                  const films = await recordingsOf(store, id);
                  for (const film of films)
                    await appendVersion<RecordingSpec>(store, {
                      kind: recordingKind,
                      scope: platformScope,
                      id: film.id,
                      spec: film.spec,
                      deleted: true,
                      by,
                      reason,
                      ifVersion: film.version,
                    });
                  return films;
                }),
            );
            for (const film of done.value)
              for (const file of film.spec.files)
                await deps.blobs
                  .delete({ tenant, path: recordingBlobPath(film.id, file.name) })
                  .catch(() => undefined);
            c.header('genai-task', done.task);
            return c.body(null, 204);
          } catch (error) {
            if (error instanceof DemoRefused && error.path === 'recording')
              return problem(
                c,
                409,
                [{ path: error.path, message: error.message }],
                recordingOpenType,
              );
            if (error instanceof DemoRefused) return problem(c, 404);
            return conflictOr(c, error);
          }
        });

        app.get('/operator/recordings/:id', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          const found = await latestRecording(store, c.req.param('id') ?? '');
          return found ? c.json(recordingView(found)) : problem(c, 404);
        });

        app.get('/operator/recordings/:id/files/:name', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          const found = await latestRecording(store, c.req.param('id') ?? '');
          const name = c.req.param('name') ?? '';
          const file = found?.spec.files.find((f) => f.name === name);
          if (!found || !file) return problem(c, 404);
          const blob = await deps.blobs.get({
            tenant,
            path: recordingBlobPath(found.id, file.name),
          });
          if (!blob) return problem(c, 404);
          return c.body(blob.body as Uint8Array<ArrayBuffer>, 200, {
            'content-type': file.contentType,
            'content-length': String(blob.body.byteLength),
            'content-disposition': `inline; filename="${found.spec.demo}-${file.name}"`,
            'cache-control': 'private, max-age=300',
          });
        });

        app.post('/operator/demos/:id/recordings', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const demo = await latestDemo(store, c.req.param('id') ?? '');
          if (!demo) return problem(c, 404);
          const body = recordingRequest.safeParse(await c.req.json().catch(() => ({})));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const { upTo, editOf, instruction, costCapUsd, retakeOf, retakeSteps } = body.data;
          const retaken = retakeOf ? await latestRecording(store, retakeOf) : undefined;
          if (
            retakeOf &&
            (!retaken || retaken.spec.demo !== demo.id || !isEditSource(retaken.spec))
          )
            return problem(c, 400, [
              {
                path: 'retakeOf',
                message:
                  'retakeOf is a recorded recording of this demo with its capture and edit list',
              },
            ]);
          if (retaken && retaken.spec.steps !== demo.spec.steps.length) {
            const filmSteps = retaken.spec.steps;
            const demoSteps = demo.spec.steps.length;
            return problem(c, 400, [
              {
                path: 'retakeOf',
                message: `the film has ${filmSteps} steps and the demo ${demoSteps}; record it again in full`,
              },
            ]);
          }
          if (retakeSteps?.some((n) => n > demo.spec.steps.length))
            return problem(c, 400, [
              { path: 'retakeSteps', message: `the demo has ${demo.spec.steps.length} steps` },
            ]);
          const voice = retaken?.spec.voice ?? demo.spec.voice;
          const silent = upTo !== undefined || (retaken !== undefined && !retaken.spec.narrated);
          if (!silent && costCapUsd === undefined && voiceNeedsApproval(voice))
            return problem(c, 400, [
              {
                path: 'costCapUsd',
                message: 'the voice is read by a model and needs costCapUsd, the approved cost',
              },
            ]);
          if (upTo !== undefined && upTo > demo.spec.steps.length)
            return problem(c, 400, [
              { path: 'upTo', message: `the demo has ${demo.spec.steps.length} steps` },
            ]);
          const source = editOf ? await latestRecording(store, editOf) : undefined;
          if (editOf && (!source || source.spec.demo !== demo.id || !isEditSource(source.spec)))
            return problem(c, 400, [
              {
                path: 'editOf',
                message:
                  'editOf is a recorded recording of this demo with its capture and edit list',
              },
            ]);
          if (!editOf && demo.spec.app === 'service-app') {
            const target = await appTarget(demo.spec);
            if (target && !target.ok) return targetProblem(c, target);
            if (!deps.demoServiceApps?.signIn)
              return problem(
                c,
                409,
                [
                  {
                    path: 'service',
                    message: "the recorder signs in to a service's app only on the test tier",
                  },
                ],
                serviceAppSignInOffType,
              );
          }
          const unsourced = claimsWithoutSource(demo.spec.claims);
          if (!silent && unsourced.length > 0)
            return problem(
              c,
              409,
              unsourced.map((i) => ({
                path: `claims.${i}.source`,
                message: 'a claim needs a source',
              })),
              claimWithoutSourceType,
            );
          const wholeRetake =
            retakeOf !== undefined && new Set(retakeSteps ?? []).size === demo.spec.steps.length;
          if (upTo === undefined && !editOf && (!retakeOf || wholeRetake)) {
            const storyboard = await storyboardFor(demo.id, actorOf(g.principal));
            if (!storyboard.approved)
              return problem(
                c,
                409,
                [
                  {
                    path: 'storyboard',
                    message: `record a silent recording of every step of version ${demo.version}, or approve its storyboard, before a full recording`,
                  },
                ],
                storyboardNotApprovedType,
              );
          }
          if (mode === 'workflow')
            return problem(
              c,
              503,
              [{ path: 'recorder', message: 'recordings are made by the demos workflow' }],
              recorderNotSetUpType,
            );
          const id = crypto.randomUUID();
          try {
            const done = await audited(
              g.principal,
              'platform.demo.recording.start',
              reason,
              `demo-recording:${id}`,
              () =>
                one(async () => {
                  if (!(await latestDemo(store, demo.id)))
                    throw new DemoRefused('id', 'no such demo');
                  await refuseOpen(mode === 'job' ? undefined : demo.id);
                  const settings = await settingsOf(store);
                  const base: RecordingSpec = {
                    demo: demo.id,
                    demoVersion: demo.version,
                    genkiVersion: deps.appVersion ?? 'unknown',
                    status: 'queued',
                    steps: upTo ?? demo.spec.steps.length,
                    narrated: upTo === undefined,
                    ...(upTo === undefined ? { voice: demo.spec.voice ?? settings.voice } : {}),
                    startedAt: now().toISOString(),
                    files: [],
                    requestedBy: actorOf(g.principal),
                    ...(upTo !== undefined ? { upTo } : {}),
                    ...(costCapUsd !== undefined
                      ? { costCapUsd, requesterAdmitted: mayUseModels(g.principal) }
                      : {}),
                  };
                  const retake = (from: ConfigEntry<RecordingSpec>, steps: number[]) => {
                    const spec: RecordingSpec = {
                      ...base,
                      narrated: from.spec.narrated,
                      retakeOf: from.id,
                      retakeSteps: [...steps].sort((a, b) => a - b),
                    };
                    if (from.spec.voice) spec.voice = from.spec.voice;
                    else delete spec.voice;
                    return spec;
                  };
                  return appendVersion<RecordingSpec>(store, {
                    kind: recordingKind,
                    scope: platformScope,
                    id,
                    spec:
                      source && instruction
                        ? {
                            ...base,
                            demoVersion: source.spec.demoVersion,
                            steps: source.spec.steps,
                            narrated: source.spec.narrated,
                            ...(source.spec.voice ? { voice: source.spec.voice } : {}),
                            editOf: source.id,
                            instruction,
                          }
                        : retaken && retakeSteps
                          ? retake(retaken, retakeSteps)
                          : base,
                    deleted: false,
                    by: actorOf(g.principal),
                    reason,
                  });
                }),
            );
            try {
              await sendRecording?.(id);
            } catch {
              await one(async () => {
                const current = await latestRecording(store, id);
                if (current?.spec.status === 'queued')
                  await update(
                    current,
                    {
                      ...current.spec,
                      status: 'failed',
                      finishedAt: now().toISOString(),
                      failure: { step: 0, message: 'the recording could not be handed to the job' },
                    },
                    actorOf(g.principal),
                    'not queued',
                  );
              });
              return problem(
                c,
                503,
                [{ path: 'recorder', message: 'the recording could not be queued' }],
                recorderNotSetUpType,
              );
            }
            if (upTo === demo.spec.steps.length)
              await one(async () => {
                const approval = await latestStoryboard(store, demo.id);
                if (approval?.spec.demoVersion !== demo.version)
                  await appendVersion<StoryboardSpec>(store, {
                    kind: storyboardKind,
                    scope: platformScope,
                    id: demo.id,
                    spec: { demoVersion: demo.version },
                    deleted: false,
                    by: actorOf(g.principal),
                    reason,
                    ifVersion: approval?.version ?? 0,
                  });
              });
            c.header('genai-task', done.task);
            return c.json(recordingView(done.value), 202);
          } catch (error) {
            if (error instanceof DemoRefused && error.path === 'id') return problem(c, 404);
            if (error instanceof DemoRefused)
              return problem(
                c,
                409,
                [{ path: error.path, message: error.message }],
                recordingOpenType,
              );
            return conflictOr(c, error);
          }
        });

        app.post('/operator/recordings/:id/cancel', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const found = await latestRecording(store, c.req.param('id') ?? '');
          if (!found) return problem(c, 404);
          if (!isOpen(found.spec)) return finished(c);
          try {
            const done = await audited(
              g.principal,
              'platform.demo.recording.finish',
              reason,
              `demo-recording:${found.id}`,
              () =>
                one(async () => {
                  const current = (await latestRecording(store, found.id)) ?? found;
                  if (!isOpen(current.spec))
                    throw new DemoRefused('status', 'the recording has finished');
                  return update(
                    current,
                    {
                      ...current.spec,
                      status: 'cancelled',
                      finishedAt: now().toISOString(),
                      cancelledBy: actorOf(g.principal),
                    },
                    actorOf(g.principal),
                    reason,
                  );
                }),
            );
            c.header('genai-task', done.task);
            return c.json(recordingView(done.value));
          } catch (error) {
            if (error instanceof DemoRefused) return finished(c);
            return conflictOr(c, error);
          }
        });

        const settingsView = async () => {
          const entry = await latestSettings(store);
          const settings = await settingsOf(store);
          const sample = (await recordingsOf(store)).find(
            (r) =>
              r.spec.voice === settings.voice && r.spec.files.some((f) => f.name === 'sample.mp3'),
          );
          return {
            ...settings,
            version: entry?.version ?? 0,
            ...(entry ? { updatedBy: entry.by, updatedAt: entry.at } : {}),
            recorder: mode,
            ...(sample ? { sample: { recording: sample.id, file: 'sample.mp3' } } : {}),
          };
        };

        app.get('/operator/demo-settings', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          return c.json(await settingsView());
        });

        app.put('/operator/demo-settings', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const body = demoSettings.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const ifMatch = c.req.header('if-match')?.replace(/"/g, '');
          const expected = ifMatch === undefined ? undefined : Number(ifMatch);
          if (expected !== undefined && !Number.isInteger(expected))
            return problem(c, 400, [{ path: 'if-match', message: 'if-match is a version number' }]);
          try {
            const done = await audited(
              g.principal,
              'platform.demo.save',
              reason,
              'demo-settings',
              () =>
                one(() =>
                  appendVersion<DemoSettings>(store, {
                    kind: settingsKind,
                    scope: platformScope,
                    id: settingsId,
                    spec: body.data,
                    deleted: false,
                    by: actorOf(g.principal),
                    reason,
                    ...(expected !== undefined ? { ifVersion: expected } : {}),
                  }),
                ),
            );
            c.header('genai-task', done.task);
            return c.json(await settingsView());
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.get('/recorder/recordings', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          if (c.req.query('status') !== 'queued')
            return problem(c, 400, [{ path: 'status', message: 'status must be queued' }]);
          const live = new Set((await latestDemos(store)).map((d) => d.id));
          const data = (await recordingsOf(store))
            .filter((r) => r.spec.status === 'queued' && live.has(r.spec.demo))
            .reverse()
            .map((r) => ({
              id: r.id,
              demo: r.spec.demo,
              ...(r.spec.editOf
                ? { editOf: r.spec.editOf, instruction: r.spec.instruction ?? '' }
                : {}),
              ...(r.spec.retakeOf
                ? { retakeOf: r.spec.retakeOf, retakeSteps: r.spec.retakeSteps ?? [] }
                : {}),
            }));
          return c.json({ data });
        });

        app.get('/recorder/recordings/:id', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const found = await latestRecording(store, c.req.param('id') ?? '');
          if (!found) return problem(c, 404);
          const version = (await store.history(demoKind, platformScope, found.spec.demo)).find(
            (v) => v.version === found.spec.demoVersion,
          ) as ConfigEntry<DemoSpec> | undefined;
          if (!version) return problem(c, 404);
          const settings = await settingsOf(store);
          return c.json({
            ...recordingView(found),
            ...serviceAppView(await appTarget(version.spec)),
            demoSpec: version.spec,
            settings: {
              voice: settings.voice,
              viewport: settings.viewport,
              tenant: settings.tenant,
              login: settings.login,
            },
          });
        });

        app.post('/recorder/recordings/:id/app-session', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const found = await latestRecording(store, c.req.param('id') ?? '');
          if (!found) return problem(c, 404);
          if (found.spec.status !== 'running') return finished(c);
          const version = (await demoVersions(found.spec.demo)).find(
            (v) => v.version === found.spec.demoVersion,
          );
          if (!version || version.spec.app !== 'service-app' || !version.spec.service)
            return problem(c, 400, [
              { path: 'app', message: "only a recording of a service's app signs in to one" },
            ]);
          const target = await appTarget(version.spec);
          if (!target) return problem(c, 404);
          if (!target.ok) return targetProblem(c, target);
          const signIn = deps.demoServiceApps?.signIn;
          if (!signIn)
            return problem(
              c,
              409,
              [
                {
                  path: 'service',
                  message: "the recorder signs in to a service's app only on the test tier",
                },
              ],
              serviceAppSignInOffType,
            );
          const tenantOfDemos = (await settingsOf(store)).tenant ?? '';
          const service = version.spec.service;
          const done = await audited(
            principal,
            'platform.demo.app-session',
            storedSystemReason('demoRecorder'),
            `demo-recording:${found.id}`,
            async () =>
              signIn({
                tenant: tenantOfDemos,
                service,
                hostname: target.app.hostname,
                recording: found.id,
                demo: found.spec.demo,
                next: version.spec.path,
              }),
          );
          if (!done.value)
            return problem(
              c,
              409,
              [{ path: 'service', message: `${target.app.hostname} refused the recorder` }],
              serviceAppProblems['demo-service-not-hosted'],
            );
          c.header('cache-control', 'no-store');
          return c.json({
            hostname: target.app.hostname,
            origin: target.app.origin,
            signIn: done.value,
          });
        });

        app.get('/recorder/recordings/:id/files/:name', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const id = c.req.param('id') ?? '';
          const found = await latestRecording(store, id);
          const file = found?.spec.files.find((f) => f.name === c.req.param('name'));
          const edited = (await recordingsOf(store)).some(
            (r) => isOpen(r.spec) && (r.spec.editOf === id || r.spec.retakeOf === id),
          );
          if (!found || !file || found.spec.status !== 'recorded' || !edited)
            return problem(c, 404);
          const blob = await deps.blobs.get({
            tenant,
            path: recordingBlobPath(found.id, file.name),
          });
          if (!blob) return problem(c, 404);
          return c.body(blob.body as Uint8Array<ArrayBuffer>, 200, {
            'content-type': file.contentType,
            'content-length': String(blob.body.byteLength),
          });
        });

        app.post('/recorder/demos/:id/recordings', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const demo = await latestDemo(store, c.req.param('id') ?? '');
          if (!demo) return problem(c, 404);
          const body = recordingStart.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const claimed = body.data.recording
            ? await latestRecording(store, body.data.recording)
            : undefined;
          if (body.data.recording && (!claimed || claimed.spec.demo !== demo.id))
            return problem(c, 404);
          if (claimed && claimed.spec.status !== 'queued') return finished(c);
          const id = claimed?.id ?? crypto.randomUUID();
          const narrated = body.data.narrated && claimed?.spec.upTo === undefined;
          const spec: RecordingSpec = {
            ...(claimed?.spec ?? {
              demo: demo.id,
              demoVersion: demo.version,
              steps: demo.spec.steps.length,
              files: [],
            }),
            genkiVersion: body.data.genkiVersion,
            status: 'running',
            narrated,
            ...(narrated
              ? {
                  voice: claimed ? (claimed.spec.voice ?? demo.spec.voice) : demo.spec.voice,
                }
              : {}),
            startedAt: now().toISOString(),
          };
          if (!narrated) delete spec.voice;
          try {
            const done = await audited(
              principal,
              'platform.demo.recording.start',
              storedSystemReason('demoRecorder'),
              `demo-recording:${id}`,
              () =>
                one(async () => {
                  if (!(await latestDemo(store, demo.id)))
                    throw new DemoRefused('id', 'no such demo');
                  if (claimed) {
                    const current = (await latestRecording(store, id)) ?? claimed;
                    if (current.spec.status !== 'queued')
                      throw new DemoRefused('status', 'the recording has finished');
                    await refuseOpen(mode === 'job' ? undefined : demo.id, id);
                    return update(current, spec, `platform:${principal.subject}`, 'started');
                  }
                  await refuseOpen(mode === 'job' ? undefined : demo.id);
                  return appendVersion<RecordingSpec>(store, {
                    kind: recordingKind,
                    scope: platformScope,
                    id,
                    spec,
                    deleted: false,
                    by: `platform:${principal.subject}`,
                    reason: `recording of ${demo.id}`,
                  });
                }),
            );
            c.header('genai-task', done.task);
            return c.json(recordingView(done.value), 201);
          } catch (error) {
            if (error instanceof DemoRefused && error.path === 'recording')
              return problem(
                c,
                409,
                [{ path: error.path, message: error.message }],
                recordingOpenType,
              );
            if (error instanceof DemoRefused && error.path === 'id') return problem(c, 404);
            if (error instanceof DemoRefused) return finished(c);
            return conflictOr(c, error);
          }
        });

        app.put('/recorder/recordings/:id/files/:name', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const name = c.req.param('name') ?? '';
          const type = recordingFileType(name);
          if (!type) return problem(c, 404, [{ path: 'name', message: `no file ${name}` }]);
          const tooLarge = (ctx: Context) =>
            problem(
              ctx,
              413,
              [{ path: 'body', message: `${name} is at most ${type.maxBytes} bytes` }],
              fileTooLargeType,
            );
          if (Number(c.req.header('content-length')) > type.maxBytes) return tooLarge(c);
          const g = await running(c);
          if ('response' in g) return g.response;
          let answer: Response | undefined;
          const refused = await bodyLimit({ maxSize: type.maxBytes, onError: tooLarge })(
            c,
            async () => {
              const bytes = new Uint8Array(await c.req.arrayBuffer());
              if (bytes.byteLength === 0) {
                answer = problem(c, 400, [{ path: 'body', message: 'the file is empty' }]);
                return;
              }
              try {
                answer = await one(async () => {
                  const current = (await latestRecording(store, g.found.id)) ?? g.found;
                  if (current.spec.status !== 'running') return finished(c);
                  const info = await deps.blobs.put(
                    { tenant, path: recordingBlobPath(g.found.id, name) },
                    bytes,
                    type.contentType,
                  );
                  const file = { name, size: info.size, contentType: type.contentType };
                  await update(
                    current,
                    {
                      ...current.spec,
                      files: [...current.spec.files.filter((f) => f.name !== name), file],
                    },
                    `platform:${principal.subject}`,
                    `file ${name}`,
                  );
                  return c.json(file, 200);
                });
              } catch (error) {
                answer = conflictOr(c, error);
              }
            },
          );
          return refused ?? answer ?? problem(c, 400);
        });

        app.post('/recorder/recordings/:id/finish', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const g = await running(c);
          if ('response' in g) return g.response;
          const body = recordingFinish.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const { status, seconds, failure, costUsd, lines, sound } = body.data;
          if (status === 'recorded' && !g.found.spec.files.some((f) => f.name === 'demo.mp4'))
            return problem(c, 400, [
              { path: 'status', message: 'upload demo.mp4 before finishing as recorded' },
            ]);
          if (status === 'failed' && !failure)
            return problem(c, 400, [{ path: 'failure', message: 'a failed recording says why' }]);
          try {
            const done = await audited(
              principal,
              'platform.demo.recording.finish',
              storedSystemReason(status === 'failed' ? 'recordingFailed' : 'recordingRecorded'),
              `demo-recording:${g.found.id}`,
              () =>
                one(() =>
                  update(
                    g.found,
                    {
                      ...g.found.spec,
                      status,
                      finishedAt: now().toISOString(),
                      ...(seconds !== undefined ? { seconds } : {}),
                      ...(status === 'failed' && failure ? { failure } : {}),
                      ...(costUsd !== undefined ? { costUsd } : {}),
                      ...(lines?.length ? { lines } : {}),
                      ...(sound ? { sound } : {}),
                    },
                    `platform:${principal.subject}`,
                    status,
                  ),
                ),
            );
            c.header('genai-task', done.task);
            return c.json(recordingView(done.value));
          } catch (error) {
            return conflictOr(c, error);
          }
        });

        app.post('/operator/demo-drafts', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const body = demoDraftRequest.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const settings = await settingsOf(store);
          const current = body.data.demo ? await latestDemo(store, body.data.demo) : undefined;
          if (body.data.demo && !current) return problem(c, 404);
          const target = current ? undefined : await appTarget(body.data);
          if (target && !target.ok && target.problem.code !== 'demo-service-not-hosted')
            return targetProblem(c, target);
          const model = await demoWriterModel(mounted);
          if (model)
            return answerWithModel(
              c,
              mounted,
              g.principal,
              model,
              {
                ...body.data,
                ...(current ? { current: current.spec } : {}),
              },
              settings,
              now(),
            );
          const ruled = draftDemo(body.data, settings);
          const drafted = demoSpec.safeParse(
            current ? { ...current.spec, steps: ruled.steps } : ruled,
          );
          if (!drafted.success) return problem(c, 400, problemsOf(drafted.error));
          return c.json({ drafter: 'rules', spec: drafted.data });
        });

        const knownVoice = (c: Context) => demoVoiceOf(c.req.param('voice') ?? '');

        const sampleView = async (voice: (typeof demoVoices)[number]) => {
          const sample = await latestVoiceSample(store, voice.id);
          return {
            voice: voice.id,
            status: sample?.spec.status ?? 'none',
            needsApproval: voiceNeedsApproval(voice.id),
            ...(sample?.spec.costCapUsd !== undefined
              ? { costCapUsd: sample.spec.costCapUsd }
              : {}),
            ...(sample?.spec.costUsd !== undefined ? { costUsd: sample.spec.costUsd } : {}),
            ...(sample?.spec.failure ? { failure: sample.spec.failure } : {}),
          };
        };

        const saveSample = (
          current: ConfigEntry<VoiceSampleSpec> | undefined,
          spec: VoiceSampleSpec,
          by: string,
          reason: string,
        ) =>
          appendVersion<VoiceSampleSpec>(store, {
            kind: voiceSampleKind,
            scope: platformScope,
            id: spec.voice,
            spec,
            deleted: false,
            by,
            reason,
            ...(current ? { ifVersion: current.version } : {}),
          });

        app.get('/operator/demo-voices', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          return c.json({
            recorder: mode,
            data: await Promise.all(demoVoices.map(sampleView)),
          });
        });

        app.get('/operator/demo-voices/:voice/sample', async (c) => {
          const g = await viewer(c, mounted);
          if ('response' in g) return g.response;
          const voice = knownVoice(c);
          const sample = voice ? await latestVoiceSample(store, voice.id) : undefined;
          if (!voice || sample?.spec.status !== 'ready') return problem(c, 404);
          const blob = await deps.blobs.get({ tenant, path: voiceSampleBlobPath(voice.id) });
          if (!blob) return problem(c, 404);
          return c.body(blob.body as Uint8Array<ArrayBuffer>, 200, {
            'content-type': 'audio/mpeg',
            'content-length': String(blob.body.byteLength),
            'cache-control': 'private, max-age=300',
          });
        });

        app.post('/operator/demo-voices/:voice/sample', async (c) => {
          const g = await viewer(c, mounted, true);
          if ('response' in g) return g.response;
          const reason = changeReasonOf(c) ?? '';
          if (!isReasonLongEnough(reason))
            return problem(c, 400, [{ path: 'change-reason', message: reasonTooShort }]);
          const voice = knownVoice(c);
          if (!voice) return problem(c, 404);
          const body = voiceSampleRequest.safeParse(await c.req.json().catch(() => ({})));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const { costCapUsd } = body.data;
          if (costCapUsd === undefined && voiceNeedsApproval(voice.id))
            return problem(c, 400, [
              {
                path: 'costCapUsd',
                message: 'the voice is read by a model and needs costCapUsd, the approved cost',
              },
            ]);
          if (mode === 'workflow')
            return problem(
              c,
              503,
              [{ path: 'recorder', message: 'samples are made by the demo recorder' }],
              recorderNotSetUpType,
            );
          try {
            const done = await audited(
              g.principal,
              'platform.demo.recording.start',
              reason,
              `demo-voice-sample:${voice.id}`,
              () =>
                one(async () => {
                  const current = await latestVoiceSample(store, voice.id);
                  if (current && current.spec.status !== 'failed')
                    throw new DemoRefused('voice', `the voice has a ${current.spec.status} sample`);
                  if (mode === 'job') await refuseOpen(undefined);
                  return saveSample(
                    current,
                    {
                      voice: voice.id,
                      status: 'queued',
                      requestedBy: actorOf(g.principal),
                      requestedAt: now().toISOString(),
                      ...(costCapUsd !== undefined ? { costCapUsd } : {}),
                    },
                    actorOf(g.principal),
                    reason,
                  );
                }),
            );
            try {
              await sendRecording?.(`demo-voice-sample:${voice.id}`);
            } catch {
              await one(async () => {
                const current = await latestVoiceSample(store, voice.id);
                if (current?.spec.status === 'queued')
                  await saveSample(
                    current,
                    {
                      ...current.spec,
                      status: 'failed',
                      finishedAt: now().toISOString(),
                      failure: 'the sample could not be handed to the job',
                    },
                    actorOf(g.principal),
                    'not queued',
                  );
              });
              return problem(
                c,
                503,
                [{ path: 'recorder', message: 'the sample could not be queued' }],
                recorderNotSetUpType,
              );
            }
            c.header('genai-task', done.task);
            return c.json(await sampleView(voice), 202);
          } catch (error) {
            if (error instanceof DemoRefused)
              return problem(
                c,
                409,
                [{ path: error.path, message: error.message }],
                error.path === 'recording' ? recordingOpenType : voiceSampleExistsType,
              );
            return conflictOr(c, error);
          }
        });

        app.get('/recorder/voice-samples', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const status = c.req.query('status');
          if (status !== 'queued' && status !== 'missing')
            return problem(c, 400, [
              { path: 'status', message: 'status must be queued or missing' },
            ]);
          const samples = await Promise.all(
            demoVoices.map(async (v) => ({
              voice: v,
              sample: await latestVoiceSample(store, v.id),
            })),
          );
          const data =
            status === 'queued'
              ? samples
                  .flatMap(({ sample }) => (sample?.spec.status === 'queued' ? [sample] : []))
                  .sort((a, b) =>
                    (a.spec.requestedAt ?? '').localeCompare(b.spec.requestedAt ?? ''),
                  )
                  .map((sample) => ({
                    voice: sample.spec.voice,
                    ...(sample.spec.costCapUsd !== undefined
                      ? { costCapUsd: sample.spec.costCapUsd }
                      : {}),
                  }))
              : samples
                  .filter(({ voice, sample }) => !voiceNeedsApproval(voice.id) && !sample)
                  .map(({ voice }) => ({ voice: voice.id }));
          return c.json({ data });
        });

        app.put('/recorder/voice-samples/:voice', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const voice = knownVoice(c);
          if (!voice) return problem(c, 404);
          const cost = voiceSampleCost.optional().safeParse(c.req.query('costUsd'));
          if (!cost.success) return problem(c, 400, problemsOf(cost.error));
          const tooLarge = (ctx: Context) =>
            problem(
              ctx,
              413,
              [{ path: 'body', message: `a sample is at most ${voiceSampleMaxBytes} bytes` }],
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
              try {
                const done = await audited(
                  principal,
                  'platform.demo.recording.finish',
                  storedSystemReason('demoRecorder'),
                  `demo-voice-sample:${voice.id}`,
                  () =>
                    one(async () => {
                      const current = await latestVoiceSample(store, voice.id);
                      const requested = current?.spec.status === 'queued';
                      const free =
                        !voiceNeedsApproval(voice.id) && current?.spec.status !== 'ready';
                      if (!requested && !free)
                        throw new DemoRefused('voice', 'no sample of this voice was asked for');
                      const info = await deps.blobs.put(
                        { tenant, path: voiceSampleBlobPath(voice.id) },
                        bytes,
                        'audio/mpeg',
                      );
                      return saveSample(
                        current,
                        {
                          ...(requested && current ? current.spec : {}),
                          voice: voice.id,
                          status: 'ready',
                          size: info.size,
                          finishedAt: now().toISOString(),
                          ...(cost.data !== undefined ? { costUsd: cost.data } : {}),
                        },
                        `platform:${principal.subject}`,
                        'sample',
                      );
                    }),
                );
                c.header('genai-task', done.task);
                answer = c.json(await sampleView(voice));
              } catch (error) {
                answer =
                  error instanceof DemoRefused
                    ? problem(
                        c,
                        409,
                        [{ path: error.path, message: error.message }],
                        voiceSampleNotRequestedType,
                      )
                    : conflictOr(c, error);
              }
            },
          );
          return refused ?? answer ?? problem(c, 400);
        });

        app.post('/recorder/voice-samples/:voice/fail', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const voice = knownVoice(c);
          if (!voice) return problem(c, 404);
          const body = voiceSampleFailure.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          try {
            const done = await audited(
              principal,
              'platform.demo.recording.finish',
              storedSystemReason('demoRecorder'),
              `demo-voice-sample:${voice.id}`,
              () =>
                one(async () => {
                  const current = await latestVoiceSample(store, voice.id);
                  if (current?.spec.status !== 'queued')
                    throw new DemoRefused('voice', 'no sample of this voice is queued');
                  return saveSample(
                    current,
                    {
                      ...current.spec,
                      status: 'failed',
                      finishedAt: now().toISOString(),
                      failure: body.data.message,
                    },
                    `platform:${principal.subject}`,
                    'failed',
                  );
                }),
            );
            c.header('genai-task', done.task);
            return c.json(await sampleView(voice));
          } catch (error) {
            if (error instanceof DemoRefused) return finished(c);
            return conflictOr(c, error);
          }
        });

        documentDemoRoutes(app);
      },
    };
  };

export const demosModule: PlatformModuleFactory = createDemosModule();
