import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Principal } from '@genai/contracts';
import type { ConversationStore, UserProjectStore } from '@genai/conversations';
import { isInternalService, type DefinitionStore } from '@genai/definitions';
import {
  guestModes,
  loginModeOf,
  maxGuestRunsAtOnce,
  type LoginMode,
  type ClientDefinition,
  type ClientStore,
  type GuestAccess,
  type GuestLimit,
} from '@genai/identity';
import type { QuotaCheck } from '@genai/kernel';
import type { AuditEntry } from './admin.js';

export const loginModeNotOfferedType = 'urn:genai:problem:login-mode-not-offered';
export const serviceNotForGuestsType = 'urn:genai:problem:service-not-for-guests';

export const guestUnfitHighRisk = 'guests may not use a service with high risk';
export const guestUnfitDecides = 'guests may not use a service that decides about people';
export const guestUnfitInternal = 'guests may not use an internal service';
export const guestUnfitMessages: readonly string[] = [
  guestUnfitHighRisk,
  guestUnfitDecides,
  guestUnfitInternal,
];

interface GuestFitSpec {
  riskClass?: unknown;
  decidesAboutPeople?: unknown;
  riskConfirmation?: { riskClass?: unknown };
}

export const guestUnfitness = (service: unknown, hidden = false) => {
  const spec = (service as { spec?: GuestFitSpec } | undefined)?.spec;
  return [
    ...(spec?.riskClass === 'high' || spec?.riskConfirmation?.riskClass === 'high'
      ? [{ path: 'spec.riskClass', message: guestUnfitHighRisk }]
      : []),
    ...(spec?.decidesAboutPeople === true
      ? [{ path: 'spec.decidesAboutPeople', message: guestUnfitDecides }]
      : []),
    ...(hidden || isInternalService(service)
      ? [{ path: 'spec.visibility', message: guestUnfitInternal }]
      : []),
  ];
};

export const letsGuestsIn = async (
  clients: Pick<ClientStore, 'list'>,
  tenant: string,
  service: string,
) =>
  (await clients.list(tenant)).some(
    (c) => c.definition.spec.service === service && guestModes.includes(loginModeOf(c.definition)),
  );

export const guestPublishProblems = async (
  clients: Pick<ClientStore, 'list'>,
  service: { metadata: { tenant: string; id: string } },
) =>
  (await letsGuestsIn(clients, service.metadata.tenant, service.metadata.id))
    ? guestUnfitness(service)
    : [];

export const guestOwnHostRefused =
  "a service an app lets guests in to may not call genki's own API";

export const ownHostsFrom = (
  env: Record<string, string | undefined>,
  reservedDomains: readonly string[],
) => {
  const hosts = new Set<string>();
  const api = env.GENAI_PUBLIC_API_URL?.trim();
  if (api && URL.canParse(api)) hosts.add(new URL(api).hostname.toLowerCase());
  for (const name of [env.GENAI_DNS_ZONE, env.CONTAINER_APP_ENV_DNS_SUFFIX]) {
    const zone = name?.trim().toLowerCase();
    if (zone) hosts.add(zone);
  }
  for (const domain of reservedDomains) if (domain !== 'azurecontainerapps.io') hosts.add(domain);
  return [...hosts];
};

const isOwnHost = (host: string, own: readonly string[]) => {
  const bare = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return own.some((o) => bare === o || bare.endsWith(`.${o}`));
};

export const reachesOwnHost = (
  connection: {
    endpoint: string;
    allow: readonly { host: string }[];
    documentUrl?: string | undefined;
    auth?: object | undefined;
  },
  own: readonly string[],
) =>
  [
    connection.endpoint,
    connection.documentUrl,
    (connection.auth as { tokenUrl?: unknown } | undefined)?.tokenUrl,
  ]
    .flatMap((url) => (typeof url === 'string' && URL.canParse(url) ? [new URL(url).hostname] : []))
    .concat(connection.allow.map((a) => a.host))
    .some((host) => isOwnHost(host, own));

const toolUse = (tool: unknown) =>
  typeof tool === 'string' ? tool : (tool as { use?: unknown } | undefined)?.use;

