import type { Principal } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { bootPlatform, digdir, other } from './testkit.js';

const resource = 'urn:altinn:resource:digdir-genai-platform';
const person = (subject: string, actions: string[], tenant = digdir): Principal => ({
  kind: 'employee',
  issuer: 'test',
  subject,
  tenant,
  authorizedFor: [{ org: tenant, resource, actions }],
});

const people: Record<string, Principal> = {
  kari: person('kari', ['use-services', 'manage-services']),
  per: person('per', ['use-services', 'manage-services']),
  erik: person('erik', ['use-services']),
  ola: person('ola', ['use-services', 'manage-services'], other),
};

const reason = 'Arbeider med kortet';

const source = `# Kortet slik designeren skrev det
apiVersion: genai/v1
kind: Block
metadata:
  tenant: '${digdir}'
  id: kort
  name: Kort # vises i katalogen
spec:
  tier: declarative
  title: { nb: Kort }
  zones: [main]
  template:
    version: 1
    root:
      type: card
      children: []
`;

interface DraftView {
  draft: string;
  revision: number;
  baseVersion: number;
  source: string;
  definition: { metadata: { name: string }; spec: { template: { root: { id: string } } } };
}

const boot = async ({ studio = true } = {}) => {
  const booted = await bootPlatform({ people });
  if (studio) {
    const switched = await booted.send(`/tenants/${digdir}/flags/blockStudio`, 'kari', {
      method: 'PUT',
      body: { on: true },
      reason: 'Prøver Utforming i laben',
    });
    expect(switched.status).toBe(200);
  }
  const path = `/tenants/${digdir}/blocks/${digdir}/kort/draft`;
  const start = async (who = 'kari', body: unknown = { source }) =>
    booted.send(path, who, { body, reason });
  const started = async () => (await (await start()).json()) as DraftView;
  const ops = (who: string, body: unknown) => booted.send(`${path}/ops`, who, { body });
  return { ...booted, path, start, started, ops };
};

const rename = (value: string) => ({ op: 'setField', path: ['metadata', 'name'], value });

