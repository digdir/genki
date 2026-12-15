import {
  defaultRetentionDays,
  fail,
  HttpError,
  memoryLimits,
  environmentOf,
  ownerOf,
  readBody,
  remembersOnePerson,
  type AboutYou,
  type ConversationAuthenticator,
  type ConversationCaller,
  type MemoryAction,
  type MemoryEvent,
  type MemoryOwner,
  type ServiceMemory,
  type UserMemory,
  type UserMemoryStore,
} from '@genai/conversations';
import type { Principal } from '@genai/contracts';
import type { DefinitionStore } from '@genai/definitions';
import {
  applyRules,
  findPii,
  inlineRule,
  parseGuardrails,
  type CustomRule,
  type PiiCategory,
} from '@genai/guardrails';
import { Hono, type Context } from 'hono';
import { enterTenant } from './access.js';
import { changeReasonOf, isReasonLongEnough, problem, reasonTooShort } from './http.js';
import { seeingInternalServices } from './internal-services.js';
import {
  pointerOf,
  productionEnvironment,
  type EnvironmentPointers,
} from './service-environments.js';
import type { PlatformModuleFactory } from './platform-modules.js';
import { rightRefused } from './rights.js';

export const memoryOffCode = 'memory_off';

/** What the service's definition says memory may do, and what the writer needs of it. */
export interface MemorySetting extends ServiceMemory {
  residency?: string;
  pii?: readonly PiiCategory[];
  refusesPii?: readonly PiiCategory[];
  rules?: CustomRule[];
}

const objectOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const settingIn = (definition: unknown): MemorySetting | undefined => {
  const spec = objectOf(objectOf(definition).spec);
  if (spec.memory === undefined) return undefined;
  const memory = objectOf(spec.memory);
  const days = memory.retentionDays;
  let pii: readonly PiiCategory[] | undefined;
  let refusesPii: readonly PiiCategory[] | undefined;
  let rules: CustomRule[] = [];
  try {
    const guardrails = parseGuardrails(spec.guardrails);
    pii = guardrails.piiBeforeModel?.categories;
    if (guardrails.piiBeforeModel?.action === 'refuse') refusesPii = pii;
    rules = (guardrails.customRules ?? []).flatMap((entry) => {
      const rule = inlineRule(entry);
      return rule && (rule.kind === 'regex' || rule.kind === 'denylist') ? [rule] : [];
    });
  } catch {
    pii = undefined;
  }
  const residency = objectOf(spec.model).residency;
  return {
    about: memory.about !== false,
    learn: memory.learn !== false,
    retentionDays:
      typeof days === 'number' && Number.isInteger(days) && days > 0 ? days : defaultRetentionDays,
    ...(typeof memory.model === 'string' ? { model: memory.model } : {}),
    ...(typeof residency === 'string' ? { residency } : {}),
    ...(pii ? { pii } : {}),
    ...(refusesPii ? { refusesPii } : {}),
    ...(rules.length > 0 ? { rules } : {}),
  };
};

export type EnvironmentsOf = (tenant: string, service: string) => Promise<EnvironmentPointers>;

const versionsInUse = async (
  definitions: Pick<DefinitionStore, 'get'>,
  environments: EnvironmentsOf,
  tenant: string,
  service: string,
  names?: string[],
) => {
  const pointers = await environments(tenant, service);
  const chosen = (names ?? Object.keys(pointers)).flatMap((name) => {
    const pointer = pointerOf(pointers, name);
    return pointer ? [pointer.version] : [];
  });
  return Promise.all(
    [...new Set(chosen)].map((version) =>
      seeingInternalServices(() => definitions.get('Service', tenant, service, version)),
    ),
  );
};

/** `spec.memory` of the version the environment runs (prod unless named); undefined when it has none. */
export const serviceMemoryOf =
  (definitions: Pick<DefinitionStore, 'get'>, environments: EnvironmentsOf) =>
  async (
    tenant: string,
    service: string,
    environment: string = productionEnvironment,
  ): Promise<MemorySetting | undefined> => {
    const [found] = await versionsInUse(definitions, environments, tenant, service, [environment]);
    return settingIn(found?.definition);
  };

