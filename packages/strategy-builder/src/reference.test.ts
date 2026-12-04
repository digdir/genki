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
