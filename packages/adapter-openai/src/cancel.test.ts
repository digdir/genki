import { describe, expect, it } from 'vitest';
import { textPart, type CapabilityDescriptor, type Principal } from '@genai/contracts';
import {
  createKernel,
  InMemoryEventLog,
  InMemoryTaskStore,
  type Capability,
  type Emitted,
  type Strategy,
} from '@genai/kernel';
import {
  createOpenAiAdapter,
  type AskConversations,
  type AskTurn,
  type CapabilityResolver,
} from './index.js';

const TENANT = '991825827';
const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: TENANT },
  'kari-elsewhere': { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '889640782' },
  drift: { kind: 'operator', issuer: 'test', subject: 'drift', tenant: TENANT },
};
const kari = people.kari as Principal;

const delta = (text: string): Emitted => ({ type: 'kernel.part.delta', data: { text } });

const capability = (id: string): Capability => {
  const descriptor: CapabilityDescriptor = {
    id,
    version: '1',
    tenant: TENANT,
    availableTo: '*',
    title: id,
    description: id,
    input: { type: 'object', properties: { query: { type: 'string' } } },
    interaction: ['unary', 'stream'],
    accepts: [],
    produces: [],
    emits: [],
    oversight: { interrupts: true, riskClass: 'limited', aiDisclosure: 'KI' },
  };
  return { descriptor, strategy: { id, version: '1' }, config: {}, grants: [] };
};

const resolver: CapabilityResolver = {
  list: async () => [{ id: 'held__default', capability: 'held', agentId: 'ka', default: true }],
  resolve: async (_principal, name) => ({
    ok: true,
    entry: {
      id: name,
      capability: name.split('__')[0] ?? name,
      agentId: 'ka',
      ...(name.endsWith('__live') ? { live: true } : {}),
    },
  }),
};

interface Thread {
  owner: string;
  turns: AskTurn[];
}

