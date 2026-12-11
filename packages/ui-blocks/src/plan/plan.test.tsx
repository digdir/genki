// @vitest-environment jsdom
import { catalogueProblems } from '@genai/i18n';
import { scopePlan, type ResearchPlan, type ResearchScope } from '@genai/contracts';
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

const research: ResearchScope = {
  brief: 'Hva evalueringer sier om digital veiledning.',
  include: ['Chat og veivisere'],
  exclude: ['Veiledning av lærere'],
  subQuestions: ['Hvilke tiltak er evaluert?', 'Hva var effekten for brukerne?'],
  filters: { types: ['Evaluering'], years: { from: 2022, to: 2024 } },
  format: 'answer-table',
  estimate: { kr: 3.5, seconds: 110 },
  ambiguity: {
    question: 'Hva mener du med «digital veiledning»?',
    options: ['Veiledning til innbyggere i digitale kanaler', 'Digital veiledning av lærere'],
  },
};

const clear = (): ResearchScope =>
  Object.fromEntries(
    Object.entries(research).filter(([key]) => key !== 'ambiguity'),
  ) as unknown as ResearchScope;

const scoped = (scope: ResearchScope = research) => scopePlan(scope, 'thorough') as ResearchPlan;

describe('the plan card with a scope', () => {
  it('shows the brief, rules, filters, sub-questions, format and the kroner and time estimate', () => {
    render(<PlanCard plan={scoped()} />);
    expect(screen.getByText(research.brief)).toBeTruthy();
    expect(screen.getByText('Chat og veivisere')).toBeTruthy();
    expect(screen.getByText('Veiledning av lærere')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fjern Evaluering' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fjern 2022 til 2024' })).toBeTruthy();
    expect(screen.getByText('Alle virksomheter')).toBeTruthy();
    expect(screen.getByText('Hva var effekten for brukerne?')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Tabell' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Kort svar' })).toBeTruthy();
    expect(screen.getByText('ca. 2 min, ca. 4 kr')).toBeTruthy();
  });

  it('hides the estimate once the format or a filter changes, since it was made for the proposed plan', () => {
    render(<PlanCard plan={scoped(clear())} />);
    expect(screen.getByText('ca. 2 min, ca. 4 kr')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Kort svar' }));
    expect(screen.queryByText('ca. 2 min, ca. 4 kr')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Tabell' }));
    expect(screen.getByText('ca. 2 min, ca. 4 kr')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fjern Evaluering' }));
    expect(screen.queryByText('ca. 2 min, ca. 4 kr')).toBeNull();
  });

  it('a term with two meanings must be picked before Start, and the pick is sent as the term', () => {
    const onStart = vi.fn();
    render(<PlanCard plan={scoped()} onStart={onStart} />);
    expect(start().hasAttribute('disabled')).toBe(true);
    fireEvent.click(
      screen.getByRole('radio', { name: 'Veiledning til innbyggere i digitale kanaler' }),
    );
    fireEvent.click(start());
    const sent = onStart.mock.calls[0]?.[0] as ResearchPlan;
    expect(sent.research?.term).toBe('Veiledning til innbyggere i digitale kanaler');
    expect(sent.research?.ambiguity).toBeUndefined();
    expect(sent.questions).toEqual(research.subQuestions);
  });

  it('Endre lets the user change the brief, term, rules and sub-questions, and Start sends them', () => {
    const onStart = vi.fn();
    render(
      <PlanCard plan={scoped({ ...clear(), term: 'digital veiledning' })} onStart={onStart} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Endre' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Hva undersøkelsen skal svare på' }), {
      target: { value: 'Effekten av chat hos Nav.' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Begrep' }), {
      target: { value: 'chat' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /Holder utenfor/ }), {
      target: { value: 'Lærere\n\nSkoler ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Fjern delspørsmål 1' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Rapport' }));
    fireEvent.click(start());
    const sent = onStart.mock.calls[0]?.[0] as ResearchPlan;
    expect(sent.research).toMatchObject({
      brief: 'Effekten av chat hos Nav.',
      term: 'chat',
      include: ['Chat og veivisere'],
      exclude: ['Lærere', 'Skoler'],
      subQuestions: ['Hva var effekten for brukerne?'],
      format: 'report',
    });
    expect(sent.format).toBe('answer');
  });

  it('uses the format the user chose on the plan card, and sends the question the scope was drawn from back unchanged', () => {
    const onStart = vi.fn();
    const question = 'Hva sier evalueringene om digital veiledning?';
    render(<PlanCard plan={scoped({ ...clear(), question })} onStart={onStart} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Kort svar' }));
    fireEvent.click(start());
    const sent = onStart.mock.calls[0]?.[0] as ResearchPlan;
    expect(sent.research).toMatchObject({ question, format: 'answer' });
  });

  it('a removed filter is not sent, in the scope or in the plan', () => {
    const onStart = vi.fn();
    render(<PlanCard plan={scoped(clear())} onStart={onStart} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fjern 2022 til 2024' }));
    fireEvent.click(start());
    const sent = onStart.mock.calls[0]?.[0] as ResearchPlan;
    expect(sent.research?.filters).toEqual({ types: ['Evaluering'] });
    expect(sent.scope).toEqual({ types: ['Evaluering'] });
  });

  it('a started scope is read only, with no Start and no Endre', () => {
    render(<PlanCard plan={scoped()} disabled />);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Endre' })).toBeNull();
  });
});
