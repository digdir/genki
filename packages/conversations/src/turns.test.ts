import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Principal } from '@genai/contracts';
import { InMemoryConversationStore } from './store.js';
import { activeBranch } from './branches.js';
import { conversationTurns, titleOf } from './turns.js';
import { userKey } from './routes.js';

const key: Principal = {
  kind: 'agency-system',
  issuer: 'api-key',
  subject: 'ka-key',
  tenant: '991825827',
};

const request = (headers: Record<string, string> = {}) =>
  new Request('http://x/api/mcp', { method: 'POST', headers });

describe('conversation turns for MCP', () => {
  it('owns a frontend-bound key conversation by X-User-Id, the same owner the REST routes use', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key, externalUsers: true }),
      () => 'n',
    );

    const opened = await turns.open(request({ 'x-user-id': 'ola' }), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');

    const owner = { tenant: '991825827', user: `${userKey(key)}#ola` };
    expect((await store.get(owner, opened.id))?.userId).toBe('ola');
  });

  it('falls back to the key itself when a bound key sends no X-User-Id', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key, externalUsers: true }),
      () => 'n',
    );

    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');

    expect(await store.get({ tenant: '991825827', user: userKey(key) }, opened.id)).toBeDefined();
  });

  it('ignores X-User-Id from a key not bound to a service', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );

    const opened = await turns.open(request({ 'x-user-id': 'ola' }), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');

    expect(await store.get({ tenant: '991825827', user: userKey(key) }, opened.id)).toBeDefined();
  });

  it('returns the stored user and assistant turns as history, without system or blank messages', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Spørsmål' });
    await turns.append(request(), opened.id, { role: 'assistant', text: '' });
    await turns.append(request(), opened.id, { role: 'assistant', text: 'Svar' });

    const again = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });

    expect(again).toEqual({
      ok: true,
      id: opened.id,
      history: [
        { role: 'user', text: 'Spørsmål' },
        { role: 'assistant', text: 'Svar' },
      ],
    });
  });

  it('a follow-up question’s history names the documents and excerpts the earlier answers cited', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Hva er IT i praksis?' });
    await turns.append(request(), opened.id, {
      role: 'assistant',
      text: 'IT i praksis er en rapport [1].',
      sources: [
        {
          title: 'IT i praksis',
          document_id: 'd1',
          markers: ['1'],
          excerpts: [
            { chunk_id: 'c1', text: 'Cited.', markers: ['1'] },
            { chunk_id: 'c2', text: 'Read, not cited.' },
          ],
        },
        {
          title: 'Read only',
          document_id: 'd2',
          excerpts: [{ chunk_id: 'c3', text: 'Not cited.' }],
        },
      ],
    });

    const again = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });
    if (!again.ok) throw new Error('not opened');

    expect(again.history).toEqual([
      { role: 'user', text: 'Hva er IT i praksis?' },
      {
        role: 'assistant',
        text: 'IT i praksis er en rapport [1].',
        sources: [{ title: 'IT i praksis', document_id: 'd1', chunk_ids: ['c1'] }],
      },
    ]);
  });

  it('titles a thread with a whole question of up to 120 characters, and cuts a longer one with «…»', () => {
    const question = 'Hvordan har Digdirs lønnsutgifter utviklet seg fra 2020 til 2024?';
    expect(titleOf(question)).toBe(question);
    const long = 'ord '.repeat(40).trim();
    const title = titleOf(long);
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title.endsWith('…')).toBe(true);
  });

  it('titles a conversation at the length docs/frontend-contract.md promises', () => {
    const contract = readFileSync(
      new URL('../../../docs/frontend-contract.md', import.meta.url),
      'utf8',
    );
    const promised = Number(
      /titled from the first line of its first question \((?:at most )?(\d+) characters\)/.exec(
        contract,
      )?.[1],
    );
    expect(promised).toBeGreaterThan(0);
    const whole = 'a'.repeat(promised);
    expect(titleOf(whole)).toBe(whole);
    const cut = titleOf(`${whole}b`);
    expect(cut).toHaveLength(promised);
    expect(cut.endsWith('…')).toBe(true);
  });

  it('stores the question when the conversation cannot be titled from it', async () => {
    const store = new InMemoryConversationStore();
    store.update = async () => {
      throw new Error('store unavailable');
    };
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');

    await turns.append(request(), opened.id, { role: 'user', text: 'Spørsmål', task: 'run-1' });

    const owner = { tenant: '991825827', user: userKey(key) };
    expect((await store.messages(owner, opened.id))?.at(-1)).toMatchObject({
      role: 'user',
      task: 'run-1',
    });
  });

  it('leaves a stopped answer and its question out of the history the next question gets, and keeps both in the thread', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Spørsmål' });
    await turns.append(request(), opened.id, {
      role: 'assistant',
      text: 'Svaret begy',
      task: 't1',
      stopped: true,
    });

    const again = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });
    const stored = await store.messages({ tenant: '991825827', user: userKey(key) }, opened.id);

    expect(again).toMatchObject({ history: [] });
    expect(stored?.slice(-2).map((m) => m.text)).toEqual(['Spørsmål', 'Svaret begy']);
    expect(stored?.at(-1)).toMatchObject({ text: 'Svaret begy', task: 't1', stopped: true });
  });

  it('leaves a failed answer and its question out of the history the next question gets, and keeps both in the thread', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Spørsmål' });
    await turns.append(request(), opened.id, {
      role: 'assistant',
      text: 'Delvis',
      task: 't1',
      failure: { code: 'model_error' },
    });

    const again = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });
    const stored = await store.messages({ tenant: '991825827', user: userKey(key) }, opened.id);

    expect(again).toMatchObject({ history: [] });
    expect(stored?.slice(-2).map((m) => m.text)).toEqual(['Spørsmål', 'Delvis']);
    expect(stored?.at(-1)).toMatchObject({ task: 't1', failure: { code: 'model_error' } });
  });

  it('after Stop, the next question gets earlier answered turns but not the stopped question', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Første', task: 't1' });
    await turns.append(request(), opened.id, { role: 'assistant', text: 'Svar', task: 't1' });
    await turns.append(request(), opened.id, { role: 'user', text: 'Avbrutt', task: 't2' });
    await turns.append(request(), opened.id, {
      role: 'assistant',
      text: '',
      task: 't2',
      stopped: true,
    });

    const again = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });

    expect(again).toMatchObject({
      history: [
        { role: 'user', text: 'Første' },
        { role: 'assistant', text: 'Svar' },
      ],
    });
  });

  it('two questions in flight keep both answers on the thread', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Q1', task: 't1' });
    await turns.append(request(), opened.id, { role: 'user', text: 'Q2', task: 't2' });
    await turns.append(request(), opened.id, { role: 'assistant', text: 'A1', task: 't1' });
    await turns.append(request(), opened.id, { role: 'assistant', text: 'A2', task: 't2' });

    const stored = await store.messages({ tenant: '991825827', user: userKey(key) }, opened.id);
    const again = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });

    expect(
      activeBranch(stored ?? [])
        .map((m) => m.text)
        .slice(-4),
    ).toEqual(['Q1', 'Q2', 'A1', 'A2']);
    expect(again).toMatchObject({
      history: [{ text: 'Q1' }, { text: 'Q2' }, { text: 'A1' }, { text: 'A2' }],
    });
  });

  it('gives a thread started with another service no history, so its answers stay with that service', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Spørsmål', task: 't1' });
    await turns.append(request(), opened.id, { role: 'assistant', text: 'Svar', task: 't1' });

    const elsewhere = await turns.open(request(), { conversationId: opened.id, agentId: 'b' });
    const same = await turns.open(request(), { conversationId: opened.id, agentId: 'a' });

    expect(elsewhere).toMatchObject({ ok: true, history: [] });
    expect(same).toMatchObject({ history: [{ text: 'Spørsmål' }, { text: 'Svar' }] });
  });

  it('gives refine no cited answer from a failed answer', async () => {
    const store = new InMemoryConversationStore();
    const turns = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await turns.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await turns.append(request(), opened.id, { role: 'user', text: 'Spørsmål', task: 't1' });
    await turns.append(request(), opened.id, {
      role: 'assistant',
      text: '',
      task: 't1',
      failure: { code: 'model_error' },
    });

    expect(await turns.cited(request(), opened.id, 't1', 'a')).toBeUndefined();
  });

  it('says a conversation is owned only by the caller and X-User-Id that started it', async () => {
    const store = new InMemoryConversationStore();
    const bound = conversationTurns(
      store,
      async () => ({ principal: key, externalUsers: true }),
      () => 'n',
    );
    const other = conversationTurns(
      store,
      async () => ({ principal: { ...key, subject: 'other' }, externalUsers: true }),
      () => 'n',
    );
    const opened = await bound.open(request({ 'x-user-id': 'ola' }), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');

    expect(await bound.owns(request({ 'x-user-id': 'ola' }), opened.id)).toBe(true);
    expect(await bound.owns(request({ 'x-user-id': 'kari' }), opened.id)).toBe(false);
    expect(await other.owns(request({ 'x-user-id': 'ola' }), opened.id)).toBe(false);
    expect(await bound.owns(request({ 'x-user-id': 'ola' }), 'unknown')).toBe(false);
  });

  it("answers conversation_not_found for another caller's conversation", async () => {
    const store = new InMemoryConversationStore();
    const mine = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const theirs = conversationTurns(
      store,
      async () => ({ principal: { ...key, subject: 'other' } }),
      () => 'n',
    );
    const opened = await mine.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');

    expect(await theirs.open(request(), { conversationId: opened.id, agentId: 'a' })).toMatchObject(
      {
        ok: false,
        code: 'conversation_not_found',
      },
    );
  });
});

