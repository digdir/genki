import { describe, expect, it } from 'vitest';
import type { Recipe } from '../../api/recipes';
import { applySpec, asServiceDefinition } from '../../data/service-definition';
import { languageInstructionsOf, withLanguageInstruction } from '../../data/service-languages';
import { serviceTemplate } from '../../mock';
import { applyProposal } from '../catalogue/test-edition';
import { fillFromRecipe, firstReadyRecipe } from './recommended';
import { recommendedDraft } from './recommended-draft';

const recipe = (id: string, origin: Recipe['origin'], needsChoice: boolean): Recipe => ({
  ref: `${id}@1`,
  id,
  version: 1,
  origin,
  title: { nb: id, en: id },
  summary: { nb: id, en: id },
  purpose: id,
  settings: needsChoice
    ? { type: 'object', properties: { dataset: { type: 'string' } }, required: ['dataset'] }
    : { type: 'object', properties: {}, required: [] },
  steps: [],
});

describe('firstReadyRecipe', () => {
  it('suggests the first shared recipe that starts without choices, then any that does, never one that needs a choice', () => {
    const ownReady = recipe('own-ready', 'own', false);
    const sharedChoice = recipe('shared-choice', 'shared', true);
    const sharedReady = recipe('shared-ready', 'shared', false);
    expect(firstReadyRecipe([ownReady, sharedChoice, sharedReady])).toBe(sharedReady);
    expect(firstReadyRecipe([sharedChoice, ownReady])).toBe(ownReady);
    expect(firstReadyRecipe([sharedChoice])).toBeUndefined();
    expect(firstReadyRecipe([])).toBeUndefined();
  });
});

const plainService = (instructions: string) =>
  applySpec(asServiceDefinition(serviceTemplate('t')), (d) => ({
    strategy: { ...d.spec.strategy, config: { ...d.spec.strategy.config, instructions } },
  }));

const newService = (from: Recipe) =>
  recommendedDraft({
    tenant: 't',
    template: serviceTemplate('t'),
    recipe: from,
    name: 'Rolig Rev',
  });

describe("an owner's instructions", () => {
  const first = recipe('svar', 'shared', false);
  const second = recipe('agent', 'shared', false);

  it('survive choosing a technique for a service that had its own text', () => {
    const chosen = applySpec(plainService('Svar kort.'), fillFromRecipe(first, newService(first)));
    expect(chosen.spec.strategy.config.flow).toBe('svar@1');
    expect(chosen.spec.strategy.config.instructions).toBeUndefined();
    expect(languageInstructionsOf(chosen.spec)).toEqual({ nb: 'Svar kort.', en: 'Svar kort.' });
  });

  it('survive switching from one technique to another', () => {
    const written = applySpec(newService(first), (d) =>
      withLanguageInstruction(d.spec, 'nb', 'Svar høflig.'),
    );
    const switched = applySpec(written, fillFromRecipe(second, written));
    expect(switched.spec.strategy.config.flow).toBe('agent@1');
    expect(languageInstructionsOf(switched.spec)).toEqual({ nb: 'Svar høflig.' });
  });

  it('survive choosing a technique from Katalog', () => {
    const written = applySpec(newService(first), (d) =>
      withLanguageInstruction(d.spec, 'nb', 'Svar høflig.'),
    );
    const switched = applySpec(written, (d) =>
      applyProposal(d.spec, { kind: 'recipe', recipe: second }),
    );
    expect(languageInstructionsOf(switched.spec)).toEqual({ nb: 'Svar høflig.' });
  });

  it('never join a prompt-file reference with language text, and keep both through later switches', () => {
    const written = applySpec(plainService('prompts/main.md'), (d) =>
      withLanguageInstruction(d.spec, 'nb', 'Svar høflig.'),
    );
    const chosen = applySpec(written, fillFromRecipe(first, written));
    expect(chosen.spec.strategy.config.serviceInstructions).toBe('prompts/main.md');
    expect(languageInstructionsOf(chosen.spec)).toEqual({ nb: 'Svar høflig.' });
    const switched = applySpec(chosen, (d) =>
      applyProposal(d.spec, { kind: 'recipe', recipe: second }),
    );
    expect(switched.spec.strategy.config.serviceInstructions).toBe('prompts/main.md');
    expect(languageInstructionsOf(switched.spec)).toEqual({ nb: 'Svar høflig.' });
  });

  it('keep a prompt-file reference whole in each language when there is no language text', () => {
    const chosen = applySpec(
      plainService('prompts/main.md'),
      fillFromRecipe(first, plainService('prompts/main.md')),
    );
    expect(chosen.spec.strategy.config.serviceInstructions).toBeUndefined();
    expect(languageInstructionsOf(chosen.spec)).toEqual({
      nb: 'prompts/main.md',
      en: 'prompts/main.md',
    });
  });
});

describe('the purpose of a new service', () => {
  it('a new service has no purpose until the owner sets one', () => {
    const chosen = recipe('svar', 'shared', false);
    const draft = newService(chosen);
    expect(draft.spec.purpose).toBe('');
    expect(applySpec(draft, fillFromRecipe(chosen, draft)).spec.purpose).toBe('');
  });

  it('choosing a technique keeps the purpose the owner wrote', () => {
    const chosen = recipe('svar', 'shared', false);
    const draft = applySpec(newService(chosen), { purpose: 'Svarer om ferie.' });
    expect(applySpec(draft, fillFromRecipe(chosen, draft)).spec.purpose).toBe('Svarer om ferie.');
  });
});
