import { demoBriefMaxChars, type Principal } from '@genai/contracts';
import { directorMessageMaxChars } from '@genai/strategy-builder';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryBlobStore } from '@genai/port-blob';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { platformModules } from './composition.js';
import { platformScope } from './config-store.js';
import { createDemoDirectorModule, demoDirectorModule } from './demo-director-routes.js';
import { changeKind, sceneTag } from './demo-director.js';
import { actAsConnector, connectorHeader } from './design-connector/acting.js';
import {
  demoKind,
  readDemo,
  recorderKeyDigest,
  settingsId,
  settingsKind,
  voiceSampleMaxBytes,
} from './demos.js';
import { bootPlatform, digdir, fakeModels, principals, readJson } from './testkit.js';

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const config = join(import.meta.dirname, '..', 'config', 'local');
const recorderKey = ['opptaker', 'nøkkel', 'regissør'].join('-');
const reason = 'retter replikken i studio';

const demoYaml = `title: Prøv en tjeneste
language: nb-NO
voice: nb-NO-PernilleNeural
app: portal
path: /#/playground
steps:
  - say: Først velger vi hva vi vil prøve.
    do: [[click, 'text=Prøv']]
  - say: Så stiller vi et spørsmål.
`;

type ToolCall = { id: string; name: string; args: unknown };
type Answer = string | ToolCall[];

interface Seen {
  messages: { role: string; content: string }[];
  tools?: { function: { name: string } }[];
}

const completion = (answer: Answer) => ({
  status: 200,
  json: {
    id: 'c1',
    object: 'chat.completion',
    created: 0,
    model: 'gpt-test',
    choices: [
      {
        index: 0,
        message:
          typeof answer === 'string'
            ? { role: 'assistant', content: answer }
            : {
                role: 'assistant',
                content: null,
                tool_calls: answer.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: JSON.stringify(c.args) },
                })),
              },
        finish_reason: typeof answer === 'string' ? 'stop' : 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
  },
});

