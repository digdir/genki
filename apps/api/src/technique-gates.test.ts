import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { defaultGates } from './composition.js';

const dir = join(import.meta.dirname, '..', 'config', 'local', 'techniques');
const techniques = readdirSync(dir)
  .filter((f) => f.endsWith('.yaml'))
  .map(
    (f) =>
      parse(readFileSync(join(dir, f), 'utf8')) as {
        metadata: { id: string };
        spec: { technique?: { testSets?: string[]; gates?: string[] } };
      },
  );

describe('the gates shipped techniques publish through', () => {
  it('every gate a shipped technique lists is a defined gate', () => {
    for (const t of techniques)
      for (const gate of t.spec.technique?.gates ?? [])
        expect(defaultGates.has(gate), `${t.metadata.id}: ${gate}`).toBe(true);
  });

  it('deep research gates on delivery and recall over the research test sets', () => {
    const deep = techniques.find((t) => t.metadata.id === 'deep-research')?.spec.technique;

    expect(deep).toMatchObject({
      testSets: ['ka-research', 'ka-research-comparison'],
      gates: [
        'research-delivered',
        'research-entity-recall',
        'research-key-fact-recall',
        'research-document-recall',
      ],
    });
  });
});
