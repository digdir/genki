import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveUsdNok } from '@genai/composition';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { platformScope } from './config-store.js';
import {
  createDemoCutModule,
  demoCutModule,
  directorSpendKind,
  requesterNotAdmittedType,
} from './demo-cut-routes.js';
import { recorderKeyDigest, recordingKind, type RecordingSpec } from './demos.js';
import { platformModules } from './composition.js';
import { maskinportenClientsModule } from './maskinporten-clients.js';
import { bootPlatform, digdir, fakeModels, principals } from './testkit.js';

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const config = join(import.meta.dirname, '..', 'config', 'local');
const jpeg = randomBytes(300).toString('base64');
const prices = { 'fake/gpt': { chat: { 'input-token': 0.0001, 'output-token': 0.001 } } };

interface Seen {
  messages: { role: string; content: unknown }[];
}

const recording = (spec: Partial<RecordingSpec> = {}): RecordingSpec => ({
  demo: 'playground',
  demoVersion: 1,
  genkiVersion: 'test',
  status: 'running',
  steps: 3,
  narrated: true,
  startedAt: '2026-11-30T10:00:00.000Z',
  files: [],
  requestedBy: 'operator:test:drift',
  costCapUsd: 5,
  ...spec,
});

const booted = async ({
  tokens = [1000, 500] as [number, number],
  vision = true,
  lockdown = false,
  recordings = { r1: recording() } as Record<string, RecordingSpec>,
} = {}) => {
  const key = randomBytes(24).toString('hex');
  const seen: Seen[] = [];
  const model = await fakeHttp((body) => {
    seen.push(body as unknown as Seen);
    return {
      status: 200,
      json: {
        id: 'c1',
        object: 'chat.completion',
        created: 0,
        model: 'gpt-test',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '{"pass":true}' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: tokens[0],
          completion_tokens: tokens[1],
          total_tokens: tokens[0] + tokens[1],
        },
      },
    };
  });
  servers.push(model);
  const platform = await bootPlatform({
    people: principals,
    demoRecorderKeyDigest: recorderKeyDigest(key),
    lockdown,
    models: {
      endpoints: { fake: { ...fakeModels.endpoints.fake, baseURL: `${model.url}/v1` } },
      models: [
        {
          ...fakeModels.models[0],
          capabilities: vision ? ['stream', 'json-schema', 'vision'] : ['stream', 'json-schema'],
        },
      ],
    },
    modules: [
      ...platformModules.filter((m) => m !== demoCutModule),
      createDemoCutModule({ prices }),
      maskinportenClientsModule,
    ],
  });
  const definition = parseYaml(
    readFileSync(join(config, 'services', 'demo-director-cut.yaml'), 'utf8'),
  ) as { spec: { model: { primary: string; residency: string } } };
  definition.spec.model = { primary: 'fake/gpt', residency: 'norway' };
  const files = Object.fromEntries(
    ['prompts/demo-director-cut.md', 'prompts/demo-director-review.md'].map((p) => [
      p,
      readFileSync(join(config, p), 'utf8'),
    ]),
  );
  const published = await platform.platform.definitions.publish(definition, 'test', 'test', files);
  if (!published.ok) throw new Error(JSON.stringify(published.errors));
  await saveUsdNok(
    platform.configEntries,
    { rate: 10, date: '2026-11-27' },
    new Date('2026-11-27T16:00:00Z'),
  );
  for (const [id, spec] of Object.entries(recordings))
    await platform.configEntries.append({
      kind: recordingKind,
      scope: platformScope,
      id,
      version: 1,
      spec,
      deleted: false,
      by: 'operator:test:drift',
      at: '2026-11-30T10:00:00.000Z',
      reason: 'test',
    });
  const call = (
    id: string,
    body: unknown,
    headers: Record<string, string> = { 'x-recorder-key': key },
  ) =>
    platform.app.request(`/recorder/recordings/${id}/director`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  return { ...platform, seen, call, key };
};

const review = {
  task: 'review',
  parts: [
    { type: 'text', text: 'Frame at 1.25 s' },
    { type: 'image', mediaType: 'image/jpeg', data: jpeg },
    { type: 'text', text: 'Edit list: {}' },
  ],
};

