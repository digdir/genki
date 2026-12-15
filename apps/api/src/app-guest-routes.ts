import { randomUUID } from 'node:crypto';
import type { Principal } from '@genai/contracts';
import {
  clientDefinition,
  guestModes,
  loginModeOf,
  loginModes,
  openModeRefused,
  usesPlatformLogin,
  type LoginMode,
  type StoredClient,
} from '@genai/identity';
import type { HostnameClaimStore } from '@genai/kernel';
import type { Context, Env, Hono, Schema } from 'hono';
import { enterTenant, tenantAccess } from './access.js';
import { actorOf, type Admin, type AdminHandler, type AdminOutcome } from './admin.js';
import {
  cleanInviteName,
  eraseGuest,
  guestUnfitMessages,
  loginModeNotOfferedType,
  serviceNotForGuestsType,
  inviteCodeHash,
  newInviteCode,
  type AppGuestStore,
  type GuestErasure,
  type GuestRecord,
  type InviteRecord,
} from './app-guests.js';
import { saveClient, type FrontendDeps } from './frontends.js';
import { changeReasonOf, isReasonLongEnough, reasonTooShort } from './http.js';
import { rightRefused } from './rights.js';

export const loginModeAction = 'platform.client.login';
export const inviteAction = 'platform.client.invite';
export const inviteRevokeAction = 'platform.client.invite.revoke';
export const guestUpdateAction = 'platform.client.guest.update';
export const guestRemoveAction = 'platform.client.guest.remove';

export const noGuestsType = 'urn:genai:problem:app-has-no-guests';
const invalidType = 'urn:genai:problem:invalid-request';
const notFoundType = 'urn:genai:problem:not-found';
const unauthorizedType = 'urn:genai:problem:unauthorized';
const forbiddenType = 'urn:genai:problem:forbidden';

export const maxInviteDays = 30;
export const defaultInviteDays = 7;
export const maxInviteName = 100;

const noGuestsRefusal = 'the app lets no guests in';

const pendingInvites = new Map<string, { codeHash: string; name?: string }>();

export interface GuestDeps extends FrontendDeps {
  guests: AppGuestStore;
  erasure?: Omit<GuestErasure, 'store'>;
  claims?: Pick<HostnameClaimStore, 'list'>;
  newId?: () => string;
}

const forTenant = (principal: Principal, tenant: string) =>
  !principal.confinedTo &&
  principal.tenant === tenant &&
  (principal.kind !== 'operator' || principal.actor !== undefined);

const refused = (target: string, path: string, message: string): AdminOutcome => ({
  ok: false,
  errors: [{ path, message }],
  target,
});

const clientTarget = (tenant: string, id: string) => `client:${tenant}/${id}`;

const guestView = (g: GuestRecord) => ({
  id: g.id,
  name: g.name ?? null,
  addedAt: g.addedAt,
  endsAt: g.endsAt ?? null,
  ...(g.assurance ? { assurance: g.assurance } : {}),
});

const inviteView = (i: InviteRecord) => ({
  id: i.id,
  name: i.name ?? null,
  reason: i.reason,
  createdBy: i.createdBy,
  createdAt: i.createdAt,
  expiresAt: i.expiresAt,
  guestEndsAt: i.guestEndsAt ?? null,
  usedAt: i.usedAt ?? null,
});

const isoDate = (value: unknown, at: Date) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/.test(value)) return undefined;
  const parsed = new Date(value.length === 10 ? `${value}T23:59:59.000Z` : value);
  return Number.isNaN(parsed.getTime()) || parsed <= at ? undefined : parsed.toISOString();
};

