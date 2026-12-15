import { Hono, type Context } from 'hono';
import type { Principal } from '@genai/contracts';
import { findPii, type PiiCategory } from '@genai/guardrails';
import {
  fail,
  HttpError,
  ownerOf,
  publicConversation,
  readBody,
  type ConversationAuthenticator,
} from './routes.js';
import { nanoId, type ConversationStore, type Owner } from './store.js';

/** A login's own project: a name, a goal and its threads. Not the org-level `project` config kind. */
export interface UserProject {
  id: string;
  tenant: string;
  owner: string;
  name: string;
  goal: string;
  created: number;
  updated: number;
}

export interface NewUserProject {
  name: string;
  goal: string;
}

export interface UserProjectStore {
  create(owner: Owner, input: NewUserProject): Promise<UserProject>;
  list(owner: Owner): Promise<UserProject[]>;
  get(owner: Owner, id: string): Promise<UserProject | undefined>;
  update(
    owner: Owner,
    id: string,
    changes: Partial<NewUserProject>,
  ): Promise<UserProject | undefined>;
  delete(owner: Owner, id: string): Promise<boolean>;
}

/** A thread was moved into a project that is gone, or was deleted while the thread moved. */
export class UserProjectNotFoundError extends Error {
  constructor() {
    super('Project not found');
  }
}

export const userProjectLimits = { name: 100, goal: 4000 } as const;

export type UserProjectAction = 'created' | 'changed' | 'thread-moved' | 'deleted';

/** What the audit log keeps of a project event: ids and who, never the name or the goal. */
export interface UserProjectEvent {
  action: UserProjectAction;
  principal: Principal;
  tenant: string;
  project: string;
  thread?: string;
}

export class InMemoryUserProjectStore implements UserProjectStore {
  readonly #projects = new Map<string, UserProject>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async create(owner: Owner, input: NewUserProject) {
    const at = this.now();
    const project: UserProject = {
      id: nanoId(),
      tenant: owner.tenant,
      owner: owner.user,
      name: input.name,
      goal: input.goal,
      created: at,
      updated: at,
    };
    this.#projects.set(project.id, project);
    return structuredClone(project);
  }

  async list(owner: Owner) {
    return [...this.#projects.values()]
      .filter((p) => this.#owns(owner, p))
      .sort((a, b) => b.created - a.created)
      .map((p) => structuredClone(p));
  }

  async get(owner: Owner, id: string) {
    const found = this.#find(owner, id);
    return found && structuredClone(found);
  }

  async update(owner: Owner, id: string, changes: Partial<NewUserProject>) {
    const found = this.#find(owner, id);
    if (!found) return undefined;
    if (changes.name !== undefined) found.name = changes.name;
    if (changes.goal !== undefined) found.goal = changes.goal;
    found.updated = this.now();
    return structuredClone(found);
  }

  async delete(owner: Owner, id: string) {
    if (!this.#find(owner, id)) return false;
    this.#projects.delete(id);
    return true;
  }

  #owns(owner: Owner, p: UserProject) {
    return p.tenant === owner.tenant && p.owner === owner.user;
  }

  #find(owner: Owner, id: string) {
    const found = this.#projects.get(id);
    return found && this.#owns(owner, found) ? found : undefined;
  }
}

/**
 * A project's own documents (#1188), kept beside the project by the API. Only the caller's own projects
 * reach it: the routes find the project owned by the caller first.
 */
export interface UserProjectDocuments {
  /** How many documents each of the caller's projects has; a project without any may be left out. */
  counts(principal: Principal): Promise<Record<string, number>>;
  /** Marks the project's documents `deleting` and sends their deletes; may run again. */
  remove(principal: Principal, project: string): Promise<void>;
}

export interface UserProjectRoutesOptions {
  projects: UserProjectStore;
  conversations: ConversationStore;
  auth: ConversationAuthenticator;
  documents?: UserProjectDocuments;
  onEvent?: (event: UserProjectEvent) => Promise<void>;
}

const notFound = () => new HttpError(404, 'Project not found', undefined, 'project_not_found');

const textField = (value: unknown, name: keyof typeof userProjectLimits) => {
  if (typeof value !== 'string') throw new HttpError(400, `Invalid parameter value: ${name}`);
  const text = value.trim();
  if (text.length === 0 || text.length > userProjectLimits[name])
    throw new HttpError(
      400,
      `The ${name} must be 1 to ${userProjectLimits[name]} characters`,
      undefined,
      'invalid_length',
    );
  return text;
};

const identifying: readonly PiiCategory[] = [
  'national-id',
  'd-number',
  'phone',
  'email',
  'account-number',
];

const goalField = (value: unknown) => {
  const goal = textField(value, 'goal');
  if (findPii(goal, identifying).length > 0)
    throw new HttpError(
      400,
      'The goal must not hold personal data such as an ID number, phone, email or account number',
      undefined,
      'goal_has_personal_data',
    );
  return goal;
};

const projectFields = new Set(['name', 'goal']);

const publicProject = (p: UserProject, documents?: number) => ({
  id: p.id,
  name: p.name,
  goal: p.goal,
  created: p.created,
  updated: p.updated,
  ...(documents === undefined ? {} : { documents }),
});

