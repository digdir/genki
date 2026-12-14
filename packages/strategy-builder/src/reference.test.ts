import type { PluginSchemas } from '@genai/definitions';
import { describe, expect, it } from 'vitest';
import { referenceFor } from './reference.js';

const plugins = {
  strategies: new Map(),
  guardrails: new Map(),
  models: new Map(),
  tools: new Map(),
} as unknown as PluginSchemas;
const context = { available: [], refused: [], blockedResidencies: [] };

describe('what the builder assistant is told about residency', () => {
  it('keeps the residency at least as wide as the model and datasets, and changes it only when the owner asks', () => {
    const text = referenceFor('service', {}, plugins, context);
    expect(text).toContain('minst like vid som der modellen og datasettene behandler data');
    expect(text).toContain('Endre den bare når eieren ber om det.');
    expect(text).not.toContain('strengere enn der modellen kjører');
  });
});

describe('how the reference is ordered', () => {
  it('ends with the facts about the draft, so the rest stays the same from turn to turn', () => {
    const withModel = (primary: string) => ({ spec: { model: { primary } } });
    const first = referenceFor('service', withModel('a/one'), plugins, context);
    const second = referenceFor('service', withModel('b/two'), plugins, context);
    const facts = 'Fakta om utkastet fra registeret:';
    expect(first.slice(0, first.indexOf(facts))).toBe(second.slice(0, second.indexOf(facts)));
    expect(first.indexOf(facts)).toBeGreaterThan(first.indexOf('Katalog over det virksomheten'));
  });
});
