import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryUserMemoryStore, readMemory, type ServiceMemory } from './memory.js';
import { InMemoryConversationStore } from './store.js';
import { conversationTurns, type StoredTurn, type TurnMemory } from './turns.js';
import { userKey } from './routes.js';

const on: ServiceMemory = { about: true, learn: true, retentionDays: 180 };
const kari: Principal = {
  kind: 'employee',
  issuer: 'https://ansattporten.no',
  subject: 'kari',
  tenant: '991825827',
};
const owner = { tenant: '991825827', user: userKey(kari), service: 'ka' };

const remembering = async (store: InMemoryUserMemoryStore, who = owner) => {
  await store.saveProfile(who, { remember: true });
  return store;
};

describe('user memory', () => {
  it('a memory saved in one service is never read in another', async () => {
    const store = await remembering(new InMemoryUserMemoryStore());
    await store.add(owner, { text: 'Jobber med datadeling' });
    await store.saveProfile({ ...owner, service: 'annen' }, { remember: true });
    expect(await readMemory(store, { ...owner, service: 'annen' }, on)).toBeUndefined();
  });

  it('a memory saved in one tenant is never read in another', async () => {
    const store = await remembering(new InMemoryUserMemoryStore());
    await store.add(owner, { text: 'Jobber med datadeling' });
    const other = { ...owner, tenant: '889640782' };
    await store.saveProfile(other, { remember: true });
    expect(await readMemory(store, other, on)).toBeUndefined();
    expect(await store.forget(other, (await store.list(owner))[0]?.id ?? '')).toBe(false);
  });

  it('a memory saved by one login is never read by another', async () => {
    const store = await remembering(new InMemoryUserMemoryStore());
    const made = await store.add(owner, { text: 'Jobber med datadeling' });
    const ola = { ...owner, user: 'https://ansattporten.no|ola' };
    await store.saveProfile(ola, { remember: true });
    expect(await readMemory(store, ola, on)).toBeUndefined();
    expect(await store.update(ola, made.id, 'x')).toBeUndefined();
    expect(await store.forget(ola, made.id)).toBe(false);
  });

  it('a memory learnt in a project thread is read only in that project', async () => {
    const store = await remembering(new InMemoryUserMemoryStore());
    await store.add(owner, { text: 'Saken gjelder Bergen', project: 'p1' });
    await store.add(owner, { text: 'Jobber med datadeling' });
    expect(await readMemory(store, owner, on, 'p1')).toEqual({
      memories: ['Saken gjelder Bergen'],
    });
    expect(await readMemory(store, owner, on, 'p2')).toBeUndefined();
    expect(await readMemory(store, owner, on)).toEqual({ memories: ['Jobber med datadeling'] });
  });

  it('reads no learnt memory until the user has turned remember on', async () => {
    const store = new InMemoryUserMemoryStore();
    await store.add(owner, { text: 'Jobber med datadeling' });
    await store.saveProfile(owner, { about: { role: 'Rådgiver' } });
    expect(await readMemory(store, owner, on)).toEqual({ about: { role: 'Rådgiver' } });
  });

  it('reads neither about nor memories the service does not take', async () => {
    const store = await remembering(new InMemoryUserMemoryStore());
    await store.add(owner, { text: 'Jobber med datadeling' });
    await store.saveProfile(owner, { about: { role: 'Rådgiver' } });
    expect(await readMemory(store, owner, { ...on, about: false, learn: false })).toBeUndefined();
  });

  it('marks the memories a run read as used, so the retention keeps them', async () => {
    let now = 1_000;
    const store = await remembering(new InMemoryUserMemoryStore(() => now));
    await store.add(owner, { text: 'Jobber med datadeling' });
    now = 5_000;
    await readMemory(store, owner, on);
    expect(await store.expire(owner.tenant, owner.service, 4_000)).toBe(0);
    expect(await store.expire(owner.tenant, owner.service, 6_000)).toBe(1);
  });

  it('«Glem alt» forgets every memory and «Om deg» in the service, and nothing in another', async () => {
    const store = await remembering(new InMemoryUserMemoryStore());
    await store.add(owner, { text: 'Jobber med datadeling' });
    await store.saveProfile(owner, { about: { role: 'Rådgiver' } });
    const other = { ...owner, service: 'annen' };
    await store.add(other, { text: 'Skriver kort' });
    expect(await store.clear(owner)).toBe(1);
    expect(await store.list(owner)).toEqual([]);
    expect(await store.profile(owner)).toEqual({ about: {}, remember: false });
    expect(await store.list(other)).toHaveLength(1);
  });
});

