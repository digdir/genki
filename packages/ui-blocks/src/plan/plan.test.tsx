// @vitest-environment jsdom
import { catalogueProblems } from '@genai/i18n';
import type { ResearchPlan } from '@genai/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en, nb } from './i18n.js';
import { PlanCard } from './PlanCard.js';

afterEach(cleanup);

const plan: ResearchPlan = {
  questions: ['Hva hindrer deling av data?', 'Hvilke tiltak er satt i gang?'],
  scope: { types: ['Årsrapport'], years: [2023, 2024] },
  format: 'answer',
  depth: 'thorough',
  estimateSeconds: 60,
};

const start = () => screen.getByRole('button', { name: 'Start' });

describe('the plan card', () => {
  it('the plan card sends the edited plan when Start is pressed', () => {
    const onStart = vi.fn();
    render(<PlanCard plan={plan} onStart={onStart} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Delspørsmål 1' }), {
      target: { value: 'Hva hindrer statlige virksomheter i å dele data?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Legg til spørsmål' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Delspørsmål 3' }), {
      target: { value: 'Hva sier Digdir?' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Tabell' }));
    fireEvent.click(start());
    expect(onStart).toHaveBeenCalledWith({
      ...plan,
      questions: [
        'Hva hindrer statlige virksomheter i å dele data?',
        'Hvilke tiltak er satt i gang?',
        'Hva sier Digdir?',
      ],
      format: 'table',
    });
  });

  it('a removed sub-question is not sent', () => {
    const onStart = vi.fn();
    render(<PlanCard plan={plan} onStart={onStart} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fjern delspørsmål 1' }));
    fireEvent.click(start());
    expect(onStart.mock.calls[0]?.[0].questions).toEqual(['Hvilke tiltak er satt i gang?']);
  });

  it('a removed scope chip is not sent', () => {
    const onStart = vi.fn();
    render(<PlanCard plan={plan} onStart={onStart} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fjern 2023' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fjern Årsrapport' }));
    fireEvent.click(start());
    expect(onStart.mock.calls[0]?.[0].scope).toEqual({ years: [2024] });
  });

  it('an empty sub-question is left out, and a plan with none cannot start', () => {
    const onStart = vi.fn();
    render(<PlanCard plan={{ ...plan, questions: ['Ett'] }} onStart={onStart} />);
    fireEvent.click(screen.getByRole('button', { name: 'Legg til spørsmål' }));
    fireEvent.click(start());
    expect(onStart.mock.calls[0]?.[0].questions).toEqual(['Ett']);
    fireEvent.change(screen.getByRole('textbox', { name: 'Delspørsmål 1' }), {
      target: { value: ' ' },
    });
    expect(start().hasAttribute('disabled')).toBe(true);
  });

  it('says how long the run takes, in whole minutes', () => {
    render(<PlanCard plan={{ ...plan, estimateSeconds: 150 }} />);
    expect(screen.getByText('ca. 3 min')).toBeTruthy();
  });

  it('a started plan is read only, with no Start', () => {
    render(<PlanCard plan={plan} disabled />);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Legg til spørsmål' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Delspørsmål 1' }).hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('has an English text for every Norwegian one', () => {
    expect(catalogueProblems(nb, en)).toEqual([]);
  });
});
