import { afterEach, describe, expect, it } from 'vitest';
import type { Event, Principal } from '@genai/contracts';
import { syntheticNationalId } from '@genai/kernel/gate-contract';
import { descriptorRegistry, loadDescriptors, parseDescriptor } from '@genai/operations';
import { InMemoryBlobStore } from '@genai/port-blob';
import { fakeHttp, type FakeServer } from '@genai/port-model/testing';
import type { UnmaskedInputUse } from './operation-governance.js';
import { bootPlatform, digdir, other } from './testkit.js';

const classifyYaml = (status: 'review' | 'described') => `
id: example/classify@1
operation: classify
status: ${status}
summary: A made-up classification API, used by a service.
api:
  family: openai
  version: 2026-10-01
request:
  method: POST
  path: /classifications
  body:
    model: $deployment
    text: $input.text
input:
  object:
    text: text
output:
  object:
    label: plain
wire:
  request:
    object:
      model: plain
      text: text
  response:
    object:
      label: plain
      usage: { object: { input_tokens: { number: { integer: true, min: 0 } } } }
result:
  label: $response.label
usage:
  inputTokens: $response.usage.input_tokens
  requests: 1
stream: none
`;

const describeImageYaml = `
id: example/describe-image@1
operation: describe-image
status: described
summary: A made-up image API that takes a picture, used by a service.
api:
  family: openai
  version: 2026-10-01
request:
  method: POST
  path: /descriptions
  body:
    model: $deployment
    picture: $input.picture
input:
  object:
    picture: { media: image/png }
output:
  object:
    label: plain
wire:
  request:
    object:
      model: plain
      picture: { media: image/png }
  response:
    object:
      label: plain
      usage: { object: { input_tokens: { number: { integer: true, min: 0 } } } }
result:
  label: $response.label
usage:
  inputTokens: $response.usage.input_tokens
  requests: 1
stream: none
`;

const describeAudioYaml = describeImageYaml
  .replaceAll('describe-image', 'describe-audio')
  .replaceAll('picture', 'audio')
  .replaceAll('image/png', 'audio/*')
  .replace('takes a picture', 'takes a recording');

const describeTextYaml = describeImageYaml
  .replaceAll('describe-image', 'describe-text')
  .replaceAll('picture', 'document')
  .replaceAll('image/png', 'text/plain')
  .replace('takes a picture', 'takes a document');

const registry = (status: 'review' | 'described' = 'described') =>
  descriptorRegistry([
    ...loadDescriptors().list(),
    parseDescriptor(classifyYaml(status)),
    parseDescriptor(describeImageYaml),
    parseDescriptor(describeAudioYaml),
    parseDescriptor(describeTextYaml),
  ]);

const people: Record<string, Principal> = {
  drift: { kind: 'operator', issuer: 'test', subject: 'drift' },
  vakt: { kind: 'operator', issuer: 'test', subject: 'vakt' },
  kari: {
    kind: 'employee',
    issuer: 'test',
    subject: 'kari',
    tenant: digdir,
    authorizedFor: [{ org: digdir }],
  },
  utenfor: {
    kind: 'employee',
    issuer: 'test',
    subject: 'utenfor',
    tenant: other,
    authorizedFor: [{ org: other }],
  },
};

const caller: Principal = {
  kind: 'agency-system',
  issuer: 'test',
  subject: 'saksbehandling',
  tenant: digdir,
  scopes: ['legacy:query'],
};

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const reason = 'Styrer en ny type modellkall';

const boot = async (
  options: {
    environmentTier?: 'test' | 'production';
    status?: 'review' | 'described';
    processorRecords?: 'warn' | 'enforce';
  } = {},
) => {
  const server = await fakeHttp(() => ({
    status: 200,
    json: { label: 'billing', usage: { input_tokens: 7 } },
  }));
  servers.push(server);
  const blobs = new InMemoryBlobStore();
  const booted = await bootPlatform({
    people: { ...people, app: caller },
    blobStore: blobs,
    descriptors: registry(options.status),
    ...(options.environmentTier ? { environmentTier: options.environmentTier } : {}),
    ...(options.processorRecords ? { processorRecords: options.processorRecords } : {}),
    models: {
      endpoints: {
        lab: {
          families: { openai: '' },
          baseURL: `${server.url}/v1`,
          auth: { kind: 'api-key', secret: 'secret://env/fake-key' },
        },
      },
      models: [
        {
          id: 'lab/small',
          endpoint: 'lab',
          deployment: 'small',
          residency: 'norway',
          capabilities: ['json-schema'],
          operations: ['chat', 'classify', 'describe-image', 'describe-audio', 'describe-text'],
        },
        {
          id: 'lab/classifier',
          endpoint: 'lab',
          deployment: 'classifier',
          residency: 'norway',
          operations: ['classify'],
        },
      ],
    },
  });
  const { send } = booted;
  const setMaturity = (who: string, maturity: 'test' | 'production') =>
    send('/operator/operation-kinds/classify/maturity', who, { body: { maturity }, reason });
  const promote = async () => {
    expect((await setMaturity('drift', 'production')).status).toBe(200);
  };
  const processorRecord = (extra: Record<string, unknown> = {}) =>
    send('/operator/model-endpoints/lab/processor-record', 'drift', {
      method: 'PUT',
      reason,
      body: {
        agreement: 'DPA-2026-17, signed 2026-09-01',
        subProcessors: [{ name: 'Lab Cloud AS', location: 'Norway' }],
        retention: { days: 0, note: 'No abuse monitoring' },
        ...extra,
      },
    });
  return { ...booted, blobs, server, setMaturity, promote, processorRecord };
};