/** The threads of a project, all of them: a project has no paging of its own. */
const threadsIn = async (conversations: ConversationStore, owner: Owner, project: string) =>
  (
    await conversations.list(owner, {
      pageSize: Number.MAX_SAFE_INTEGER,
      pageIndex: 0,
      project,
    })
  ).conversations;

export const userProjectRoutes = ({
  projects,
  conversations,
  auth,
  documents,
  onEvent,
}: UserProjectRoutesOptions) => {
  const app = new Hono();

  const caller = async (c: Context) => {
    const found = await auth.authenticate(c.req.raw);
    if (!found) throw new HttpError(401, 'Unauthorized');
    return { principal: found.principal, ...ownerOf(found, c.req.raw) };
  };

  const record = (
    who: { principal: Principal; owner: Owner },
    action: UserProjectAction,
    project: string,
    thread?: string,
  ) =>
    onEvent?.({
      action,
      principal: who.principal,
      tenant: who.owner.tenant,
      project,
      ...(thread === undefined ? {} : { thread }),
    });

  app.get('/api/projects', async (c) => {
    try {
      const { owner, principal } = await caller(c);
      const listed = await projects.list(owner);
      const counts = documents && listed.length > 0 ? await documents.counts(principal) : undefined;
      return c.json({
        projects: listed.map((p) => publicProject(p, counts && (counts[p.id] ?? 0))),
      });
    } catch (error) {
      return fail(c, error, 'Failed to list projects');
    }
  });

  app.post('/api/projects', async (c) => {
    try {
      const who = await caller(c);
      const body = await readBody(c);
      const created = await projects.create(who.owner, {
        name: textField(body.name, 'name'),
        goal: goalField(body.goal),
      });
      await record(who, 'created', created.id);
      return c.json({ project: publicProject(created) }, 201);
    } catch (error) {
      return fail(c, error, 'Failed to create project');
    }
  });

  app.get('/api/projects/:id', async (c) => {
    try {
      const { owner } = await caller(c);
      const found = await projects.get(owner, c.req.param('id'));
      if (!found) throw notFound();
      return c.json({ project: publicProject(found) });
    } catch (error) {
      return fail(c, error, 'Failed to get project');
    }
  });

  app.put('/api/projects/:id', async (c) => {
    try {
      const who = await caller(c);
      const body = await readBody(c);
      const unknown = Object.keys(body).filter((key) => !projectFields.has(key));
      if (unknown.length > 0)
        throw new HttpError(
          400,
          `Unknown field: ${unknown.join(', ')}`,
          undefined,
          'unknown_field',
        );
      const changes = {
        ...(body.name === undefined ? {} : { name: textField(body.name, 'name') }),
        ...(body.goal === undefined ? {} : { goal: goalField(body.goal) }),
      };
      if (Object.keys(changes).length === 0)
        throw new HttpError(400, 'Give a name or a goal', undefined, 'invalid_request');
      const updated = await projects.update(who.owner, c.req.param('id'), changes);
      if (!updated) throw notFound();
      await record(who, 'changed', updated.id);
      return c.json({ project: publicProject(updated) });
    } catch (error) {
      return fail(c, error, 'Failed to update project');
    }
  });

  app.delete('/api/projects/:id', async (c) => {
    try {
      const who = await caller(c);
      const id = c.req.param('id');
      if (!(await projects.get(who.owner, id))) throw notFound();
      // Back to «Tråder» first: a delete stopped halfway leaves a project the user can delete again.
      const threads = await threadsIn(conversations, who.owner, id);
      for (const thread of threads)
        await conversations.update(who.owner, thread.id, { project: null });
      // Its documents go before it, and once more after: an upload that raced the delete is caught.
      await documents?.remove(who.principal, id);
      if (!(await projects.delete(who.owner, id))) throw notFound();
      await documents?.remove(who.principal, id);
      await record(who, 'deleted', id);
      return c.json({ success: true, threads: threads.length });
    } catch (error) {
      return fail(c, error, 'Failed to delete project');
    }
  });

  app.put('/api/conversations/:id/project', async (c) => {
    try {
      const who = await caller(c);
      const body = await readBody(c);
      const target = body.projectId;
      if (target !== null && (typeof target !== 'string' || target.trim() === ''))
        throw new HttpError(400, 'Invalid parameter value: projectId');
      const id = c.req.param('id');
      const thread = await conversations.get(who.owner, id);
      if (!thread)
        throw new HttpError(404, 'Conversation not found', undefined, 'conversation_not_found');
      if (target !== null && !(await projects.get(who.owner, target))) throw notFound();
      const from = thread.project;
      const moved = await conversations
        .update(who.owner, id, { project: target })
        .catch((error: unknown) => {
          throw error instanceof UserProjectNotFoundError ? notFound() : error;
        });
      if (!moved)
        throw new HttpError(404, 'Conversation not found', undefined, 'conversation_not_found');
      if (from && from !== target) await record(who, 'thread-moved', from, id);
      if (target !== null && from !== target) await record(who, 'thread-moved', target, id);
      return c.json({ conversation: publicConversation(moved) });
    } catch (error) {
      return fail(c, error, 'Failed to move conversation');
    }
  });

  return app;
};