export const guestAdminHandlers = (deps: GuestDeps): Record<string, AdminHandler> => {
  const now = deps.now ?? (() => new Date());
  const ownClient = async (input: { tenant: string; id?: unknown }, principal: Principal) => {
    const id = String(input.id ?? '');
    const target = clientTarget(input.tenant, id);
    if (!forTenant(principal, input.tenant))
      return { outcome: refused(target, 'principal', 'only the tenant or an operator changes it') };
    const found = await deps.clients.get(input.tenant, id);
    if (!found?.definition.spec.hosted)
      return { outcome: refused(target, 'id', 'no such hosted client') };
    return { found, target };
  };
  return {
    [loginModeAction]: async (input, principal) => {
      const own = await ownClient(input, principal);
      if ('outcome' in own) return own.outcome;
      const { found, target } = own;
      const mode = String(input.mode) as LoginMode;
      const before = loginModeOf(found.definition);
      if (!loginModes.includes(mode)) return refused(target, 'mode', 'unknown login mode');
      if (mode === 'open') return refused(target, 'mode', openModeRefused);
      if (guestModes.includes(mode) && !usesPlatformLogin(found.definition))
        return refused(
          target,
          'mode',
          'guests log in only to a hosted client on genki’s platform login',
        );
      const spec: Record<string, unknown> = { ...found.definition.spec };
      delete spec.login;
      const login =
        mode === 'organisation'
          ? undefined
          : { mode, ...(input.guestLimit ? { guestLimit: input.guestLimit } : {}) };
      const saved = await saveClient(
        deps,
        { ...found.definition, spec: login ? { ...spec, login } : spec },
        actorOf(principal),
        () =>
          deps.loginChanged?.(input.tenant, found.definition.metadata.id, before, mode) ??
          Promise.resolve(undefined),
      );
      if (!saved.ok) return { ok: false, errors: saved.errors, target };
      return {
        ok: true,
        value: saved.client,
        target,
        audit: {
          before: { mode: before, guestLimit: found.definition.spec.login?.guestLimit ?? null },
          after: { mode, guestLimit: saved.client.definition.spec.login?.guestLimit ?? null },
        },
      };
    },
    [inviteAction]: async (input, principal) => {
      const own = await ownClient(input, principal);
      if ('outcome' in own) return own.outcome;
      const { found, target } = own;
      if (!guestModes.includes(loginModeOf(found.definition)))
        return refused(target, 'mode', noGuestsRefusal);
      const pending = pendingInvites.get(String(input.invite));
      if (!pending) return refused(target, 'id', 'no invite is being made');
      const { codeHash, name } = pending;
      const invite: InviteRecord = {
        id: String(input.invite),
        tenant: input.tenant,
        client: found.definition.metadata.id,
        codeHash,
        ...(name ? { name } : {}),
        reason: input.reason,
        createdBy: actorOf(principal.actor ?? principal),
        createdAt: now().toISOString(),
        expiresAt: String(input.expiresAt),
        ...(typeof input.guestEndsAt === 'string' ? { guestEndsAt: input.guestEndsAt } : {}),
      };
      await deps.guests.addInvite(invite);
      return {
        ok: true,
        value: { id: invite.id, expiresAt: invite.expiresAt },
        target,
        audit: { after: { invite: invite.id, expiresAt: invite.expiresAt } },
      };
    },
    [inviteRevokeAction]: async (input, principal) => {
      const own = await ownClient(input, principal);
      if ('outcome' in own) return own.outcome;
      const invite = String(input.invite ?? '');
      if (!(await deps.guests.removeInvite(input.tenant, own.found.definition.metadata.id, invite)))
        return refused(own.target, 'id', 'no unused invite with that id');
      return { ok: true, value: { id: invite }, target: own.target, audit: { after: { invite } } };
    },
    [guestUpdateAction]: async (input, principal) => {
      const own = await ownClient(input, principal);
      if ('outcome' in own) return own.outcome;
      const guest = String(input.guest ?? '');
      const endsAt = typeof input.endsAt === 'string' ? input.endsAt : undefined;
      const updated = await deps.guests.setEnd(
        input.tenant,
        own.found.definition.metadata.id,
        guest,
        endsAt,
      );
      if (!updated) return refused(own.target, 'id', 'no guest with that id');
      return {
        ok: true,
        value: guestView(updated),
        target: own.target,
        audit: { after: { guest, endsAt: endsAt ?? null } },
      };
    },
    [guestRemoveAction]: async (input, principal) => {
      const own = await ownClient(input, principal);
      if ('outcome' in own) return own.outcome;
      const guest = String(input.guest ?? '');
      const removed = await eraseGuest(
        { ...deps.erasure, store: deps.guests },
        input.tenant,
        own.found.definition.metadata.id,
        guest,
      );
      if (!removed) return refused(own.target, 'id', 'no guest with that id');
      return {
        ok: true,
        value: { id: guest },
        target: own.target,
        audit: { after: { guest, removed: true } },
      };
    },
  };
};

const problem = (
  c: Context,
  status: 400 | 401 | 403 | 404 | 409,
  type: string,
  title: string,
  errors: unknown[] = [],
) =>
  c.json({ type, title, status, errors }, status, { 'content-type': 'application/problem+json' });

/** The hostnames an invite link may point at: the app's own and its active claims. */
const appHostnames = async (deps: GuestDeps, client: StoredClient) => {
  const { tenant, id } = client.definition.metadata;
  const own = (client.definition.spec.hostnames ?? []).map((n) => n.hostname);
  const claimed = deps.claims
    ? (await deps.claims.list(tenant))
        .filter((c) => c.client === id && c.state === 'active' && !c.redirectTo)
        .map((c) => c.hostname)
    : [];
  return [...new Set([...own, ...claimed])];
};