export const connectionIdsOf = (spec: { tools?: readonly unknown[] }) => [
  ...new Set(
    (spec.tools ?? []).flatMap((tool) => {
      const use = toolUse(tool);
      const dot = typeof use === 'string' ? use.indexOf('.') : -1;
      return typeof use === 'string' && dot > 0 ? [use.slice(0, dot)] : [];
    }),
  ),
];

export interface OwnHostDeps {
  clients: Pick<ClientStore, 'list'>;
  connection: (
    tenant: string,
    id: string,
  ) => Promise<Parameters<typeof reachesOwnHost>[0] | undefined>;
  ownHosts: readonly string[];
  sharedFrom?: (connection: string) => string | undefined;
}

const callsOwnHost = async (deps: OwnHostDeps, tenant: string | undefined, id: string) => {
  if (!tenant || deps.ownHosts.length === 0) return false;
  const connection = await deps.connection(tenant, id);
  return connection !== undefined && reachesOwnHost(connection, deps.ownHosts);
};

export const guestOwnHostCall =
  (deps: OwnHostDeps) =>
  async (ctx: { capability?: string | undefined }, connection: { tenant: string; id: string }) => {
    const [tenant, service] = (ctx.capability ?? '').split('/');
    if (!tenant || !service || !(await callsOwnHost(deps, connection.tenant, connection.id)))
      return undefined;
    return (await letsGuestsIn(deps.clients, tenant, service)) ? guestOwnHostRefused : undefined;
  };

export const guestOwnHostProblems = async (
  deps: OwnHostDeps,
  service: { metadata: { tenant: string; id: string }; spec: { tools?: readonly unknown[] } },
) => {
  const { tenant, id } = service.metadata;
  if (deps.ownHosts.length === 0 || !(await letsGuestsIn(deps.clients, tenant, id))) return [];
  for (const connection of connectionIdsOf(service.spec))
    if (
      (await callsOwnHost(deps, tenant, connection)) ||
      (await callsOwnHost(deps, deps.sharedFrom?.(connection), connection))
    )
      return [{ path: 'spec.tools', message: guestOwnHostRefused }];
  return [];
};

export const guestUnfitVersions = async (
  definitions: Pick<DefinitionStore, 'get'>,
  tenant: string,
  service: string,
  pointers: Record<string, { version?: number }>,
) => {
  const versions = new Set([undefined, ...Object.values(pointers).map((p) => p.version)]);
  for (const version of versions) {
    const found = await definitions.get('Service', tenant, service, version);
    const unfit = guestUnfitness(found?.definition);
    if (unfit.length > 0) return unfit;
  }
  return [];
};

const controlOrFormat = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

export const cleanInviteName = (name: string) =>
  name.replace(controlOrFormat, '').replace(/\s+/g, ' ').trim();

export interface GuestRecord {
  id: string;
  tenant: string;
  client: string;
  personKey: string;
  issuer: string;
  name?: string;
  assurance?: string;
  invite?: string;
  addedAt: string;
  addedBy: string;
  endsAt?: string;
  /** Set on a removed guest, kept as a hash only so anyone-with-id does not let it in again. */
  removedAt?: string;
  erasedAt?: string;
}

export interface InviteRecord {
  id: string;
  tenant: string;
  client: string;
  codeHash: string;
  name?: string;
  reason: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  guestEndsAt?: string;
  usedAt?: string;
  guest?: string;
}

export interface GuestDay {
  questions: number;
  costMicroNok: number;
}

export type Redeemed =
  { bound: GuestRecord } | { refused: 'unknown' | 'used' | 'expired' | 'not-erased' };

