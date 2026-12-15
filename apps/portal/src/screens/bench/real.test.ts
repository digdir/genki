import { describe, expect, it } from 'vitest';
import type { PlaygroundResult } from '../../api/playground';
import { exampleOrganisationFigure } from '../../data/playground';
import { resultOf } from './real';

const result = (over: Partial<PlaygroundResult>): PlaygroundResult => ({
  runId: 'r1',
  text: 'Fire virksomheter (figur 1).',
  sources: [],
  searchNotes: [],
  timeMs: 1000,
  tokensIn: 1,
  tokensOut: 1,
  costNok: 0,
  dataLocation: 'norway',
  figures: [exampleOrganisationFigure],
  ...over,
});

describe('a Prøveområde run', () => {
  it('keeps the figures of the answer', () => {
    expect(resultOf(result({}), undefined).figures).toEqual([exampleOrganisationFigure]);
  });

  it('keeps no figures when there is no answer', () => {
    expect(resultOf(result({ noAnswer: true }), undefined)).not.toHaveProperty('figures');
  });
});