const flow = (input: Record<string, unknown> = { text: '{{input.query}}' }) => ({
  apiVersion: 'genai/v1',
  kind: 'StepFlow',
  metadata: { tenant: digdir, id: 'sortering', name: 'Sortering' },
  spec: {
    purpose: 'Sorter en henvendelse',
    input: { query: 'tekst' },
    steps: [
      {
        id: 'sorter',
        name: 'Sorter henvendelsen',
        block: 'call-operation@1',
        params: { descriptor: 'example/classify@1' },
        input,
      },
    ],
  },
});

const service = {
  apiVersion: 'genai/v1',
  kind: 'Service',
  metadata: { tenant: digdir, id: 'sortering', name: 'Sortering' },
  spec: {
    purpose: 'Sorter henvendelser til riktig kø',
    audience: ['employees'],
    riskClass: 'minimal',
    input: { accepts: ['text/plain'] },
    output: { kind: 'answer' },
    strategy: { id: 'step-flow', version: 1, config: { flow: 'sortering@1' } },
    model: { primary: 'lab/small', residency: 'norway' },
    guardrails: { 'pii-before-model': { categories: ['national-id'], restore: false } },
    exposure: { rest: true },
  },
};

type Booted = Awaited<ReturnType<typeof boot>>;

const publish = async ({ platform }: Booted, steps: Record<string, unknown> = flow()) => {
  const published = await platform.definitions.publish(steps, 'test', 'test');
  expect(published.ok ? [] : published.errors).toEqual([]);
  return platform.definitions.publish(service, 'test', 'test');
};

const messages = (result: Awaited<ReturnType<typeof publish>>) =>
  result.ok ? [] : result.errors.map((e) => e.message).join('\n');

const auditOf = async ({ platform }: Booted, task: string) => {
  const events: Event[] = [];
  for await (const e of await platform.kernel.events(
    { kind: 'operator', issuer: 'platform', subject: 'audit-reader' },
    task,
    { audience: 'audit' },
  ))
    events.push(e);
  return events;
};

