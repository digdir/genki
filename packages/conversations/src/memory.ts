import type { Principal } from '@genai/contracts';
import { nanoId, type Owner } from './store.js';

/** One login's memory in one service of one organisation: never read across any of the three. */
export interface MemoryOwner extends Owner {
  service: string;
}

/** «Om deg»: what the user wrote about themselves for the service. */
export interface AboutYou {
  role?: string;
  subjects?: string[];
  note?: string;
}

export interface MemoryProfile {
  about: AboutYou;
  /** «Husk ting fra tidligere tråder»; off until the user turns it on. */
  remember: boolean;
}

export interface UserMemory {
  id: string;
  service: string;
  text: string;
  /** The project of the thread it was learnt in; it is read only in that project. */
  project?: string;
  thread?: string;
  /** The run that taught it, for the «Husket» line under that answer. */
  task?: string;
  created: number;
  updated: number;
  lastUsed: number;
}

export interface NewUserMemory {
  text: string;
  project?: string;
  thread?: string;
  task?: string;
}

/** Which memories to list: those of one project, those in no project (`null`), or all. */
export interface MemoryFilter {
  project?: string | null;
}

export interface UserMemoryStore {
  profile(owner: MemoryOwner): Promise<MemoryProfile>;
  saveProfile(owner: MemoryOwner, changes: Partial<MemoryProfile>): Promise<MemoryProfile>;
  list(owner: MemoryOwner, filter?: MemoryFilter): Promise<UserMemory[]>;
  add(owner: MemoryOwner, input: NewUserMemory): Promise<UserMemory>;
  learn(owner: MemoryOwner, input: NewUserMemory): Promise<UserMemory | undefined>;
  update(owner: MemoryOwner, id: string, text: string): Promise<UserMemory | undefined>;
  forget(owner: MemoryOwner, id: string): Promise<boolean>;
  /** «Glem alt»: every row of the owner in the service, and the key they were sealed with. */
  clear(owner: MemoryOwner): Promise<number>;
  used(owner: MemoryOwner, ids: readonly string[]): Promise<void>;
  /** The owner of the service turns memory off or deletes it all: every login's rows and keys. */
  clearService(tenant: string, service: string): Promise<number>;
  clearUser(tenant: string, user: string): Promise<number>;
  /** Every service with stored memory, for the nightly retention. */
  services(): Promise<{ tenant: string; service: string }[]>;
  /** Deletes learnt memories of the service unused since `before`; «Om deg» stays. */
  expire(tenant: string, service: string, before: number): Promise<number>;
}

export const memoryLimits = {
  text: 300,
  role: 200,
  subject: 60,
  subjects: 10,
  note: 1000,
  perOwner: 200,
  perAnswer: 20,
} as const;

export const defaultRetentionDays = 180;

/** What the service lets memory do: `spec.memory`, absent means off. */
export interface ServiceMemory {
  about: boolean;
  learn: boolean;
  retentionDays: number;
  model?: string;
}

export type MemoryAction =
  'saved' | 'changed' | 'forgotten' | 'cleared' | 'about-changed' | 'setting-changed';

/** What the audit log keeps of a memory event: ids and who, never the text. */
export interface MemoryEvent {
  action: MemoryAction;
  principal: Principal;
  tenant: string;
  service: string;
  memory?: string;
  count?: number;
}

const cleanAbout = (about: AboutYou): AboutYou => ({
  ...(about.role?.trim() ? { role: about.role.trim() } : {}),
  ...(about.subjects?.length ? { subjects: [...about.subjects] } : {}),
  ...(about.note?.trim() ? { note: about.note.trim() } : {}),
});

const ownerKey = (owner: MemoryOwner) => `${owner.tenant}\u0000${owner.service}\u0000${owner.user}`;

/** Memory kept in the process, for tests and a platform without a database. */
export class InMemoryUserMemoryStore implements UserMemoryStore {
  readonly #profiles = new Map<string, MemoryProfile>();
  readonly #rows = new Map<string, UserMemory & { owner: string; tenant: string }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async profile(owner: MemoryOwner) {
    return structuredClone(this.#profiles.get(ownerKey(owner)) ?? { about: {}, remember: false });
  }

  async saveProfile(owner: MemoryOwner, changes: Partial<MemoryProfile>) {
    const current = await this.profile(owner);
    const next: MemoryProfile = {
      about: changes.about ? cleanAbout(changes.about) : current.about,
      remember: changes.remember ?? current.remember,
    };
    this.#profiles.set(ownerKey(owner), next);
    return structuredClone(next);
  }