describe('the working draft of a design element', () => {
  it('answers 404 on the draft routes while blockStudio is off', async () => {
    const { start, send, path } = await boot({ studio: false });

    expect((await start()).status).toBe(404);
    expect((await send(path, 'kari')).status).toBe(404);
  });

  it('starts a draft from YAML once, filling node ids and keeping the comments', async () => {
    const { start, send, path } = await boot();

    const first = await start();
    const view = (await first.json()) as DraftView;
    const again = await start();

    expect(first.status).toBe(201);
    expect(first.headers.get('genai-task')).toBeTruthy();
    expect(view.source).toContain('# Kortet slik designeren skrev det');
    expect(view.source).toContain('name: Kort # vises i katalogen');
    expect(view.definition.spec.template.root.id).toBe('card-1');
    expect(view.revision).toBe(0);
    expect(view.baseVersion).toBe(0);
    expect(again.status).toBe(200);
    expect(((await again.json()) as DraftView).draft).toBe(view.draft);
    expect(((await (await send(path, 'kari')).json()) as DraftView).source).toBe(view.source);
  });

  it('shows a fixed link address among the draft problems before it is published', async () => {
    const { start } = await boot();
    const linked = source
      .replace(
        '      children: []',
        '      children:\n        - { type: link, href: "https://www.digdir.no", text: { t: mer } }',
      )
      .replace('  zones: [main]', '  zones: [main]\n  texts: { nb: { mer: Les mer } }');

    const view = (await (await start('kari', { source: linked })).json()) as DraftView & {
      problems: { path: string }[];
    };

    expect(view.problems.map((p) => p.path)).toEqual(['spec.template.root.children[0].href']);
  });

  it("starts a draft from the latest edition's canonical YAML when none is stored", async () => {
    const { start, send } = await boot();
    const published = await send('/definitions', 'kari', {
      body: {
        definition: {
          apiVersion: 'genai/v1',
          kind: 'Block',
          metadata: { tenant: digdir, id: 'kort', name: 'Kort' },
          spec: {
            tier: 'declarative',
            title: { nb: 'Kort' },
            zones: ['main'],
            template: { version: 1, root: { type: 'card', children: [] } },
          },
        },
      },
      reason: 'første utgave av kortet',
    });
    expect(published.status).toBe(201);

    const view = (await (await start('kari', {})).json()) as DraftView;

    expect(view.baseVersion).toBe(1);
    expect(view.source).toContain('id: card-1');
    expect(view.source).not.toContain('version: 1\n  name');
  });

  it("refuses a draft for another organisation's element, for an outsider and without manage-services", async () => {
    const { send, start } = await boot();
    const foreign = await send(`/tenants/${digdir}/blocks/${other}/kort/draft`, 'kari', {
      body: { source },
      reason,
    });

    expect(foreign.status).toBe(404);
    expect((await start('ola')).status).toBe(404);
    expect((await start('erik')).status).toBe(403);
  });

  it('refuses YAML that describes another element or does not parse, with the line', async () => {
    const { start } = await boot();

    const otherId = await start('kari', { source: source.replace('id: kort', 'id: annet') });
    const broken = await start('kari', { source: source.replace('children: []', 'children: [') });
    const aliased = await start('kari', { source: `${source}x-a: &a 1\nx-b: *a\n` });

    expect(otherId.status).toBe(422);
    expect(broken.status).toBe(422);
    expect(aliased.status).toBe(422);
    expect(
      ((await aliased.json()) as { errors: { message: string }[] }).errors[0]?.message,
    ).toMatch(/^Linje 17: /);
  });

  it('applies ops by node id, advances the revision and changes only the touched line', async () => {
    const { started, ops } = await boot();
    const draft = await started();

    const response = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: [rename('Kildekort')],
    });
    const body = (await response.json()) as DraftView & { ok: boolean };

    expect(response.status).toBe(200);
    expect(response.headers.get('genai-task')).toBeTruthy();
    expect(body.ok).toBe(true);
    expect(body.revision).toBe(1);
    expect(body.source).toBe(draft.source.replace('name: Kort #', 'name: Kildekort #'));
  });

  it('rebases disjoint edits from a stale revision and hands back what was missed', async () => {
    const { started, ops } = await boot();
    const draft = await started();
    await ops('per', { draft: draft.draft, revision: 0, ops: [rename('Kildekort')] });

    const response = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: [{ op: 'setField', path: ['spec', 'title', 'nb'], value: 'Kilder' }],
    });
    const body = (await response.json()) as DraftView & {
      missed: { by: string; inverse?: unknown }[];
    };

    expect(response.status).toBe(200);
    expect(body.revision).toBe(2);
    expect(body.source).toContain('name: Kildekort');
    expect(body.source).toContain('title: { nb: Kilder }');
    expect(body.missed).toHaveLength(1);
    expect(body.missed[0]?.inverse).toBeUndefined();
  });

  it('answers 409 with the conflict when two people change the same field from one revision', async () => {
    const { started, ops } = await boot();
    const draft = await started();
    await ops('per', { draft: draft.draft, revision: 0, ops: [rename('Kildekort')] });

    const response = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: [rename('Svarkort')],
    });
    const body = (await response.json()) as {
      reason: string;
      revision: number;
      conflicts: { key: string; reason: string }[];
      source: string;
    };

    expect(response.status).toBe(409);
    expect(body.reason).toBe('conflict');
    expect(body.revision).toBe(1);
    expect(body.conflicts).toEqual([
      expect.objectContaining({ key: 'field:metadata.name', reason: 'same-attr' }),
    ]);
    expect(body.source).toContain('name: Kildekort');
  });

  it('answers 410 to ops for a draft that was discarded', async () => {
    const { started, ops, send, path } = await boot();
    const draft = await started();
    const discarded = await send(`${path}?draft=${draft.draft}`, 'kari', {
      method: 'DELETE',
      reason,
    });

    const response = await ops('kari', { draft: draft.draft, revision: 0, ops: [rename('X')] });

    expect(discarded.status).toBe(200);
    expect(discarded.headers.get('genai-task')).toBeTruthy();
    expect(response.status).toBe(410);
    expect((await send(path, 'kari')).status).toBe(404);
  });

  it('refuses an op on an unknown node or on the element id with 422, and a malformed request with 400', async () => {
    const { started, ops } = await boot();
    const draft = await started();

    const unknown = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: [{ op: 'set', node: 'finnes-ikke', attr: 'variant', value: 'a' }],
    });
    const renamed = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: [{ op: 'setField', path: ['metadata', 'id'], value: 'annet' }],
    });
    const malformed = await ops('kari', { draft: draft.draft, revision: -1, ops: 'x' });

    expect(unknown.status).toBe(422);
    expect(renamed.status).toBe(422);
    expect(malformed.status).toBe(400);
    expect(
      ((await malformed.json()) as { errors: { path: string }[] }).errors.map((e) => e.path),
    ).toEqual(['revision', 'ops']);
  });

  it('refuses more than 200 ops in one request', async () => {
    const { started, ops } = await boot();
    const draft = await started();

    const response = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: Array.from({ length: 201 }, (_, i) => rename(`navn ${i}`)),
    });

    expect(response.status).toBe(400);
  });

  it('lists the log since a revision without the stored inverses', async () => {
    const { started, ops, send, path } = await boot();
    const draft = await started();
    await ops('kari', { draft: draft.draft, revision: 0, ops: [rename('A')] });
    await ops('kari', { draft: draft.draft, revision: 1, ops: [rename('B')] });

    const response = await send(`${path}/ops?draft=${draft.draft}&since=1`, 'kari');
    const body = (await response.json()) as { revision: number; data: Record<string, unknown>[] };

    expect(body.revision).toBe(2);
    expect(body.data.map((e) => e.revision)).toEqual([2]);
    expect(body.data[0]).not.toHaveProperty('inverse');
    expect((await send(`${path}/ops?draft=other&since=0`, 'kari')).status).toBe(410);
  });

  it("lists the organisation's drafts and none of another organisation's", async () => {
    const { started, send } = await boot();
    await started();

    const mine = (await (await send(`/tenants/${digdir}/block-drafts`, 'kari')).json()) as {
      data: { block: string }[];
    };
    const theirs = await send(`/tenants/${digdir}/block-drafts`, 'ola');

    expect(mine.data.map((d) => d.block)).toEqual(['kort']);
    expect(theirs.status).toBe(404);
  });

  it('refuses to publish from a revision that is not the latest', async () => {
    const { started, ops, send, path } = await boot();
    const draft = await started();
    await ops('kari', { draft: draft.draft, revision: 0, ops: [rename('A')] });

    const response = await send(`${path}/publish`, 'kari', {
      body: { draft: draft.draft, revision: 0 },
      reason,
    });

    expect(response.status).toBe(409);
    expect(((await response.json()) as { type: string }).type).toBe(
      'urn:genai:problem:block-draft-stale',
    );
  });

  it('saves an edit without a change reason and still audits it', async () => {
    const { started, ops, admin } = await boot();
    const draft = await started();

    const saved = await ops('kari', {
      draft: draft.draft,
      revision: 0,
      ops: [rename('A'), { op: 'setField', path: ['spec', 'title', 'nb'], value: 'Kilder' }],
    });
    const audit = (await admin.audit(digdir)).find(
      (entry) => entry.task === saved.headers.get('genai-task'),
    );

    expect(saved.status).toBe(200);
    expect(audit).toMatchObject({
      action: 'platform.block.draft.edit',
      outcome: 'applied',
      target: 'block-draft:kort',
      reason: '',
    });
  });

  it('still asks for a change reason to start, publish and discard a draft', async () => {
    const { send, path, started } = await boot();
    const draft = await started();

    const start = await send(path, 'per', { body: { source } });
    const publish = await send(`${path}/publish`, 'kari', {
      body: { draft: draft.draft, revision: 0 },
    });
    const discard = await send(`${path}?draft=${draft.draft}`, 'kari', { method: 'DELETE' });

    expect([start.status, publish.status, discard.status]).toEqual([400, 400, 400]);
  });

  it('refuses to publish a draft whose base edition is no longer the latest', async () => {
    const { started, send, path } = await boot();
    const draft = await started();
    await send('/definitions', 'per', {
      body: {
        definition: {
          apiVersion: 'genai/v1',
          kind: 'Block',
          metadata: { tenant: digdir, id: 'kort', name: 'Kort' },
          spec: {
            tier: 'declarative',
            title: { nb: 'Kort' },
            zones: ['main'],
            template: { version: 1, root: { type: 'card', children: [] } },
          },
        },
      },
      reason: 'første utgave av kortet',
    });

    const response = await send(`${path}/publish`, 'kari', {
      body: { draft: draft.draft, revision: 0 },
      reason,
    });
    const body = (await response.json()) as { type: string; latestVersion: number };

    expect(response.status).toBe(409);
    expect(body.type).toBe('urn:genai:problem:block-draft-outdated');
    expect(body.latestVersion).toBe(1);
  });

  it('publishes the draft as an edition that keeps its YAML, and ends the draft', async () => {
    const { started, ops, send, path } = await boot();
    const draft = await started();
    const edited = (await (
      await ops('kari', { draft: draft.draft, revision: 0, ops: [rename('Kildekort')] })
    ).json()) as DraftView;

    const response = await send(`${path}/publish`, 'kari', {
      body: { draft: draft.draft, revision: 1 },
      reason,
    });
    const latest = (await (
      await send(`/tenants/${digdir}/definitions/blocks/kort/versions/1`, 'kari')
    ).json()) as { files?: Record<string, string> };

    expect(response.status).toBe(201);
    expect(latest.files?.['block/spec.yaml']).toBe(edited.source);
    expect((await send(path, 'kari')).status).toBe(404);
  });
});
