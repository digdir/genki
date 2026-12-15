import { clientDefinition } from '@genai/identity';
import { describe, expect, it } from 'vitest';
import { defaultReservedDomains } from './hosts.js';
import { recorderSignsInToApps, type RecorderSignIn } from './demo-service-apps.js';
import { recorderKeyDigest } from './demos.js';
import { serviceAppSignInOffType } from './demo-routes.js';
import { bootPlatform, digdir, files, principals, readJson, testService } from './testkit.js';

const recorderKey = ['opptaker', 'nøkkel', 'tjenesteapp'].join('-');
const otherTenant = '310000001';
const reason = 'Demo av tjenestens app';

const demo = (service: string, extra: Record<string, unknown> = {}) => ({
  title: 'Spør Kunnskapsassistenten',
  language: 'nb-NO',
  voice: 'nb-NO-PernilleNeural',
  app: 'service-app',
  service,
  path: '/',
  steps: [{ say: 'Vi stiller et spørsmål.' }],
  ...extra,
});

const hostedClient = (service: string, hostname: string) =>
  clientDefinition.parse({
    apiVersion: 'genai/v1',
    kind: 'Client',
    metadata: { tenant: digdir, id: `${service}-vert`, name: 'Vert' },
    spec: {
      service,
      kind: 'browser',
      channels: ['openai', 'conversations'],
      hosted: true,
      hostnames: [{ hostname }],
      oidc: { clientId: `${service}-vert`, redirectUris: [`https://${hostname}/auth/callback`] },
    },
  });

const booted = async (options: { signIn?: boolean; tenant?: string | null } = {}) => {
  const asked: RecorderSignIn[] = [];
  const platform = await bootPlatform({
    people: principals,
    services: ['uten-vert'],
    demoRecorderKeyDigest: recorderKeyDigest(recorderKey),
    hosting: {
      hostnames: new Map([
        ['kunnskap.example.no', digdir],
        ['annen.example.no', otherTenant],
      ]),
      reservedDomains: defaultReservedDomains,
    },
    ...(options.signIn === false
      ? {}
      : {
          demoRecorderSignIn: async (request: RecorderSignIn) => {
            asked.push(request);
            return `https://${request.hostname}/auth/recorder?code=engang`;
          },
        }),
  });
  const { send } = platform;
  const service = testService('kunnskap');
  await platform.platform.definitions.publish(
    {
      ...service,
      spec: {
        ...service.spec,
        interface: {
          layout: {
            version: 1,
            zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
            profile: { assistantName: 'Kunnskapsassistenten' },
          },
        },
      },
    } as typeof service,
    'test',
    'test',
    files,
  );
  await platform.platform.clients.save({
    definition: hostedClient('kunnskap', 'kunnskap.example.no'),
    version: 1,
    updatedAt: '',
    updatedBy: 'test',
  });
  const tenant = options.tenant === undefined ? digdir : options.tenant;
  const settings = await send('/operator/demo-settings', 'operator', {
    method: 'PUT',
    body: {
      voice: 'nb-NO-PernilleNeural',
      viewport: [1440, 900],
      tenant,
      login: 'Demo-opptaker',
      retentionDays: 30,
      writerDailyTokens: 50000,
    },
    reason,
  });
  expect(settings.status).toBe(200);
  const save = (id: string, spec: unknown) =>
    send(`/operator/demos/${id}`, 'operator', { method: 'PUT', body: spec, reason });
  const record = (path: string, json?: unknown) =>
    platform.app.request(path, {
      method: 'POST',
      headers: { 'x-recorder-key': recorderKey, 'content-type': 'application/json' },
      body: json === undefined ? null : JSON.stringify(json),
    });
  const startRecording = async (id: string) =>
    readJson<{ id: string }>(
      await record(`/recorder/demos/${id}/recordings`, {
        genkiVersion: '0.43.0',
        narrated: false,
      }),
    );
  return { ...platform, asked, save, record, startRecording };
};

