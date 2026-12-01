import { latestUsdNok, withModelAdmission } from '@genai/composition';
import {
  pricedUsage,
  unitPricesFor,
  type Principal,
  type PrincipalKind,
  type UnitPrices,
} from '@genai/contracts';
import { notAdmittedMessage } from '@genai/kernel';
import { demoCutMime, demoCutMaxAnswerTokens } from '@genai/strategy-builder';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { isWorkload } from './binder-token.js';
import { appendVersion, platformScope, serialized, type ConfigEntry } from './config-store.js';
import { directorRequest, maxDirectorBodyBytes, type DirectorRequest } from './demo-cut-request.js';
import { fileTooLargeType, recorderKeyType, recordingFinishedType } from './demo-routes.js';
import {
  isOpen,
  isRecorderKey,
  latestRecording,
  problemsOf,
  recorderPrincipal,
  type DemoProblem,
} from './demos.js';
import { documentDemoCutRoutes } from './openapi/demo-cut.js';
import type { MountDeps, PlatformModuleFactory } from './platform-modules.js';
import {
  defaultModelOf,
  demoCutServiceId,
  platformService,
  runPlatformService,
  runsPlatformServices,
} from './platform-services.js';

export const demoDirectAction = 'platform.demo.draft';
export const directorSpendKind = 'demo-director-spend';

export const noCostCapType = 'urn:genai:problem:no-cost-cap';
export const costCapReachedType = 'urn:genai:problem:cost-cap-reached';
export const directorNotSetUpType = 'urn:genai:problem:director-not-set-up';
export const directorFailedType = 'urn:genai:problem:director-failed';
export const requesterNotAdmittedType = 'urn:genai:problem:requester-not-admitted';

export const imageTokenCeiling = 1600;
export const minAnswerTokens = 4000;
const charsPerToken = 3;

export {
  directorRequest,
  maxDirectorBodyBytes,
  maxDirectorImageBytes,
  maxDirectorImages,
  type DirectorRequest,
} from './demo-cut-request.js';

export interface DirectorSpend {
  costUsd: number;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

const titles = {
  400: 'Invalid request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  413: 'Payload too large',
  502: 'Bad gateway',
  503: 'Service unavailable',
} as const;

type Status = keyof typeof titles;

const problem = (
  c: Context,
  status: Status,
  errors: DemoProblem[] = [],
  type = 'about:blank',
  extra: Record<string, unknown> = {},
) =>
  c.json({ type, title: titles[status], status, errors, ...extra }, status, {
    'content-type': 'application/problem+json',
  });

/** Reads an actor written by `actorOf` back into a principal, without rights of its own. */
export const actorPrincipal = (actor: string, tenant: string): Principal | undefined => {
  if (actor.startsWith('platform:'))
    return { kind: 'workload', issuer: 'platform', subject: actor.slice(9), tenant };
  const first = actor.indexOf(':');
  const last = actor.lastIndexOf(':');
  if (first <= 0 || last <= first || last === actor.length - 1) return undefined;
  const kind = actor.slice(0, first) as PrincipalKind;
  const kinds: PrincipalKind[] = ['employee', 'operator', 'agency-system', 'vendor-system'];
  if (!kinds.includes(kind)) return undefined;
  return { kind, issuer: actor.slice(first + 1, last), subject: actor.slice(last + 1), tenant };
};

export const inputTokenCeiling = (parts: DirectorRequest['parts'], system: number) =>
  Math.ceil(
    (system + parts.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0)) /
      charsPerToken,
  ) +
  parts.filter((p) => p.type === 'image').length * imageTokenCeiling;

const tokenPrices = (prices: UnitPrices | undefined) => {
  const input = prices?.['input-token'];
  const output = prices?.['output-token'];
  return input !== undefined && output !== undefined ? { input, output } : undefined;
};

export interface DemoCutOptions {
  now?: () => Date;
  /** The catalogue's prices; the platform's own when left out. */
  prices?: Record<string, unknown>;
}

