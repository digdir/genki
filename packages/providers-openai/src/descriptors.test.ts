import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { envSecrets, type GateRecord } from '@genai/kernel';
import { loadDescriptors } from '@genai/operations';
import { fixturesFor, type OperationFixture } from '@genai/operations/contract';
import { EmbeddingRouter } from '@genai/port-embedding';
import { ModelRouter, type DecisionRequest, type ModelError } from '@genai/port-model';
import { fakeHttp, testContext, type FakeServer } from '@genai/port-model/testing';
import { openAiChat, openAiEmbeddings } from './index.js';

const descriptors = loadDescriptors();
const fixtureDir = join(import.meta.dirname, '..', '..', 'operations', 'fixtures');

const servers: FakeServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

const serve = async (fixture: OperationFixture) => {
  const server = await fakeHttp(() => ({
    status: fixture.response?.status ?? 200,
    json: fixture.response?.body,
  }));
  servers.push(server);
  return server;
};

const auth = { kind: 'api-key', header: 'api-key', secret: 'secret://env/test-key' } as const;

const embedders = (url: string, fixture: OperationFixture, described?: string) =>
  new EmbeddingRouter({
    catalog: {
      endpoints: {
        compatible: { families: { openai: '/v1' }, baseURL: url, auth },
      },
      models: [
        {
          id: 'compatible/small',
          endpoint: 'compatible',
          deployment: fixture.deployment,
          residency: 'eu',
          apis: { embed: described ?? 'openai/embeddings@1' },
          embed: {
            dimensions: (fixture.result as { vectors: number[][] }).vectors[0]?.length ?? 1,
          },
        },
      ],
    },
    adapters: described ? [] : [openAiEmbeddings],
    secrets: envSecrets({ TEST_KEY: 'test-key' }),
    descriptors,
    maxRetries: 0,
  });

const withoutBuiltInDecide = {
  ...openAiChat,
  apis: openAiChat.apis.filter((a) => a.kind !== 'decide'),
};

const deciders = (
  url: string,
  fixture: OperationFixture,
  described?: string,
  registry = descriptors,
) =>
  new ModelRouter({
    catalog: {
      endpoints: {
        compatible: { families: { openai: '' }, baseURL: `${url}/openai/v1`, auth },
      },
      models: [
        {
          id: 'compatible/decider',
          endpoint: 'compatible',
          deployment: fixture.deployment,
          residency: 'eu',
          apis: { chat: 'openai/chat-completions@1', decide: described ?? 'openai/decide@1' },
        },
      ],
    },
    adapters: [described ? withoutBuiltInDecide : openAiChat],
    secrets: envSecrets({ TEST_KEY: 'test-key' }),
    descriptors: registry,
    maxRetries: 0,
  });

const audited = () => {
  const audit: GateRecord[] = [];
  const { ctx, metered } = testContext();
  return {
    ctx: {
      ...ctx,
      audit: async (record: GateRecord) => {
        audit.push(record);
      },
    },
    audit,
    metered,
  };
};

const embedOnce = async (fixture: OperationFixture, described?: string) => {
  const server = await serve(fixture);
  const { ctx, audit, metered } = audited();
  const result = await embedders(server.url, fixture, described)
    .open({ kind: 'embedder', id: 'compatible/small' }, ctx)
    .embed(fixture.input as string[]);
  return { result, seen: server.seen, audit, metered };
};

const decideOnce = async (fixture: OperationFixture, described?: string) => {
  const server = await serve(fixture);
  const { ctx, audit, metered } = audited();
  const result = await deciders(server.url, fixture, described)
    .decisions()
    .open({ kind: 'model', id: 'compatible/decider' }, ctx)
    .decide(fixture.input as DecisionRequest);
  return { result, seen: server.seen, audit, metered };
};

const withoutDescriptor = ({ descriptor: _d, ...record }: GateRecord) => record;

