import {
  blockDataLimits,
  type BlockData,
  type BlockSourceData,
  type Event,
  type Part,
  type Task,
} from '@genai/contracts';
import { isInternalService } from '@genai/definitions';
import { piiCategories, redactText } from '@genai/guardrails';
import type { Context } from 'hono';
import { enterTenant } from './access.js';
import { originOf, serviceOrigin } from './draft-runner.js';
import { requireFlag } from './feature-flags.js';
import { problem } from './http.js';
import { t } from './i18n/index.js';
import { hidesInternalServices, isHiddenService } from './internal-services.js';
import { hiddenKeptTurns, keptTurnsIn } from './kept-turns.js';
import type { ModuleDeps, MountDeps, PlatformModuleFactory } from './platform-modules.js';

export const realAnswerWindowDays = 30;
export const realAnswerMax = 20;
const scanned = 500;
const sourcesMime = 'application/vnd.genai.sources+json';

export interface RealAnswer {
  task: string;
  at: string;
  data: BlockData;
}

type Data = Record<string, unknown>;

const record = (value: unknown): Data =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data) : {};

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim()
    ? redactText(value, piiCategories).slice(0, max)
    : undefined;

const isoDate = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:\d{2}))?$/;

const partsOf = (value: unknown): Part[] => (Array.isArray(value) ? (value as Part[]) : []);

const answerText = (parts: Part[]) =>
  parts
    .flatMap((p) => (p.body?.kind === 'text' && p.mime !== sourcesMime ? [p.body.text] : []))
    .join('');

const sourcesJson = (parts: Part[]) => {
  const part = parts.find((p) => p.mime === sourcesMime && p.body?.kind === 'json');
  return part?.body.kind === 'json' ? record(part.body.json) : {};
};

const webAddress = (value: unknown) => {
  const url = text(value, 2000);
  return url && /^https?:\/\/\S+$/i.test(url) ? url : undefined;
};