const run = async (booted: Booted, query = 'Jeg vil endre fakturaen') => {
  const started = await booted.platform.kernel.invoke(caller, `${digdir}/sortering/default`, {
    data: { query },
  });
  const outcome = await started.result.then(
    (parts) => ({ ok: true as const, parts }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  return { task: started.task, ...outcome };
};

describe('the described tier', () => {
  it('a service can publish a call-operation step on a production kind', async () => {
    const booted = await boot();
    await booted.promote();
    expect((await booted.processorRecord()).status).toBe(200);
    expect(messages(await publish(booted))).toEqual([]);
    const ran = await run(booted);
    expect(ran.ok).toBe(true);
    expect(booted.server.seen).toHaveLength(1);
  });

  it('a service cannot publish a call-operation step on a test kind', async () => {
    const booted = await boot();
    expect((await booted.processorRecord()).status).toBe(200);
    expect(messages(await publish(booted))).toContain(
      'the classify operation is in test in this environment',
    );
  });

  it('a service cannot publish a call-operation step on a descriptor in review', async () => {
    const booted = await boot({ status: 'review' });
    await booted.promote();
    expect((await booted.processorRecord()).status).toBe(200);
    expect(messages(await publish(booted))).toContain('example/classify@1 is in review');
  });

  it('a call-operation step on a kind demoted after publish is refused at call', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect(messages(await publish(booted))).toEqual([]);
    const demoted = await booted.setMaturity('drift', 'test');
    expect(await demoted.json()).toMatchObject({ maturity: 'test', step: 'demoted' });
    const ran = await run(booted);
    expect(ran.ok).toBe(false);
    expect(booted.server.seen).toEqual([]);
    expect(
      (await auditOf(booted, ran.task)).find((e) => e.type === 'kernel.gate.call')?.data,
    ).toMatchObject({
      port: 'described',
      outcome: 'refused',
      refusal: 'maturity',
    });
  });

  it('a call-operation step is masked, metered and audited like any call', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect(messages(await publish(booted))).toEqual([]);
    const ran = await run(booted, `Fnr ${syntheticNationalId} vil endre fakturaen`);
    expect(ran.ok).toBe(true);
    const sent = JSON.stringify(booted.server.seen[0]?.body);
    expect(sent).not.toContain(syntheticNationalId);
    expect(sent).toContain('«NATIONAL_ID_1»');
    const events = await auditOf(booted, ran.task);
    expect(events.find((e) => e.type === 'kernel.gate.call')?.data).toEqual({
      port: 'described',
      operation: 'classify',
      model: 'lab/small',
      endpoint: 'lab',
      descriptor: 'example/classify@1',
      residency: 'norway',
      outcome: 'ok',
      usage: { inputTokens: 7, requests: 1 },
    });
    expect(events.find((e) => e.type === 'kernel.usage')?.data).toMatchObject({
      usage: { inputTokens: 7, requests: 1 },
    });
  });

  it('a service cannot publish a call-operation step without masking', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect((await booted.platform.definitions.publish(flow(), 'test', 'test')).ok).toBe(true);
    const unmasked = { ...service, spec: { ...service.spec, guardrails: {} } };
    expect(messages(await booted.platform.definitions.publish(unmasked, 'test', 'test'))).toContain(
      'a call-operation step needs the pii-before-model guardrail',
    );
  });

  it('a service cannot publish a call-operation step on decide', async () => {
    const booted = await boot();
    await booted.processorRecord();
    const decide = flow();
    decide.spec.steps = decide.spec.steps.map((step) => ({
      ...step,
      params: { descriptor: 'openai/decide@1' },
    }));
    expect((await booted.platform.definitions.publish(decide, 'test', 'test')).ok).toBe(true);
    expect(messages(await booted.platform.definitions.publish(service, 'test', 'test'))).toContain(
      'decide is served only through the purpose-check guardrail',
    );
  });

  it('a draft cannot run a call-operation step', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect(messages(await publish(booted))).toEqual([]);
    const draft = await booted.platform.drafts.run({
      principal: caller,
      tenant: digdir,
      definition: service,
      parts: [{ kind: 'text', text: 'Jeg vil endre fakturaen' }],
      input: { query: 'Jeg vil endre fakturaen' },
      origin: 'playground',
    });
    expect(draft.ok).toBe(false);
    expect(JSON.stringify(draft)).toContain('not in a draft');
    expect(booted.server.seen).toEqual([]);
    expect((await run(booted)).ok).toBe(true);
    expect(booted.server.seen).toHaveLength(1);
  });

  it("a call-operation step runs on the service's model for the descriptor's kind", async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect((await booted.platform.definitions.publish(flow(), 'test', 'test')).ok).toBe(true);
    const own = {
      ...service,
      spec: {
        ...service.spec,
        model: { ...service.spec.model, operations: { classify: 'lab/classifier' } },
      },
    };
    expect(messages(await booted.platform.definitions.publish(own, 'test', 'test'))).toEqual([]);
    const ran = await run(booted);
    expect(ran.ok).toBe(true);
    expect(booted.server.seen[0]?.body).toMatchObject({ model: 'classifier' });
  });

  it('a service model for an operation must offer that operation', async () => {
    const booted = await boot();
    const wrong = {
      ...service,
      spec: {
        ...service.spec,
        model: { ...service.spec.model, operations: { classify: 'lab/missing' } },
      },
    };
    expect(messages(await booted.platform.definitions.publish(wrong, 'test', 'test'))).toContain(
      'unknown model lab/missing',
    );
  });
});