/** One platform instance; instances made with the same `shared` stores see each other's runs. */
const setup = (
  shared = { tasks: new InMemoryTaskStore(), log: new InMemoryEventLog() },
  options: {
    cancelPollMs?: number;
    cancelWaitMs?: number;
    followMs?: number;
    threads?: Map<string, Thread>;
    answering?: (settled: Promise<void>) => void;
  } = {},
) => {
  const gates: (() => void)[] = [];
  const started: string[] = [];
  const waitForGate = () => new Promise<void>((resolve) => gates.push(resolve));
  const held: Strategy = {
    id: 'held',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* (ctx) {
      started.push(ctx.task);
      yield delta('Første utkast.');
      yield { type: 'kernel.notice', data: { stage: 'answer-discarded' } };
      yield delta('Svaret ');
      yield delta('begynner');
      await waitForGate();
      yield delta(' og slutter.');
      yield { type: 'kernel.result', data: [textPart('Svaret begynner og slutter.')] };
    },
  };
  const quick: Strategy = {
    id: 'quick',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* () {
      yield { type: 'kernel.result', data: [textPart('Ferdig.')] };
    },
  };
  const approval: Strategy = {
    id: 'approval',
    version: '1',
    requires: { kernel: 1, ports: [], features: ['interrupts'] },
    run: async function* () {
      yield delta('Utkast');
      await waitForGate();
      yield {
        type: 'kernel.interrupt',
        data: { id: 'i1', reason: 'godkjenning', prompt: [textPart('Godkjenn?')] },
      };
    },
  };
  const broken: Strategy = {
    id: 'broken',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* () {
      yield delta('Halv');
      await waitForGate();
      throw new Error('the model went away');
    },
  };
  const kernel = createKernel({
    strategies: [held, quick, approval, broken],
    capabilities: [
      capability('held'),
      capability('quick'),
      capability('approval'),
      capability('broken'),
    ],
    ports: {},
    policy: { decide: async () => ({ allow: true }) },
    ...shared,
    limits: { deltaFlushMs: 0, cancelPollMs: options.cancelPollMs ?? 10 },
  });

  const threads = options.threads ?? new Map<string, Thread>();
  const ownerOf = (request: Request) =>
    `${request.headers.get('authorization')}#${request.headers.get('x-user-id') ?? ''}`;
  const conversations: AskConversations = {
    open: async (request, { conversationId }) => {
      if (conversationId === undefined) {
        const id = `c${threads.size + 1}`;
        threads.set(id, { owner: ownerOf(request), turns: [] });
        return { ok: true, id, history: [] };
      }
      const thread = threads.get(conversationId);
      if (thread?.owner !== ownerOf(request))
        return { ok: false, code: 'conversation_not_found', message: 'Conversation not found' };
      return { ok: true, id: conversationId, history: [] };
    },
    append: async (_request, id, turn) => {
      threads.get(id)?.turns.push(turn);
    },
    discard: async (_request, id) => {
      threads.delete(id);
    },
    owns: async (request, id) => threads.get(id)?.owner === ownerOf(request),
  };

  const app = createOpenAiAdapter({
    kernel,
    resolver,
    auth: {
      authenticate: async (request) =>
        people[request.headers.get('authorization')?.slice('Bearer '.length) ?? ''],
    },
    conversations,
    ...(options.answering ? { answering: options.answering } : {}),
    cancelWaitMs: options.cancelWaitMs ?? 500,
    followPollMs: 5,
    followMs: options.followMs ?? 2_000,
  });
  const headers = (who: string, user?: string) => ({
    authorization: `Bearer ${who}`,
    'content-type': 'application/json',
    ...(user ? { 'x-user-id': user } : {}),
  });
  const ask = (body: Record<string, unknown>, who = 'kari', user?: string) =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: headers(who, user),
      body: JSON.stringify({
        model: 'held__default',
        messages: [{ role: 'user', content: 'Hva?' }],
        genai_conversation: true,
        stream: true,
        genai_stream: 'live',
        ...body,
      }),
    });
  const cancel = (task: string, who = 'kari', user?: string) =>
    app.request(`/v1/tasks/${task}/cancel`, { method: 'POST', headers: headers(who, user) });
  const resume = (task: string, query = '', who = 'kari', user?: string) =>
    app.request(`/v1/tasks/${task}/stream${query}`, { headers: headers(who, user) });
  const release = () => {
    for (const open of gates.splice(0)) open();
  };
  return {
    kernel,
    app,
    ask,
    cancel,
    resume,
    release,
    threads,
    started,
    shared,
    waiting: () => gates.length,
  };
};

