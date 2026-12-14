// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { translator } from '../../i18n';
import type { TimelineStep } from '../../types';
import { explainSteps } from './run-explain';
import { RunSteps } from './run-steps';

vi.mock('./run-answer', () => ({ useModelName: () => (id: string) => id }));

afterEach(cleanup);

const step = (s: Partial<TimelineStep> & Pick<TimelineStep, 'id' | 'type'>): TimelineStep => ({
  title: '',
  summary: '',
  at: 0,
  blocks: [],
  ...s,
});

const researchRun = [
  step({ id: 'q', type: 'trigger', title: 'Spørsmål' }),
  step({
    id: 't',
    type: 'technique',
    title: 'Teknikk: Dyp research (deep-research@1)',
    summary: 'Startet som «Dyp research» fra chatten',
  }),
  step({
    id: 's',
    type: 'step',
    title: 'Søk etter dokumentene (retrieve@1)',
    summary: 'Ferdig',
    phase: 'search',
    phaseTitle: 'Søk etter dokumentene',
  }),
];

describe('the steps of a technique run', () => {
  it('names a step by the name its technique gives it', () => {
    render(<RunSteps steps={researchRun} />);

    expect(screen.getByRole('heading', { name: 'Søk etter dokumentene' })).toBeTruthy();
    expect(screen.getByText('1 Søk etter dokumentene (retrieve@1)')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'search' })).toBeNull();
  });

  it('heads each agent-loop round with its round number counted from one, not the phase', () => {
    render(
      <RunSteps
        steps={[0, 1].map((n) =>
          step({
            id: `m${n}`,
            type: 'model',
            title: 'Modellkall',
            iteration: n,
            phase: 'search',
            phaseTitle: 'Søk',
          }),
        )}
      />,
    );

    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      translator('nb')('v3Try.round', { n: 1 }),
      translator('nb')('v3Try.round', { n: 2 }),
    ]);
  });

  it('says which technique ran and that the chat started it as research', () => {
    render(<RunSteps steps={researchRun} />);

    expect(
      screen.getByText(
        'Teknikk: Dyp research (deep-research@1). Startet som «Dyp research» fra chatten.',
      ),
    ).toBeTruthy();
  });

  it('opens Forklar with the technique that ran and that the chat started it as research', () => {
    const lines = explainSteps(researchRun, translator('nb'), {
      routeId: 'ka',
      edition: 'test',
      modelName: (id) => id,
    });

    expect(lines[0]?.text).toBe(
      'Teknikk: Dyp research (deep-research@1). Startet som «Dyp research» fra chatten.',
    );
  });
});
