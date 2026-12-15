import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import {
  conversationRoutes,
  conversationTurns,
  InMemoryConversationStore,
  InMemoryUserProjectStore,
  ownerOf,
  UserProjectNotFoundError,
  userProjectRoutes,
  type ConversationCaller,
  type ConversationChanges,
  type Owner,
  type UserProjectDocuments,
  type UserProjectEvent,
} from './index.js';

const employee = (subject: string, tenant = '991825827'): ConversationCaller => ({
  principal: { kind: 'employee', issuer: 'https://ansattporten.no', subject, tenant },
});

const callers: Record<string, ConversationCaller> = {
  kari: employee('kari'),
  ola: employee('ola'),
  nav: employee('kari', '889640782'),
};

const AGENT = 'kunnskapsassistenten__default';

const setup = (
  conversations = new InMemoryConversationStore(),
  documents?: UserProjectDocuments,
  projects = new InMemoryUserProjectStore(),
) => {
  const events: UserProjectEvent[] = [];
  const auth = {
    authenticate: async (request: Request) => {
      const who = request.headers.get('authorization')?.replace('Bearer ', '');
      return who ? callers[who] : undefined;
    },
  };
  const app = new Hono();
  app.route(
    '/',
    userProjectRoutes({
      projects,
      conversations,
      auth,
      ...(documents ? { documents } : {}),
      onEvent: async (event) => {
        events.push(event);
      },
    }),
  );
  app.route(
    '/',
    conversationRoutes({
      store: conversations,
      auth,
      selectAgent: async () => ({ ok: true, agentId: AGENT }),
    }),
  );
  const send = (path: string, who: string, method = 'GET', body?: unknown) =>
    app.request(path, {
      method,
      headers: {
        authorization: `Bearer ${who}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const turns = conversationTurns(conversations, auth.authenticate, () => 'fresh', projects);
  const asking = (who: string) =>
    new Request('http://localhost/v1/chat/completions', {
      headers: { authorization: `Bearer ${who}` },
    });
  const thread = async (who: string, title = 'Tråd') => {
    const res = await send('/api/conversations', who, 'POST', { title });
    return ((await res.json()) as { conversation: { id: string } }).conversation.id;
  };
  const project = async (who: string, name = 'Tilskudd', goal = 'Svar i punkter.') => {
    const res = await send('/api/projects', who, 'POST', { name, goal });
    expect(res.status).toBe(201);
    return ((await res.json()) as { project: { id: string } }).project.id;
  };
  const move = (who: string, threadId: string, projectId: string | null) =>
    send(`/api/conversations/${threadId}/project`, who, 'PUT', { projectId });
  const listed = async (who: string, query = '') => {
    const res = await send(`/api/conversations${query}`, who);
    return ((await res.json()) as { conversations: { id: string }[] }).conversations.map(
      (c) => c.id,
    );
  };
  return { send, turns, asking, thread, project, move, listed, events, conversations, projects };
};

describe('user projects', () => {
  it('another user in the same organisation gets 404 on a project and does not see it in the list', async () => {
    const { send, project } = setup();
    const id = await project('kari');
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', { name: 'Mitt', goal: 'Mitt mål.' }],
      ['DELETE', undefined],
    ] as const) {
      const res = await send(`/api/projects/${id}`, 'ola', method, body);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'project_not_found' });
    }
    const missing = await (await send('/api/projects/nothing-here', 'ola')).json();
    expect(await (await send(`/api/projects/${id}`, 'ola')).json()).toEqual(missing);
    const list = (await (await send('/api/projects', 'ola')).json()) as { projects: unknown[] };
    expect(list.projects).toEqual([]);
    const own = (await (await send(`/api/projects/${id}`, 'kari')).json()) as {
      project: { name: string; goal: string };
    };
    expect(own.project).toMatchObject({ name: 'Tilskudd', goal: 'Svar i punkter.' });
  });

  it('a project in another organisation answers 404', async () => {
    const { send, project } = setup();
    const id = await project('kari');
    const res = await send(`/api/projects/${id}`, 'nav');
    expect(res.status).toBe(404);
    const list = (await (await send('/api/projects', 'nav')).json()) as { projects: unknown[] };
    expect(list.projects).toEqual([]);
  });

  it('a thread cannot be moved into another user’s project', async () => {
    const { project, thread, move, events } = setup();
    const karis = await project('kari');
    const olas = await thread('ola');
    const res = await move('ola', olas, karis);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'project_not_found' });
    const intoOthersThread = await move('kari', olas, karis);
    expect(intoOthersThread.status).toBe(404);
    expect(await intoOthersThread.json()).toMatchObject({ code: 'conversation_not_found' });
    expect(events.filter((e) => e.action === 'thread-moved')).toEqual([]);
  });

  it('a move into a project deleted while the thread was moved answers 404 and records no move', async () => {
    // The Postgres store refuses the write once the project is gone (its foreign key).
    class DeletedMeanwhile extends InMemoryConversationStore {
      override async update(owner: Owner, id: string, changes: ConversationChanges) {
        if (typeof changes.project === 'string') throw new UserProjectNotFoundError();
        return super.update(owner, id, changes);
      }
    }
    const { project, thread, move, events } = setup(new DeletedMeanwhile());
    const id = await project('kari');
    const res = await move('kari', await thread('kari'), id);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'project_not_found' });
    expect(events.filter((e) => e.action === 'thread-moved')).toEqual([]);
  });

  it('a thread moved into a project uses its goal from the next question and earlier answers do not change', async () => {
    const { project, thread, move, turns, asking, conversations } = setup();
    const id = await project('kari', 'Tilskudd', 'Svar alltid med en punktliste.');
    const threadId = await thread('kari');
    const owner = { tenant: '991825827', user: 'https://ansattporten.no|kari' };
    await conversations.append(owner, threadId, { role: 'user', text: 'Hva er fristen?' });
    await conversations.append(owner, threadId, { role: 'assistant', text: 'Fristen er 1. mars.' });
    const before = await turns.open(asking('kari'), { conversationId: threadId, agentId: AGENT });
    expect(before).toMatchObject({ ok: true });
    expect(before.ok && before.instructions).toBeFalsy();
    expect((await move('kari', threadId, id)).status).toBe(200);
    const after = await turns.open(asking('kari'), { conversationId: threadId, agentId: AGENT });
    expect(after.ok && after.instructions).toBe('Svar alltid med en punktliste.');
    expect(after.ok && after.history).toEqual([
      { role: 'user', text: 'Hva er fristen?' },
      { role: 'assistant', text: 'Fristen er 1. mars.' },
    ]);
  });

  it('a thread moved out of its project answers without the goal from the next question', async () => {
    const { project, thread, move, turns, asking, listed, events } = setup();
    const id = await project('kari');
    const threadId = await thread('kari');
    await move('kari', threadId, id);
    const res = await move('kari', threadId, null);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ conversation: { id: threadId, projectId: null } });
    const opened = await turns.open(asking('kari'), { conversationId: threadId, agentId: AGENT });
    expect(opened.ok && opened.instructions).toBeFalsy();
    expect(await listed('kari', '?project=none')).toEqual([threadId]);
    expect(events.filter((e) => e.action === 'thread-moved')).toEqual([
      expect.objectContaining({ project: id, thread: threadId }),
      expect.objectContaining({ project: id, thread: threadId }),
    ]);
  });

  it('a changed goal applies from the next question in every thread of the project', async () => {
    const { send, project, thread, move, turns, asking } = setup();
    const id = await project('kari', 'Tilskudd', 'Svar i punkter.');
    const first = await thread('kari');
    const second = await thread('kari');
    await move('kari', first, id);
    await move('kari', second, id);
    const res = await send(`/api/projects/${id}`, 'kari', 'PUT', {
      goal: 'Avslutt hvert svar med én setning om hva som er usikkert.',
    });
    expect(res.status).toBe(200);
    for (const conversationId of [first, second]) {
      const opened = await turns.open(asking('kari'), { conversationId, agentId: AGENT });
      expect(opened.ok && opened.instructions).toBe(
        'Avslutt hvert svar med én setning om hva som er usikkert.',
      );
    }
  });

  it('«Endre» changes the project’s name and goal in one save', async () => {
    const { send, project, events } = setup();
    const id = await project('kari', 'Tilskudd', 'Svar i punkter.');
    const res = await send(`/api/projects/${id}`, 'kari', 'PUT', {
      name: 'Tilskudd 2026',
      goal: 'Svar kort.',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      project: { id, name: 'Tilskudd 2026', goal: 'Svar kort.' },
    });
    expect(events.filter((e) => e.action === 'changed')).toHaveLength(1);
  });

  it('refuses a change with neither name nor goal, and records no change', async () => {
    const { send, project, events } = setup();
    const id = await project('kari', 'Tilskudd', 'Svar i punkter.');
    const res = await send(`/api/projects/${id}`, 'kari', 'PUT', {});
    expect(res.status).toBe(400);
    expect(events.filter((e) => e.action === 'changed')).toHaveLength(0);
  });

  it('a thread in a project is not listed under «Tråder»', async () => {
    const { project, thread, move, listed, send } = setup();
    const id = await project('kari');
    const loose = await thread('kari', 'Løs');
    const inside = await thread('kari', 'Inne');
    await move('kari', inside, id);
    expect(await listed('kari', '?project=none')).toEqual([loose]);
    expect(await listed('kari', `?project=${id}`)).toEqual([inside]);
    expect((await listed('kari')).sort()).toEqual([loose, inside].sort());
    const res = await send(`/api/conversations/${inside}`, 'kari');
    expect(await res.json()).toMatchObject({ conversation: { projectId: id } });
  });

  it('deleting a project puts its threads back in «Tråder» without the goal and is recorded in the audit log', async () => {
    const { send, project, thread, move, listed, turns, asking, events } = setup();
    const id = await project('kari');
    const first = await thread('kari');
    const second = await thread('kari');
    await move('kari', first, id);
    await move('kari', second, id);
    const res = await send(`/api/projects/${id}`, 'kari', 'DELETE');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, threads: 2 });
    expect((await listed('kari', '?project=none')).sort()).toEqual([first, second].sort());
    const opened = await turns.open(asking('kari'), { conversationId: first, agentId: AGENT });
    expect(opened.ok && opened.instructions).toBeFalsy();
    expect((await send(`/api/projects/${id}`, 'kari')).status).toBe(404);
    expect(events.at(-1)).toMatchObject({ action: 'deleted', project: id, tenant: '991825827' });
  });

  it('a project’s name and goal are refused over their length limits', async () => {
    const { send, project } = setup();
    for (const body of [
      { name: 'x'.repeat(101), goal: 'Mål.' },
      { name: 'Navn', goal: 'x'.repeat(4001) },
      { name: '   ', goal: 'Mål.' },
      { name: 'Navn', goal: '' },
      { name: 3, goal: 'Mål.' },
    ]) {
      const res = await send('/api/projects', 'kari', 'POST', body);
      expect(res.status).toBe(400);
    }
    const id = await project('kari', 'x'.repeat(100), 'x'.repeat(4000));
    const res = await send(`/api/projects/${id}`, 'kari', 'PUT', { goal: 'x'.repeat(4001) });
    expect(res.status).toBe(400);
  });

  it('refuses a goal with personal data when it is saved, so no question in the project is refused for it', async () => {
    const { send, project, events } = setup();
    const email = ['kari', 'example.no'].join('@');
    const created = await send('/api/projects', 'kari', 'POST', {
      name: 'Søknad',
      goal: `Svar meg på ${email}.`,
    });
    const id = await project('kari', 'Helse', 'Om helsetjenester i kommunene.');
    const changed = await send(`/api/projects/${id}`, 'kari', 'PUT', {
      goal: 'Ring meg på 912 34 567.',
    });

    expect([created.status, changed.status]).toEqual([400, 400]);
    expect(await created.json()).toMatchObject({ code: 'goal_has_personal_data' });
    expect(events.map((e) => e.action)).toEqual(['created']);
  });

  it('records a project made, a thread moved in and out, and a goal changed, with ids and who', async () => {
    const { send, project, thread, move, events } = setup();
    const id = await project('kari', 'Saken om Ola Nordmann', 'Hemmelig mål.');
    const threadId = await thread('kari');
    await move('kari', threadId, id);
    await send(`/api/projects/${id}`, 'kari', 'PUT', { goal: 'Nytt mål.' });
    expect(events.map((e) => e.action)).toEqual(['created', 'thread-moved', 'changed']);
    expect(events[1]).toEqual({
      action: 'thread-moved',
      principal: callers.kari?.principal,
      tenant: '991825827',
      project: id,
      thread: threadId,
    });
    expect(JSON.stringify(events)).not.toMatch(/Ola Nordmann|Hemmelig|Nytt mål/);
  });

  it('refuses unauthenticated callers and malformed input', async () => {
    const { send, project } = setup();
    const id = await project('kari');
    expect((await send('/api/projects', 'nobody')).status).toBe(401);
    expect((await send(`/api/projects/${id}`, 'kari', 'PUT', { colour: 'red' })).status).toBe(400);
  });

  it('deleting a project marks its documents deleting before the project goes', async () => {
    const projects = new InMemoryUserProjectStore();
    const steps: string[] = [];
    const documents: UserProjectDocuments = {
      counts: async () => ({}),
      remove: async (principal, project) => {
        const there = await projects.get(
          { tenant: '991825827', user: `${principal.issuer}|${principal.subject}` },
          project,
        );
        steps.push(`documents of ${project} while the project is ${there ? 'there' : 'gone'}`);
      },
    };
    const { send, project } = setup(new InMemoryConversationStore(), documents, projects);
    const id = await project('kari');

    expect((await send(`/api/projects/${id}`, 'kari', 'DELETE')).status).toBe(200);

    // Once before the project goes, and once after, for a document added while it went.
    expect(steps).toEqual([
      `documents of ${id} while the project is there`,
      `documents of ${id} while the project is gone`,
    ]);
  });

  it('another user deleting my project removes none of its documents', async () => {
    const removed: string[] = [];
    const documents: UserProjectDocuments = {
      counts: async () => ({}),
      remove: async (_principal, project) => {
        removed.push(project);
      },
    };
    const { send, project } = setup(new InMemoryConversationStore(), documents);
    const id = await project('kari');

    expect((await send(`/api/projects/${id}`, 'ola', 'DELETE')).status).toBe(404);
    expect(removed).toEqual([]);
  });

  it("lists each project with its number of documents, counted for the caller's own projects", async () => {
    const asked: string[] = [];
    const documents: UserProjectDocuments = {
      counts: async (principal) => {
        asked.push(principal.subject);
        return { [first]: 2 };
      },
      remove: async () => undefined,
    };
    const { send, project } = setup(new InMemoryConversationStore(), documents);
    const first = await project('kari', 'Tilskudd');
    await project('kari', 'Utredning');

    const res = await send('/api/projects', 'kari');
    const listed = ((await res.json()) as { projects: { name: string; documents?: number }[] })
      .projects;

    expect(Object.fromEntries(listed.map((p) => [p.name, p.documents]))).toEqual({
      Utredning: 0,
      Tilskudd: 2,
    });
    expect(asked).toEqual(['kari']);
  });

  it("a thread in a project opens with the id of the caller's own project, and outside it with none", async () => {
    const { project, thread, move, turns, asking } = setup();
    const id = await project('kari');
    const inside = await thread('kari');
    const outside = await thread('kari');
    await move('kari', inside, id);

    const opened = await turns.open(asking('kari'), { conversationId: inside, agentId: AGENT });
    const other = await turns.open(asking('kari'), { conversationId: outside, agentId: AGENT });
    const stranger = await turns.open(asking('ola'), { conversationId: inside, agentId: AGENT });

    expect(opened.ok && opened.project).toBe(id);
    expect(other.ok && other.project).toBeFalsy();
    expect(stranger).toMatchObject({ ok: false, code: 'conversation_not_found' });
  });

  it("a thread that names another person's project opens with neither its id nor its goal", async () => {
    const { project, thread, turns, asking, conversations } = setup();
    const olas = await project('ola', 'Hemmelig', 'Svar som Ola.');
    const karis = await thread('kari');
    const kari = ownerOf(callers.kari as ConversationCaller, asking('kari')).owner;
    await conversations.update(kari, karis, { project: olas });

    const opened = await turns.open(asking('kari'), { conversationId: karis, agentId: AGENT });

    expect(opened.ok).toBe(true);
    expect(opened.ok && opened.project).toBeFalsy();
    expect(opened.ok && opened.instructions).toBeFalsy();
  });
});
