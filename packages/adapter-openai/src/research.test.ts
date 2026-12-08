import { describe, expect, it } from 'vitest';
import { textPart, type CapabilityDescriptor, type Principal } from '@genai/contracts';
import { createKernel, type Emitted, type InvocationContext, type Strategy } from '@genai/kernel';
import {
  createOpenAiAdapter,
  type CapabilityResolver,
  type OpenAiAdapterOptions,
} from './index.js';

const TENANT = '991825827';
const kari: Principal = { kind: 'employee', issuer: 'test', subject: 'kari', tenant: TENANT };

const descriptor = (id: string): CapabilityDescriptor => ({
  id,
  version: '1',
  tenant: TENANT,
  title: id,
  description: id,
  input: { type: 'object', properties: { query: { type: 'string' } } },
  interaction: ['unary', 'stream'],
  accepts: [],
  produces: [],
  emits: [],
  oversight: { interrupts: false, riskClass: 'limited', aiDisclosure: 'KI' },
});

const setup = (mode?: OpenAiAdapterOptions['mode']) => {
  const ran: string[] = [];
  const strategy: Strategy = {
    id: 'echo',
    version: '1',
    requires: { kernel: 1, ports: [], features: [] },
    run: async function* (ctx: InvocationContext): AsyncIterable<Emitted> {
      ran.push(ctx.capability.id);
      yield { type: 'kernel.result', data: [textPart('Svar.')] };
    },
  };
  const kernel = createKernel({
    strategies: [strategy],
    capabilities: ['svc', 'svc.research@1', 'svc.mode.summary@1', 'other'].map((id) => ({
      descriptor: descriptor(id),
      strategy: { id: 'echo', version: '1' },
      config: {},
      grants: [],
    })),
    ports: {},
    policy: { decide: async () => ({ allow: true }) },
  });
  const resolver: CapabilityResolver = {
    list: async () => [],
    resolve: async () => ({ ok: true, entry: { id: 'ka__default', capability: 'svc' } }),
  };
  const app = createOpenAiAdapter({
    kernel,
    resolver,
    auth: { authenticate: async () => kari },
    newId: () => 'fixed',
    ...(mode ? { mode } : {}),
  });
  const ask = (body: Record<string, unknown>) =>
    app.request('/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'ka__default',
        messages: [{ role: 'user', content: 'Hva?' }],
        ...body,
      }),
    });
  return { ask, ran };
};

describe('/v1 deep research for one question', () => {
  it('runs the capability the server picks for the service when the caller sends genai_research', async () => {
    const { ask, ran } = setup(async () => ({ capability: 'svc.research@1' }));
    expect((await ask({ genai_research: true })).status).toBe(200);
    expect(ran).toEqual(['svc.research@1']);
  });

  it('runs the service as usual without genai_research', async () => {
    const { ask, ran } = setup(async () => ({ capability: 'svc.research@1' }));
    await ask({ genai_research: false });
    expect(ran).toEqual(['svc']);
  });

  it('takes no technique, preset or capability from the caller', async () => {
    const asked: unknown[] = [];
    const { ask, ran } = setup(async (_principal, entry, mode) => {
      asked.push(entry.capability, mode);
      return { capability: 'svc.research@1' };
    });
    await ask({
      genai_research: true,
      genai_research_technique: 'other@1',
      technique: 'other@1',
      preset: 'bred',
    });
    expect(asked).toEqual(['svc', 'research']);
    expect(ran).toEqual(['svc.research@1']);
  });

  it('refuses genai_research that is not a boolean', async () => {
    const { ask, ran } = setup(async () => ({ capability: 'svc.research@1' }));
    const response = await ask({ genai_research: 'other@1' });
    expect(response.status).toBe(400);
    expect(ran).toEqual([]);
  });

  it('refuses research on a service without it, and runs nothing', async () => {
    const { ask, ran } = setup();
    const response = await ask({ genai_research: true });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('research_off');
    expect(ran).toEqual([]);
  });

  it("refuses with research_limit_reached and a clear message once the login's monthly cap is spent", async () => {
    const { ask, ran } = setup(async () => ({
      refused: 'mode_limit_reached',
      message: "This month's allowance for this mode of the service is used up.",
    }));
    const response = await ask({ genai_research: true });
    const body = JSON.stringify(await response.json());
    expect(response.status).toBe(429);
    expect(body).toContain('research_limit_reached');
    expect(body).toContain('allowance');
    expect(ran).toEqual([]);
  });
});

describe('/v1 modes for one question', () => {
  const byMode = async (_principal: Principal, _entry: unknown, mode: string) =>
    mode === 'summary' || mode === 'research'
      ? { capability: `svc.${mode === 'research' ? 'research' : 'mode.summary'}@1` }
      : { refused: 'mode_off', message: 'This service has no such mode.' };

  it("genai_mode runs that mode's technique instead of the service's own", async () => {
    const { ask, ran } = setup(byMode);
    expect((await ask({ genai_mode: 'summary' })).status).toBe(200);
    expect(ran).toEqual(['svc.mode.summary@1']);
  });

  it('genai_research true still runs research', async () => {
    const { ask, ran } = setup(byMode);
    expect((await ask({ genai_research: true })).status).toBe(200);
    expect(ran).toEqual(['svc.research@1']);
  });

  it('takes genai_research and genai_mode together only when they name the same mode', async () => {
    const { ask, ran } = setup(byMode);
    expect((await ask({ genai_research: true, genai_mode: 'research' })).status).toBe(200);
    const clash = await ask({ genai_research: true, genai_mode: 'summary' });
    expect(clash.status).toBe(400);
    expect(JSON.stringify(await clash.json())).toContain('invalid_mode');
    expect((await ask({ genai_research: false, genai_mode: 'research' })).status).toBe(400);
    expect(ran).toEqual(['svc.research@1']);
  });

  it('keeps the research refusal codes whenever genai_research is sent, with or without genai_mode', async () => {
    const { ask } = setup();
    for (const body of [{ genai_research: true }, { genai_research: true, genai_mode: 'research' }])
      expect(JSON.stringify(await (await ask(body)).json())).toContain('research_off');
  });

  it('a well-formed mode id the service does not offer is refused with mode_off, not invalid_mode', async () => {
    const { ask, ran } = setup(byMode);
    const response = await ask({ genai_mode: 'translate' });
    expect(response.status).toBe(400);
    const body = JSON.stringify(await response.json());
    expect(body).toContain('mode_off');
    expect(body).not.toContain('invalid_mode');
    expect(ran).toEqual([]);
  });

  it('refuses with invalid_mode a genai_mode that is not a well-formed mode id', async () => {
    const { ask, ran } = setup(byMode);
    const response = await ask({ genai_mode: 'Not A Mode' });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('invalid_mode');
    expect(ran).toEqual([]);
  });

  it('refuses with 429 mode_limit_reached once the cap of the mode is spent', async () => {
    const { ask } = setup(async () => ({
      refused: 'mode_limit_reached',
      message: "This month's allowance for this mode of the service is used up.",
    }));
    const response = await ask({ genai_mode: 'summary' });
    expect(response.status).toBe(429);
    expect(JSON.stringify(await response.json())).toContain('mode_limit_reached');
  });
});