const booted = async (
  answers: Answer[] = [],
  {
    publish = true,
    sendRecording = async () => undefined,
    during,
    tools = true,
  }: {
    tools?: boolean;
    publish?: boolean;
    sendRecording?: ((id: string) => Promise<void>) | null;
    during?: (call: number) => Promise<void>;
  } = {},
) => {
  const seen: Seen[] = [];
  const model = await fakeHttp(async (body) => {
    seen.push(body as unknown as Seen);
    await during?.(seen.length);
    return completion(answers[seen.length - 1] ?? 'Ferdig.');
  });
  servers.push(model);
  let second = 0;
  const now = () => new Date(Date.UTC(2026, 10, 30, 10, 0, second++));
  const blobs = new InMemoryBlobStore();
  const platform = await bootPlatform({
    people: principals,
    blobStore: blobs,
    demoRecorderKeyDigest: recorderKeyDigest(recorderKey),
    models: {
      ...fakeModels,
      endpoints: { fake: { ...fakeModels.endpoints.fake, baseURL: `${model.url}/v1` } },
      models: fakeModels.models.map((m) => ({
        ...m,
        capabilities: tools ? [...m.capabilities, 'tools'] : m.capabilities,
      })),
    },
    modules: [
      ...platformModules.filter((m) => m !== demoDirectorModule),
      createDemoDirectorModule({ now, ...(sendRecording ? { sendRecording } : {}) }),
    ],
  });
  if (publish) {
    const definitions = platform.platform.definitions;
    const skills = join(config, 'skills');
    for (const file of readdirSync(skills)) {
      const done = await definitions.publish(
        parseYaml(readFileSync(join(skills, file), 'utf8')),
        'test',
        'test',
      );
      if (!done.ok) throw new Error(JSON.stringify(done.errors));
    }
    const definition = parseYaml(
      readFileSync(join(config, 'services', 'demo-director.yaml'), 'utf8'),
    ) as { spec: { model: { primary: string; residency: string } } };
    definition.spec.model = { primary: 'fake/gpt', residency: 'norway' };
    const prompt = 'prompts/demo-director.nb.md';
    const done = await definitions.publish(definition, 'test', 'test', {
      [prompt]: readFileSync(join(config, prompt), 'utf8'),
    });
    if (!done.ok) throw new Error(JSON.stringify(done.errors));
  }
  const read = readDemo(demoYaml);
  if (!read.ok) throw new Error('fixture is invalid');
  for (const id of ['playground', 'annen'])
    await platform.configEntries.append({
      kind: demoKind,
      scope: platformScope,
      id,
      version: 1,
      spec: read.spec,
      deleted: false,
      by: 'platform:seed',
      at: '2026-11-17T10:00:00.000Z',
      reason: 'demos/*.yaml in the repository',
    });
  const demo = async (id = 'playground') =>
    (await platform.configEntries.history(demoKind, platformScope, id)).at(-1);
  const ask = (body: unknown, who = 'operator', id = 'playground') =>
    platform.send(`/operator/demos/${id}/director`, who, { body });
  const patch = (sceneId: string, body: unknown, tag: string | undefined, who = 'operator') =>
    platform.send(`/operator/demos/playground/scenes/${sceneId}`, who, {
      method: 'PATCH',
      body,
      reason,
      ...(tag ? { headers: { 'if-match': tag } } : {}),
    });
  const tagOf = async (sceneId: string) => {
    const thread = await readJson<{ sceneTags: Record<string, string> }>(
      await platform.send('/operator/demos/playground/director', 'operator'),
    );
    return thread.sceneTags[sceneId] as string;
  };
  const record = (path: string, init: { method?: string; body?: BodyInit; json?: unknown } = {}) =>
    platform.app.request(path, {
      method: init.method ?? 'GET',
      headers: {
        'x-recorder-key': recorderKey,
        ...(init.json === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.json === undefined ? (init.body ?? null) : JSON.stringify(init.json),
    });
  return { ...platform, seen, blobs, demo, ask, patch, tagOf, record };
};

const shorter: Answer[] = [
  [{ id: 'a', name: 'update_scene', args: { sceneId: 's2', fields: { say: 'Så spør vi.' } } }],
  'Jeg kortet ned replikken i scene 2.',
];

describe('the demo director conversation', () => {
  it('edits the scenes with its tools, saves the changes and answers with what changed', async () => {
    const platform = await booted(shorter);

    const response = await platform.ask({ message: 'Gjør scene 2 kortere.', sceneId: 's2' });
    const body = await readJson<{
      reply: string;
      changes: { id: string; sceneId: string; field: string; before: unknown; after: unknown }[];
      runId: string;
      costNok: number;
      demoVersion: number;
      threadId: string;
    }>(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      reply: 'Jeg kortet ned replikken i scene 2.',
      changes: [
        { sceneId: 's2', field: 'say', before: 'Så stiller vi et spørsmål.', after: 'Så spør vi.' },
      ],
      demoVersion: 2,
      runId: expect.any(String),
      threadId: expect.any(String),
    });
    const saved = await platform.demo();
    expect((saved?.spec as { steps: unknown[] }).steps).toEqual([
      { id: 's1', say: 'Først velger vi hva vi vil prøve.', do: [['click', 'text=Prøv']] },
      { id: 's2', say: 'Så spør vi.' },
    ]);
    expect(saved?.by).toBe('operator:test:drift');
  });

  it('keeps the thread with both messages, the run id and the changes', async () => {
    const platform = await booted(shorter);
    const turn = await readJson<{ runId: string; threadId: string }>(
      await platform.ask({ message: 'Gjør scene 2 kortere.' }),
    );

    const thread = await readJson<{
      threadId: string;
      messages: { role: string; text: string; runId?: string; changes?: unknown[] }[];
    }>(await platform.send('/operator/demos/playground/director', 'operator'));

    expect(thread.threadId).toBe(turn.threadId);
    expect(thread.messages).toMatchObject([
      { role: 'user', text: 'Gjør scene 2 kortere.' },
      { role: 'director', runId: turn.runId, changes: [{ field: 'say' }] },
    ]);
  });

  it('sends the earlier messages of the thread as history on the next turn', async () => {
    const platform = await booted([...shorter, 'Den er fin nå.']);
    await platform.ask({ message: 'Gjør scene 2 kortere.' });

    await platform.ask({ message: 'Er den fin nå?' });

    const third = platform.seen[2]?.messages ?? [];
    expect(third.map((m) => m.role).slice(0, 3)).toEqual(['system', 'user', 'assistant']);
    expect(third[1]?.content).toBe('Gjør scene 2 kortere.');
  });

  it('runs through the model gate with the work instructions and the tools, and audits the turn', async () => {
    const platform = await booted(shorter);

    await platform.ask({ message: 'Gjør scene 2 kortere.' });

    const first = platform.seen[0];
    expect(first?.messages[0]?.content).toContain('Filmhåndverk for demofilmer');
    expect(first?.tools?.map((t) => t.function.name)).toContain('propose_retake');
    const audit = (await platform.admin.audit(digdir)).find(
      (a) => a.action === 'platform.demo.draft',
    );
    expect(audit).toMatchObject({ target: 'demo-director:playground' });
    expect(JSON.stringify(audit)).not.toContain('Gjør scene 2 kortere.');
  });

  it('refuses a request made through a Claude connector, on every demo route', async () => {
    const platform = await booted(shorter);
    const asConnector = (path: string, method: string, body?: unknown) =>
      actAsConnector(principals.operator as Principal, (nonce) =>
        platform.app.request(path, {
          method,
          headers: {
            [connectorHeader]: nonce,
            'content-type': 'application/json',
            'change-reason': reason,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );

    expect(
      (await asConnector('/operator/demos/playground/director', 'POST', { message: 'Hei' })).status,
    ).toBe(403);
    expect((await asConnector('/operator/demos/playground', 'GET')).status).toBe(403);
    expect(platform.seen).toHaveLength(0);
  });

  it('lets operators only talk to the director', async () => {
    const platform = await booted(shorter);

    expect((await platform.app.request('/operator/demos/playground/director')).status).toBe(401);
    expect((await platform.ask({ message: 'Hei' }, 'kari')).status).toBe(403);
    expect((await platform.ask({ message: 'Hei' }, 'other-admin-key')).status).toBe(403);
    expect(platform.seen).toHaveLength(0);
  });

  it('edits only the demo the request names', async () => {
    const platform = await booted(shorter);

    await platform.ask({ message: 'Gjør scene 2 kortere.' });

    expect((await platform.demo('annen'))?.version).toBe(1);
  });

  it('refuses a key-like message and a scene that is not in the demo before calling the model', async () => {
    const platform = await booted(shorter);
    const key = ['sk', 'Q2x9Lm4Rt7Vb1Nz8Kp3W'].join('_');

    expect((await platform.ask({ message: `bruk ${key}` })).status).toBe(400);
    expect((await platform.ask({ message: 'Hei', sceneId: 's9' })).status).toBe(400);
    expect((await platform.ask({ message: 'Hei' }, 'operator', 'finnes-ikke')).status).toBe(404);
    expect(platform.seen).toHaveLength(0);
  });

  it('takes a brief of up to the shared limit whole, and refuses a longer one before the model', async () => {
    const platform = await booted(shorter);
    const scene = (n: number) =>
      `Scene ${n}: vis skjermen for tjenester og si hva operatøren ser der, rolig og tydelig. `;
    const brief = Array.from({ length: 400 }, (_, i) => scene(i + 1))
      .join('')
      .slice(0, demoBriefMaxChars);

    expect((await platform.ask({ message: brief })).status).toBe(200);
    expect(platform.seen[0]?.messages.at(-1)?.content).toContain(brief.trim());

    const over = await platform.ask({ message: `${brief}x` });
    const problem = await readJson<{ errors: { path: string }[] }>(over);
    expect(over.status).toBe(400);
    expect(problem.errors).toMatchObject([{ path: 'message' }]);
    expect(platform.seen).toHaveLength(2);
  });

  it('answers 503 when the director service is not set up', async () => {
    const platform = await booted(shorter, { publish: false });

    const response = await platform.ask({ message: 'Hei' });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      type: 'urn:genai:problem:demo-director-unavailable',
    });
  });

  it('answers 503 when the model of the director cannot call tools', async () => {
    const platform = await booted(shorter, { tools: false });

    const response = await platform.ask({ message: 'Hei' });

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      type: 'urn:genai:problem:demo-director-unavailable',
    });
    expect(platform.seen).toHaveLength(0);
  });

  it('stops before the model once the daily tokens of the demo AI are used', async () => {
    const platform = await booted(shorter);
    await platform.configEntries.append({
      kind: settingsKind,
      scope: platformScope,
      id: settingsId,
      version: 1,
      spec: {
        voice: 'nb-NO-PernilleNeural',
        viewport: [1920, 1080],
        tenant: null,
        login: 'recorder',
        retentionDays: 90,
        writerDailyTokens: 0,
      },
      deleted: false,
      by: 'drift',
      at: '2026-11-30T09:00:00.000Z',
      reason: 'ingen tokens',
    });

    const response = await platform.ask({ message: 'Hei' });

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:demo-writer-budget' });
    expect(platform.seen).toHaveLength(0);
  });

  it("skips its change to a scene a person changed while it worked, and keeps the person's", async () => {
    const ref: { platform?: Awaited<ReturnType<typeof booted>> } = {};
    const platform = await booted(shorter, {
      during: async (call) => {
        if (call !== 2 || !ref.platform) return;
        const tag = await ref.platform.tagOf('s2');
        await ref.platform.patch('s2', { say: 'Personens replikk.' }, tag);
      },
    });
    ref.platform = platform;

    const body = await readJson<{ changes: unknown[]; skipped: { sceneId: string }[] }>(
      await platform.ask({ message: 'Gjør scene 2 kortere.' }),
    );

    expect(body.changes).toEqual([]);
    expect(body.skipped).toMatchObject([{ sceneId: 's2' }]);
    const steps = (await platform.demo())?.spec as unknown as { steps: { say: string }[] };
    expect(steps.steps[1]?.say).toBe('Personens replikk.');
  });

  it('keeps answering when an earlier reply in the thread was longer than the model may read back', async () => {
    const platform = await booted(['Ok.']);
    await platform.configEntries.append({
      kind: 'demo-director-thread',
      scope: platformScope,
      id: 'playground',
      version: 1,
      spec: {
        threadId: 't',
        demo: 'playground',
        messages: [
          {
            id: 'm',
            role: 'director',
            text: 'x'.repeat(directorMessageMaxChars + 1000),
            at: '2026-11-30T09:00:00Z',
          },
        ],
      },
      deleted: false,
      by: 'test',
      at: '2026-11-30T09:00:00Z',
      reason: 'test',
    });

    expect((await platform.ask({ message: 'Hei.' })).status).toBe(200);
  });

  it('only proposes a recording, and never queues one', async () => {
    const queued: string[] = [];
    const platform = await booted(
      [
        [{ id: 'p', name: 'propose_recording', args: { silent: false, reason: 'klar' } }],
        'Filmen er klar. Trykk på knappen for å lage den.',
      ],
      { sendRecording: async (id) => void queued.push(id) },
    );

    const body = await readJson<{ proposals: { kind: string; capUsd: number }[] }>(
      await platform.ask({ message: 'Lag filmen.' }),
    );

    expect(body.proposals).toMatchObject([{ kind: 'recording', capUsd: expect.any(Number) }]);
    expect(queued).toEqual([]);
    expect(
      await platform.configEntries.latest({ kind: 'demo-recording', scope: platformScope }),
    ).toEqual([]);
  });
});