const sourceOf = (raw: unknown, i: number): BlockSourceData => {
  const s = record(raw);
  const headers = Array.isArray(s.headers) ? s.headers : [];
  const title = text(s.title, 500) ?? text(headers[0], 500) ?? text(s.document, 500);
  const url = webAddress(s.url);
  const documentType = text(s.documentType ?? s.document_type, 200);
  const publisher = text(s.publisher, 200);
  const date = text(s.publishedAt ?? s.published_at, 40);
  const publishedAt = date && isoDate.test(date) ? date : undefined;
  const excerpt = text(s.text, blockDataLimits.excerpt);
  return {
    index: i + 1,
    ...(title ? { title: title.replace(/^#+\s*/, '') } : {}),
    ...(url ? { url } : {}),
    ...(documentType ? { documentType } : {}),
    ...(publisher ? { publisher } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(excerpt ? { excerpt } : {}),
  };
};

const questionOf = (event: Event | undefined) => {
  const input = record(record(event?.data).input);
  const query = record(input.data).query;
  if (typeof query === 'string') return query;
  return answerText(partsOf(input.parts));
};

const erased = (event: Event | undefined) => record(event?.data).erased === true;

export const stageDataOf = (
  task: Task,
  events: Event[],
  serviceName: string,
): BlockData | undefined => {
  const input = events.find((e) => e.type === 'kernel.task.input');
  const result = events.findLast((e) => e.type === 'kernel.result');
  if (!result || erased(result) || erased(input)) return undefined;
  if (events.some((e) => e.type === 'kernel.notice' && erased(e))) return undefined;
  const parts = partsOf(result.data);
  const answer = text(answerText(parts), blockDataLimits.text);
  if (!answer) return undefined;
  const json = sourcesJson(parts);
  if (record(json.clarification).question !== undefined) return undefined;
  const sources = (Array.isArray(json.sources) ? json.sources : [])
    .slice(0, blockDataLimits.sources)
    .map(sourceOf);
  const question = text(questionOf(input), blockDataLimits.text);
  const data: BlockData = {
    service: { name: text(serviceName, 500) ?? '' },
    ...(question ? { question: { text: question } } : {}),
    answer: {
      status: 'done',
      text: answer,
      createdAt: task.endedAt ?? task.createdAt,
      ...(json.insufficient === true ? { noAnswer: true } : {}),
    },
    ...(sources.length ? { sources } : {}),
  };
  return data;
};

const limitOf = (raw: string | undefined) => {
  if (raw === undefined) return 5;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= realAnswerMax ? n : undefined;
};

const recentTasks = async (deps: ModuleDeps, tenant: string, since: string) => {
  if (deps.tasks.envelopes) return deps.tasks.envelopes(tenant, { since, limit: scanned });
  const rows = (await deps.tasks.all(tenant))
    .filter((r) => r.at >= since)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, scanned);
  return (await Promise.all(rows.map((r) => deps.task(r.task)))).filter(
    (found): found is Task => found !== undefined,
  );
};

const eventsOf = async (deps: ModuleDeps, task: string) => {
  const out: Event[] = [];
  for await (const e of deps.events(task)) out.push(e);
  return out;
};

export const createRealAnswersModule =
  (options: { now?: () => Date } = {}): PlatformModuleFactory =>
  (deps) => {
    const now = options.now ?? (() => new Date());
    return {
      id: 'real-answers',
      mount: (app, mounted: MountDeps) => {
        const studio = requireFlag(mounted, 'blockStudio');
        app.get('/tenants/:tenant/services/:service/real-answers', studio, async (c: Context) => {
          const principal = await mounted.authenticate(c.req.raw);
          if (!principal) return problem(c, 401, t('problems.unauthorized'));
          const tenant = c.req.param('tenant') ?? '';
          const service = c.req.param('service') ?? '';
          const entered = enterTenant(c, mounted.access, principal, tenant, 'manage-services');
          if ('response' in entered) return entered.response;
          const limit = limitOf(c.req.query('limit'));
          if (limit === undefined)
            return problem(c, 400, t('problems.invalidRequest'), {
              errors: [
                { path: 'limit', message: t('problems.realAnswersLimit', { max: realAnswerMax }) },
              ],
            });
          const definition = await deps.definitions.get('Service', tenant, service);
          if (
            !definition ||
            (hidesInternalServices() && isInternalService(definition.definition)) ||
            (await isHiddenService(deps.definitions, tenant, service))
          )
            return problem(c, 404, t('problems.realAnswersServiceNotFound'));
          const name =
            (definition.definition as { metadata?: { name?: string } }).metadata?.name ?? service;
          const capabilities = new Set(
            (await deps.definitions.capabilities())
              .filter((x) => x.service.tenant === tenant && x.service.id === service)
              .map((x) => x.capability.descriptor.id),
          );
          const since = new Date(now().getTime() - realAnswerWindowDays * 86_400_000).toISOString();
          const candidates = (await recentTasks(deps, tenant, since))
            .filter(
              (task) =>
                task.tenant === tenant &&
                task.owner === tenant &&
                task.status === 'completed' &&
                task.createdAt >= since &&
                originOf(task.service.capability.id) === serviceOrigin &&
                capabilities.has(task.service.capability.id.replace(/@\d+$/, '')),
            )
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          // A run that read a person's kept document is shown only to whom may read it (ADR 0077).
          const allCapabilities = await deps.definitions.capabilities();
          const hidden = await hiddenKeptTurns(keptTurnsIn(deps.kept), principal, candidates, {
            managesServices: true,
            configOf: (id) =>
              allCapabilities.find((x) => x.capability.descriptor.id === id)?.capability.config,
          });
          const data: RealAnswer[] = [];
          for (const task of candidates.filter((x) => !hidden.has(x.id))) {
            if (data.length >= limit) break;
            const stage = stageDataOf(task, await eventsOf(deps, task.id), name);
            if (stage)
              data.push({ task: task.id, at: task.endedAt ?? task.createdAt, data: stage });
          }
          return c.json({ service: { id: service, name }, days: realAnswerWindowDays, data });
        });
      },
    };
  };

export const realAnswersModule = createRealAnswersModule();
