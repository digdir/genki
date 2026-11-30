import type { Principal } from '@genai/contracts';
import { builtInLookOf } from '@genai/contracts/block-look-manifests';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { shareOperatorOnlyType } from './admin.js';
import { bootPlatform, digdir, files, other, testService } from './testkit.js';

const people: Record<string, Principal> = {
  ola: { kind: 'employee', issuer: 'test', subject: 'ola', tenant: other },
};

const sourcesLook = (spec: Record<string, unknown> = {}) => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant: other, id: 'kilder-ka', name: 'Kilder for KA' },
  spec: {
    tier: 'built-in',
    builtIn: 'sources',
    title: { nb: 'Kilder' },
    zones: ['secondary'],
    sharing: 'organisation',
    look: { '--genai-sources-gap': 'size.4' },
    texts: { nb: { 'sources.title': 'Kildeliste' } },
    ...spec,
  },
});

const withLayout = (id: string) => {
  const service = testService(id, other);
  return {
    ...service,
    spec: {
      ...service.spec,
      interface: { layout: { version: 1, zones: { primary: [], main: [], secondary: [] } } },
    },
  };
};

const boot = async (policy?: NonNullable<Parameters<typeof bootPlatform>[0]>['policy']) => {
  const booted = await bootPlatform({
    people,
    envFlags: ['blockStudio' as const],
    ...(policy ? { policy } : {}),
  });
  for (const orgNumber of [digdir, other])
    await booted.platform.directory.ensure(
      { orgNumber, name: `Virksomhet ${orgNumber}`, status: 'active' },
      'platform:seed',
    );
  const publish = (definition: unknown) =>
    booted.send('/definitions', 'ola', {
      body: { definition, files: (definition as { kind: string }).kind === 'Service' ? files : {} },
      reason: 'KA sitt utseende for Kilder',
    });
  return { ...booted, publish };
};

