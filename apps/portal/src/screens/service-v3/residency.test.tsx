// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { exampleTemplate } from '../../data/services';
import type { ServiceSpec } from '../../data/service-definition';
import type { ModelOption } from '../../types';
import { residencyNeed, ResidencyActions, type ResidencyFix } from './residency';
import { ResidencyRequirement } from './residency-requirement';

afterEach(cleanup);

const model = (id: string, residency: ModelOption['residency']): ModelOption => ({
  id,
  name: id,
  residency,
  capabilities: [],
});

const models = [model('foundry/gpt', 'eu'), model('aivar/borealis', 'norway')];

const spec = (residency: string, datasets: string[] = []): ServiceSpec => {
  const s = exampleTemplate('answers').spec;
  return {
    ...s,
    model: { primary: 'foundry/gpt', residency },
    knowledge: { ...s.knowledge, datasets: datasets.map((dataset) => ({ dataset })) },
  };
};

const datasets = [
  { id: '991825827/arkitektur', residency: 'eu' as const },
  { id: '991825827/lokalt', residency: 'norway' as const },
];

const fixFor = (need: ReturnType<typeof residencyNeed>) => {
  const calls: string[] = [];
  const fix: ResidencyFix = {
    ...need,
    onAllow: (r) => calls.push(`allow ${r}`),
    onModel: (id) => calls.push(`model ${id}`),
  };
  return { fix, calls };
};

describe('what a setup needs', () => {
  it('is the widest place of the model and the sources', () => {
    const need = residencyNeed(spec('norway', ['991825827/arkitektur']), models, datasets);
    expect(need).toMatchObject({ required: 'norway', needed: 'eu', othersNeed: 'eu' });
  });

  it('a draft without a requirement is held to what it needs, so it never blocks the try', () => {
    const s = spec('eu', ['991825827/arkitektur']);
    const unset = { ...s, model: { primary: 'foundry/gpt' } };
    const need = residencyNeed(unset, [model('foundry/gpt', 'global')], datasets);
    expect(need).toMatchObject({ required: 'global', needed: 'global' });
  });

  it('counts the fallback model, and then offers no Norway model for the primary alone', () => {
    const s = spec('norway', ['991825827/lokalt']);
    const withFallback = { ...s, model: { ...s.model, fallback: 'foundry/gpt' } };
    const { fix } = fixFor(residencyNeed(withFallback, models, datasets));
    render(<ResidencyActions fix={fix} />);
    expect(screen.getByRole('button', { name: 'Tillat EU/EØS' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Bytt til en modell i Norge/ })).toBeNull();
  });

  it('is unknown while the models or the sources load', () => {
    expect(residencyNeed(spec('norway'), undefined, datasets).needed).toBeUndefined();
    expect(residencyNeed(spec('norway'), models, undefined).needed).toBeUndefined();
  });

  it('a new service from the fallback template is not Norway only', () => {
    expect(exampleTemplate('answers').spec.model.residency).toBe('eu');
  });
});

describe('the way out of a Norway requirement', () => {
  it('says that the service only allows Norway and where to change it, and allows EU/EEA in one click', () => {
    const { fix, calls } = fixFor(
      residencyNeed(spec('norway', ['991825827/arkitektur']), models, datasets),
    );
    render(<ResidencyActions fix={fix} />);
    expect(
      screen.getByText(
        'Tjenesten tillater bare behandling i Norge. Det endres i Avansert, Risiko og sikkerhet.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Bytt til en modell i Norge/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tillat EU/EØS' }));
    expect(calls).toEqual(['allow eu']);
  });

  it('offers a model in Norway when only the model is outside Norway', () => {
    const { fix, calls } = fixFor(
      residencyNeed(spec('norway', ['991825827/lokalt']), models, datasets),
    );
    render(<ResidencyActions fix={fix} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Bytt til en modell i Norge (aivar/borealis)' }),
    );
    expect(calls).toEqual(['model aivar/borealis']);
  });

  it('allows anywhere when the setup needs anywhere', () => {
    const anywhere = [{ id: '991825827/arkitektur', residency: 'global' as const }];
    const { fix, calls } = fixFor(
      residencyNeed(spec('eu', ['991825827/arkitektur']), models, anywhere),
    );
    render(<ResidencyActions fix={fix} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tillat hvor som helst' }));
    expect(calls).toEqual(['allow global']);
  });

  it('shows nothing when the requirement fits the setup', () => {
    const { fix } = fixFor(residencyNeed(spec('eu', ['991825827/arkitektur']), models, datasets));
    const { container } = render(<ResidencyActions fix={fix} />);
    expect(container.textContent).toBe('');
  });
});

describe('the «Hvor data kan behandles» control', () => {
  it('shows what the setup needs, and stricter places as requirements', () => {
    const need = residencyNeed(spec('eu', ['991825827/arkitektur']), models, datasets);
    render(<ResidencyRequirement need={need} readOnly={false} onChange={() => undefined} />);
    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Bare Norge', 'Det oppsettet trenger (EU/EØS)', 'Hvor som helst']);
    expect(screen.queryByText(/kan ikke prøves/)).toBeNull();
  });

  it('says why a stricter requirement stops the try, and saves the place chosen', () => {
    const need = residencyNeed(spec('norway', ['991825827/arkitektur']), models, datasets);
    const chosen: string[] = [];
    render(<ResidencyRequirement need={need} readOnly={false} onChange={(r) => chosen.push(r)} />);
    expect(screen.getByText(/Modellen eller kildene behandler data i EU\/EØS/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Hvor data kan behandles'), { target: { value: 'eu' } });
    expect(chosen).toEqual(['eu']);
  });
});