export interface AppGuestStore {
  guest(tenant: string, client: string, personKey: string): Promise<GuestRecord | undefined>;
  guests(tenant: string, client: string): Promise<GuestRecord[]>;
  invites(tenant: string, client: string): Promise<InviteRecord[]>;
  addInvite(invite: InviteRecord): Promise<void>;
  removeInvite(tenant: string, client: string, id: string): Promise<boolean>;
  /** Uses an unused, unexpired invite of this Client once and binds the guest to it, in one transaction. */
  redeem(codeHash: string, guest: GuestRecord, at: Date): Promise<Redeemed>;
  setEnd(
    tenant: string,
    client: string,
    id: string,
    endsAt: string | undefined,
  ): Promise<GuestRecord | undefined>;
  /** Adds a guest of an anyone-with-id app at its first login; the stored one when it exists. */
  join(guest: GuestRecord): Promise<GuestRecord>;
  /** Marks the guest removed and deletes its usage and all but its key; also answers a removed guest not yet erased. */
  removeGuest(
    tenant: string,
    client: string,
    id: string,
    at: Date,
  ): Promise<GuestRecord | undefined>;
  /** Marks every guest of the Client removed at once, or only those added the given way, or by the given time. */
  removeGuests(
    tenant: string,
    client: string,
    at: Date,
    addedBy?: string,
    addedUpTo?: Date,
  ): Promise<GuestRecord[]>;
  /** Records that everything else kept about a removed guest is deleted. */
  erased(tenant: string, client: string, id: string, at: Date): Promise<void>;
  /** Guests past their end date, and removed guests not yet erased, in every tenant. */
  ended(at: Date, limit: number): Promise<GuestRecord[]>;
  dropInvites(tenant: string, client: string): Promise<void>;
  /** Deletes invites that expired unused, in every tenant. */
  dropExpiredInvites(at: Date): Promise<number>;
  /** Counts a question when the day's limits still allow one; false when they do not. */
  admitQuestion(
    tenant: string,
    client: string,
    personKey: string,
    day: string,
    limit: { questions?: number; costMicroNok?: number },
  ): Promise<boolean>;
  addCost(
    tenant: string,
    client: string,
    personKey: string,
    day: string,
    costMicroNok: number,
  ): Promise<void>;
  costOf(tenant: string, client: string, personKey: string, day: string): Promise<number>;
}

export const inviteCodeHash = (code: string) =>
  createHash('sha256').update(`invite\u0000${code}`).digest('base64url');

export const newInviteCode = () => randomBytes(32).toString('base64url');

export const inviteCodePattern = /^[A-Za-z0-9_-]{43}$/;

export const guestActor = (guest: { issuer: string; personKey: string }) =>
  `guest:${guest.issuer}:${guest.personKey}`;

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

const active = (guest: GuestRecord, at: Date) =>
  guest.removedAt === undefined && (guest.endsAt === undefined || guest.endsAt > at.toISOString());

export const isRemoved = (guest: GuestRecord) => guest.removedAt !== undefined;

/** How a guest was added that the mode no longer lets in; undefined is every guest, null none. */
const notLetInBy = (mode: LoginMode) =>
  mode === 'anyone-with-id' ? null : mode === 'invited' ? 'anyone-with-id' : undefined;

const key = (...parts: string[]) => parts.join('\u0000');

export class InMemoryAppGuests implements AppGuestStore {
  readonly #guests = new Map<string, GuestRecord>();
  readonly #invites = new Map<string, InviteRecord>();
  readonly #usage = new Map<string, GuestDay>();

  async guest(tenant: string, client: string, personKey: string) {
    return [...this.#guests.values()].find(
      (g) => g.tenant === tenant && g.client === client && g.personKey === personKey,
    );
  }

  async guests(tenant: string, client: string) {
    return [...this.#guests.values()].filter(
      (g) => g.tenant === tenant && g.client === client && !isRemoved(g),
    );
  }

  async join(guest: GuestRecord) {
    const found = [...this.#guests.values()].find(
      (g) =>
        g.tenant === guest.tenant && g.client === guest.client && g.personKey === guest.personKey,
    );
    if (found) return found;
    this.#guests.set(key(guest.tenant, guest.client, guest.id), { ...guest });
    return guest;
  }