export const createDemoCutModule =
  (options: DemoCutOptions = {}): PlatformModuleFactory =>
  (deps) => {
    const now = options.now ?? (() => new Date());
    const store = deps.configEntries;
    const tenant = deps.platformTenant;
    const one = serialized();
    const reserved = new Map<string, number>();

    const recorder = async (c: Context) =>
      isRecorderKey(c.req.header('x-recorder-key'), deps.demoRecorderKeyDigest) ||
      (await isWorkload(deps.demoRecorderTrust, c.req.header('authorization')))
        ? recorderPrincipal(tenant)
        : undefined;

    const spendOf = async (recording: string) => {
      const entry = (await store.history(directorSpendKind, platformScope, recording)).at(-1) as
        ConfigEntry<DirectorSpend> | undefined;
      return entry?.spec ?? { costUsd: 0, calls: 0, inputTokens: 0, outputTokens: 0 };
    };

    const addSpend = (recording: string, call: Omit<DirectorSpend, 'calls'>) =>
      one(async () => {
        const before = await spendOf(recording);
        await appendVersion<DirectorSpend>(store, {
          kind: directorSpendKind,
          scope: platformScope,
          id: recording,
          spec: {
            costUsd: before.costUsd + call.costUsd,
            calls: before.calls + 1,
            inputTokens: before.inputTokens + call.inputTokens,
            outputTokens: before.outputTokens + call.outputTokens,
          },
          deleted: false,
          by: 'platform:recorder',
          reason: 'a director call',
          at: now().toISOString(),
        });
      });

    const setUp = async (mounted: MountDeps) => {
      const service = await platformService(mounted, demoCutServiceId);
      const model = defaultModelOf(service);
      if (!service || !model) return undefined;
      if (!mounted.models.describe().some((m) => m.id === model)) return undefined;
      if (!runsPlatformServices(mounted, model)) return undefined;
      const units = unitPricesFor((options.prices ?? mounted.prices)[model], 'chat');
      const prices = tokenPrices(units);
      const rate = (await latestUsdNok(store).catch(() => undefined))?.rate;
      if (!units || !prices || !rate) return undefined;
      const config = (service.definition as { spec?: { strategy?: { config?: unknown } } }).spec
        ?.strategy?.config as Record<string, string> | undefined;
      const system = Object.values(config ?? {})
        .map((file) => service.files[file]?.length ?? 0)
        .reduce((a, b) => Math.max(a, b), 0);
      return { model, units, prices, rate, system };
    };

    return {
      id: 'demo-cut',
      mount: (app, mounted) => {
        app.post('/recorder/recordings/:id/director', async (c) => {
          const principal = await recorder(c);
          if (!principal) return problem(c, 401, [], recorderKeyType);
          const tooLarge = (ctx: Context) =>
            problem(
              ctx,
              413,
              [
                {
                  path: 'body',
                  message: `a director call is at most ${maxDirectorBodyBytes} bytes`,
                },
              ],
              fileTooLargeType,
            );
          if (Number(c.req.header('content-length')) > maxDirectorBodyBytes) return tooLarge(c);
          let answer: Response | undefined;
          const refused = await bodyLimit({ maxSize: maxDirectorBodyBytes, onError: tooLarge })(
            c,
            async () => {
              answer = await direct(c, mounted, principal);
            },
          );
          return refused ?? answer ?? problem(c, 400);
        });

        const direct = async (c: Context, mounted: MountDeps, recorderAs: Principal) => {
          const body = directorRequest.safeParse(await c.req.json().catch(() => undefined));
          if (!body.success) return problem(c, 400, problemsOf(body.error));
          const id = c.req.param('id') ?? '';
          const recording = await latestRecording(store, id);
          if (!recording) return problem(c, 404);
          if (!isOpen(recording.spec))
            return problem(
              c,
              409,
              [{ path: 'status', message: 'the recording has finished' }],
              recordingFinishedType,
            );
          const cap = recording.spec.costCapUsd;
          const requester = recording.spec.requestedBy
            ? actorPrincipal(recording.spec.requestedBy, tenant)
            : undefined;
          if (cap === undefined || !requester)
            return problem(
              c,
              409,
              [
                {
                  path: 'costCapUsd',
                  message:
                    'the recording has no approved cost cap from the person who asked for it',
                },
              ],
              noCostCapType,
            );
          const ready = await setUp(mounted);
          if (!ready)
            return problem(
              c,
              503,
              [
                {
                  path: 'model',
                  message: 'the director service, its model or its prices are not set up',
                },
              ],
              directorNotSetUpType,
            );
          const { model, units, prices, rate } = ready;
          const usdOf = (input: number, output: number) =>
            (input * prices.input + output * prices.output) / rate;

          const inputTokens = inputTokenCeiling(body.data.parts, ready.system);
          const reservation = await one(async () => {
            const spent = (await spendOf(id)).costUsd + (reserved.get(id) ?? 0);
            const left = cap - Math.max(body.data.spentUsd ?? 0, spent);
            const inputUsd = usdOf(inputTokens, 0);
            const answerTokens = Math.min(
              demoCutMaxAnswerTokens,
              Math.floor(((left - inputUsd) * rate) / prices.output),
            );
            if (answerTokens < minAnswerTokens) return { left };
            const worst = usdOf(inputTokens, answerTokens);
            reserved.set(id, (reserved.get(id) ?? 0) + worst);
            return { left, answerTokens, worst };
          });
          if (reservation.answerTokens === undefined)
            return problem(
              c,
              409,
              [
                {
                  path: 'costCapUsd',
                  message: `the next director call could cost more than the ${Math.max(0, reservation.left).toFixed(2)} USD left of the cap`,
                },
              ],
              costCapReachedType,
              { leftUsd: Math.max(0, reservation.left) },
            );
          const { answerTokens, worst, left } = reservation;

          const system: Principal = {
            kind: 'agency-system',
            issuer: 'platform',
            subject: demoCutServiceId,
            tenant,
            scopes: ['legacy:query'],
            actor: requester,
          };
          const cutter = recording.spec.requesterAdmitted ? withModelAdmission(system) : system;
          try {
            const { value } = await mounted.admin.within(
              { ...recorderAs, actor: requester },
              demoDirectAction,
              {
                tenant,
                reason: 'Klipper demofilmen innenfor den godkjente kostnadsgrensen',
                target: `demo-recording:${id}`,
              },
              async () => {
                const outcome = await runPlatformService(mounted, {
                  principal: cutter,
                  tenant,
                  service: demoCutServiceId,
                  model,
                  data: { task: body.data.task, parts: body.data.parts },
                  budget: {
                    outputTokens: answerTokens,
                    costMicroNok: Math.floor(left * rate * 1_000_000),
                  },
                });
                const usage = outcome?.ok
                  ? outcome.usage
                  : outcome?.task
                    ? ((await mounted.task(outcome.task))?.usage ?? {})
                    : {};
                const tokens = {
                  inputTokens: usage.inputTokens ?? 0,
                  outputTokens: usage.outputTokens ?? 0,
                };
                const costUsd = (pricedUsage(tokens, units).costMicroNok ?? 0) / 1_000_000 / rate;
                if (tokens.inputTokens || tokens.outputTokens)
                  await addSpend(id, { costUsd, ...tokens });
                const part = outcome?.ok
                  ? outcome.parts.find((p) => p.mime === demoCutMime)
                  : undefined;
                const text =
                  part?.body.kind === 'json'
                    ? (part.body.json as { text?: unknown }).text
                    : undefined;
                const result = {
                  ok: typeof text === 'string',
                  notAdmitted:
                    outcome?.ok === false &&
                    outcome.errors.some((e) => e.message === notAdmittedMessage),
                  text: typeof text === 'string' ? text : '',
                  usage: tokens,
                  costUsd,
                };
                return {
                  value: result,
                  target: `demo-recording:${id}`,
                  audit: {
                    model,
                    task: body.data.task,
                    outcome: result.ok
                      ? 'answered'
                      : ((outcome?.ok === false ? outcome.code : undefined) ?? 'failed'),
                    inputTokens: tokens.inputTokens,
                    outputTokens: tokens.outputTokens,
                    costUsd,
                    ...(outcome?.task ? { run: outcome.task } : {}),
                  },
                };
              },
            );
            const spent = await spendOf(id);
            const leftUsd = Math.max(0, cap - Math.max(body.data.spentUsd ?? 0, spent.costUsd));
            if (value.notAdmitted)
              return problem(
                c,
                403,
                [
                  {
                    path: 'requestedBy',
                    message:
                      'the person who approved the cost cap could not use models in this environment when they did',
                  },
                ],
                requesterNotAdmittedType,
              );
            if (!value.ok)
              return problem(
                c,
                502,
                [{ path: 'model', message: 'the director did not answer' }],
                directorFailedType,
                { usage: value.usage, costUsd: value.costUsd, leftUsd },
              );
            return c.json({
              text: value.text,
              usage: value.usage,
              costUsd: value.costUsd,
              leftUsd,
            });
          } finally {
            await one(async () => {
              const still = (reserved.get(id) ?? 0) - worst;
              if (still > 1e-9) reserved.set(id, still);
              else reserved.delete(id);
            });
          }
        };

        documentDemoCutRoutes(app);
      },
    };
  };

export const demoCutModule: PlatformModuleFactory = createDemoCutModule();
