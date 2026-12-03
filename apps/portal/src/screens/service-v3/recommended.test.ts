import { describe, expect, it } from 'vitest';
import type { Recipe } from '../../api/recipes';
import { firstReadyRecipe } from './recommended';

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
  it('suggests the first shared recipe that starts without choices, then any that does, then the first', () => {
    const ownReady = recipe('own-ready', 'own', false);
    const sharedChoice = recipe('shared-choice', 'shared', true);
    const sharedReady = recipe('shared-ready', 'shared', false);
    expect(firstReadyRecipe([ownReady, sharedChoice, sharedReady])).toBe(sharedReady);
    expect(firstReadyRecipe([sharedChoice, ownReady])).toBe(ownReady);
    expect(firstReadyRecipe([sharedChoice])).toBe(sharedChoice);
    expect(firstReadyRecipe([])).toBeUndefined();
  });
});
