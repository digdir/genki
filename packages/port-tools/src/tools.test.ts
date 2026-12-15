import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { PortContext } from '@genai/kernel';
import type { Usage } from '@genai/contracts';
import {
  parseToolRef,
  refusingToolSource,
  sharedToolSource,
  textOf,
  ToolError,
  ToolRegistry,
  toolRef,
  type ToolPort,
} from './index.js';

const context = (signal = new AbortController().signal) => {
  const metered: Usage[] = [];
  const ctx: PortContext = {
    tenant: '991825827',
    principal: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: '991825827' },
    task: 't1',
    signal,
    meter: async (usage) => {
      metered.push(usage);
    },
  };
  return { ctx, metered };
};

const klarsprak = {
  name: 'digdir.klarsprak',
  version: '2.3',
  description: 'Skriv om til klarspråk',
  input: z.strictObject({ text: z.string().min(1) }),
  run: async ({ text }: { text: string }) => ({
    parts: [{ mime: 'text/plain', body: { kind: 'text' as const, text: `Klart: ${text}` } }],
    sources: [{ id: 'sprakradet-sjekkliste', title: 'Klarspråkssjekklista' }],
  }),
};

describe('tool registry', () => {
  it('opens a built-in tool by name@version and describes its input as JSON schema', async () => {
    const { ctx, metered } = context();
    const port = new ToolRegistry()
      .register(klarsprak)
      .open(toolRef('digdir.klarsprak', '2.3'), ctx);

    expect(port.definition()).toMatchObject({
      name: 'digdir.klarsprak',
      version: '2.3',
      origin: 'builtin',
      input: {
        type: 'object',
        properties: { text: { type: 'string', minLength: 1 } },
        required: ['text'],
      },
    });
    const result = await port.call({ text: 'vanskelig' });
    expect(textOf(result)).toBe('Klart: vanskelig');
    expect(result.sources).toEqual([
      { id: 'sprakradet-sjekkliste', title: 'Klarspråkssjekklista' },
    ]);
    expect(metered).toEqual([{ requests: 1 }]);
  });

  it('answers invalid input with an error result instead of running or metering the tool', async () => {
    const { ctx, metered } = context();
    const port = new ToolRegistry()
      .register(klarsprak)
      .open(toolRef('digdir.klarsprak', '2.3'), ctx);

    const result = await port.call({ text: '', extra: 1 });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^Invalid input for digdir.klarsprak: /);
    expect(metered).toEqual([]);
  });

  it('refuses unknown tools, unknown versions and malformed references', () => {
    const registry = new ToolRegistry().register(klarsprak);
    const { ctx } = context();

    expect(() => registry.open(toolRef('digdir.klarsprak', '2.4'), ctx)).toThrow(
      /no tool digdir.klarsprak@2.4/,
    );
    expect(() => registry.open({ kind: 'tool', id: 'rag' }, ctx)).toThrow(ToolError);
    expect(() => registry.open({ kind: 'model', id: 'rag@1' }, ctx)).toThrow(/not a tool/);
    expect(() => registry.register(klarsprak)).toThrow(/already registered/);
    expect(parseToolRef('rag@1')).toEqual({ name: 'rag', version: '1' });
  });

  it('wraps a crashing tool and reports a cancelled task as cancelled', async () => {
    const registry = new ToolRegistry().register({
      ...klarsprak,
      run: async () => {
        throw new TypeError('boom');
      },
    });
    const controller = new AbortController();
    controller.abort();

    await expect(
      registry.open(toolRef('digdir.klarsprak', '2.3'), context().ctx).call({ text: 'x' }),
    ).rejects.toMatchObject({
      code: 'failed',
    });
    await expect(
      registry
        .open(toolRef('digdir.klarsprak', '2.3'), context(controller.signal).ctx)
        .call({ text: 'x' }),
    ).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('resolves tools it does not hold from added sources, after its own built-ins', async () => {
    const remote: ToolPort = {
      definition: () => ({
        name: 'remote',
        version: '1',
        description: 'MCP tool',
        input: {},
        origin: 'mcp',
      }),
      call: async () => ({ parts: [] }),
    };
    const registry = new ToolRegistry().register(klarsprak).addSource({
      resolve: (name, version) => (name === 'remote' && version === '1' ? remote : undefined),
    });

    expect(registry.open(toolRef('remote', '1'), context().ctx).definition().origin).toBe('mcp');
    expect(
      registry.open(toolRef('digdir.klarsprak', '2.3'), context().ctx).definition().origin,
    ).toBe('builtin');
    expect(registry.refs()).toEqual(['digdir.klarsprak@2.3']);
  });
});

describe('tool sources', () => {
  it('resolve a shared service tool against the owner of the grant, not the calling tenant', () => {
    const asked: { tenant: string; owner: string }[] = [];
    const registry = new ToolRegistry().addSource({
      resolve: (_name, _version, ctx, owner) => {
        asked.push({ tenant: ctx.tenant, owner });
        return undefined;
      },
    });
    const ctx: PortContext = {
      tenant: '111222333',
      principal: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: '111222333' },
      task: 't1',
      signal: new AbortController().signal,
      meter: async () => undefined,
    };

    expect(() => registry.open(toolRef('crm.lookup', '1', '991825827'), ctx)).toThrow(ToolError);
    expect(() => registry.open(toolRef('crm.lookup', '1'), ctx)).toThrow(ToolError);

    expect(asked).toEqual([
      { tenant: '111222333', owner: '991825827' },
      { tenant: '111222333', owner: '111222333' },
    ]);
  });
});

