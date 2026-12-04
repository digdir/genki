import { describe, expect, it } from 'vitest';
import {
  InMemoryUserMemoryStore,
  memoryLimits,
  type MemoryOwner,
  type StoredTurn,
} from '@genai/conversations';
import type { Principal } from '@genai/contracts';
import { userMemoryRoutes, type MemorySetting } from './memory-routes.js';
import { sweepMemory } from './memory-retention.js';
import { groundedIn, memoryWriter, namesSpecialCategory } from './memory-writer.js';
import { bootPlatform, digdir, files, other, readJson, testService } from './testkit.js';

const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir };
const owner: MemoryOwner = { tenant: digdir, user: 'test|kari', service: 'ka' };
const on: MemorySetting = { about: true, learn: true, retentionDays: 180, residency: 'norway' };
const turn = (question: string): StoredTurn => ({
  owner,
  principal: kari,
  thread: 'th1',
  task: 'task-1',
  question,
});

const writerWith = (reply: string, setting: MemorySetting | 'off' = on) => {
  const store = new InMemoryUserMemoryStore();
  const asked: { model: string; user: string }[] = [];
  const write = memoryWriter({
    store,
    settingOf: async () => (setting === 'off' ? undefined : setting),
    modelFor: async () => 'fake/mini',
    complete: async (_principal, _tenant, _service, model, _system, user) => {
      asked.push({ model, user });
      return reply;
    },
  });
  return { store, asked, write };
};

const facts = (...list: string[]) => JSON.stringify({ facts: list });

