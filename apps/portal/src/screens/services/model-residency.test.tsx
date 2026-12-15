// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { translator } from '../../i18n';
import type { ServiceDefinition } from '../../data/service-definition';
import { withModel } from '../../data/service-form';
import { exampleTemplate, modelFor } from '../../data/services';
import { areaSummaries } from './SetupTab';
import { SetupHarness } from './setup-harness';

document.getAnimations ??= () => [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(cleanup);

const BOREALIS = 'aivar/borealis-27b';
const GPT = 'foundry-openai/gpt-4.1';

const serviceAllowing = (residency: string | undefined): ServiceDefinition => {
  const d = exampleTemplate('answers');
  const model = { ...d.spec.model };
  delete model.residency;
  return {
    ...d,
    spec: { ...d.spec, model: { ...model, primary: GPT, ...(residency ? { residency } : {}) } },
  };
};

const pickBorealis = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Bytt modell' }));
  const dialog = screen.getByRole('dialog');
  fireEvent.click(within(dialog).getByRole('radio', { name: /^Borealis 27B/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Bruk Borealis 27B' }));
};

describe("picking a model leaves the service's data requirement alone", () => {
  it('picking Borealis on a service that allows anywhere keeps anywhere', () => {
    let latest: ServiceDefinition | undefined;
    render(
      <SetupHarness
        sections={['model']}
        initial={serviceAllowing('global')}
        onChange={(d) => (latest = d)}
      />,
    );
    pickBorealis();
    expect(latest?.spec.model).toMatchObject({ primary: BOREALIS, residency: 'global' });
  });

  it('picking Borealis on a service without a requirement does not make it Norway only', () => {
    let latest: ServiceDefinition | undefined;
    render(
      <SetupHarness
        sections={['model']}
        initial={serviceAllowing(undefined)}
        onChange={(d) => (latest = d)}
      />,
    );
    pickBorealis();
    expect(latest?.spec.model.primary).toBe(BOREALIS);
    expect(latest?.spec.model.residency).not.toBe('norway');
  });

  it('withModel changes only the primary model', () => {
    const spec = serviceAllowing('eu').spec;
    expect(withModel(spec, BOREALIS)).toEqual({ model: { ...spec.model, primary: BOREALIS } });
  });
});

describe("the model card shows the model's own place", () => {
  it('shows Norway for Borealis on a service that allows EU/EEA', () => {
    const d = serviceAllowing('eu');
    const onBorealis = { ...d, spec: { ...d.spec, model: { ...d.spec.model, primary: BOREALIS } } };
    render(<SetupHarness sections={['model']} initial={onBorealis} />);
    expect(screen.getByText('Data i Norge')).toBeTruthy();
    expect(screen.queryByText('Data i EU/EØS')).toBeNull();
  });

  it("never gives a model missing from the live catalogue the service's requirement as its place", () => {
    const d = serviceAllowing('eu');
    const summary = areaSummaries(translator('nb'), d, [modelFor(BOREALIS, 'norway', true)]);
    expect(summary.model).not.toMatch(/EU/);
  });
});

describe('the data requirement row', () => {
  it('saves the chosen place in spec.model.residency', () => {
    let latest: ServiceDefinition | undefined;
    render(
      <SetupHarness
        sections={['model']}
        area="model"
        initial={serviceAllowing('eu')}
        onChange={(d) => (latest = d)}
      />,
    );
    const row = screen.getByText('Hvor data kan behandles').closest('li') as HTMLElement;
    expect(within(row).getByText('EU/EØS')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Endre hvor data kan behandles' }));
    fireEvent.change(screen.getByLabelText('Hvor data kan behandles'), {
      target: { value: 'norway' },
    });
    expect(latest?.spec.model.residency).toBe('norway');
    expect(within(row).getByText('Norge')).toBeTruthy();
  });

  it('shows an unset requirement as EU/EEA for a model in Norway, as the platform completes it', () => {
    const d = serviceAllowing(undefined);
    const onBorealis = { ...d, spec: { ...d.spec, model: { ...d.spec.model, primary: BOREALIS } } };
    render(<SetupHarness sections={['model']} area="model" initial={onBorealis} />);
    const row = screen.getByText('Hvor data kan behandles').closest('li') as HTMLElement;
    expect(within(row).getByText('EU/EØS')).toBeTruthy();
  });
});