const readUntil = async (response: Response, text: string) => {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let seen = '';
  while (!seen.includes(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += decoder.decode(value, { stream: true });
  }
  return { reader, decoder };
};

const rest = async ({ reader, decoder }: Awaited<ReturnType<typeof readUntil>>) => {
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
};

const taskOf = (response: Response) => response.headers.get('genai-task') ?? '';

describe('POST /v1/tasks/{task}/cancel', () => {
  it('stops a streamed run its caller started, and the stream keeps what it showed', async () => {
    const { ask, cancel, release, kernel } = setup();
    const asked = await ask({});
    const stream = await readUntil(asked, 'begynner');

    const cancelled = await cancel(taskOf(asked));
    release();
    const after = await rest(stream);

    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({
      id: taskOf(asked),
      object: 'task',
      status: 'cancelled',
    });
    expect((await kernel.task(kari, taskOf(asked))).status).toBe('cancelled');
    expect(after).not.toContain('"retract":true');
    expect(after).not.toContain('Error:');
    expect(after).toContain('"failure_code":"cancelled"');
  });

  it('stores the turn of a stopped run as stopped, with the text it had made after the drafts it took back', async () => {
    const { ask, cancel, release, threads } = setup();
    const asked = await ask({});
    const stream = await readUntil(asked, 'begynner');

    await cancel(taskOf(asked));
    release();
    await rest(stream);

    expect(threads.get('c1')?.turns).toEqual([
      expect.objectContaining({ role: 'user', text: 'Hva?' }),
      { role: 'assistant', task: taskOf(asked), text: 'Svaret begynner', stopped: true },
    ]);
  });

  it('keeps a run going when its client disconnects, and stores the whole answer', async () => {
    const { ask, release, threads, kernel } = setup();
    const asked = await ask({});
    const { reader } = await readUntil(asked, 'begynner');

    await reader.cancel();
    release();

    await expect
      .poll(async () => (await kernel.task(kari, taskOf(asked))).status)
      .toBe('completed');
    await expect
      .poll(() => threads.get('c1')?.turns.at(-1))
      .toMatchObject({ role: 'assistant', text: 'Svaret begynner og slutter.' });
    expect(threads.get('c1')?.turns.at(-1)).not.toHaveProperty('stopped');
  });

  it('keeps a disconnected stream in flight until the answer of its run is stored', async () => {
    const held: Promise<void>[] = [];
    const { ask, release, threads } = setup(undefined, {
      answering: (settled) => held.push(settled),
    });
    const asked = await ask({});
    const { reader } = await readUntil(asked, 'begynner');

    await reader.cancel();
    release();
    await Promise.all(held);

    expect(held).toHaveLength(1);
    expect(threads.get('c1')?.turns.at(-1)).toMatchObject({
      role: 'assistant',
      text: 'Svaret begynner og slutter.',
    });
  });

  it('answers a second cancel of the same run as the first', async () => {
    const { ask, cancel, release } = setup();
    const asked = await ask({});
    await readUntil(asked, 'begynner');

    const first = await cancel(taskOf(asked));
    const again = await cancel(taskOf(asked));
    release();

    expect([first.status, again.status]).toEqual([200, 200]);
    expect(await again.json()).toMatchObject({ status: 'cancelled' });
  });

  it('refuses to cancel a run that has finished', async () => {
    const { ask, cancel, threads } = setup();
    const asked = await ask({ model: 'quick__default', stream: false });

    const refused = await cancel(asked.headers.get('genai-task') ?? '');

    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'run_finished' } });
    expect(threads.get('c1')?.turns.at(-1)).toMatchObject({ text: 'Ferdig.' });
  });

  it('answers 404 to another person, the same person in another organisation, and another end user of the key', async () => {
    const { ask, cancel, release, kernel } = setup();
    const asked = await ask({}, 'kari', 'ende-1');
    await readUntil(asked, 'begynner');

    const refused = [
      await cancel(taskOf(asked), 'ola', 'ende-1'),
      await cancel(taskOf(asked), 'kari-elsewhere', 'ende-1'),
      await cancel(taskOf(asked), 'kari', 'ende-2'),
      await cancel('no-such-task', 'kari', 'ende-1'),
    ];
    const statusAfter = (await kernel.task(kari, taskOf(asked))).status;
    release();

    expect(refused.map((r) => r.status)).toEqual([404, 404, 404, 404]);
    expect(await refused[0]?.json()).toMatchObject({ error: { code: 'task_not_found' } });
    expect(statusAfter).toBe('running');
  });

  it('answers 404 to an operator, who stops runs through the operator route', async () => {
    const { ask, cancel, release, kernel } = setup();
    const asked = await ask({ genai_conversation: false });
    await readUntil(asked, 'begynner');

    const refused = await cancel(taskOf(asked), 'drift');
    const statusAfter = (await kernel.task(kari, taskOf(asked))).status;
    release();

    expect(refused.status).toBe(404);
    expect(statusAfter).toBe('running');
  });

  it('refuses a run that was not started through /v1, such as a batch item or an MCP call', async () => {
    const { kernel, cancel, release } = setup();
    const batchItem = await kernel.invoke(kari, 'held', { data: {} });
    const mcpCall = await kernel.invoke(kari, 'held', { data: {} }, { entryPoint: 'mcp' });

    const refused = [await cancel(batchItem.task), await cancel(mcpCall.task)];
    const statuses = [
      (await kernel.task(kari, batchItem.task)).status,
      (await kernel.task(kari, mcpCall.task)).status,
    ];
    release();

    expect(refused.map((r) => r.status)).toEqual([409, 409]);
    expect(await refused[1]?.json()).toMatchObject({ error: { code: 'run_not_cancellable' } });
    expect(statuses).toEqual(['running', 'running']);
  });

  it('stops a live session its caller opened', async () => {
    const { app, cancel, release, kernel } = setup();
    const opened = await app.request('/v1/sessions?model=held__live', {
      headers: { authorization: 'Bearer kari', upgrade: 'websocket' },
    });
    const { task } = (await opened.json()) as { task: string };

    const cancelled = await cancel(task);
    release();

    expect(cancelled.status).toBe(200);
    expect((await kernel.task(kari, task)).status).toBe('cancelled');
  });

  it('stops a run another instance runs, which stores the turn as stopped', async () => {
    const runner = setup(undefined, { cancelPollMs: 10 });
    const elsewhere = setup(runner.shared, { threads: runner.threads, cancelWaitMs: 2000 });
    const asked = await runner.ask({});
    const stream = await readUntil(asked, 'begynner');

    const cancelled = await elsewhere.cancel(taskOf(asked));
    await rest(stream);
    runner.release();

    expect(cancelled.status).toBe(200);
    expect(runner.threads.get('c1')?.turns.at(-1)).toMatchObject({
      text: 'Svaret begynner',
      stopped: true,
    });
  });

  it('answers 202 while the instance that runs the run has not stopped it yet', async () => {
    const runner = setup(undefined, { cancelPollMs: 60_000 });
    const elsewhere = setup(runner.shared, { threads: runner.threads, cancelWaitMs: 100 });
    const asked = await runner.ask({});
    await readUntil(asked, 'begynner');

    const accepted = await elsewhere.cancel(taskOf(asked));
    runner.release();

    expect(accepted.status).toBe(202);
    expect(await accepted.json()).toEqual({ id: taskOf(asked), object: 'task', status: 'running' });
  });

  it('stops a run that pauses for approval before the instance running it sees the stop', async () => {
    const runner = setup(undefined, { cancelPollMs: 60_000 });
    const elsewhere = setup(runner.shared, { threads: runner.threads, cancelWaitMs: 2000 });
    const asked = await runner.ask({ model: 'approval__default', genai_conversation: false });
    await readUntil(asked, 'Utkast');

    const cancelling = elsewhere.cancel(taskOf(asked));
    await expect.poll(() => runner.shared.tasks.cancelRequested([taskOf(asked)])).toHaveLength(1);
    runner.release();
    const cancelled = await cancelling;

    expect(cancelled.status).toBe(200);
    expect((await runner.kernel.task(kari, taskOf(asked))).status).toBe('cancelled');
  });

  it('stores a stopped turn, keeps the conversation and names both when a run asked without streaming is cancelled', async () => {
    const { ask, cancel, release, threads, started, waiting } = setup();
    const pending = ask({ stream: false });
    await expect.poll(waiting).toBe(1);
    const running = started[0] ?? '';

    const cancelled = await cancel(running);
    const answered = await pending;
    release();

    expect(cancelled.status).toBe(200);
    expect(answered.status).toBe(500);
    expect(answered.headers.get('genai-task')).toBe(running);
    expect(answered.headers.get('genai-conversation')).toBe('c1');
    expect(await answered.json()).toMatchObject({
      conversation_id: 'c1',
      error: { failure_code: 'cancelled' },
    });
    expect(threads.get('c1')?.turns.at(-1)).toEqual({
      role: 'assistant',
      task: running,
      text: 'Svaret begynner',
      stopped: true,
    });
  });
});