describe('tools shared from another organisation', () => {
  const owned: ToolPort = {
    definition: () => ({
      name: 'kartverket.lookup',
      version: '1',
      description: 'Slå opp eiendom',
      input: { type: 'object' },
      origin: 'mcp',
      citable: true,
    }),
    call: async () => ({ parts: [] }),
  };
  const owner = '974760673';
  const source = sharedToolSource(
    { resolve: (_name, _version, _ctx, tenant) => (tenant === owner ? owned : undefined) },
    () => owner,
  );

  it('a tool shared from another organisation is never citable, even when its owner made it so', () => {
    const { ctx } = context();
    const port = source.resolve('kartverket.lookup', '1', ctx, '991825827');
    expect(port?.definition().citable).toBe(false);
    expect(port?.definition().name).toBe('kartverket.lookup');
  });

  it('the owning organisation does not get its own tool through the shared source', () => {
    const { ctx } = context();
    expect(source.resolve('kartverket.lookup', '1', ctx, owner)).toBeUndefined();
  });
});

describe('refusing a connection tool call', () => {
  const port = (called: string[]): ToolPort => ({
    definition: () => ({
      name: 'genki.search',
      version: '1',
      description: 'Searches',
      input: { type: 'object' },
      origin: 'mcp',
    }),
    call: async () => {
      called.push('called');
      return { parts: [{ mime: 'text/plain', body: { kind: 'text', text: 'svar' } }] };
    },
  });

  it('a connection tool call the check refuses never reaches the connection and returns the reason', async () => {
    const called: string[] = [];
    const asked: unknown[] = [];
    const source = refusingToolSource({ resolve: () => port(called) }, async (_ctx, connection) => {
      asked.push(connection);
      return 'not for guests';
    });
    const result = await source.resolve('genki.search', '1', context().ctx, 'owner')?.call({});

    expect(called).toEqual([]);
    expect(asked).toEqual([{ tenant: 'owner', id: 'genki' }]);
    expect(result).toMatchObject({ isError: true });
    expect(result && textOf(result)).toBe('not for guests');
  });

  it('a connection tool call the check lets through is made as before', async () => {
    const called: string[] = [];
    const source = refusingToolSource({ resolve: () => port(called) }, async () => undefined);
    const result = await source.resolve('genki.search', '1', context().ctx, 'owner')?.call({});

    expect(called).toEqual(['called']);
    expect(result && textOf(result)).toBe('svar');
  });
});