/** For the nightly sweep: memory stays while any environment runs a version with `spec.memory`. */
export const serviceMemoryInUse =
  (definitions: Pick<DefinitionStore, 'get'>, environments: EnvironmentsOf) =>
  async (tenant: string, service: string): Promise<MemorySetting | undefined> => {
    const settings = (await versionsInUse(definitions, environments, tenant, service)).flatMap(
      (found) => {
        const setting = settingIn(found?.definition);
        return setting ? [setting] : [];
      },
    );
    return settings.sort((a, b) => b.retentionDays - a.retentionDays)[0];
  };

const noModelRules = {
  judge: () => Promise.reject(new Error('no model rules here')),
  external: () => Promise.reject(new Error('no model rules here')),
};

/** What the service's own PII refusal, regex and denylist input rules would refuse. */
export const refusedByService = async (setting: MemorySetting, text: string) =>
  (setting.refusesPii?.length ? findPii(text, setting.refusesPii).length > 0 : false) ||
  (setting.rules?.length
    ? (await applyRules(setting.rules, 'input', text, noModelRules)).refused
    : false);

export interface UserMemoryRoutesOptions {
  store: UserMemoryStore;
  auth: ConversationAuthenticator;
  settingOf(
    tenant: string,
    service: string,
    environment?: string,
  ): Promise<MemorySetting | undefined>;
  mayUse?(caller: ConversationCaller, service: string): Promise<boolean>;
  environmentFor?(
    caller: ConversationCaller,
    request: Request,
    service: string,
  ): Promise<{ ok: boolean; name?: string }>;
  onEvent?: (event: MemoryEvent) => Promise<void>;
  guestEnded?: (principal: Principal) => Promise<boolean>;
}

const memoryOff = () =>
  new HttpError(404, 'Memory is off for this service', undefined, memoryOffCode);
const notFound = () => new HttpError(404, 'Memory not found', undefined, 'memory_not_found');

const accepted = async (setting: MemorySetting, texts: (string | undefined)[]) => {
  const text = texts.filter(Boolean).join('\n');
  if (text && (await refusedByService(setting, text)))
    throw new HttpError(400, 'The service does not accept this text', undefined, 'memory_refused');
};

const invalid = (name: string, max: number) =>
  new HttpError(400, `The ${name} must be at most ${max} characters`, undefined, 'invalid_length');

const optionalText = (value: unknown, name: string, max: number) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `Invalid parameter value: ${name}`);
  const text = value.trim();
  if (text.length > max) throw invalid(name, max);
  return text || undefined;
};

const aboutFields = new Set(['role', 'subjects', 'note']);

export const aboutOf = (body: Record<string, unknown>): AboutYou => {
  const unknown = Object.keys(body).filter((key) => !aboutFields.has(key));
  if (unknown.length > 0)
    throw new HttpError(400, `Unknown field: ${unknown.join(', ')}`, undefined, 'unknown_field');
  const role = optionalText(body.role, 'role', memoryLimits.role);
  const note = optionalText(body.note, 'note', memoryLimits.note);
  let subjects: string[] | undefined;
  if (body.subjects !== undefined && body.subjects !== null) {
    if (!Array.isArray(body.subjects))
      throw new HttpError(400, 'Invalid parameter value: subjects');
    const given = body.subjects.map((s) => optionalText(s, 'subject', memoryLimits.subject));
    subjects = [...new Set(given.filter((s): s is string => s !== undefined))];
    if (subjects.length > memoryLimits.subjects)
      throw new HttpError(
        400,
        `At most ${memoryLimits.subjects} subjects`,
        undefined,
        'too_many_subjects',
      );
  }
  return {
    ...(role ? { role } : {}),
    ...(subjects?.length ? { subjects } : {}),
    ...(note ? { note } : {}),
  };
};