describe('maturity per operation kind', () => {
  it('built-in operation kinds, embed and rerank included, show as production', async () => {
    const { send } = await boot();
    const listed = (await (await send('/operator/operation-kinds', 'drift')).json()) as {
      governs: string;
      data: { kind: string; builtIn: boolean; typed?: string; maturity: string }[];
    };
    expect(listed.governs).toBe('descriptor-calls');
    expect(listed.data.find((k) => k.kind === 'chat')).toMatchObject({
      builtIn: true,
      typed: 'production',
    });
    for (const kind of ['decide', 'embed', 'rerank'])
      expect(listed.data.find((k) => k.kind === kind)).toMatchObject({
        builtIn: true,
        typed: 'production',
      });
    const classify = listed.data.find((k) => k.kind === 'classify');
    expect(classify).toMatchObject({ builtIn: false, maturity: 'test' });
    expect(classify).not.toHaveProperty('typed');
  });

  it('one operator promotes a kind to production, audited with who and why', async () => {
    const { setMaturity, send, admin } = await boot();
    const promoted = await setMaturity('drift', 'production');
    expect(promoted.status).toBe(200);
    expect(await promoted.json()).toMatchObject({
      kind: 'classify',
      environment: 'production',
      maturity: 'production',
      step: 'promoted',
      by: 'operator:test:drift',
    });
    const listed = (await (await send('/operator/operation-kinds', 'drift')).json()) as {
      data: { kind: string; maturity: string; descriptors: { id: string }[] }[];
    };
    expect(listed.data.find((k) => k.kind === 'classify')).toMatchObject({
      maturity: 'production',
      descriptors: [{ id: 'example/classify@1', status: 'described' }],
    });
    const audited = (await admin.audit()).filter(
      (a) => a.action === 'platform.operations.maturity',
    );
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      actor: 'operator:test:drift',
      target: 'operation-kind:classify',
      outcome: 'applied',
      reason,
      at: expect.any(String),
    });
  });

  it('one operator moves a kind back to test', async () => {
    const { setMaturity, promote } = await boot();
    await promote();
    expect(await (await setMaturity('vakt', 'test')).json()).toMatchObject({
      maturity: 'test',
      step: 'demoted',
      by: 'operator:test:vakt',
    });
  });

  it('promoting a kind already in production changes nothing', async () => {
    const { setMaturity, promote, admin } = await boot();
    await promote();
    expect(await (await setMaturity('vakt', 'production')).json()).toMatchObject({
      maturity: 'production',
      step: 'unchanged',
      by: 'operator:test:drift',
    });
    expect(
      (await admin.audit()).filter((a) => a.action === 'platform.operations.maturity'),
    ).toHaveLength(1);
  });

  it('a maturity change without a change reason is refused', async () => {
    const { send } = await boot();
    const refused = await send('/operator/operation-kinds/classify/maturity', 'drift', {
      body: { maturity: 'production' },
    });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ errors: [{ path: 'change-reason' }] });
  });

  it('only operators set the maturity of a kind', async () => {
    const { setMaturity } = await boot();
    expect((await setMaturity('kari', 'production')).status).toBe(403);
  });
});