describe('editing one scene', () => {
  it('saves a scene edit with the scene tag and answers the new tag', async () => {
    const platform = await booted();
    const tag = await platform.tagOf('s1');

    const response = await platform.patch('s1', { say: 'Vi velger.', chapter: 'Prøv' }, tag);
    const body = await readJson<{ scene: unknown; etag: string; changes: unknown[] }>(response);

    expect(response.status).toBe(200);
    expect(body.scene).toEqual({
      id: 's1',
      say: 'Vi velger.',
      chapter: 'Prøv',
      do: [['click', 'text=Prøv']],
    });
    expect(response.headers.get('etag')).toBe(body.etag);
    expect(body.changes).toHaveLength(2);
  });

  it('refuses an edit made from an old tag of the scene', async () => {
    const platform = await booted();
    const tag = await platform.tagOf('s1');
    await platform.patch('s1', { say: 'Først.' }, tag);

    const stale = await platform.patch('s1', { say: 'Etterpå.' }, tag);

    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ type: 'urn:genai:problem:scene-changed' });
    expect(stale.headers.get('etag')).toBe(await platform.tagOf('s1'));
  });

  it('lets edits of two different scenes pass without clashing', async () => {
    const platform = await booted();
    const one = await platform.tagOf('s1');
    const two = await platform.tagOf('s2');

    expect((await platform.patch('s1', { say: 'En.' }, one)).status).toBe(200);
    expect((await platform.patch('s2', { say: 'To.' }, two)).status).toBe(200);
  });

  it('needs if-match, a known field and a valid result', async () => {
    const platform = await booted();
    const tag = await platform.tagOf('s1');

    expect((await platform.patch('s1', { say: 'X.' }, undefined)).status).toBe(428);
    expect((await platform.patch('s1', { do: [['open', 'https://x.no']] }, tag)).status).toBe(400);
    expect((await platform.patch('s1', { say: '' }, tag)).status).toBe(400);
    expect((await platform.patch('s9', { say: 'X.' }, tag)).status).toBe(404);
  });

  it('lets operators only edit a scene', async () => {
    const platform = await booted();
    const tag = await platform.tagOf('s1');

    expect((await platform.patch('s1', { say: 'X.' }, tag, 'kari')).status).toBe(403);
  });

  it('gives every scene of the demo detail an id and its tag', async () => {
    const platform = await booted();

    const detail = await readJson<{ steps: { id: string }[]; sceneTags: Record<string, string> }>(
      await platform.send('/operator/demos/playground', 'operator'),
    );

    expect(detail.steps.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(detail.sceneTags.s2).toBe(await platform.tagOf('s2'));
  });

  it('gives each scene its tag as its version, and takes the demo back with the versions in it', async () => {
    const platform = await booted();
    const detail = await readJson<Record<string, unknown> & { steps: { version: string }[] }>(
      await platform.send('/operator/demos/playground', 'operator'),
    );

    expect(detail.steps[1]?.version).toBe(await platform.tagOf('s2'));
    const { title, description, audience, language, voice, app, path, steps } = detail;
    const saved = await platform.send('/operator/demos/playground', 'operator', {
      method: 'PUT',
      body: { title, description, audience, language, voice, app, path, steps },
      reason,
    });
    expect(saved.status).toBe(200);
  });

  it('tags a scene by its content, not its id', () => {
    expect(sceneTag({ id: 'a', say: 'Hei.' })).toBe(sceneTag({ id: 'b', say: 'Hei.' }));
    expect(sceneTag({ say: 'Hei.' })).not.toBe(sceneTag({ say: 'Hå.' }));
  });
});

