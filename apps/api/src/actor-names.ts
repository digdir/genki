import { AsyncLocalStorage } from 'node:async_hooks';
import type { Principal } from '@genai/contracts';
import type { MiddlewareHandler } from 'hono';
import { actorOf } from './admin.js';
import { appendVersion, type ConfigEntryStore } from './config-store.js';
import { actorNameOf, type Authenticator } from './http.js';

export const actorNameKind = 'actor-name';
const scope = 'platform';

export interface ActorNames {
  remember(principal: Principal, name: string): Promise<void>;
  nameOf(actor: string): Promise<string | undefined>;
  namesOf(actors: string[]): Promise<Map<string, string>>;
}

const unknownForMs = 5 * 60 * 1000;

const looksLikeEmail = (value: string) => /^[^\s@]+@[^\s@]+$/.test(value);

export const isPersonActor = (actor: string) => /^(employee|operator):/.test(actor);

const viewers = new AsyncLocalStorage<() => Promise<boolean>>();

/** Outside a request, as in jobs, every name is shown; in one, an operator's only to an operator. */
const operatorNamesShown = () => viewers.getStore()?.() ?? Promise.resolve(true);

export const withNameViewer = <T>(viewerIsOperator: () => Promise<boolean>, work: () => T): T => {
  let asked: Promise<boolean> | undefined;
  return viewers.run(() => (asked ??= viewerIsOperator().catch(() => false)), work);
};

const otherRoleOf = (actor: string) =>
  actor.startsWith('employee:')
    ? `operator:${actor.slice('employee:'.length)}`
    : actor.startsWith('operator:')
      ? `employee:${actor.slice('operator:'.length)}`
      : undefined;

const createActorNames = (store: ConfigEntryStore, now: () => number): ActorNames => {
  const known = new Map<string, string>();
  const unknown = new Map<string, number>();
  const storedName = async (actor: string) => {
    const latest = (await store.history(actorNameKind, scope, actor)).at(-1);
    const name = latest && !latest.deleted ? (latest.spec as { name?: unknown }).name : undefined;
    return typeof name === 'string' && name && !looksLikeEmail(name) ? name : undefined;
  };
  const nameOf = async (actor: string) => {
    const cached = known.get(actor);
    if (cached !== undefined) return cached;
    const missedAt = unknown.get(actor);
    if (missedAt !== undefined && now() - missedAt < unknownForMs) return undefined;
    const other = otherRoleOf(actor);
    const name = (await storedName(actor)) ?? (other ? await storedName(other) : undefined);
    if (!name) {
      unknown.set(actor, now());
      return undefined;
    }
    known.set(actor, name);
    unknown.delete(actor);
    return name;
  };
  return {
    remember: async (principal, name) => {
      const person = principal.actor ?? principal;
      if (person.kind !== 'employee' && person.kind !== 'operator') return;
      if (!name.trim() || looksLikeEmail(name.trim())) return;
      const actor = actorOf(person);
      if ((await nameOf(actor)) === name) return;
      known.set(actor, name);
      unknown.delete(actor);
      const other = otherRoleOf(actor);
      if (other) {
        known.delete(other);
        unknown.delete(other);
      }
      await appendVersion(store, {
        kind: actorNameKind,
        scope,
        id: actor,
        spec: { name },
        deleted: false,
        by: actor,
        reason: 'Navn fra innloggingen',
      });
    },
    nameOf: async (actor) =>
      actor.startsWith('operator:') && !(await operatorNamesShown()) ? undefined : nameOf(actor),
    namesOf: async (actors) => {
      const all = [...new Set(actors)];
      const unique =
        all.some((a) => a.startsWith('operator:')) && !(await operatorNamesShown())
          ? all.filter((a) => !a.startsWith('operator:'))
          : all;
      const found = await Promise.all(unique.map(nameOf));
      return new Map(unique.flatMap((actor, i) => (found[i] ? [[actor, found[i]] as const] : [])));
    },
  };
};

const shared = new WeakMap<ConfigEntryStore, ActorNames>();

export const actorNames = (store: ConfigEntryStore, now = () => Date.now()): ActorNames => {
  const existing = shared.get(store);
  if (existing) return existing;
  const created = createActorNames(store, now);
  shared.set(store, created);
  return created;
};

/** The token's own name wins, then the sign-in name; an email is never a name. */
export const personNameOf = (principal: Principal, header: string | undefined) => {
  const claimed = (principal.actor ?? principal).name;
  if (claimed && !looksLikeEmail(claimed)) return claimed;
  if (header && !looksLikeEmail(header)) return header;
  return undefined;
};

const isOperatorActor = (value: unknown) =>
  typeof value === 'string' && value.startsWith('operator:');

/** Drops a name kept beside an operator's actor id, such as `byName` beside `by`, and `operatorName`. */
export const withoutOperatorNames = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(withoutOperatorNames);
  if (!value || typeof value !== 'object') return value;
  const entries = Object.entries(value as Record<string, unknown>);
  const hidden = new Set(entries.flatMap(([key, v]) => (isOperatorActor(v) ? [`${key}Name`] : [])));
  return Object.fromEntries(
    entries
      .filter(([key]) => key !== 'operatorName' && !hidden.has(key))
      .map(([key, v]) => [key, withoutOperatorNames(v)]),
  );
};

export const showOperatorNamesToOperators =
  (auth: Authenticator): MiddlewareHandler =>
  async (c, next) => {
    let asked: Promise<boolean> | undefined;
    const isOperator = () =>
      (asked ??= auth
        .authenticate(c.req.raw)
        .then((principal) => principal?.kind === 'operator')
        .catch(() => false));
    await withNameViewer(isOperator, next);
    if (!/application\/json/.test(c.res.headers.get('content-type') ?? '')) return;
    const text = await c.res.clone().text();
    if (!text.includes('"operator:') || (await isOperator())) return;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return;
    }
    const headers = new Headers(c.res.headers);
    headers.delete('content-length');
    c.res = new Response(JSON.stringify(withoutOperatorNames(body)), {
      status: c.res.status,
      headers,
    });
  };

export const rememberActorNames =
  (auth: Authenticator, names: ActorNames): MiddlewareHandler =>
  async (c, next) => {
    const header = actorNameOf(c);
    if (header) {
      const principal = await auth.authenticate(c.req.raw).catch(() => undefined);
      const name = principal ? personNameOf(principal, header) : undefined;
      if (principal && name) await names.remember(principal, name).catch(() => undefined);
    }
    await next();
  };