describe('the memory writer', () => {
  it('saves at most two facts a turn, each in the user’s own words', async () => {
    const { store, write } = writerWith(
      facts('Er rådgiver', 'Jobber med datadeling i kommunene', 'Skriver rapporter om kommunene'),
    );
    await store.saveProfile(owner, { remember: true });
    await write(
      turn('Jeg er rådgiver, jobber med datadeling i kommunene og skriver rapporter om kommunene.'),
    );
    expect((await store.list(owner)).map((m) => m.text).sort()).toEqual([
      'Er rådgiver',
      'Jobber med datadeling i kommunene',
    ]);
  });

  it('the memory writer never saves a special category or a fact from the sources', async () => {
    const { store, write } = writerWith(
      facts(
        'Er sykmeldt med diagnose',
        'Er medlem av en fagforening',
        'Nav brukte 40 millioner på konsulenter i 2023',
      ),
    );
    await store.saveProfile(owner, { remember: true });
    await write(turn('Jeg er sykmeldt med diagnose, medlem av en fagforening. Hva brukte Nav?'));
    expect(await store.list(owner)).toEqual([]);
  });

  it('saves no duplicate of what it already remembers', async () => {
    const { store, write } = writerWith(facts('Jobber med datadeling'));
    await store.saveProfile(owner, { remember: true });
    await store.add(owner, { text: 'jobber med datadeling' });
    await write(turn('Jeg jobber med datadeling.'));
    expect(await store.list(owner)).toHaveLength(1);
  });

  it('keeps the thread’s project and the run with what it saves', async () => {
    const { store, write } = writerWith(facts('Jobber med datadeling'));
    await store.saveProfile(owner, { remember: true });
    await write({ ...turn('Jeg jobber med datadeling.'), project: 'p1' });
    expect(await store.list(owner)).toEqual([
      expect.objectContaining({ project: 'p1', thread: 'th1', task: 'task-1' }),
    ]);
  });

  it('calls no model when the user has not turned remember on', async () => {
    const { store, asked, write } = writerWith(facts('Jobber med datadeling'));
    await write(turn('Jeg jobber med datadeling.'));
    expect(asked).toEqual([]);
    expect(await store.list(owner)).toEqual([]);
  });

  it('calls no model when the service has no spec.memory', async () => {
    const { store, asked, write } = writerWith(facts('Jobber med datadeling'), 'off');
    await store.saveProfile(owner, { remember: true });
    await write(turn('Jeg jobber med datadeling.'));
    expect(asked).toEqual([]);
  });

  it('masks personal data in the question by the service’s rule before the model', async () => {
    const fnr = ['158385', '10075'].join('');
    const { store, asked, write } = writerWith(facts(`Har nummer ${fnr}`), {
      ...on,
      pii: ['national-id'],
    });
    await store.saveProfile(owner, { remember: true });
    await write(turn(`Mitt nummer er ${fnr}.`));
    expect(JSON.stringify(asked)).not.toContain(fnr);
    expect(await store.list(owner)).toEqual([]);
  });

  it('saves no fact holding a masked value', async () => {
    const fnr = ['158385', '10075'].join('');
    const { store, write } = writerWith(facts('Mitt nummer er «NATIONAL_ID_1»'), {
      ...on,
      pii: ['national-id'],
    });
    await store.saveProfile(owner, { remember: true });
    await write(turn(`Mitt nummer er ${fnr}.`));
    expect(await store.list(owner)).toEqual([]);
  });

  it('sends nothing to a model that the service’s own input rules refuse', async () => {
    const { store, asked, write } = writerWith(facts('Jobber med sak 2024/113'), {
      ...on,
      rules: [
        {
          id: 'case-numbers',
          kind: 'regex',
          pattern: 'sak \\d{4}/\\d+',
          flags: 'i',
          action: 'refuse',
          stage: 'input',
        },
      ] as NonNullable<MemorySetting['rules']>,
    });
    await store.saveProfile(owner, { remember: true });
    await write(turn('Jeg jobber med sak 2024/113.'));
    expect(asked).toEqual([]);
    expect(await store.list(owner)).toEqual([]);
  });

  it('sends nothing to a model when the service refuses the question’s personal data', async () => {
    const fnr = ['158385', '10075'].join('');
    const { store, asked, write } = writerWith(facts('Jobber med datadeling'), {
      ...on,
      pii: ['national-id'],
      refusesPii: ['national-id'],
    });
    await store.saveProfile(owner, { remember: true });
    await write(turn(`Jeg jobber med datadeling, nummer ${fnr}.`));
    expect(asked).toEqual([]);
  });

  it('never keeps more than the limit of learnt memories for a login', async () => {
    const { store, write } = writerWith(facts('Jobber med datadeling', 'Skriver rapporter'));
    await store.saveProfile(owner, { remember: true });
    for (let i = 1; i < memoryLimits.perOwner; i += 1)
      await store.add(owner, { text: `fakta ${i}` });
    await write(turn('Jeg jobber med datadeling og skriver rapporter.'));
    expect(await store.list(owner)).toHaveLength(memoryLimits.perOwner);
  });

  it('knows a special category in bokmål and English', () => {
    expect(namesSpecialCategory('Er medlem av fagforeningen')).toBe(true);
    expect(namesSpecialCategory('Has a chronic illness')).toBe(true);
    expect(namesSpecialCategory('Jobber med datadeling')).toBe(false);
  });

  it('counts a fact as the user’s own only when most of its words are in the question', () => {
    expect(
      groundedIn('Jobber med datadeling i kommunene', 'jeg jobber med datadeling i kommunen'),
    ).toBe(true);
    expect(groundedIn('Nav brukte 40 millioner på konsulenter', 'Hva brukte Nav?')).toBe(false);
  });
});

