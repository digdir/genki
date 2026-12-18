import { describe, expect, it } from 'vitest';
import {
  askSections,
  changedPaths,
  isAskSection,
  pathsOutside,
  sectionFields,
  sectionOfPath,
} from './setup-sections.js';

const service = () => ({
  metadata: { id: 'soknad', name: 'Søknad' },
  spec: {
    purpose: 'Svar på spørsmål om søknader',
    strategy: {
      id: 'agent-loop',
      config: { instructions: 'Svar kort.', maxIterations: 4, temperature: 0.2 },
    },
    knowledge: { datasets: [{ dataset: 'soknader' }] },
    model: { primary: 'norsk-modell' },
    tools: ['sok@1'],
  },
});

describe('the setup sections', () => {
  it('every section owns at least one field, and each field belongs to its own section', () => {
    for (const section of askSections) {
      expect(sectionFields[section].length).toBeGreaterThan(0);
      for (const field of sectionFields[section]) expect(sectionOfPath(field)).toBe(section);
    }
  });

  it('puts the instructions in their own section, never with the purpose or the technique', () => {
    expect(sectionOfPath('/spec/strategy/config/instructions')).toBe('instructions');
    expect(sectionOfPath('/spec/strategy/config/instructions/nb')).toBe('instructions');
    expect(sectionOfPath('/spec/strategy/config/languageInstructions/en')).toBe('instructions');
    expect(sectionOfPath('/spec/purpose')).toBeUndefined();
    expect(sectionOfPath('/spec/strategy/config/temperature')).toBe('how');
    expect(sectionOfPath('/spec/strategy/id')).toBe('how');
    expect(sectionOfPath('/spec/strategy/config/maxIterations')).toBe('depth');
  });

  it('matches whole path segments only', () => {
    expect(sectionOfPath('/spec/modelNotes')).toBeUndefined();
    expect(sectionOfPath('/spec/strategy/config/instructionsExtra')).toBe('how');
  });

  it('knows only the sections in the map', () => {
    expect(isAskSection('instructions')).toBe(true);
    expect(isAskSection('purpose')).toBe(false);
    expect(isAskSection(undefined)).toBe(false);
  });
});

describe('what a proposal changes', () => {
  it('lists the values that differ, down to the leaf, with an array as one value', () => {
    const after = service();
    after.spec.strategy.config.instructions = 'Svar kort og høflig.';
    after.spec.tools = ['sok@1', 'les@1'];
    expect(changedPaths(service(), after)).toEqual([
      '/spec/strategy/config/instructions',
      '/spec/tools',
    ]);
  });

  it('sees a whole object replaced as the leaves that really changed', () => {
    const after = service() as Record<string, unknown> & ReturnType<typeof service>;
    after.spec.strategy = {
      id: 'agent-loop',
      config: { temperature: 0.2, maxIterations: 4, instructions: 'Nye instruksjoner.' },
    };
    expect(changedPaths(service(), after)).toEqual(['/spec/strategy/config/instructions']);
  });

  it('counts an added or removed object by its leaves', () => {
    const after = service() as ReturnType<typeof service> & { spec: { memory?: unknown } };
    after.spec.memory = { kind: 'session' };
    expect(changedPaths(service(), after)).toEqual(['/spec/memory/kind']);
    expect(changedPaths(after, service())).toEqual(['/spec/memory/kind']);
  });

  it('escapes a key with a slash as JSON Pointer does', () => {
    expect(changedPaths({ a: { 'b/c': 1 } }, { a: { 'b/c': 2 } })).toEqual(['/a/b~1c']);
  });

  it('a change to the purpose under Instruksjoner is outside the section', () => {
    const after = service();
    after.spec.purpose = 'Noe annet';
    expect(pathsOutside('instructions', service(), after)).toEqual(['/spec/purpose']);
  });

  it('a change to the name is outside every section', () => {
    const after = service();
    after.metadata.name = 'Nytt navn';
    for (const section of askSections)
      expect(pathsOutside(section, service(), after)).toEqual(['/metadata/name']);
  });

  it('a change inside the section leaves nothing outside', () => {
    const after = service();
    after.spec.strategy.config.instructions = 'Svar alltid på bokmål.';
    expect(pathsOutside('instructions', service(), after)).toEqual([]);
  });
});