describe('undoing a change', () => {
  it("undoes the director's change and marks it undone", async () => {
    const platform = await booted(shorter);
    const turn = await readJson<{ changes: { id: string }[] }>(
      await platform.ask({ message: 'Gjør scene 2 kortere.' }),
    );
    const change = turn.changes[0]?.id ?? '';

    const response = await platform.send(
      `/operator/demos/playground/changes/${change}/undo`,
      'operator',
      { method: 'POST', reason },
    );

    expect(response.status).toBe(200);
    const steps = (await platform.demo())?.spec as unknown as { steps: { say: string }[] };
    expect(steps.steps[1]?.say).toBe('Så stiller vi et spørsmål.');
    const again = await platform.send(
      `/operator/demos/playground/changes/${change}/undo`,
      'operator',
      { method: 'POST', reason },
    );
    expect(again.status).toBe(409);
    const stored = await platform.configEntries.history(changeKind, platformScope, change);
    expect(stored.at(-1)?.spec).toMatchObject({ undone: { by: 'operator:test:drift' } });
  });

  it('undoes a scene edit whose line was saved trimmed', async () => {
    const platform = await booted();
    const edited = await readJson<{ changes: { id: string }[] }>(
      await platform.patch('s2', { say: 'Ny replikk. ' }, await platform.tagOf('s2')),
    );

    const response = await platform.send(
      `/operator/demos/playground/changes/${edited.changes[0]?.id ?? ''}/undo`,
      'operator',
      { method: 'POST', reason },
    );

    expect(response.status).toBe(200);
  });

  it('undoes every change of a director reply by its run id, and marks the reply undone', async () => {
    const platform = await booted([
      [
        { id: 'a', name: 'update_scene', args: { sceneId: 's1', fields: { say: 'En.' } } },
        { id: 'b', name: 'update_scene', args: { sceneId: 's2', fields: { say: 'To.' } } },
      ],
      'Kortet ned to replikker.',
    ]);
    const before = (await platform.demo())?.spec;
    const turn = await readJson<{ runId: string; changes: unknown[] }>(
      await platform.ask({ message: 'Kortere.' }),
    );
    expect(turn.changes).toHaveLength(2);

    const response = await platform.send(
      `/operator/demos/playground/changes/${turn.runId}/undo`,
      'operator',
      { method: 'POST', reason },
    );

    expect(response.status).toBe(200);
    const after = (await platform.demo())?.spec as { steps: { say: string }[] };
    expect(after.steps.map((s) => s.say)).toEqual(
      (before as unknown as { steps: { say: string }[] }).steps.map((s) => s.say),
    );
    const thread = await readJson<{ messages: { role: string; undone?: boolean }[] }>(
      await platform.send('/operator/demos/playground/director', 'operator'),
    );
    expect(thread.messages.find((m) => m.role === 'director')?.undone).toBe(true);
  });

  it('refuses to undo a change whose field has changed since', async () => {
    const platform = await booted(shorter);
    const turn = await readJson<{ changes: { id: string }[] }>(
      await platform.ask({ message: 'Gjør scene 2 kortere.' }),
    );
    await platform.patch('s2', { say: 'Noe helt annet.' }, await platform.tagOf('s2'));

    const response = await platform.send(
      `/operator/demos/playground/changes/${turn.changes[0]?.id}/undo`,
      'operator',
      { method: 'POST', reason },
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:change-superseded' });
  });

  it('finds a change only on its own demo', async () => {
    const platform = await booted(shorter);
    const turn = await readJson<{ changes: { id: string }[] }>(
      await platform.ask({ message: 'Gjør scene 2 kortere.' }),
    );

    const response = await platform.send(
      `/operator/demos/annen/changes/${turn.changes[0]?.id}/undo`,
      'operator',
      { method: 'POST', reason },
    );

    expect(response.status).toBe(404);
  });

  it('undoes a scene the director inserted', async () => {
    const platform = await booted([
      [{ id: 'i', name: 'insert_scene', args: { after: 's2', fields: { say: 'Til slutt.' } } }],
      'La til en avslutning.',
    ]);
    const turn = await readJson<{ changes: { id: string; field: string }[] }>(
      await platform.ask({ message: 'Legg til en avslutning.' }),
    );
    expect(turn.changes).toMatchObject([{ field: 'step', before: null }]);

    await platform.send(
      `/operator/demos/playground/changes/${turn.changes[0]?.id}/undo`,
      'operator',
      { method: 'POST', reason },
    );

    const steps = (await platform.demo())?.spec as unknown as { steps: unknown[] };
    expect(steps.steps).toHaveLength(2);
  });
});

describe('hearing one line', () => {
  const preview = (platform: Awaited<ReturnType<typeof booted>>, body: unknown = {}) =>
    platform.send('/operator/demos/playground/scenes/s2/preview-line', 'operator', {
      body,
      reason,
    });

  it('queues the line once for the recorder and hands the recorder the text and voice', async () => {
    const started: string[] = [];
    const platform = await booted([], { sendRecording: async (id) => void started.push(id) });

    const first = await preview(platform);
    const again = await preview(platform);
    const view = await readJson<{ id: string; status: string }>(first);

    expect(first.status).toBe(202);
    expect(again.status).toBe(202);
    expect(view.status).toBe('queued');
    expect(started).toEqual([`demo-line-preview:${view.id}`]);
    const listed = await readJson<{ data: unknown[] }>(
      await platform.record('/recorder/line-previews?status=queued'),
    );
    expect(listed.data).toEqual([
      {
        id: view.id,
        voice: 'nb-NO-PernilleNeural',
        language: 'nb-NO',
        text: 'Så stiller vi et spørsmål.',
      },
    ]);
  });

  it('reads the line the person is writing, without a change reason', async () => {
    const platform = await booted();

    const response = await platform.send(
      '/operator/demos/playground/scenes/s2/preview-line',
      'operator',
      { body: { say: 'En ny replikk.' } },
    );

    expect(response.status).toBe(202);
    const listed = await readJson<{ data: { text: string }[] }>(
      await platform.record('/recorder/line-previews?status=queued'),
    );
    expect(listed.data.map((p) => p.text)).toEqual(['En ny replikk.']);
  });

  it('starts the recorder again for a line whose first start failed', async () => {
    let fails = true;
    const started: string[] = [];
    const platform = await booted([], {
      sendRecording: async (id) => {
        if (fails) throw new Error('job did not start');
        started.push(id);
      },
    });

    expect((await preview(platform)).status).toBe(503);
    fails = false;
    const again = await preview(platform);

    expect(again.status).toBe(202);
    expect(started).toHaveLength(1);
  });

  it('serves the clip once the recorder uploads it, and answers the same line from it', async () => {
    const platform = await booted();
    const { id } = await readJson<{ id: string }>(await preview(platform));

    const uploaded = await platform.record(`/recorder/line-previews/${id}?costUsd=0`, {
      method: 'PUT',
      body: new Uint8Array([1, 2, 3]),
    });
    const ready = await preview(platform);
    const audio = await platform.send(`/operator/demo-line-previews/${id}/audio`, 'operator');

    expect(uploaded.status).toBe(200);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ status: 'ready', audio: expect.any(String) });
    expect(new Uint8Array(await audio.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('refuses a clip over the size of a voice sample as a file that is too large', async () => {
    const platform = await booted();
    const { id } = await readJson<{ id: string }>(await preview(platform));

    const response = await platform.record(`/recorder/line-previews/${id}?costUsd=0`, {
      method: 'PUT',
      body: new Uint8Array(voiceSampleMaxBytes + 1),
    });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:file-too-large' });
  });

  it('refuses an upload or a failure for a preview that is not queued', async () => {
    const platform = await booted();
    const { id } = await readJson<{ id: string }>(await preview(platform));
    await platform.record(`/recorder/line-previews/${id}/fail`, {
      method: 'POST',
      json: { message: 'ingen lyd' },
    });

    const late = await platform.record(`/recorder/line-previews/${id}`, {
      method: 'PUT',
      body: new Uint8Array([1]),
    });

    expect(late.status).toBe(409);
  });

  it('needs an approved cost for a voice read by a model, and keeps it on the queued preview', async () => {
    const platform = await booted();
    const stored = await platform.demo();
    if (!stored) throw new Error('no demo');
    await platform.configEntries.append({
      ...stored,
      version: stored.version + 1,
      spec: { ...(stored.spec as Record<string, unknown>), voice: 'cedar' },
    });

    expect((await preview(platform)).status).toBe(400);
    const queued = await preview(platform, { costCapUsd: 1 });
    expect(queued.status).toBe(202);
    expect(await queued.json()).toMatchObject({ costCapUsd: 1, needsApproval: true });
  });

  it('lets only the recorder read the queue and upload', async () => {
    const platform = await booted();

    expect((await platform.app.request('/recorder/line-previews?status=queued')).status).toBe(401);
    expect((await platform.send('/recorder/line-previews?status=queued', 'operator')).status).toBe(
      401,
    );
  });

  it('says no recorder makes previews when none is set up', async () => {
    const platform = await booted([], { sendRecording: null });

    const response = await preview(platform);

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      type: 'urn:genai:problem:recorder-not-set-up',
    });
  });

  it('lets only operators ask to hear a line or undo a change', async () => {
    const platform = await booted();

    expect(
      (
        await platform.send('/operator/demos/playground/scenes/s2/preview-line', 'kari', {
          body: {},
          reason,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await platform.send('/operator/demos/playground/changes/c/undo', 'kari', {
          method: 'POST',
          reason,
        })
      ).status,
    ).toBe(403);
    expect((await platform.patch('s1', { say: 'X.' }, 'x', 'nobody')).status).toBe(401);
  });
});