describe('processor records', () => {
  it('an endpoint without a processor record cannot serve a service with real data', async () => {
    const booted = await boot();
    await booted.promote();
    expect(messages(await publish(booted))).toContain('lab of lab/small has no processor record');
    expect((await booted.processorRecord()).status).toBe(200);
    expect(messages(await booted.platform.definitions.publish(service, 'test', 'test'))).toEqual(
      [],
    );
    const removed = await booted.send('/operator/model-endpoints/lab/processor-record', 'drift', {
      method: 'DELETE',
      reason,
    });
    expect(removed.status).toBe(204);
    const ran = await run(booted);
    expect(ran.ok).toBe(false);
    expect(booted.server.seen).toEqual([]);
    expect(
      (await auditOf(booted, ran.task)).find((e) => e.type === 'kernel.gate.call')?.data,
    ).toMatchObject({ outcome: 'refused', refusal: 'processor' });
  });

  it('a processor record names whether the provider may keep state and for how long, and refuses a bad retention', async () => {
    const booted = await boot();
    const providerState = {
      allowed: true,
      retention: { days: 30, note: 'Files stay for 30 days unless deleted' },
    };
    expect((await booted.processorRecord({ providerState })).status).toBe(200);
    const shown = (await (await booted.send('/operator/processor-records', 'drift')).json()) as {
      data: { endpoint: string; record: { providerState?: unknown } | null }[];
    };
    expect(shown.data.find((e) => e.endpoint === 'lab')?.record?.providerState).toEqual(
      providerState,
    );
    expect(
      (await booted.processorRecord({ providerState: { allowed: true, retention: { days: -1 } } }))
        .status,
    ).toBe(400);
  });

  it('a synthetic operator call needs no processor record', async () => {
    const { send, server } = await boot({ environmentTier: 'test' });
    const tried = await send('/operator/operations/example/classify@1/try', 'drift', {
      body: { model: 'lab/small', input: { text: 'hei' }, synthetic: true },
      reason,
    });
    expect(tried.status).toBe(200);
    expect(server.seen).toHaveLength(1);
  });

  it('media input to a descriptor call is refused', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    const image = [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }];
    expect(messages(await publish(booted, flow({ text: image })))).toEqual([]);
    const refused = await run(booted);
    expect(refused.ok).toBe(false);
    expect(booted.server.seen).toEqual([]);
    expect(
      (await auditOf(booted, refused.task)).find((e) => e.type === 'kernel.gate.call')?.data,
    ).toMatchObject({ outcome: 'refused', refusal: 'media' });
  });

  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const pictureFlow = () => {
    const steps = flow({ picture: pngBase64 });
    const [step] = steps.spec.steps;
    return {
      ...steps,
      spec: {
        ...steps.spec,
        steps: [{ ...step, params: { descriptor: 'example/describe-image@1' } }],
      },
    };
  };
  const consent = {
    reasons: [],
    unmaskedInput: [{ mediaType: 'image/*', reason: 'Bilder av skjemaer som skal sorteres' }],
  };
  const publishPicture = async ({ platform, send }: Booted, riskConfirmation?: unknown) => {
    await send('/operator/operation-kinds/describe-image/maturity', 'drift', {
      body: { maturity: 'production' },
      reason,
    });
    const published = await platform.definitions.publish(pictureFlow(), 'test', 'test');
    expect(published.ok ? [] : published.errors).toEqual([]);
    return platform.definitions.publish(
      { ...service, spec: { ...service.spec, ...(riskConfirmation ? { riskConfirmation } : {}) } },
      'test',
      'test',
    );
  };

  it('a service cannot publish a call-operation step that takes media without recorded consent', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect(messages(await publishPicture(booted))).toMatch(
      /takes image\/png input, which cannot be masked; the service's risk assessment must record unmasked input/,
    );
  });

  it('media input leaves only with consent on the risk assessment, and the gate records its type, size and SHA-256', async () => {
    const booted = await boot();
    await booted.promote();
    await booted.processorRecord();
    expect(messages(await publishPicture(booted, consent))).toEqual([]);
    const ran = await run(booted);
    expect(ran.ok).toBe(true);
    expect(booted.server.seen[0]?.body).toMatchObject({ picture: pngBase64 });
    expect(
      (await auditOf(booted, ran.task)).find((e) => e.type === 'kernel.gate.call')?.data,
    ).toMatchObject({
      outcome: 'ok',
      mediaInput: [
        {
          path: 'picture',
          mediaType: 'image/png',
          bytes: 70,
          sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
        },
      ],
    });
  });

  describe('a file the caller sends', () => {
    const wav = Buffer.from('RIFF....WAVEfmt fake audio').toString('base64');
    const audioConsent = {
      reasons: [],
      unmaskedInput: [{ mediaType: 'audio/*', reason: 'Opptak som skal skrives ut' }],
    };
    const audioFlow = () => {
      const steps = flow({ audio: '{{input.files.0}}' });
      const [step] = steps.spec.steps;
      return {
        ...steps,
        spec: {
          ...steps.spec,
          steps: [{ ...step, params: { descriptor: 'example/describe-audio@1' } }],
        },
      };
    };
    const publishAudio = async (
      { platform, send }: Booted,
      riskConfirmation?: unknown,
      accepts = ['audio/wav'],
    ) => {
      await send('/operator/operation-kinds/describe-audio/maturity', 'drift', {
        body: { maturity: 'production' },
        reason,
      });
      const published = await platform.definitions.publish(audioFlow(), 'test', 'test');
      expect(published.ok ? [] : published.errors).toEqual([]);
      return platform.definitions.publish(
        {
          ...service,
          spec: {
            ...service.spec,
            input: { accepts },
            ...(riskConfirmation ? { riskConfirmation } : {}),
          },
        },
        'test',
        'test',
      );
    };
    const speak = ({ send }: Booted, format: string, data = wav) =>
      send('/v1/chat/completions', 'app', {
        body: {
          model: 'sortering__default',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Skriv ut opptaket' },
                { type: 'input_audio', input_audio: { data, format } },
              ],
            },
          ],
        },
      });
    const ready = async () => {
      const booted = await boot();
      await booted.promote();
      await booted.processorRecord();
      return booted;
    };

    it('reaches a call-operation step as input.files.0, with its type, size and SHA-256 recorded', async () => {
      const booted = await ready();
      expect(messages(await publishAudio(booted, audioConsent))).toEqual([]);
      const response = await speak(booted, 'wav');
      expect(response.status).toBe(200);
      expect(booted.server.seen[0]?.body).toMatchObject({ audio: wav });
      const task = response.headers.get('genai-task') ?? '';
      expect(
        (await auditOf(booted, task)).find((e) => e.type === 'kernel.gate.call')?.data,
      ).toMatchObject({
        outcome: 'ok',
        mediaInput: [
          {
            path: 'audio',
            mediaType: 'audio/wav',
            bytes: Buffer.from(wav, 'base64').byteLength,
            sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
          },
        ],
      });
    });

    it('is not published as input without recorded consent', async () => {
      const booted = await ready();
      expect(messages(await publishAudio(booted))).toMatch(
        /takes audio\/\* input, which cannot be masked/,
      );
    });

    it('the validate route lists exactly the unmasked input that publishing refuses without consent', async () => {
      const booted = await ready();
      const refused = messages(await publishAudio(booted));
      const unconsented = {
        ...service,
        spec: { ...service.spec, input: { accepts: ['audio/wav'] } },
      };
      const listed = async (definition: unknown) =>
        (
          (await (
            await booted.send('/definitions/validate', 'kari', { body: { definition } })
          ).json()) as { unmaskedInput?: UnmaskedInputUse[] }
        ).unmaskedInput ?? [];
      const before = await listed(unconsented);
      expect(before).toEqual([
        {
          flow: 'sortering@1',
          step: 'sorter',
          stepName: 'Sorter henvendelsen',
          descriptor: 'example/describe-audio@1',
          operation: 'describe-audio',
          mediaType: 'audio/*',
        },
      ]);
      expect(refused).toEqual(
        before
          .map(
            (u) =>
              `step ${u.step} in sortering@1: example/describe-audio@1 takes ${u.mediaType} input, which cannot be masked; the service's risk assessment must record unmasked input of ${u.mediaType} with a reason`,
          )
          .join('\n'),
      );
      const consented = {
        ...unconsented,
        spec: { ...unconsented.spec, riskConfirmation: audioConsent },
      };
      expect(await listed(consented)).toEqual([
        { ...before[0], consent: audioConsent.unmaskedInput[0] },
      ]);
      expect(
        messages(await booted.platform.definitions.publish(consented, 'test', 'test')),
      ).toEqual([]);
    });

    it('the validate route does not list unmasked input to someone outside the tenant', async () => {
      const booted = await ready();
      await publishAudio(booted);
      const response = await booted.send('/definitions/validate', 'utenfor', {
        body: {
          definition: { ...service, spec: { ...service.spec, input: { accepts: ['audio/wav'] } } },
        },
      });
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).not.toContain('audio');
    });

    it('is refused when the service does not accept its media type', async () => {
      const booted = await ready();
      expect(messages(await publishAudio(booted, audioConsent))).toEqual([]);
      const response = await speak(booted, 'mp3');
      expect(response.status).toBe(415);
      expect(booted.server.seen).toEqual([]);
    });
  });

  describe('a text file the caller sends', () => {
    const letter = 'Fristen er 1. mars.';
    const textConsent = {
      reasons: [],
      unmaskedInput: [
        { mediaType: 'text/plain', reason: 'Dokumenter som lastes opp til leverandøren' },
      ],
    };
    const textFlow = () => {
      const steps = flow({ document: '{{input.files.0}}' });
      const [step] = steps.spec.steps;
      return {
        ...steps,
        spec: {
          ...steps.spec,
          steps: [{ ...step, params: { descriptor: 'example/describe-text@1' } }],
        },
      };
    };
    const ready = async () => {
      const booted = await boot();
      await booted.promote();
      await booted.processorRecord();
      await booted.send('/operator/operation-kinds/describe-text/maturity', 'drift', {
        body: { maturity: 'production' },
        reason,
      });
      return booted;
    };
    const publishText = async (
      { platform }: Booted,
      riskConfirmation?: unknown,
      steps: Record<string, unknown> = textFlow(),
    ) => {
      const published = await platform.definitions.publish(steps, 'test', 'test');
      expect(published.ok ? [] : published.errors).toEqual([]);
      return platform.definitions.publish(
        {
          ...service,
          spec: { ...service.spec, ...(riskConfirmation ? { riskConfirmation } : {}) },
        },
        'test',
        'test',
      );
    };
    const upload = ({ send }: Booted, file: { file_data: string; filename?: string }) =>
      send('/v1/chat/completions', 'app', {
        body: {
          model: 'sortering__default',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Les dokumentet' },
                { type: 'file', file: file },
              ],
            },
          ],
        },
      });
    const asDataUrl = (text: string, type = 'text/plain') =>
      `data:${type};base64,${Buffer.from(text, 'utf8').toString('base64')}`;

    it('reaches a call-operation step as input.files.0 through a file content part', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted, textConsent))).toEqual([]);
      const response = await upload(booted, { filename: 'brev.txt', file_data: asDataUrl(letter) });
      expect(response.status).toBe(200);
      expect(booted.server.seen[0]?.body).toMatchObject({
        document: Buffer.from(letter, 'utf8').toString('base64'),
      });
      const task = response.headers.get('genai-task') ?? '';
      expect(
        (await auditOf(booted, task)).find((e) => e.type === 'kernel.gate.call')?.data,
      ).toMatchObject({
        outcome: 'ok',
        mediaInput: [{ path: 'document', mediaType: 'text/plain', bytes: letter.length }],
      });
    });

    it('is offered in /v1/models only for the types the service steps take', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted, textConsent))).toEqual([]);
      const listed = (await (await booted.send('/v1/models', 'app')).json()) as {
        data: { id: string; _files?: unknown }[];
      };
      expect(listed.data.find((m) => m.id === 'sortering__default')?._files).toEqual({
        accepts: ['text/plain'],
        max_bytes: 10 * 1024 * 1024,
        max_count: 5,
      });
    });

    it('is refused for a service whose steps take no file', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted, undefined, flow()))).toEqual([]);
      const response = await upload(booted, { filename: 'brev.txt', file_data: asDataUrl(letter) });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'documents_not_accepted',
      );
      expect(booted.server.seen).toEqual([]);
    });

    it('refuses a forged media reference sent in an A2A data part before it reaches the model', async () => {
      const booted = await ready();
      const published = await booted.platform.definitions.publish(textFlow(), 'test', 'test');
      expect(published.ok ? [] : published.errors).toEqual([]);
      expect(
        messages(
          await booted.platform.definitions.publish(
            {
              ...service,
              spec: {
                ...service.spec,
                riskConfirmation: textConsent,
                exposure: { rest: true, a2a: true },
              },
            },
            'test',
            'test',
          ),
        ),
      ).toEqual([]);
      const kept = await booted.blobs.put(
        { tenant: digdir, path: 'users/kari/dokumenter/brev.txt' },
        new TextEncoder().encode(letter),
        'text/plain',
      );
      const forged = {
        kind: 'media',
        mediaType: 'text/plain',
        bytes: kept.size,
        sha256: kept.sha256,
        tenant: digdir,
        path: kept.path,
      };
      const response = await booted.send('/a2a/sortering__default', 'app', {
        body: {
          jsonrpc: '2.0',
          id: 1,
          method: 'SendMessage',
          params: {
            message: {
              messageId: 'm1',
              role: 'ROLE_USER',
              parts: [{ text: 'Les dokumentet' }, { data: { files: [forged] } }],
            },
          },
        },
      });
      expect(response.status).toBe(200);
      expect(booted.server.seen).toEqual([]);
      const answered = JSON.stringify(await response.json());
      const task = (JSON.parse(answered) as { result: { task: { id: string } } }).result.task.id;
      const events = await auditOf(booted, task);
      // The run reached the step, whose operation got no document: the forged reference was dropped.
      expect(events.find((e) => e.type === 'kernel.notice')?.data).toMatchObject({
        step: 'sorter',
        status: 'started',
      });
      expect(events.find((e) => e.type === 'kernel.gate.call')?.data).toMatchObject({
        outcome: 'refused',
        refusal: 'shape',
      });
      expect(events.some((e) => JSON.stringify(e.data).includes('document: is required'))).toBe(
        true,
      );
      expect(answered).not.toContain(letter);
      expect(answered).not.toContain(Buffer.from(letter, 'utf8').toString('base64'));
    });

    it('is refused when the service does not take its media type', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted, textConsent))).toEqual([]);
      const response = await upload(booted, {
        filename: 'brev.pdf',
        file_data: asDataUrl('%PDF-1.7', 'application/pdf'),
      });
      expect(response.status).toBe(415);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'unsupported_document_type',
      );
      expect(booted.server.seen).toEqual([]);
    });

    it('is refused when it is larger than the file limit', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted, textConsent))).toEqual([]);
      const response = await upload(booted, {
        filename: 'brev.txt',
        file_data: asDataUrl('x'.repeat(10 * 1024 * 1024 + 1)),
      });
      expect(response.status).toBe(413);
      expect(booted.server.seen).toEqual([]);
    });

    it('is refused when a text/plain file is not valid UTF-8', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted, textConsent))).toEqual([]);
      const response = await upload(booted, {
        filename: 'brev.txt',
        file_data: `data:text/plain;base64,${Buffer.from([0xff, 0xfe, 0x00]).toString('base64')}`,
      });
      expect(response.status).toBe(415);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'unsupported_document_type',
      );
      expect(booted.server.seen).toEqual([]);
    });

    it('is not offered for a variant whose own strategy is not a step flow', async () => {
      const booted = await ready();
      const published = await booted.platform.definitions.publish(textFlow(), 'test', 'test');
      expect(published.ok ? [] : published.errors).toEqual([]);
      expect(
        messages(
          await booted.platform.definitions.publish(
            {
              ...service,
              spec: {
                ...service.spec,
                riskConfirmation: textConsent,
                variants: [
                  'default',
                  {
                    id: 'kort',
                    strategy: {
                      id: 'single-call',
                      version: 1,
                      config: { instructions: 'Svar kort.' },
                    },
                  },
                ],
              },
            },
            'test',
            'test',
          ),
        ),
      ).toEqual([]);
      const listed = (await (await booted.send('/v1/models', 'app')).json()) as {
        data: { id: string; _files?: unknown }[];
      };
      expect(listed.data.find((m) => m.id === 'sortering__default')?._files).toBeDefined();
      expect(listed.data.find((m) => m.id === 'sortering__kort')).toBeDefined();
      expect(listed.data.find((m) => m.id === 'sortering__kort')?._files).toBeUndefined();
      const response = await booted.send('/v1/chat/completions', 'app', {
        body: {
          model: 'sortering__kort',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: 'Les dokumentet' },
                { type: 'file', file: { filename: 'brev.txt', file_data: asDataUrl(letter) } },
              ],
            },
          ],
        },
      });
      expect(response.status).toBe(400);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
        'documents_not_accepted',
      );
      expect(booted.server.seen).toEqual([]);
    });

    it('is not published as input without recorded consent for unmasked text/plain', async () => {
      const booted = await ready();
      expect(messages(await publishText(booted))).toMatch(
        /takes text\/plain input, which cannot be masked/,
      );
    });
  });

  it('a synthetic try may send media input without consent', async () => {
    const { send, server } = await boot({ environmentTier: 'test' });
    const tried = await send('/operator/operations/example/describe-image@1/try', 'drift', {
      body: { model: 'lab/small', input: { picture: pngBase64 }, synthetic: true },
      reason,
    });
    expect(tried.status).toBe(200);
    expect(server.seen[0]?.body).toMatchObject({ picture: pngBase64 });
  });

  it('the processor record list says whether typed calls without a record warn or are refused', async () => {
    const typedCalls = async (booted: Awaited<ReturnType<typeof boot>>) =>
      (
        (await (await booted.send('/operator/processor-records', 'drift')).json()) as {
          typedCalls: string;
        }
      ).typedCalls;

    expect(await typedCalls(await boot())).toBe('warn');
    expect(await typedCalls(await boot({ processorRecords: 'enforce' }))).toBe('enforce');
  });

  it('a processor record cannot let unmasked input through', async () => {
    const { processorRecord } = await boot();
    const refused = await processorRecord({
      acceptsUnmaskedInput: true,
      unmaskedInputReason: 'Skjermbilder av fakturaer',
    });
    expect(refused.status).toBe(400);
  });

  it('operators record a processor record per endpoint, audited', async () => {
    const { processorRecord, send, admin } = await boot();
    expect((await send('/operator/processor-records', 'drift')).status).toBe(200);
    const before = (await (await send('/operator/processor-records', 'drift')).json()) as {
      data: { endpoint: string; record: unknown }[];
    };
    expect(before.data).toContainEqual({ endpoint: 'lab', record: null });
    expect((await processorRecord()).status).toBe(200);
    const read = await send('/operator/model-endpoints/lab/processor-record', 'drift');
    expect(await read.json()).toMatchObject({
      endpoint: 'lab',
      by: 'operator:test:drift',
      record: {
        agreement: 'DPA-2026-17, signed 2026-09-01',
        subProcessors: [{ name: 'Lab Cloud AS', location: 'Norway' }],
        retention: { days: 0 },
      },
    });
    expect(
      (await admin.audit()).find((a) => a.action === 'platform.operations.processor-record'),
    ).toMatchObject({
      actor: 'operator:test:drift',
      outcome: 'applied',
      target: 'model-endpoint:lab/processor-record',
      reason,
    });
    expect((await send('/operator/processor-records', 'kari')).status).toBe(403);
  });
});