describe('descriptors against the hand-written adapters', () => {
  for (const fixture of fixturesFor(fixtureDir, 'openai/embed@1'))
    it(`an embed descriptor produces the same request and result as the hand-written adapter (${fixture.name})`, async () => {
      const adapter = await embedOnce(fixture);
      const described = await embedOnce(fixture, 'openai/embed@1');
      expect(described.seen[0]?.path).toBe(adapter.seen[0]?.path);
      expect(described.seen[0]?.path).toBe('/v1/embeddings');
      expect(described.seen[0]?.body).toEqual(adapter.seen[0]?.body);
      expect(described.seen[0]?.body).toEqual(fixture.request?.body);
      expect(described.seen[0]?.headers['api-key']).toBe('test-key');
      expect(adapter.seen[0]?.headers['api-key']).toBe('test-key');
      expect(described.result).toEqual(adapter.result);
      expect(described.metered).toEqual(adapter.metered);
      expect(described.audit[0]).toMatchObject({ descriptor: 'openai/embed@1' });
      expect(withoutDescriptor(described.audit[0] as GateRecord)).toMatchObject(
        withoutDescriptor({ ...(adapter.audit[0] as GateRecord) }),
      );
    });

  for (const fixture of fixturesFor(fixtureDir, 'openai/decide@1'))
    it(`a decide descriptor produces the same request and result as the hand-written adapter (${fixture.name})`, async () => {
      const adapter = await decideOnce(fixture);
      const described = await decideOnce(fixture, 'openai/decide@1');
      expect(described.seen[0]?.path).toBe('/openai/v1/decisions');
      expect(described.seen[0]?.path).toBe(adapter.seen[0]?.path);
      expect(described.seen[0]?.body).toEqual(adapter.seen[0]?.body);
      expect(described.seen[0]?.headers['api-key']).toBe('test-key');
      expect(described.result).toEqual(adapter.result);
      expect(described.metered).toEqual(adapter.metered);
      expect(withoutDescriptor(described.audit[0] as GateRecord)).toEqual(
        adapter.audit[0] as GateRecord,
      );
    });

  const [recorded] = fixturesFor(fixtureDir, 'openai/decide@1').filter((f) => f.name === 'refusal');
  if (!recorded?.response) throw new Error('no refusal fixture');
  const recordedBody = recorded.response.body as { answers: { name: string | null }[] };
  const [first, second] = recordedBody.answers;
  if (!first || !second) throw new Error('the refusal fixture has two answers');
  const answering = (answers: unknown[]): OperationFixture => ({
    ...recorded,
    response: { status: 200, body: { ...recordedBody, answers } },
  });

  for (const [what, answers] of [
    ['missing', [first]],
    ['extra', [first, second, second]],
    ['reordered', [second, first]],
    ['under another name', [first, { ...second, name: 'something_else' }]],
  ] as const)
    it(`a decide answer that is ${what} fails on the descriptor path as on the adapter path`, async () => {
      const attempt = async (described?: string) => {
        const server = await serve(answering([...answers]));
        const { ctx, audit, metered } = audited();
        const error = await deciders(server.url, recorded, described)
          .decisions()
          .open({ kind: 'model', id: 'compatible/decider' }, ctx)
          .decide(recorded.input as DecisionRequest)
          .catch((e: unknown) => e);
        return { code: (error as ModelError).code, metered, outcome: audit[0]?.outcome };
      };
      const adapter = await attempt();
      expect(adapter).toMatchObject({ code: 'unavailable', outcome: 'failed' });
      expect(adapter.metered).toHaveLength(1);
      expect(await attempt('openai/decide@1')).toEqual(adapter);
    });

  it('an unnamed refusal answers the question at its position on both paths', async () => {
    const fixture = answering([first, { ...second, name: null }]);
    const adapter = await decideOnce(fixture);
    expect(adapter.result.answers[1]).toEqual({ type: 'refusal', name: null });
    expect((await decideOnce(fixture, 'openai/decide@1')).result).toEqual(adapter.result);
  });

  it('a built-in implementation serves an API that also has a descriptor', async () => {
    const [fixture] = fixturesFor(fixtureDir, 'openai/decide@1');
    if (!fixture) throw new Error('no decide fixture');
    const adapter = await decideOnce(fixture);
    const described = await decideOnce(fixture, 'openai/decide@1');
    expect(adapter.audit[0]?.descriptor).toBeUndefined();
    expect(adapter.seen[0]?.headers['x-stainless-retry-count']).toBeDefined();
    expect(described.seen[0]?.headers['x-stainless-retry-count']).toBeUndefined();
  });

  it('a catalog that binds decide to an unknown API, or to an API of another kind, is refused', () => {
    const [fixture] = fixturesFor(fixtureDir, 'openai/decide@1');
    if (!fixture) throw new Error('no decide fixture');
    expect(() => deciders('http://127.0.0.1:9', fixture, 'openai/decide@9')).toThrow(
      /no API openai\/decide@9/,
    );
    expect(() => deciders('http://127.0.0.1:9', fixture, 'openai/embed@1')).toThrow(
      /openai\/embed@1 is an API for embed, not decide/,
    );
  });
});