describe('the memory retention', () => {
  const day = 24 * 60 * 60 * 1000;

  it('deletes learnt memories unused past the service’s retention, and keeps «Om deg»', async () => {
    let now = 0;
    const store = new InMemoryUserMemoryStore(() => now);
    await store.saveProfile(owner, { about: { role: 'Rådgiver' }, remember: true });
    await store.add(owner, { text: 'Gammel' });
    now = 170 * day;
    await store.add(owner, { text: 'Ny' });
    now = 181 * day;
    const swept = await sweepMemory({ store, settingOf: async () => on, now: () => now });
    expect(swept).toEqual({ expired: 1, cleared: 0 });
    expect((await store.list(owner)).map((m) => m.text)).toEqual(['Ny']);
    expect((await store.profile(owner)).about).toEqual({ role: 'Rådgiver' });
  });

  it('deletes all memory of a service that turned memory off', async () => {
    const store = new InMemoryUserMemoryStore();
    await store.saveProfile(owner, { about: { role: 'Rådgiver' }, remember: true });
    await store.add(owner, { text: 'Jobber med datadeling' });
    const swept = await sweepMemory({ store, settingOf: async () => undefined });
    expect(swept).toEqual({ expired: 0, cleared: 1 });
    expect(await store.list(owner)).toEqual([]);
    expect(await store.profile(owner)).toEqual({ about: {}, remember: false });
  });

  it('keeps a service’s memory when its setting cannot be read', async () => {
    const store = new InMemoryUserMemoryStore();
    await store.add(owner, { text: 'Jobber med datadeling' });
    await sweepMemory({
      store,
      settingOf: async () => {
        throw new Error('down');
      },
    });
    expect(await store.list(owner)).toHaveLength(1);
  });
});

describe('the owner’s «Slett alle minner»', () => {
  const person = (subject: string, tenant: string, actions: string[]): Principal => ({
    kind: 'employee',
    issuer: 'test',
    subject,
    tenant,
    authorizedFor: [{ org: tenant, actions }],
  });
  const boot = async () => {
    const booted = await bootPlatform({
      people: {
        eier: person('eier', digdir, ['use-services', 'manage-services']),
        leser: person('leser', digdir, ['use-services']),
        ola: person('ola', other, ['use-services', 'manage-services']),
      },
    });
    const service = testService('husk');
    const published = await booted.admin.publish(person('eier', digdir, ['manage-services']), {
      definition: { ...service, spec: { ...service.spec, memory: {} } },
      files,
      reason: 'Tjeneste som husker',
    });
    expect(published.ok).toBe(true);
    return booted;
  };

  it('deletes every login’s memory in the service, audited with the reason', async () => {
    const { send, admin } = await boot();
    await send('/api/memory/about?service=husk', 'leser', {
      method: 'PUT',
      body: { role: 'Rådgiver' },
    });
    const reason = 'Tjenesten skal ikke huske noe';
    const path = `/tenants/${digdir}/services/husk/memory`;
    expect((await send(path, 'leser', { method: 'DELETE', reason })).status).toBe(403);
    expect((await send(path, 'eier', { method: 'DELETE' })).status).toBe(400);
    expect((await send(path, 'ola', { method: 'DELETE', reason })).status).toBe(404);
    const cleared = await send(path, 'eier', { method: 'DELETE', reason });
    expect(cleared.status).toBe(200);
    const mine = await readJson<{ about: unknown }>(
      await send('/api/memory?service=husk', 'leser'),
    );
    expect(mine.about).toEqual({});
    expect(
      (await admin.audit(digdir)).find((a) => a.action === 'platform.service.memory-cleared'),
    ).toMatchObject({
      outcome: 'applied',
      target: `service:${digdir}/husk`,
      reason,
      actor: 'employee:test:eier',
    });
    expect(JSON.stringify(await admin.audit(digdir))).not.toContain('Rådgiver');
  });
});

describe('the memory routes', () => {
  it('refuse a service the caller may not use, as if memory were off', async () => {
    const store = new InMemoryUserMemoryStore();
    await store.add(owner, { text: 'Jobber med datadeling' });
    const app = userMemoryRoutes({
      store,
      auth: { authenticate: async () => ({ principal: kari }) },
      settingOf: async () => on,
      mayUse: async (_caller, service) => service !== 'ka',
    });
    const res = await app.request('/api/memory?service=ka');
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain('datadeling');
  });
});