  async list(owner: MemoryOwner, filter: MemoryFilter = {}) {
    return [...this.#rows.values()]
      .filter((m) => m.owner === ownerKey(owner))
      .filter(
        (m) =>
          filter.project === undefined ||
          (filter.project === null ? m.project === undefined : m.project === filter.project),
      )
      .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
      .map(({ owner: _owner, tenant: _tenant, ...m }) => structuredClone(m));
  }

  async add(owner: MemoryOwner, input: NewUserMemory) {
    const at = this.now();
    const memory: UserMemory = {
      id: nanoId(),
      service: owner.service,
      text: input.text,
      ...(input.project ? { project: input.project } : {}),
      ...(input.thread ? { thread: input.thread } : {}),
      ...(input.task ? { task: input.task } : {}),
      created: at,
      updated: at,
      lastUsed: at,
    };
    this.#rows.set(memory.id, { ...memory, owner: ownerKey(owner), tenant: owner.tenant });
    return structuredClone(memory);
  }

  async learn(owner: MemoryOwner, input: NewUserMemory) {
    return (await this.profile(owner)).remember ? this.add(owner, input) : undefined;
  }

  async update(owner: MemoryOwner, id: string, text: string) {
    const found = this.#find(owner, id);
    if (!found) return undefined;
    found.text = text;
    found.updated = this.now();
    return [found].map(({ owner: _owner, tenant: _tenant, ...m }) => structuredClone(m))[0];
  }

  async forget(owner: MemoryOwner, id: string) {
    if (!this.#find(owner, id)) return false;
    this.#rows.delete(id);
    return true;
  }

  async clear(owner: MemoryOwner) {
    const mine = [...this.#rows.values()].filter((m) => m.owner === ownerKey(owner));
    for (const m of mine) this.#rows.delete(m.id);
    this.#profiles.delete(ownerKey(owner));
    return mine.length;
  }

  async used(owner: MemoryOwner, ids: readonly string[]) {
    const at = this.now();
    for (const id of ids) {
      const found = this.#find(owner, id);
      if (found) found.lastUsed = at;
    }
  }

  async clearService(tenant: string, service: string) {
    const prefix = `${tenant}\u0000${service}\u0000`;
    const rows = [...this.#rows.values()].filter((m) => m.owner.startsWith(prefix));
    for (const m of rows) this.#rows.delete(m.id);
    const profiles = [...this.#profiles.keys()].filter((k) => k.startsWith(prefix));
    for (const k of profiles) this.#profiles.delete(k);
    return rows.length;
  }

  async clearUser(tenant: string, user: string) {
    let cleared = 0;
    for (const found of await this.services())
      if (found.tenant === tenant)
        cleared += await this.clear({ tenant, service: found.service, user });
    return cleared;
  }

  async services() {
    const seen = new Map<string, { tenant: string; service: string }>();
    for (const key of [...this.#profiles.keys(), ...[...this.#rows.values()].map((m) => m.owner)]) {
      const [tenant = '', service = ''] = key.split('\u0000');
      seen.set(`${tenant}\u0000${service}`, { tenant, service });
    }
    return [...seen.values()];
  }

  async expire(tenant: string, service: string, before: number) {
    const prefix = `${tenant}\u0000${service}\u0000`;
    const old = [...this.#rows.values()].filter(
      (m) => m.owner.startsWith(prefix) && m.lastUsed < before,
    );
    for (const m of old) this.#rows.delete(m.id);
    return old.length;
  }

  #find(owner: MemoryOwner, id: string) {
    const found = this.#rows.get(id);
    return found && found.owner === ownerKey(owner) ? found : undefined;
  }
}

/** What a run reads: «Om deg», and in a project only that project's memories, else those in none. */
export const readMemory = async (
  store: UserMemoryStore,
  owner: MemoryOwner,
  setting: ServiceMemory,
  project?: string,
): Promise<{ about?: AboutYou; memories?: string[] } | undefined> => {
  const profile = await store.profile(owner);
  const about = setting.about ? cleanAbout(profile.about) : {};
  const learnt = (
    setting.learn && profile.remember ? await store.list(owner, { project: project ?? null }) : []
  )
    .sort((a, b) => b.lastUsed - a.lastUsed || b.created - a.created)
    .slice(0, memoryLimits.perAnswer);
  if (learnt.length > 0)
    await store.used(
      owner,
      learnt.map((m) => m.id),
    );
  const memories = learnt.map((m) => m.text);
  if (Object.keys(about).length === 0 && memories.length === 0) return undefined;
  return {
    ...(Object.keys(about).length > 0 ? { about } : {}),
    ...(memories.length > 0 ? { memories } : {}),
  };
};

const personKinds: ReadonlySet<string> = new Set(['employee', 'citizen', 'operator', 'guest']);

/** Memory belongs to one person: a key's own login is shared by everyone who uses it. */
export const remembersOnePerson = (
  caller: { principal: { kind: string }; externalUsers?: boolean },
  request: Request,
) =>
  caller.externalUsers
    ? Boolean(request.headers.get('x-user-id')?.trim())
    : personKinds.has(caller.principal.kind);

/** Memory is the caller's organisation's: a service shared from another one never reads or learns it. */
export const runsOwnService = (principal: { tenant?: string }, capability: string | undefined) =>
  principal.tenant !== undefined && capability?.split('/')[0] === principal.tenant;

export const memoryLineHeader = 'genai-memory';
export const environmentOf = (request: Request) =>
  request.headers.get('genai-environment')?.trim() || undefined;
