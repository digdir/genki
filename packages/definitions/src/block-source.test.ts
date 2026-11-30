import { describe, expect, it } from 'vitest';
import { InMemoryDefinitionStore, type PluginSchemas } from './index.js';

const plugins: PluginSchemas = {
  strategies: new Map(),
  tools: new Map(),
  guardrails: new Map(),
  blocks: new Set(),
  models: new Map(),
};

const card = {
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant: '991825827', id: 'kort', name: 'Kort' },
  spec: {
    tier: 'declarative',
    title: { nb: 'Kort' },
    zones: ['main'],
    template: { version: 1, root: { type: 'card', children: [] } },
  },
};

const source = `# Kortet slik designeren skrev det
apiVersion: genai/v1
kind: Block
metadata: { tenant: '991825827', id: kort, name: Kort }
spec:
  tier: declarative
  title: { nb: Kort }
  zones: [main]
  template:
    version: 1
    root: { type: card, children: [] } # tomt kort
`;

const publish = (files: Record<string, string>) =>
  new InMemoryDefinitionStore(plugins).publish(card, 'person:kari', 'første utgave', files);

describe("a design element's stored YAML", () => {
  it('keeps the YAML of a declarative element with the edition when it reads as the definition', async () => {
    const result = await publish({ 'block/spec.yaml': source });
    expect(result.ok && result.version.files['block/spec.yaml']).toBe(source);
  });

  it('refuses YAML that reads as another definition', async () => {
    const result = await publish({
      'block/spec.yaml': source.replace('nb: Kort }', 'nb: Kortet }'),
    });
    expect(result.ok ? [] : result.errors).toEqual([
      {
        path: 'files.block/spec.yaml',
        message: "the element's YAML does not read as this definition",
      },
    ]);
  });

  it('refuses YAML with aliases or that does not parse', async () => {
    for (const text of ['a: &x 1\nb: *x\n', 'kind: [Block\n']) {
      const result = await publish({ 'block/spec.yaml': text });
      expect(result.ok).toBe(false);
    }
  });

  it('refuses YAML over 64 KiB', async () => {
    const result = await publish({ 'block/spec.yaml': `${source}# ${'x'.repeat(64 * 1024)}\n` });
    expect(result.ok ? [] : result.errors.map((e) => e.path)).toEqual(['files.block/spec.yaml']);
  });

  it('still refuses any other file under block/ on a declarative element', async () => {
    const result = await publish({ 'block/bundle.js': 'x' });
    expect(result.ok).toBe(false);
  });
});