  async invites(tenant: string, client: string) {
    return [...this.#invites.values()].filter((i) => i.tenant === tenant && i.client === client);
  }

  async addInvite(invite: InviteRecord) {
    this.#invites.set(key(invite.tenant, invite.client, invite.id), { ...invite });
  }

  async removeInvite(tenant: string, client: string, id: string) {
    const found = this.#invites.get(key(tenant, client, id));
    if (!found || found.usedAt) return false;
    return this.#invites.delete(key(tenant, client, id));
  }

  async redeem(codeHash: string, guest: GuestRecord, at: Date): Promise<Redeemed> {
    const invite = [...this.#invites.values()].find(
      (i) => i.tenant === guest.tenant && i.client === guest.client && i.codeHash === codeHash,
    );
    if (!invite) return { refused: 'unknown' };
    if (invite.usedAt) return { refused: 'used' };
    if (invite.expiresAt <= at.toISOString()) return { refused: 'expired' };
    const earlier = await this.guest(guest.tenant, guest.client, guest.personKey);
    if (earlier && !earlier.erasedAt) return { refused: 'not-erased' };
    invite.usedAt = at.toISOString();
    invite.guest = guest.id;
    delete invite.name;
    if (earlier) this.#guests.delete(key(earlier.tenant, earlier.client, earlier.id));
    const bound = {
      ...guest,
      invite: invite.id,
      ...(invite.guestEndsAt ? { endsAt: invite.guestEndsAt } : {}),
    };
    this.#guests.set(key(guest.tenant, guest.client, guest.id), bound);
    return { bound };
  }

  async setEnd(tenant: string, client: string, id: string, endsAt: string | undefined) {
    const found = this.#guests.get(key(tenant, client, id));
    if (!found || isRemoved(found)) return undefined;
    const next = { ...found };
    if (endsAt === undefined) delete next.endsAt;
    else next.endsAt = endsAt;
    this.#guests.set(key(tenant, client, id), next);
    return next;
  }

  async removeGuest(tenant: string, client: string, id: string, at: Date) {
    const found = this.#guests.get(key(tenant, client, id));
    if (!found || found.erasedAt) return undefined;
    if (isRemoved(found)) return found;
    this.#guests.set(key(tenant, client, id), {
      id,
      tenant,
      client,
      personKey: found.personKey,
      issuer: found.issuer,
      addedAt: found.addedAt,
      addedBy: found.addedBy,
      removedAt: at.toISOString(),
    });
    for (const k of [...this.#usage.keys()])
      if (k.startsWith(key(tenant, client, found.personKey, ''))) this.#usage.delete(k);
    return found;
  }

  async removeGuests(tenant: string, client: string, at: Date, addedBy?: string, addedUpTo?: Date) {
    const removed: GuestRecord[] = [];
    for (const g of [...this.#guests.values()])
      if (
        g.tenant === tenant &&
        g.client === client &&
        !isRemoved(g) &&
        (addedBy === undefined || g.addedBy === addedBy) &&
        (addedUpTo === undefined || g.addedAt <= addedUpTo.toISOString())
      ) {
        const found = await this.removeGuest(tenant, client, g.id, at);
        if (found) removed.push(found);
      }
    return removed;
  }

  async erased(tenant: string, client: string, id: string, at: Date) {
    const found = this.#guests.get(key(tenant, client, id));
    if (found) this.#guests.set(key(tenant, client, id), { ...found, erasedAt: at.toISOString() });
  }

  async ended(at: Date, limit: number) {
    return [...this.#guests.values()]
      .filter((g) => (isRemoved(g) ? !g.erasedAt : !active(g, at)))
      .slice(0, limit);
  }

  async dropExpiredInvites(at: Date) {
    let dropped = 0;
    for (const [k, i] of [...this.#invites])
      if (!i.usedAt && i.expiresAt <= at.toISOString()) {
        this.#invites.delete(k);
        dropped += 1;
      }
    return dropped;
  }

  async dropInvites(tenant: string, client: string) {
    for (const [k, invite] of [...this.#invites.entries()])
      if (invite.tenant === tenant && invite.client === client) this.#invites.delete(k);
  }

  async admitQuestion(
    tenant: string,
    client: string,
    personKey: string,
    day: string,
    limit: { questions?: number; costMicroNok?: number },
  ) {
    const k = key(tenant, client, personKey, day);
    const now = this.#usage.get(k) ?? { questions: 0, costMicroNok: 0 };
    if (limit.questions !== undefined && now.questions >= limit.questions) return false;
    if (limit.costMicroNok !== undefined && now.costMicroNok >= limit.costMicroNok) return false;
    this.#usage.set(k, { ...now, questions: now.questions + 1 });
    return true;
  }

  async addCost(tenant: string, client: string, personKey: string, day: string, cost: number) {
    const k = key(tenant, client, personKey, day);
    const now = this.#usage.get(k) ?? { questions: 0, costMicroNok: 0 };
    this.#usage.set(k, { ...now, costMicroNok: now.costMicroNok + cost });
  }

  async costOf(tenant: string, client: string, personKey: string, day: string) {
    return this.#usage.get(key(tenant, client, personKey, day))?.costMicroNok ?? 0;
  }

  usageOf(tenant: string, client: string, personKey: string, day: string) {
    return this.#usage.get(key(tenant, client, personKey, day));
  }
}

export interface GuestDirectoryDeps {
  store: AppGuestStore;
  /** The invite code the BFF is redeeming for this login, set only in this process. */
  redeeming: () => string | undefined;
  /** The name from the session's verified ID token, set only by the BFF. */
  signedInName: () => string | undefined;
  audit?: (entry: AuditEntry) => Promise<void>;
  /** Deletes what is kept about an earlier, ended guest before a new invite binds the same person. */
  erase?: (guest: GuestRecord) => Promise<unknown>;
  now?: () => Date;
  newId?: () => string;
}

/** The guests of one hosted Client, as the token verifier asks for them on each login. */
export const guestDirectory = (deps: GuestDirectoryDeps) => {
  const now = deps.now ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  return (definition: ClientDefinition): GuestAccess | undefined => {
    const mode = loginModeOf(definition);
    if (mode !== 'invited' && mode !== 'anyone-with-id') return undefined;
    const tenant = definition.metadata.tenant;
    const client = definition.metadata.id;
    return {
      mode,
      find: async (login) => {
        const at = now();
        const bound = await deps.store.guest(tenant, client, login.personKey);
        if (bound && active(bound, at) && notLetInBy(mode) !== bound.addedBy)
          return bound.name ? { name: bound.name } : {};
        const code = deps.redeeming();
        const name = deps.signedInName()?.trim().slice(0, 120) || login.name;
        if (!code || !inviteCodePattern.test(code)) {
          if (bound || mode !== 'anyone-with-id' || !login.nationalId) return undefined;
          const joined = await deps.store.join({
            id: newId(),
            tenant,
            client,
            personKey: login.personKey,
            issuer: login.issuer,
            ...(name ? { name } : {}),
            assurance: login.assurance,
            addedAt: at.toISOString(),
            addedBy: 'anyone-with-id',
          });
          if (!active(joined, at)) return undefined;
          if (joined.addedAt === at.toISOString() && joined.addedBy === 'anyone-with-id')
            await deps.audit?.({
              task: newId(),
              tenant,
              action: 'platform.client.guest.join',
              actor: guestActor(login),
              at: at.toISOString(),
              outcome: 'applied',
              target: `client:${tenant}/${client}`,
              reason: 'a guest joined with BankID or MinID',
            });
          return joined.name ? { name: joined.name } : {};
        }
        if (bound && !bound.erasedAt) {
          const hash = inviteCodeHash(code);
          const usable = (await deps.store.invites(tenant, client)).some(
            (i) => i.codeHash === hash && !i.usedAt && i.expiresAt > at.toISOString(),
          );
          if (!usable) return undefined;
          const erased = await deps.erase?.(bound).then(
            () => true,
            () => false,
          );
          if (!erased) return undefined;
        }
        const outcome = await deps.store.redeem(
          inviteCodeHash(code),
          {
            id: newId(),
            tenant,
            client,
            personKey: login.personKey,
            issuer: login.issuer,
            ...(name ? { name } : {}),
            assurance: login.assurance,
            addedAt: at.toISOString(),
            addedBy: 'invite',
          },
          at,
        );
        await deps.audit?.({
          task: newId(),
          tenant,
          action: 'platform.client.guest.join',
          actor: guestActor(login),
          at: at.toISOString(),
          outcome: 'bound' in outcome ? 'applied' : 'rejected',
          target: `client:${tenant}/${client}`,
          reason:
            'bound' in outcome
              ? `a guest joined through invite ${outcome.bound.invite ?? ''}`
              : `an invite was refused: ${outcome.refused}`,
        });
        if (!('bound' in outcome)) return undefined;
        return outcome.bound.name ? { name: outcome.bound.name } : {};
      },
    };
  };
};

export interface GuestQuotaDeps {
  store: AppGuestStore;
  limitOf: (tenant: string, client: string) => Promise<GuestLimit | undefined>;
  /** Whether the model has a price, so a guest's use of it counts against the limit in kroner. */
  priced: (model: string) => boolean;
  slots: GuestRunSlots;
  now?: () => Date;
}

export const guestLimitReached = 'the day’s limit for guests of this app is reached';
export const guestBusy = `a guest runs at most ${maxGuestRunsAtOnce} questions at once`;
const retrievalOperations = new Set(['embed', 'rerank']);
export const guestModelUnpriced = 'a guest may not use a model that has no price';

export const guestRunKey = (guest: { tenant: string; client: string; personKey: string }) =>
  `${guest.tenant}\0${guest.client}\0${guest.personKey}`;

/** The runs each guest has going on this instance, by task; a hold not given back frees itself after `holdMs`. */
export class GuestRunSlots {
  #held = new Map<string, Map<string, number>>();

  constructor(
    readonly max = maxGuestRunsAtOnce,
    readonly holdMs = 15 * 60_000,
    readonly now: () => number = Date.now,
  ) {}

  take(key: string, task: string) {
    const at = this.now();
    const held = this.#held.get(key) ?? new Map<string, number>();
    for (const [id, until] of held) if (until <= at) held.delete(id);
    this.#held.set(key, held);
    if (held.size >= this.max) return false;
    held.set(task, at + this.holdMs);
    return true;
  }

  release(key: string, task: string) {
    const held = this.#held.get(key);
    held?.delete(task);
    if (held?.size === 0) this.#held.delete(key);
  }
}

/** Gives a guest's slot back when its run ends; a sub-run holds none of its own. */
export const guestRunEnded = (
  slots: GuestRunSlots,
  task: { id: string; parent?: string },
  guest: GuestRunRef | undefined,
) => {
  if (guest && task.parent === undefined) slots.release(guestRunKey(guest), task.id);
};

/** Holds a guest to the app's limits: questions and kroner per day, runs at once, and priced models only. */
export const guestQuota = (inner: QuotaCheck | undefined, deps: GuestQuotaDeps): QuotaCheck => {
  const now = deps.now ?? (() => new Date());
  return async (call) => {
    const refused = await inner?.(call);
    if (refused) return refused;
    const principal = call.principal;
    if (principal?.kind !== 'guest') return undefined;
    const client = principal.confinedTo?.client;
    if (!client || principal.confinedTo?.tenant !== call.tenant) return guestLimitReached;
    const limit = await deps.limitOf(call.tenant, client);
    if (!limit) return guestLimitReached;
    const guest = { tenant: call.tenant, client, personKey: principal.subject };
    const day = dayOf(now());
    const costLimit =
      limit.krPerDay === undefined ? undefined : Math.round(limit.krPerDay * 1_000_000);
    if (!call.run) {
      if (
        call.model !== undefined &&
        !retrievalOperations.has(call.operation ?? '') &&
        !deps.priced(call.model)
      )
        return guestModelUnpriced;
      if (
        costLimit !== undefined &&
        (await deps.store.costOf(call.tenant, client, principal.subject, day)) >= costLimit
      )
        return guestLimitReached;
      return undefined;
    }
    const key = guestRunKey(guest);
    const task = call.task ?? randomUUID();
    if (!deps.slots.take(key, task)) return guestBusy;
    const admitted = await deps.store
      .admitQuestion(call.tenant, client, principal.subject, day, {
        questions: limit.questionsPerDay,
        ...(costLimit === undefined ? {} : { costMicroNok: costLimit }),
      })
      .catch((error: unknown) => {
        deps.slots.release(key, task);
        throw error;
      });
    if (admitted) return undefined;
    deps.slots.release(key, task);
    return guestLimitReached;
  };
};

/** Gives a guest's slot back when its admitted run failed to start. */
export const guestRunNotStarted = (
  slots: GuestRunSlots,
  run: { tenant: string; task: string; principal: Principal },
) => {
  const client = run.principal.confinedTo?.client;
  if (run.principal.kind !== 'guest' || !client) return;
  slots.release(
    guestRunKey({ tenant: run.tenant, client, personKey: run.principal.subject }),
    run.task,
  );
};

export interface GuestRunRef {
  tenant: string;
  client: string;
  personKey: string;
}

/** The guest who started a task, from the task's principal reference. */
export const guestOfTask = (task: {
  tenant: string;
  principal: { kind: string; id: string };
  service: { frontend?: string };
}): GuestRunRef | undefined => {
  if (task.principal.kind !== 'guest' || !task.service.frontend) return undefined;
  try {
    const [, subject] = JSON.parse(task.principal.id) as [unknown, unknown];
    return typeof subject === 'string'
      ? { tenant: task.tenant, client: task.service.frontend, personKey: subject }
      : undefined;
  } catch {
    return undefined;
  }
};

export const addGuestCost = (
  store: AppGuestStore,
  guest: GuestRunRef,
  costMicroNok: number,
  at: Date,
) =>
  costMicroNok > 0
    ? store.addCost(guest.tenant, guest.client, guest.personKey, dayOf(at), costMicroNok)
    : Promise.resolve();

export interface GuestErasure {
  store: AppGuestStore;
  conversations?: ConversationStore;
  /** What else goes with a deleted conversation: its files, chunks and thread traces. */
  conversationDeleted?: (owner: { tenant: string; user: string }, id: string) => Promise<void>;
  projects?: UserProjectStore;
  warn?: (message: string, fields?: Record<string, string>) => void;
  now?: () => Date;
}

/** Deletes a guest, its usage and its conversations; its runs stay under the service's retention. */
export const eraseGuest = async (
  deps: GuestErasure,
  tenant: string,
  client: string,
  id: string,
): Promise<GuestRecord | undefined> => {
  const now = deps.now ?? (() => new Date());
  const removed = await deps.store.removeGuest(tenant, client, id, now());
  if (!removed) return removed;
  const owner = { tenant, user: `${removed.issuer}|${removed.personKey}` };
  if (deps.conversations)
    for (;;) {
      const page = await deps.conversations.list(owner, { pageSize: 100, pageIndex: 0 });
      if (page.conversations.length === 0) break;
      for (const c of page.conversations) {
        await deps.conversationDeleted?.(owner, c.id);
        await deps.conversations.delete(owner, c.id);
      }
    }
  for (const project of (await deps.projects?.list(owner)) ?? [])
    await deps.projects?.delete(owner, project.id);
  await deps.store.erased(tenant, client, id, now());
  return removed;
};

export interface HostedLogin {
  tenant: string;
  client: string;
  mode: LoginMode;
}

/** Deletes guests whose end date passed, whose erasure did not finish or whose Client's mode no longer lets them in, and invites that expired unused. */
export const sweepGuests = async (
  deps: GuestErasure,
  at: Date,
  logins: () => Promise<HostedLogin[]> = async () => [],
) => {
  let erased = 0;
  let failed = 0;
  const listed = await logins().catch(() => {
    failed += 1;
    deps.warn?.('the guest sweep could not list the hosted apps');
    return [];
  });
  for (const { tenant, client, mode } of listed) {
    const addedBy = notLetInBy(mode);
    if (addedBy === null) continue;
    try {
      await deps.store.removeGuests(tenant, client, at, addedBy, at);
      if (addedBy === undefined) await deps.store.dropInvites(tenant, client);
    } catch {
      failed += 1;
    }
  }
  for (const guest of await deps.store.ended(at, 500)) {
    try {
      if (await eraseGuest(deps, guest.tenant, guest.client, guest.id)) erased += 1;
    } catch {
      failed += 1;
    }
  }
  const invites = await deps.store.dropExpiredInvites(at);
  return { erased, failed, invites };
};

/** Cuts off the guests and invites a Client's new login mode no longer lets in, and returns the step that runs once the mode is saved. */
export const endGuestsOnModeChange = async (
  deps: GuestErasure,
  tenant: string,
  client: string,
  before: LoginMode,
  after: LoginMode | undefined,
): Promise<(() => Promise<void>) | undefined> => {
  if (!guestModes.includes(before) || before === after) return undefined;
  const all = after === undefined || !guestModes.includes(after);
  const now = deps.now ?? (() => new Date());
  const cut = async () => {
    const removed = await deps.store.removeGuests(
      tenant,
      client,
      now(),
      all ? undefined : 'anyone-with-id',
    );
    if (all) await deps.store.dropInvites(tenant, client);
    return removed;
  };
  const first = await cut();
  return async () => {
    const late = await cut().catch(() => {
      deps.warn?.('guests who joined during a login mode change are left to the sweep', {
        tenant,
        client,
      });
      return [];
    });
    for (const guest of [...first, ...late])
      await eraseGuest(deps, tenant, client, guest.id).catch(() => undefined);
  };
};

export const isGuest = (principal: Principal | undefined) => principal?.kind === 'guest';