export interface GuestRouteDeps extends GuestDeps {
  admin: Admin;
  authenticate(request: Request): Promise<Principal | undefined>;
}

export const registerGuestRoutes = <E extends Env, S extends Schema, B extends string>(
  app: Hono<E, S, B>,
  deps: GuestRouteDeps,
) => {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? (() => randomUUID());

  const guard = async (c: Context) => {
    const principal = await deps.authenticate(c.req.raw);
    if (!principal) return problem(c, 401, unauthorizedType, 'Unauthorized');
    if (principal.confinedTo || principal.kind === 'guest')
      return problem(c, 404, notFoundType, 'Not found');
    const tenant = c.req.param('tenant') ?? '';
    const entered = enterTenant(c, tenantAccess, principal, tenant, 'manage-services');
    if ('response' in entered) return entered.response;
    const client = await deps.clients.get(tenant, c.req.param('id') ?? '');
    if (!client?.definition.spec.hosted) return problem(c, 404, notFoundType, 'Not found');
    return { principal: entered.principal, tenant, client };
  };

  const perform = async (
    c: Context,
    principal: Principal,
    action: string,
    data: Record<string, unknown> & { tenant: string },
  ) => {
    const reason = changeReasonOf(c)?.trim() ?? '';
    if (!isReasonLongEnough(reason))
      return {
        ok: false as const,
        response: problem(c, 400, invalidType, 'Invalid request', [
          { path: 'change-reason', message: reasonTooShort },
        ]),
      };
    const result = await deps.admin.perform(principal, action, { ...data, reason });
    c.header('genai-task', result.task);
    if (result.ok) return { ok: true as const, value: result.value };
    if (result.problem) return { ok: false as const, response: rightRefused(c, result.problem) };
    if (result.errors.some((e) => e.path === 'principal'))
      return {
        ok: false as const,
        response: problem(c, 403, forbiddenType, 'Forbidden', result.errors),
      };
    if (result.errors.some((e) => e.message === openModeRefused))
      return {
        ok: false as const,
        response: problem(c, 400, loginModeNotOfferedType, 'Not offered', result.errors),
      };
    if (result.errors.some((e) => guestUnfitMessages.includes(e.message)))
      return {
        ok: false as const,
        response: problem(c, 400, serviceNotForGuestsType, 'Not for guests', result.errors),
      };
    if (result.errors.some((e) => e.path === 'id'))
      return {
        ok: false as const,
        response: problem(c, 404, notFoundType, 'Not found', result.errors),
      };
    if (result.errors.some((e) => e.path === 'mode' && e.message === noGuestsRefusal))
      return {
        ok: false as const,
        response: problem(c, 409, noGuestsType, 'The app lets no guests in', result.errors),
      };
    return {
      ok: false as const,
      response: problem(c, 400, invalidType, 'Invalid request', result.errors),
    };
  };

  app.get('/tenants/:tenant/clients/:id/guests', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const id = g.client.definition.metadata.id;
    const at = now().toISOString();
    const [guests, invites] = await Promise.all([
      deps.guests.guests(g.tenant, id),
      deps.guests.invites(g.tenant, id),
    ]);
    return c.json({
      mode: loginModeOf(g.client.definition),
      guestLimit: g.client.definition.spec.login?.guestLimit ?? null,
      guests: guests.filter((x) => !x.endsAt || x.endsAt > at).map(guestView),
      invites: invites.filter((i) => !i.usedAt && i.expiresAt > at).map(inviteView),
    });
  });

  app.put('/tenants/:tenant/clients/:id/login', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const body = (await c.req.json().catch(() => ({}))) as { mode?: unknown; guestLimit?: unknown };
    const mode = typeof body.mode === 'string' ? body.mode : '';
    if (mode === 'open')
      return problem(c, 400, loginModeNotOfferedType, 'Not offered', [
        { path: 'mode', message: openModeRefused },
      ]);
    const checked = clientDefinition.safeParse({
      ...g.client.definition,
      spec: {
        ...g.client.definition.spec,
        login: { mode, ...(body.guestLimit === undefined ? {} : { guestLimit: body.guestLimit }) },
      },
    });
    if (!checked.success)
      return problem(
        c,
        400,
        invalidType,
        'Invalid request',
        checked.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const outcome = await perform(c, g.principal, loginModeAction, {
      tenant: g.tenant,
      id: g.client.definition.metadata.id,
      mode,
      ...(checked.data.spec.login?.guestLimit
        ? { guestLimit: checked.data.spec.login.guestLimit }
        : {}),
    });
    if (!outcome.ok) return outcome.response;
    const saved = outcome.value as StoredClient;
    return c.json({
      mode: loginModeOf(saved.definition),
      guestLimit: saved.definition.spec.login?.guestLimit ?? null,
    });
  });

  app.post('/tenants/:tenant/clients/:id/invites', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    if (!guestModes.includes(loginModeOf(g.client.definition)))
      return problem(c, 409, noGuestsType, 'The app lets no guests in');
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: unknown;
      expiresInDays?: unknown;
      guestEndsAt?: unknown;
      hostname?: unknown;
    };
    const name = typeof body.name === 'string' ? cleanInviteName(body.name) : undefined;
    if (
      (body.name != null && typeof body.name !== 'string') ||
      (name && name.length > maxInviteName)
    )
      return problem(c, 400, invalidType, 'Invalid request', [
        { path: 'name', message: `at most ${maxInviteName} characters` },
      ]);
    const at = now();
    const days = body.expiresInDays ?? defaultInviteDays;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > maxInviteDays)
      return problem(c, 400, invalidType, 'Invalid request', [
        { path: 'expiresInDays', message: `a whole number of days from 1 to ${maxInviteDays}` },
      ]);
    const guestEndsAt = body.guestEndsAt == null ? undefined : isoDate(body.guestEndsAt, at);
    if (body.guestEndsAt != null && !guestEndsAt)
      return problem(c, 400, invalidType, 'Invalid request', [
        { path: 'guestEndsAt', message: 'a date after today, as YYYY-MM-DD' },
      ]);
    const hostnames = await appHostnames(deps, g.client);
    const hostname =
      typeof body.hostname === 'string' && body.hostname ? body.hostname : hostnames[0];
    if (!hostname || !hostnames.includes(hostname))
      return problem(c, 400, invalidType, 'Invalid request', [
        { path: 'hostname', message: 'the app has no such hostname' },
      ]);
    const code = newInviteCode();
    const invite = newId();
    pendingInvites.set(invite, { codeHash: inviteCodeHash(code), ...(name ? { name } : {}) });
    const outcome = await perform(c, g.principal, inviteAction, {
      tenant: g.tenant,
      id: g.client.definition.metadata.id,
      invite,
      expiresAt: new Date(at.getTime() + days * 86_400_000).toISOString(),
      ...(guestEndsAt ? { guestEndsAt } : {}),
    }).finally(() => pendingInvites.delete(invite));
    if (!outcome.ok) return outcome.response;
    const made = (await deps.guests.invites(g.tenant, g.client.definition.metadata.id)).find(
      (i) => i.id === invite,
    );
    if (!made) return problem(c, 404, notFoundType, 'Not found');
    const url = new URL(`https://${hostname}/auth/login`);
    url.searchParams.set('invite', code);
    return c.json({ invite: inviteView(made), url: url.toString() }, 201);
  });

  app.delete('/tenants/:tenant/clients/:id/invites/:invite', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const outcome = await perform(c, g.principal, inviteRevokeAction, {
      tenant: g.tenant,
      id: g.client.definition.metadata.id,
      invite: c.req.param('invite') ?? '',
    });
    if (!outcome.ok) return outcome.response;
    return c.json(outcome.value);
  });

  app.put('/tenants/:tenant/clients/:id/guests/:guest', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const body = (await c.req.json().catch(() => ({}))) as { endsAt?: unknown };
    const endsAt = body.endsAt === null ? undefined : isoDate(body.endsAt, now());
    if (body.endsAt !== null && !endsAt)
      return problem(c, 400, invalidType, 'Invalid request', [
        { path: 'endsAt', message: 'a date after today, as YYYY-MM-DD, or null' },
      ]);
    const outcome = await perform(c, g.principal, guestUpdateAction, {
      tenant: g.tenant,
      id: g.client.definition.metadata.id,
      guest: c.req.param('guest') ?? '',
      ...(endsAt ? { endsAt } : {}),
    });
    if (!outcome.ok) return outcome.response;
    return c.json(outcome.value);
  });

  app.delete('/tenants/:tenant/clients/:id/guests/:guest', async (c) => {
    const g = await guard(c);
    if (g instanceof Response) return g;
    const outcome = await perform(c, g.principal, guestRemoveAction, {
      tenant: g.tenant,
      id: g.client.definition.metadata.id,
      guest: c.req.param('guest') ?? '',
    });
    if (!outcome.ok) return outcome.response;
    return c.json(outcome.value);
  });
};