describe('the cited answer refine reads', () => {
  const source = {
    title: 'Nav årsrapport',
    document_type: 'Årsrapport',
    excerpts: [{ chunk_id: 'c1', text: 'Nav tok i bruk KI.' }],
  };

  it('refine reads only the excerpts the referenced answer cited, from the caller’s own thread', async () => {
    const store = new InMemoryConversationStore();
    const mine = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const other = conversationTurns(
      store,
      async () => ({ principal: { ...key, subject: 'annen-key' } }),
      () => 'n',
    );
    const opened = await mine.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await mine.append(request(), opened.id, { role: 'user', text: 'Spørsmål', task: 'task-1' });
    await mine.append(request(), opened.id, {
      role: 'assistant',
      text: 'Nav brukte KI [1].',
      task: 'task-1',
      sources: [source],
    });

    expect(await mine.cited(request(), opened.id, 'task-1', 'a')).toEqual({
      text: 'Nav brukte KI [1].',
      sources: [source],
    });
    expect(await mine.cited(request(), opened.id, 'task-2', 'a')).toBeUndefined();
    expect(await other.cited(request(), opened.id, 'task-1', 'a')).toBeUndefined();
  });

  it('refine never reads another service’s thread, so its excerpts stay with that service', async () => {
    const store = new InMemoryConversationStore();
    const mine = conversationTurns(
      store,
      async () => ({ principal: key }),
      () => 'n',
    );
    const opened = await mine.open(request(), { agentId: 'a' });
    if (!opened.ok) throw new Error('not opened');
    await mine.append(request(), opened.id, {
      role: 'assistant',
      text: 'Nav brukte KI [1].',
      task: 'task-1',
      sources: [source],
    });

    expect(await mine.cited(request(), opened.id, 'task-1', 'b')).toBeUndefined();
  });
});