describe('the film director route', () => {
  it('refuses a caller without the recorder key or the recorder identity', async () => {
    const { call, seen } = await booted();

    const none = await call('r1', review, {});
    const guessed = await call('r1', review, { 'x-recorder-key': randomBytes(24).toString('hex') });

    expect(none.status).toBe(401);
    expect(guessed.status).toBe(401);
    expect(await guessed.json()).toMatchObject({ type: 'urn:genai:problem:recorder-key' });
    expect(seen).toHaveLength(0);
  });

  it('refuses a recording without an approved cost cap', async () => {
    const uncapped = recording();
    delete uncapped.costCapUsd;
    const { call, seen } = await booted({
      recordings: { r1: uncapped },
    });

    const response = await call('r1', review);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:no-cost-cap' });
    expect(seen).toHaveLength(0);
  });

  it('refuses a recording that is not queued or running', async () => {
    const { call, seen } = await booted({ recordings: { r1: recording({ status: 'recorded' }) } });

    const response = await call('r1', review);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:recording-finished' });
    expect(seen).toHaveLength(0);
  });

  it('runs the call through the gate with the images as data URLs and the review prompt', async () => {
    const { call, seen } = await booted();

    const response = await call('r1', review);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      text: '{"pass":true}',
      usage: { inputTokens: 1000, outputTokens: 500 },
    });
    expect(body.costUsd).toBeCloseTo((1000 * 0.0001 + 500 * 0.001) / 10, 6);
    expect(seen).toHaveLength(1);
    const [system, framed, rest] = seen[0]?.messages ?? [];
    expect(String(system?.content)).toContain('demanding film editor');
    expect(framed?.content).toEqual([
      { type: 'text', text: 'Frame at 1.25 s' },
      { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg}`, detail: 'high' } },
    ]);
    expect(rest).toEqual({ role: 'user', content: 'Edit list: {}' });
  });

  it('refuses images to a model that does not read them, before it is called', async () => {
    const { call, seen } = await booted({ vision: false });

    const response = await call('r1', review);

    expect(response.status).toBe(502);
    expect(seen).toHaveLength(0);
  });

  it('refuses when the next call could cost more than is left of the cap', async () => {
    const { call, seen } = await booted();

    const response = await call('r1', { ...review, spentUsd: 4.8 });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:cost-cap-reached' });
    expect(seen).toHaveLength(0);
  });

  it('counts its own earlier calls against the cap, whatever the recorder reports', async () => {
    const { call, seen } = await booted({
      tokens: [150_000, 15_000],
      recordings: { r1: recording({ costCapUsd: 3.2 }) },
    });

    const first = await call('r1', review);
    const second = await call('r1', review);

    expect(first.status).toBe(200);
    expect(((await first.json()) as { costUsd: number }).costUsd).toBeCloseTo(3, 6);
    expect(second.status).toBe(409);
    expect(seen).toHaveLength(1);
  });

  it('counts a call the answer budget stopped against the cap and answers that it failed', async () => {
    const { call, configEntries } = await booted({ tokens: [1000, 20_000] });

    const response = await call('r1', review);

    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ type: 'urn:genai:problem:director-failed' });
    const [spend] = await configEntries.history(directorSpendKind, platformScope, 'r1');
    expect((spend?.spec as { costUsd: number }).costUsd).toBeCloseTo(2.01, 6);
  });

  it('never lets a recording of one demo spend the cap of another', async () => {
    const { call, seen, configEntries } = await booted({
      tokens: [150_000, 15_000],
      recordings: {
        r1: recording({ demo: 'playground', costCapUsd: 3.2 }),
        r2: recording({ demo: 'services', costCapUsd: 3.2 }),
      },
    });

    expect((await call('r1', review)).status).toBe(200);
    expect((await call('r1', review)).status).toBe(409);
    expect((await call('r2', review)).status).toBe(200);

    const spent = async (id: string) =>
      (
        (await configEntries.history(directorSpendKind, platformScope, id)).at(-1)?.spec as {
          costUsd: number;
        }
      ).costUsd;
    expect(await spent('r1')).toBeCloseTo(3, 6);
    expect(await spent('r2')).toBeCloseTo(3, 6);
    expect(seen).toHaveLength(2);
  });

  it('audits each call with the person who approved the cap, the model, the tokens and the cost', async () => {
    const { call, admin } = await booted();

    await call('r1', review);

    const [record] = (await admin.audit(digdir)).filter((a) => a.action === 'platform.demo.draft');
    expect(record).toMatchObject({
      actor: 'operator:test:drift',
      outcome: 'applied',
      target: 'demo-recording:r1',
    });
    const events = await admin.events(record?.task ?? '');
    expect(events.find((e) => e.type === 'x.platform.change')?.data).toMatchObject({
      model: 'fake/gpt',
      task: 'review',
      inputTokens: 1000,
      outputTokens: 500,
      costUsd: expect.any(Number) as number,
    });
  });

  it('refuses a body with more images than the limit', async () => {
    const { call, seen } = await booted();

    const response = await call('r1', {
      task: 'direct',
      parts: Array.from({ length: 61 }, () => ({
        type: 'image',
        mediaType: 'image/jpeg',
        data: jpeg,
      })),
    });

    expect(response.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('in lockdown, refuses a recording whose requester could not use models when they approved the cap', async () => {
    const { call, seen } = await booted({ lockdown: true });
    const res = await call('r1', review);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { type: string }).type).toBe(requesterNotAdmittedType);
    expect(seen).toHaveLength(0);
  });

  it('in lockdown, runs the director for a requester who could use models when they approved the cap', async () => {
    const { call, seen } = await booted({
      lockdown: true,
      recordings: { r1: recording({ requesterAdmitted: true }) },
    });
    expect((await call('r1', review)).status).toBe(200);
    expect(seen).toHaveLength(1);
  });
});