const ids = (text: string) => [...text.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));

const idOf = (text: string, content: string) =>
  text
    .split('\n\n')
    .find((frame) => frame.includes(`"content":"${content}"`))
    ?.match(/^id: (\d+)$/m)?.[1];

const contentOf = (text: string) =>
  [...text.matchAll(/"content":"([^"]*)"/g)].map((m) => m[1]).join('');

describe('GET /v1/tasks/{task}/stream', () => {
  it('numbers every frame of the answer after the opening one as its SSE id, from 1 up', async () => {
    const { ask, release, waiting } = setup();
    const asked = await ask({});
    await expect.poll(waiting).toBe(1);
    release();
    const seen = ids(await asked.text());
    expect(seen[0]).toBe(1);
    expect(seen).toEqual(seen.map((_, at) => at + 1));
  });

  it('sends a frame of the end of the answer once, also when the stream drops after it', async () => {
    const { ask, resume, release, waiting } = setup();
    const asked = await ask({ genai_stream: undefined });
    await expect.poll(waiting).toBe(1);
    release();
    const whole = await asked.text();
    const last = idOf(whole, 'Svaret begynner og slutter.');

    const resumed = await (await resume(taskOf(asked), `?after=${last}`)).text();

    expect(last).toBeDefined();
    expect(contentOf(whole)).toBe('Svaret begynner og slutter.');
    expect(contentOf(resumed)).toBe('');
    expect(resumed).toContain('"finish_reason":"stop"');
  });

  it('replays only what came after the last event id, then the end of the answer', async () => {
    const { ask, resume, release } = setup();
    const asked = await ask({});
    const decoder = new TextDecoder();
    const reader = (asked.body as ReadableStream<Uint8Array>).getReader();
    let seen = '';
    while (!idOf(seen, 'begynner')) seen += decoder.decode((await reader.read()).value);
    await reader.cancel();

    const resumed = await resume(taskOf(asked), '?live=true', 'kari');
    release();
    const whole = await resumed.text();
    const after = await (
      await resume(taskOf(asked), `?live=true&after=${idOf(seen, 'begynner')}`)
    ).text();

    expect(resumed.status).toBe(200);
    expect(contentOf(whole)).toBe('Første utkast.Svaret begynner og slutter.');
    expect(contentOf(after)).toBe(' og slutter.');
    expect(after).toContain('"finish_reason":"stop"');
    expect(after.trim().endsWith('data: [DONE]')).toBe(true);
  });

  it('picks up with the same chunk id, model and AI headers as the ask, never the internal service id', async () => {
    const { ask, resume, release } = setup();
    const asked = await ask({});
    await (await readUntil(asked, 'begynner')).reader.cancel();
    release();

    const resumed = await resume(taskOf(asked), '?live=true');
    const first = (await resumed.text()).split('\n').find((l) => l.startsWith('data: {'));
    const frame = JSON.parse(first?.slice(6) ?? '{}') as { id?: string; model?: string };

    expect(frame.id).toBe(`chatcmpl-${taskOf(asked)}`);
    expect(frame.model).toBe('held__default');
    expect(resumed.headers.get('genai-generated-by')).toBe('ai');
  });

  it('takes the last event id from the Last-Event-ID header too', async () => {
    const { ask, app, release } = setup();
    const asked = await ask({});
    const decoder = new TextDecoder();
    const reader = (asked.body as ReadableStream<Uint8Array>).getReader();
    let seen = '';
    while (!idOf(seen, 'begynner')) seen += decoder.decode((await reader.read()).value);
    await reader.cancel();
    release();

    const resumed = await app.request(`/v1/tasks/${taskOf(asked)}/stream?live=true`, {
      headers: { authorization: 'Bearer kari', 'last-event-id': idOf(seen, 'begynner') ?? '' },
    });

    expect(contentOf(await resumed.text())).toBe(' og slutter.');
  });

  it('follows a run another instance carries until it ends', async () => {
    const shared = { tasks: new InMemoryTaskStore(), log: new InMemoryEventLog() };
    const threads = new Map<string, Thread>();
    const one = setup(shared, { threads });
    const other = setup(shared, { threads });
    const asked = await one.ask({});
    await (await readUntil(asked, 'begynner')).reader.cancel();

    const resumed = await other.resume(taskOf(asked), '?live=true');
    const text = resumed.text();
    one.release();

    expect(contentOf(await text)).toContain('og slutter.');
    expect(await text).toContain('"finish_reason":"stop"');
  });

  it('answers 404 for a run without a conversation, whoever asks', async () => {
    const { ask, resume, release } = setup();
    const asked = await ask({ genai_conversation: undefined }, 'kari', 'a');
    await (await readUntil(asked, 'begynner')).reader.cancel();
    release();

    expect((await resume(taskOf(asked), '', 'kari', 'b')).status).toBe(404);
    expect((await resume(taskOf(asked), '', 'kari', 'a')).status).toBe(404);
  });

  it('answers 404 for a run that was not started through /v1, such as a batch item or an MCP call', async () => {
    const { kernel, resume, release } = setup();
    const batchItem = await kernel.invoke(kari, 'held', { data: {} }, { thread: 'c1' });
    const mcpCall = await kernel.invoke(
      kari,
      'held',
      { data: {} },
      { entryPoint: 'mcp', thread: 'c1' },
    );
    release();

    expect((await resume(batchItem.task)).status).toBe(404);
    expect((await resume(mcpCall.task)).status).toBe(404);
  });

  it('ends with still_running, not deadline_exceeded, when the run it follows has not ended in time', async () => {
    const shared = { tasks: new InMemoryTaskStore(), log: new InMemoryEventLog() };
    const threads = new Map<string, Thread>();
    const one = setup(shared, { threads });
    const other = setup(shared, { threads, followMs: 50 });
    const asked = await one.ask({});
    await (await readUntil(asked, 'begynner')).reader.cancel();

    const text = await (await other.resume(taskOf(asked), '?live=true')).text();
    one.release();

    expect(text).toContain('"failure_code":"still_running"');
    expect(text).not.toContain('deadline_exceeded');
  });

  it('ends with the interruption when the run it follows waits for approval, and stores no failure', async () => {
    const { ask, resume, release, threads } = setup();
    const asked = await ask({ model: 'approval__default' });
    await (await readUntil(asked, 'Utkast')).reader.cancel();

    const resumed = resume(taskOf(asked), '?live=true');
    release();
    const text = await (await resumed).text();

    expect(text).toContain('"failure_code":"interrupted"');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(threads.get('c1')?.turns.some((t) => t.failure)).toBe(false);
  });

  it('answers 404 to anyone but the caller that started the run, in its own thread', async () => {
    const { ask, resume, release } = setup();
    const asked = await ask({}, 'kari', 'a');
    await (await readUntil(asked, 'begynner')).reader.cancel();
    release();

    expect((await resume(taskOf(asked), '', 'ola')).status).toBe(404);
    expect((await resume(taskOf(asked), '', 'kari-elsewhere')).status).toBe(404);
    expect((await resume(taskOf(asked), '', 'kari', 'b')).status).toBe(404);
    expect((await resume(taskOf(asked), '', 'drift')).status).toBe(404);
    expect((await resume('no-such-run', '')).status).toBe(404);
    expect((await resume(taskOf(asked), '', 'kari', 'a')).status).toBe(200);
  });

  it('refuses a last event id that is not a whole number', async () => {
    const { ask, resume, release } = setup();
    const asked = await ask({});
    await (await readUntil(asked, 'begynner')).reader.cancel();
    release();

    expect((await resume(taskOf(asked), '?after=1.5')).status).toBe(400);
    expect((await resume(taskOf(asked), '?after=abc')).status).toBe(400);
  });

  it('ends with the run failure when a followed run fails, and stores nothing again', async () => {
    const { ask, resume, release, threads } = setup();
    const asked = await ask({ model: 'broken__default' });
    await (await readUntil(asked, 'Halv')).reader.cancel();

    const resumed = resume(taskOf(asked), '?live=true');
    release();
    const text = await (await resumed).text();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(text).toContain('"finish_reason":"error"');
    expect(threads.get('c1')?.turns).toEqual([
      expect.objectContaining({ role: 'user' }),
      expect.objectContaining({ role: 'assistant', failure: expect.anything() }),
    ]);
  });
});

describe('a failed streamed run', () => {
  it('is stored in its thread as a failed turn with the failure code', async () => {
    const { ask, release, threads } = setup();
    const asked = await ask({ model: 'broken__default' });
    const stream = await readUntil(asked, 'Halv');
    release();
    const text = await rest(stream);

    const code = text.match(/"failure_code":"([^"]+)"/)?.[1];
    expect(code).toBeDefined();
    expect(threads.get('c1')?.turns.at(-1)).toEqual({
      role: 'assistant',
      task: taskOf(asked),
      text: '',
      failure: { code },
    });
  });
});