const publicMemory = (m: UserMemory) => ({
  id: m.id,
  text: m.text,
  project: m.project ?? null,
  thread: m.thread ?? null,
  task: m.task ?? null,
  created: m.created,
  updated: m.updated,
  lastUsed: m.lastUsed,
});

/** The hosted assistant's «Om deg» and «Dette husker assistenten», always the caller's own. */
export const userMemoryRoutes = ({
  store,
  auth,
  settingOf,
  mayUse,
  environmentFor,
  onEvent,
  guestEnded,
}: UserMemoryRoutesOptions) => {
  const app = new Hono();

  const keptOnlyForPresent = async (who: { principal: Principal; owner: MemoryOwner }) => {
    if (!(await guestEnded?.(who.principal))) return;
    await store.clear(who.owner);
    throw new HttpError(403, 'You no longer have access to this app', undefined, 'guest_ended');
  };

  const holdsMemory = async (owner: MemoryOwner) =>
    (await store.list(owner)).length > 0 ||
    Object.keys((await store.profile(owner)).about).length > 0;

  const reader = async (c: Context) => {
    const found = await auth.authenticate(c.req.raw);
    if (!found) throw new HttpError(401, 'Unauthorized');
    const service = c.req.query('service')?.trim() ?? '';
    if (!service) throw new HttpError(400, 'Give the service', undefined, 'invalid_request');
    const { owner } = ownerOf(found, c.req.raw);
    if (!remembersOnePerson(found, c.req.raw)) throw memoryOff();
    if (mayUse && !(await mayUse(found, service))) throw memoryOff();
    const place = environmentFor
      ? await environmentFor(found, c.req.raw, service)
      : { ok: true, name: environmentOf(c.req.raw) };
    if (!place.ok) throw memoryOff();
    const setting = await settingOf(owner.tenant, service, place.name);
    const mine: MemoryOwner = { ...owner, service };
    if (!setting && !(await holdsMemory(mine))) throw memoryOff();
    return { principal: found.principal, owner: mine, setting };
  };

  const caller = async (c: Context) => {
    const who = await reader(c);
    if (!who.setting) throw memoryOff();
    return { ...who, setting: who.setting };
  };

  const record = (
    who: { principal: Principal; owner: MemoryOwner },
    action: MemoryAction,
    extra: { memory?: string; count?: number } = {},
  ) =>
    onEvent?.({
      action,
      principal: who.principal,
      tenant: who.owner.tenant,
      service: who.owner.service,
      ...extra,
    });

  app.get('/api/memory', async (c) => {
    try {
      const { owner, setting } = await reader(c);
      const profile = await store.profile(owner);
      const memories = await store.list(owner);
      return c.json({
        service: owner.service,
        offers: { about: setting?.about ?? false, learn: setting?.learn ?? false },
        about: profile.about,
        remember: (setting?.learn ?? false) && profile.remember,
        retentionDays: setting?.retentionDays ?? defaultRetentionDays,
        memories: memories.map(publicMemory),
      });
    } catch (error) {
      return fail(c, error, 'Failed to read memory');
    }
  });

  app.put('/api/memory/about', async (c) => {
    try {
      const who = await caller(c);
      if (!who.setting.about) throw memoryOff();
      const about = aboutOf(await readBody(c));
      await accepted(who.setting, [about.role, ...(about.subjects ?? []), about.note]);
      const saved = await store.saveProfile(who.owner, { about });
      await keptOnlyForPresent(who);
      await record(who, 'about-changed');
      return c.json({ about: saved.about });
    } catch (error) {
      return fail(c, error, 'Failed to save about you');
    }
  });

  app.put('/api/memory/settings', async (c) => {
    try {
      const who = await caller(c);
      if (!who.setting.learn) throw memoryOff();
      const body = await readBody(c);
      if (typeof body.remember !== 'boolean' || Object.keys(body).length !== 1)
        throw new HttpError(400, 'Give remember as true or false', undefined, 'invalid_request');
      const saved = await store.saveProfile(who.owner, { remember: body.remember });
      await keptOnlyForPresent(who);
      await record(who, 'setting-changed');
      return c.json({ remember: saved.remember });
    } catch (error) {
      return fail(c, error, 'Failed to save the setting');
    }
  });

  app.patch('/api/memory/:id', async (c) => {
    try {
      const who = await caller(c);
      if (!who.setting.learn) throw memoryOff();
      const body = await readBody(c);
      const text = optionalText(body.text, 'text', memoryLimits.text);
      if (!text || Object.keys(body).length !== 1)
        throw new HttpError(400, 'Give the text', undefined, 'invalid_request');
      await accepted(who.setting, [text]);
      const changed = await store.update(who.owner, c.req.param('id'), text);
      await keptOnlyForPresent(who);
      if (!changed) throw notFound();
      await record(who, 'changed', { memory: changed.id });
      return c.json({ memory: publicMemory(changed) });
    } catch (error) {
      return fail(c, error, 'Failed to change the memory');
    }
  });

  app.delete('/api/memory/:id', async (c) => {
    try {
      const who = await reader(c);
      const id = c.req.param('id');
      if (!(await store.forget(who.owner, id))) throw notFound();
      await record(who, 'forgotten', { memory: id });
      return c.json({ success: true });
    } catch (error) {
      return fail(c, error, 'Failed to forget the memory');
    }
  });

  app.delete('/api/memory', async (c) => {
    try {
      const who = await reader(c);
      const forgotten = await store.clear(who.owner);
      await record(who, 'cleared', { count: forgotten });
      return c.json({ success: true, forgotten });
    } catch (error) {
      return fail(c, error, 'Failed to forget everything');
    }
  });

  return app;
};

