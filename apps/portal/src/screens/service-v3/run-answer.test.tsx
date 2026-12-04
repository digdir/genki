// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlaygroundResult } from '../../api/playground';
import { exampleOrganisationFigure } from '../../data/playground';
import { SideAnswer } from './run-answer';
import type { TrySide } from './try-store';

afterEach(cleanup);

const side = (text: string, over: Partial<PlaygroundResult>): TrySide => ({
  edition: 'test',
  status: 'done',
  text,
  steps: [],
  model: 'aivar/borealis-27b',
  result: {
    runId: 'r1',
    text,
    sources: [],
    searchNotes: [],
    timeMs: 1,
    tokensIn: 1,
    tokensOut: 1,
    costNok: 0,
    dataLocation: 'norway',
    figures: [exampleOrganisationFigure],
    ...over,
  },
});

describe('an answer in «Prøv»', () => {
  it('draws the figures of the answer under it', () => {
    render(<SideAnswer side={side('Fire virksomheter (figur 1).', {})} />);

    expect(screen.getByRole('figure', { name: exampleOrganisationFigure.title.nb })).toBeTruthy();
  });

  it('draws no figures when there is no answer', () => {
    render(<SideAnswer side={side('', { noAnswer: true })} />);

    expect(screen.queryByRole('figure')).toBeNull();
  });
});