describe("demos of a service's app", () => {
  it("refuses a demo of another tenant's service", async () => {
    const { save } = await booted();

    const refused = await save('annen', demo('klarsprak-hos-andre'));

    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      type: 'urn:genai:problem:demo-service-not-in-tenant',
    });
  });

  it('refuses a demo of a service app when the demo settings name no test organisation', async () => {
    const { save } = await booted({ tenant: null });

    const refused = await save('kunnskap', demo('kunnskap'));

    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      type: 'urn:genai:problem:demo-tenant-not-set',
    });
  });

  it('refuses to record a service without an active hostname, and says so before', async () => {
    const { save, send } = await booted();
    expect((await save('uten', demo('uten-vert'))).status).toBe(201);

    const shown = await readJson<{ serviceApp: unknown }>(
      await send('/operator/demos/uten', 'operator'),
    );
    const queued = await send('/operator/demos/uten/recordings', 'operator', {
      body: {},
      reason,
    });

    expect(shown.serviceApp).toMatchObject({
      problem: 'urn:genai:problem:demo-service-not-hosted',
    });
    expect(queued.status).toBe(409);
    expect(await queued.json()).toMatchObject({
      type: 'urn:genai:problem:demo-service-not-hosted',
    });
  });

  it('refuses to queue a service app demo where the recorder may not sign in', async () => {
    const { save, send } = await booted({ signIn: false });
    expect((await save('kunnskap', demo('kunnskap'))).status).toBe(201);

    const queued = await send('/operator/demos/kunnskap/recordings', 'operator', {
      body: {},
      reason,
    });

    expect(queued.status).toBe(409);
    expect(await queued.json()).toMatchObject({ type: serviceAppSignInOffType });
  });

  it('refuses example data in a demo of a service app', async () => {
    const { save } = await booted();

    expect((await save('kunnskap', demo('kunnskap', { exampleData: true }))).status).toBe(400);
  });

  it('gives a sign-in address to the recorder only, for a running recording of a service app', async () => {
    const { save, send, record, startRecording, asked, app } = await booted();
    expect((await save('kunnskap', demo('kunnskap', { path: '/innstillinger' }))).status).toBe(201);
    const recording = await startRecording('kunnskap');

    const asOperator = await send(`/recorder/recordings/${recording.id}/app-session`, 'operator', {
      body: {},
      reason,
    });
    const anonymous = await app.request(`/recorder/recordings/${recording.id}/app-session`, {
      method: 'POST',
    });
    const given = await record(`/recorder/recordings/${recording.id}/app-session`);
    await record(`/recorder/recordings/${recording.id}/finish`, {
      status: 'failed',
      failure: { step: 1, message: 'stoppet i testen' },
    });
    const afterwards = await record(`/recorder/recordings/${recording.id}/app-session`);

    expect(asOperator.status).toBe(401);
    expect(anonymous.status).toBe(401);
    expect(given.status).toBe(200);
    expect(given.headers.get('cache-control')).toBe('no-store');
    expect(await given.json()).toEqual({
      hostname: 'kunnskap.example.no',
      origin: 'https://kunnskap.example.no',
      signIn: 'https://kunnskap.example.no/auth/recorder?code=engang',
    });
    expect(asked).toEqual([
      {
        tenant: digdir,
        service: 'kunnskap',
        hostname: 'kunnskap.example.no',
        recording: recording.id,
        demo: 'kunnskap',
        next: '/innstillinger',
      },
    ]);
    expect(afterwards.status).toBe(409);
  });

  it('audits every recorder sign-in to a service app as the recorder', async () => {
    const { admin, save, record, startRecording } = await booted();
    expect((await save('kunnskap', demo('kunnskap'))).status).toBe(201);
    const recording = await startRecording('kunnskap');

    await record(`/recorder/recordings/${recording.id}/app-session`);
    const entries = (await admin.audit(digdir)).filter(
      (a) => a.action === 'platform.demo.app-session',
    );

    expect(entries.map((a) => [a.actor, a.target])).toEqual([
      ['platform:recorder', `demo-recording:${recording.id}`],
    ]);
  });

  it('gives no sign-in address for a recording of the portal', async () => {
    const { save, record, startRecording } = await booted();
    expect((await save('portal', { ...demo('x'), app: 'portal', service: undefined })).status).toBe(
      201,
    );
    const recording = await startRecording('portal');

    expect((await record(`/recorder/recordings/${recording.id}/app-session`)).status).toBe(400);
  });

  it("lists the test organisation's services on their hostnames for the studio", async () => {
    const { send } = await booted();

    const listed = await readJson(await send('/operator/demo-service-apps', 'operator'));
    const refused = await send('/operator/demo-service-apps', 'kari');

    expect(refused.status).toBe(403);
    expect(listed).toEqual({
      tenant: digdir,
      signIn: true,
      data: [
        {
          service: 'kunnskap',
          name: expect.anything(),
          hostname: 'kunnskap.example.no',
          origin: 'https://kunnskap.example.no',
          environment: expect.any(String),
        },
      ],
    });
  });
});

describe('the recorder sign-in to service apps', () => {
  const key = 'a'.repeat(64);

  it('is off in production and where GENAI_ENV is unset, even with a recorder key or identity', () => {
    for (const env of [{ GENAI_ENV: 'production' }, {}])
      for (const [extra, trust] of [
        [{ DEMO_RECORDER_KEY_SHA256: key }, undefined],
        [{}, { audience: 'recorder' }],
      ] as const)
        expect(recorderSignsInToApps({ ...env, ...extra }, trust)).toBe(false);
  });

  it('is on only on the test tier with a recorder key or identity', () => {
    expect(recorderSignsInToApps({ GENAI_ENV: 'test' }, undefined)).toBe(false);
    expect(
      recorderSignsInToApps({ GENAI_ENV: 'test', DEMO_RECORDER_KEY_SHA256: 'kort' }, undefined),
    ).toBe(false);
    expect(
      recorderSignsInToApps({ GENAI_ENV: 'test', DEMO_RECORDER_KEY_SHA256: key }, undefined),
    ).toBe(true);
    expect(recorderSignsInToApps({ GENAI_ENV: 'test' }, { audience: 'recorder' })).toBe(true);
  });
});
