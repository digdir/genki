import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Principal } from '@genai/contracts';
import { platformTools, type PlatformTool } from '@genai/composition';
import { bootPlatform, digdir, other } from './testkit.js';

const people: Record<string, Principal> = {
  kari: { kind: 'employee', issuer: 'test', subject: 'kari', tenant: digdir },
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
};

const path = `/tenants/${digdir}/definitions/tools`;
const refs = [
  'service-facts@1',
  'source-facts@1',
  'state-accounts@1',
  'state-organisation@1',
  'stortinget@1',
];

const portalMock = (file: string) =>
  JSON.parse(
    readFileSync(join(import.meta.dirname, '..', '..', 'portal', 'src', 'mock', file), 'utf8'),
  ) as unknown;

describe('the platform tool listing', () => {
  it("seeds the definition check's tool map from the platform tool list", async () => {
    const { platform } = await bootPlatform({ people });

    expect([...platform.plugins.tools.keys()].sort()).toEqual(
      platformTools.map((tool) => tool.ref).sort(),
    );
  });

  it('lists every platform tool the definition check accepts, and no connection tool', async () => {
    const { platform, send } = await bootPlatform({ people });
    platform.plugins.tools.set('arkiv.sok@1.2', z.record(z.string(), z.unknown()));

    const res = await send(path, 'kari');
    const body = (await res.json()) as { data: PlatformTool[] };

    expect(res.status).toBe(200);
    expect(body.data.map((tool) => tool.ref).sort()).toEqual(refs);
    for (const tool of body.data) expect(platform.plugins.tools.has(tool.ref)).toBe(true);
  });

  it('describes each platform tool with a name and a line in bokmål and English, the strategies that can use it and what it needs', async () => {
    const { send } = await bootPlatform({ people });
    const body = (await (await send(path, 'kari')).json()) as { data: PlatformTool[] };
    const strategies = (
      (await (await send(`/tenants/${digdir}/definitions/strategies`, 'kari')).json()) as {
        data: { id: string }[];
      }
    ).data.map((s) => s.id);

    for (const tool of body.data) {
      expect(
        tool.name.nb && tool.name.en && tool.description.nb && tool.description.en,
      ).toBeTruthy();
      expect(tool.strategies.every((id) => strategies.includes(id))).toBe(true);
    }
    expect(Object.fromEntries(body.data.map((t) => [t.ref, [t.strategies, t.needs]]))).toEqual({
      'source-facts@1': [['agent-loop', 'step-flow'], ['dataset']],
      'service-facts@1': [['agent-loop', 'step-flow'], []],
      'state-organisation@1': [['agent-loop', 'step-flow'], []],
      'state-accounts@1': [['agent-loop', 'step-flow'], []],
      'stortinget@1': [['agent-loop', 'step-flow'], []],
    });
  });

  it('refuses the tool listing to a person outside the organisation, and to one not signed in', async () => {
    const { send } = await bootPlatform({ people });

    expect((await send(path, 'ola')).status).toBe(404);
    expect((await send(path, 'nobody')).status).toBe(401);
  });

  it('documents the tool listing route in the OpenAPI document', async () => {
    const { send } = await bootPlatform({ people });
    const doc = (await (await send('/openapi.json', 'kari')).json()) as {
      paths: Record<string, unknown>;
    };

    expect(Object.keys(doc.paths)).toContain('/tenants/{tenant}/definitions/tools');
  });

  it('matches the snapshot the portal mock serves', async () => {
    const { send } = await bootPlatform({ people });
    const body = (await (await send(path, 'kari')).json()) as unknown;

    expect(portalMock('platform-tools.json')).toEqual(body);
  });
});