const request = () => new Request('http://x/v1/chat/completions', { method: 'POST' });

const turnsWith = (memory: TurnMemory) => {
  const store = new InMemoryConversationStore();
  const turns = conversationTurns(
    store,
    async () => ({ principal: kari }),
    () => 'n',
    undefined,
    memory,
  );
  return { store, turns };
};

describe('memory in conversation turns', () => {
  it('the user context is read from the caller’s own memory, never from the request', async () => {
    const asked: unknown[] = [];
    const { turns } = turnsWith({
      read: async (who, project) => {
        asked.push({ who, project });
        return { about: { role: 'Rådgiver' } };
      },
      learn: async () => {},
    });
    const opened = await turns.open(request(), { agentId: 'ka' });
    expect(opened.ok && opened.context).toEqual({ about: { role: 'Rådgiver' } });
    expect(asked).toEqual([{ who: owner, project: undefined }]);
  });

  it('opens the turn without memory when reading it fails', async () => {
    const { turns } = turnsWith({
      read: async () => {
        throw new Error('down');
      },
      learn: async () => {},
    });
    const opened = await turns.open(request(), { agentId: 'ka' });
    expect(opened.ok && opened.context).toBeUndefined();
  });

  it('hands the writer the user’s own question once the answer is stored, never the answer', async () => {
    const learnt: StoredTurn[] = [];
    let done!: () => void;
    const stored = new Promise<void>((resolve) => (done = resolve));
    const { turns } = turnsWith({
      read: async () => undefined,
      learn: async (turn) => {
        learnt.push(turn);
        done();
      },
    });
    const turn = request();
    const opened = await turns.open(turn, { agentId: 'ka' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(turn, opened.id, {
      role: 'user',
      text: 'Jeg jobber med datadeling',
      task: 't1',
    });
    await turns.append(turn, opened.id, {
      role: 'assistant',
      text: 'Kildene sier [1]',
      task: 't1',
    });
    await stored;
    expect(learnt).toEqual([
      expect.objectContaining({
        owner,
        thread: opened.id,
        task: 't1',
        question: 'Jeg jobber med datadeling',
      }),
    ]);
    expect(JSON.stringify(learnt)).not.toContain('Kildene');
  });

  it('learns nothing from a stopped answer', async () => {
    const learnt: StoredTurn[] = [];
    const { turns } = turnsWith({
      read: async () => undefined,
      learn: async (t) => void learnt.push(t),
    });
    const turn = request();
    const opened = await turns.open(turn, { agentId: 'ka' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(turn, opened.id, { role: 'user', text: 'Hei', task: 't1' });
    await turns.append(turn, opened.id, {
      role: 'assistant',
      text: 'Del',
      task: 't1',
      stopped: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(learnt).toEqual([]);
  });

  it('a thread of one service continued through another neither reads nor learns memory', async () => {
    const read: unknown[] = [];
    const learnt: StoredTurn[] = [];
    const { turns } = turnsWith({
      read: async (who) => {
        read.push(who);
        return { about: { role: 'Rådgiver' } };
      },
      learn: async (t) => void learnt.push(t),
    });
    const first = await turns.open(request(), { agentId: 'ka' });
    if (!first.ok) throw new Error('not opened');
    read.length = 0;
    const turn = request();
    const opened = await turns.open(turn, { conversationId: first.id, agentId: 'other' });
    expect(opened.ok && opened.context).toBeUndefined();
    await turns.append(turn, first.id, {
      role: 'user',
      text: 'Jeg jobber med datadeling',
      task: 't1',
    });
    await turns.append(turn, first.id, { role: 'assistant', text: 'Svar', task: 't1' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(read).toEqual([]);
    expect(learnt).toEqual([]);
  });
});