export const serviceMemoryClearedAction = 'platform.service.memory-cleared';

/** «Slett alle minner» for the owner: every login's memory in the service, audited with a reason. */
export const createServiceMemoryModule =
  (input: { store: UserMemoryStore }): PlatformModuleFactory =>
  (deps) => ({
    id: 'service-memory',
    handlers: {
      [serviceMemoryClearedAction]: async (data, principal) => {
        const tenant = data.tenant;
        const service = String(data.id ?? '');
        const target = `service:${tenant}/${service}`;
        if (principal.tenant !== tenant)
          return {
            ok: false,
            target,
            errors: [{ path: 'principal', message: 'only the tenant clears its services' }],
          };
        const versions = await seeingInternalServices(() =>
          deps.definitions.versions('Service', tenant, service),
        );
        if (versions.length === 0)
          return { ok: false, target, errors: [{ path: 'id', message: `no service ${service}` }] };
        const cleared = await input.store.clearService(tenant, service);
        return { ok: true, value: { cleared }, target, audit: { cleared } };
      },
    },
    mount: (app, mounted) => {
      app.delete('/tenants/:tenant/services/:id/memory', async (c) => {
        const principal = await mounted.authenticate(c.req.raw);
        if (!principal) return problem(c, 401, 'Unauthorized');
        const tenant = c.req.param('tenant') ?? '';
        const entered = enterTenant(c, mounted.access, principal, tenant, 'manage-services');
        if ('response' in entered) return entered.response;
        const reason = changeReasonOf(c)?.trim() ?? '';
        if (!isReasonLongEnough(reason))
          return problem(c, 400, 'Invalid request', {
            errors: [{ path: 'change-reason', message: reasonTooShort }],
          });
        const result = await mounted.admin.perform<{ cleared: number }>(
          entered.principal,
          serviceMemoryClearedAction,
          { tenant, id: c.req.param('id') ?? '', reason },
        );
        c.header('genai-task', result.task);
        if (!result.ok) {
          if (result.problem) return rightRefused(c, result.problem);
          const paths = new Set(result.errors.map((e) => e.path));
          if (paths.has('principal'))
            return problem(c, 403, 'Forbidden', { errors: result.errors });
          if (paths.has('id')) return problem(c, 404, 'Not found', { errors: result.errors });
          return problem(c, 400, 'Invalid request', { errors: result.errors });
        }
        return c.json(result.value);
      });
    },
  });
