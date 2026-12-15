import { randomUUID } from 'node:crypto';
import type { MemberNameList, NamedLogin } from '@genai/identity';
import type { AuditEntry } from './admin.js';
import {
  appendVersion,
  platformScope,
  VersionConflict,
  type ConfigEntry,
  type ConfigEntryStore,
} from './config-store.js';

type Env = Record<string, string | undefined>;

export const memberNameKind = 'member-name';
export const memberNameLoginAction = 'platform.login.member-name';
export const maxNameLength = 200;

/** Logins by name run only in the test tier (ADR 0033). */
export const memberNamesOn = (env: Env) => env.GENAI_ENV === 'test';

interface Binding {
  issuer: string;
  subject: string;
}

interface Spec {
  name: string;
  addedBy: string;
  addedAt: string;
  reason: string;
  boundTo?: Binding;
  boundAt?: string;
}

export interface MemberName {
  id: string;
  name: string;
  addedBy: string;
  addedAt: string;
  reason: string;
  bound: boolean;
  boundAt?: string;
}

export const normalisedName = (name: string) =>
  name
    .normalize('NFC')
    .toLocaleLowerCase('nb')
    .replace(/[‐-―]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** The normalised full name, `Family, Given` turned around; undefined for a single word. */
export const fullNameOf = (name: string | undefined): string | undefined => {
  if (!name) return undefined;
  const comma = name.split(',');
  const full = normalisedName(comma.length === 2 ? `${comma[1]} ${comma[0]}` : name);
  return full.split(' ').length < 2 ? undefined : full;
};

const shown = (entry: ConfigEntry<Spec>): MemberName => ({
  id: entry.id,
  name: entry.spec.name,
  addedBy: entry.spec.addedBy,
  addedAt: entry.spec.addedAt,
  reason: entry.spec.reason,
  bound: entry.spec.boundTo !== undefined,
  ...(entry.spec.boundAt ? { boundAt: entry.spec.boundAt } : {}),
});

export type AddRefusal = 'not-a-full-name' | 'already-listed';

/** The names operators keep, read from the store at every call, so a change counts at the next login. */
export const memberNames = (store: ConfigEntryStore, now: () => Date = () => new Date()) => {
  const live = async () =>
    (
      (await store.latest({ kind: memberNameKind, scope: platformScope })) as ConfigEntry<Spec>[]
    ).filter((e) => !e.deleted);
  const find = async (name: string) => {
    const wanted = fullNameOf(name);
    return wanted === undefined
      ? undefined
      : (await live()).find((e) => fullNameOf(e.spec.name) === wanted);
  };
  return {
    list: async () => (await live()).map(shown).sort((a, b) => a.name.localeCompare(b.name, 'nb')),
    any: async () => (await live()).length > 0,
    find,
    add: async (name: string, by: string, reason: string): Promise<MemberName | AddRefusal> => {
      const trimmed = name.trim().replace(/\s+/g, ' ');
      if (trimmed.length > maxNameLength || fullNameOf(trimmed) === undefined)
        return 'not-a-full-name';
      if (await find(trimmed)) return 'already-listed';
      const at = now().toISOString();
      const saved = await appendVersion<Spec>(store, {
        kind: memberNameKind,
        scope: platformScope,
        id: randomUUID(),
        spec: { name: trimmed, addedBy: by, addedAt: at, reason },
        deleted: false,
        by,
        reason,
        at,
      });
      return shown(saved);
    },
    remove: async (id: string, by: string, reason: string): Promise<MemberName | undefined> => {
      const entry = (await live()).find((e) => e.id === id);
      if (!entry) return undefined;
      await appendVersion<Spec>(store, {
        kind: memberNameKind,
        scope: platformScope,
        id,
        spec: entry.spec,
        deleted: true,
        by,
        reason,
        ifVersion: entry.version,
      });
      return shown(entry);
    },
    /** The login the entry is bound to, binding it to this one when it has none yet. */
    bind: async (entry: ConfigEntry<Spec>, login: NamedLogin): Promise<Binding | undefined> => {
      if (entry.spec.boundTo) return entry.spec.boundTo;
      const boundTo = { issuer: login.issuer, subject: login.subject };
      try {
        await appendVersion<Spec>(store, {
          kind: memberNameKind,
          scope: platformScope,
          id: entry.id,
          spec: { ...entry.spec, boundTo, boundAt: now().toISOString() },
          deleted: false,
          by: `employee:${login.issuer}:${login.subject}`,
          reason: 'bound on first login',
          ifVersion: entry.version,
        });
        return boundTo;
      } catch (error) {
        if (!(error instanceof VersionConflict)) throw error;
        const latest = (await store.history(memberNameKind, platformScope, entry.id)).at(-1) as
          ConfigEntry<Spec> | undefined;
        return latest && !latest.deleted ? latest.spec.boundTo : undefined;
      }
    },
  };
};

export type MemberNames = ReturnType<typeof memberNames>;

const seenLimit = 10_000;

/** Member rights for a login whose name is on the list and bound to it; each grant and refusal audited once per token. */
export const memberNameLogins = (deps: {
  names: MemberNames;
  tenant: string;
  audit: (entry: AuditEntry) => Promise<void>;
  now?: () => Date;
  newId?: () => string;
  sessionName?: () => string | undefined;
  onFailure?: (error: unknown) => void;
}): MemberNameList => {
  const seen = new Set<string>();
  const record = async (
    login: NamedLogin,
    entry: ConfigEntry<Spec>,
    outcome: AuditEntry['outcome'],
  ) => {
    const key = [login.issuer, login.subject, entry.id, outcome, login.issuedAt ?? ''].join(
      '\u0000',
    );
    if (seen.has(key)) return;
    await deps.audit({
      task: (deps.newId ?? randomUUID)(),
      tenant: deps.tenant,
      action: memberNameLoginAction,
      actor: `employee:${login.issuer}:${login.subject}`,
      at: (deps.now?.() ?? new Date()).toISOString(),
      outcome,
      target: `member-name:${entry.id}`,
      reason:
        outcome === 'applied'
          ? `${login.name} got member rights by the name list, logged in with ${login.method}`
          : `${login.name} is on the name list for another login and was refused, logged in with ${login.method}`,
    });
    if (seen.size >= seenLimit) seen.clear();
    seen.add(key);
  };
  return {
    admits: async (login) => {
      const entry = await deps.names.find(login.name);
      if (!entry) return false;
      const bound = await deps.names.bind(entry, login);
      const same = bound?.issuer === login.issuer && bound.subject === login.subject;
      await record(login, entry, same ? 'applied' : 'rejected');
      return same;
    },
    ...(deps.sessionName ? { sessionName: deps.sessionName } : {}),
    ...(deps.onFailure ? { onFailure: deps.onFailure } : {}),
  };
};

/** The error's kind, for a log line without the token or the name. */
export const failureFields = (error: unknown) => ({
  kind: error instanceof Error ? error.name : 'unknown',
});