describe('a look edition of a built-in block', () => {
  it('is published by a member for the organisation, as versions, and put in a service with «Bruk i tjeneste»', async () => {
    const { publish, send } = await boot();
    expect((await publish(withLayout('klarsprak'))).status).toBe(201);

    const first = await publish(sourcesLook());
    const second = await publish(sourcesLook({ look: { '--genai-sources-gap': 'size.6' } }));
    const pinned = await send(
      `/tenants/${other}/services/klarsprak/draft/blocks/${other}/kilder-ka`,
      'ola',
      { method: 'PUT', body: { version: 2 }, reason: 'Bruker KA sitt utseende' },
    );
    const draft = (await (
      await send(`/tenants/${other}/services/klarsprak/draft`, 'ola')
    ).json()) as {
      definition: { spec: { interface: { layout: { zones: Record<string, unknown[]> } } } };
    };

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(pinned.status).toBe(200);
    expect(draft.definition.spec.interface.layout.zones.secondary).toEqual([
      { block: 'sources', ref: `${other}/kilder-ka@2` },
    ]);
  });

  it('reaches the interface of each environment with the look its version pins, as a stylesheet named by the SHA-256 of its bytes that anyone may fetch', async () => {
    const { publish, send, app } = await boot(() => ({ decide: async () => ({ allow: true }) }));
    const interfaceOf = async (environment?: string) =>
      (await (
        await send(
          '/v1/models/klarsprak__default/interface',
          'ola',
          environment ? { headers: { 'GenAI-Environment': environment } } : {},
        )
      ).json()) as { looks: { css: string; blocks: Record<string, unknown> } | null };
    const pin = async (version: number) => {
      const pinned = (await (
        await send(`/tenants/${other}/services/klarsprak/draft/blocks/${other}/kilder-ka`, 'ola', {
          method: 'PUT',
          body: { version },
          reason: 'Bruker KA sitt utseende',
        })
      ).json()) as { definition: unknown };
      expect((await publish(pinned.definition)).status).toBe(201);
    };
    await publish(withLayout('klarsprak'));
    expect((await interfaceOf()).looks).toBeNull();
    await publish(sourcesLook());
    await publish(sourcesLook({ look: { '--genai-sources-gap': 'size.6' } }));
    await pin(1);
    const environment = await send(`/tenants/${other}/services/klarsprak/environments`, 'ola', {
      body: { name: 'test' },
      reason: 'Testutgave for KA',
    });
    expect(environment.status).toBe(201);
    await pin(2);

    const prod = await interfaceOf();
    const test = await interfaceOf('test');
    const served = async (path: string) => {
      const response = await app.request(path);
      const css = await response.text();
      expect(response.status).toBe(200);
      expect(path).toBe(`/v1/looks/${createHash('sha256').update(css, 'utf8').digest('hex')}.css`);
      expect(css).not.toContain('url(');
      return css;
    };

    expect(prod.looks?.blocks).toEqual({
      sources: {
        variables: { '--genai-sources-gap': 'size.4' },
        texts: { nb: { 'sources.title': 'Kildeliste' } },
      },
    });
    expect(await served(prod.looks?.css ?? '')).toContain('--genai-sources-gap: var(--ds-size-4)');
    expect(await served(test.looks?.css ?? '')).toContain('--genai-sources-gap: var(--ds-size-6)');
  });

  it('gives the studio the manifest of the block an edition edits, in the block detail', async () => {
    const { publish, send } = await boot();
    await publish(sourcesLook());

    const detail = (await (
      await send(`/tenants/${other}/blocks/${other}/kilder-ka`, 'ola')
    ).json()) as { lookManifest?: unknown };

    expect(detail.lookManifest).toEqual(builtInLookOf('sources'));
  });

  it('names the built-in block an edition draws in the library, so a look with its own id matches its block', async () => {
    const { publish, send } = await boot();
    await publish(sourcesLook());

    const listed = (await (await send(`/tenants/${other}/blocks`, 'ola')).json()) as {
      data: { publisher: string; id: string; builtIn?: string }[];
    };

    expect(listed.data.find((b) => b.id === 'kilder-ka')).toMatchObject({
      publisher: other,
      builtIn: 'sources',
    });
  });

  it('is shared with everyone only by an operator, on validate, publish and import alike', async () => {
    const { publish, send } = await boot();
    const everyone = sourcesLook({ sharing: 'everyone' });

    const refused = await publish(everyone);
    const validated = await send('/definitions/validate', 'ola', { body: everyone });
    const imported = await send(`/tenants/${other}/import`, 'ola', {
      body: {
        format: 'genai-tenant-export/v1',
        tenant: other,
        exportedAt: '2026-11-29T10:00:00.000Z',
        definitions: [{ definition: everyone, files: {} }],
        settings: { values: {}, pins: {} },
      },
      reason: 'flytter utseendet',
    });

    for (const response of [refused, validated, imported]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ type: shareOperatorOnlyType });
    }
    expect(
      ((await (await publish(sourcesLook())).clone().json()) as { version?: number }).version,
    ).toBe(1);
  });

  it('refuses a raw value or an undeclared variable, so a look holds only tokens', async () => {
    const { publish } = await boot();

    const raw = await publish(sourcesLook({ look: { '--genai-sources-gap': '12px' } }));
    const undeclared = await publish(
      sourcesLook({ look: { '--genai-sources-made-up': 'size.4' } }),
    );

    expect(raw.status).toBe(422);
    expect(undeclared.status).toBe(422);
  });

  it("is archived by its organisation, unlike genki's own built-in blocks", async () => {
    const { publish, send } = await boot();
    expect((await publish(sourcesLook())).status).toBe(201);

    const archived = await send(`/tenants/${other}/blocks/kilder-ka`, 'ola', {
      method: 'DELETE',
      reason: 'Rydder bort et utseende ingen bruker',
    });

    expect(archived.status).toBe(200);
  });
});
