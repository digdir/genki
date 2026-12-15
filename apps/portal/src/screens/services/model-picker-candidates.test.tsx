// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ApiClient } from '../../api';
import type { CatalogModel } from '../../api/models';
import { exampleTemplate } from '../../data/services';
import { loadAllTexts } from '../../i18n/areas';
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
beforeAll(loadAllTexts);
afterEach(cleanup);

const model = (id: string, name: string, extra: Partial<CatalogModel> = {}): CatalogModel => ({
  id,
  name,
  residency: 'eu',
  capabilities: ['stream'],
  operations: ['chat'],
  price: null,
  available: true,
  ...extra,
});

const choice = (m: CatalogModel) => ({
  id: m.id,
  name: m.name ?? m.id,
  via: '',
  where: 'EU',
  cost: '',
  speed: '',
  ore: 0,
  note: '',
});

describe('the service builder model picker', () => {
  it("the service builder's model picker marks a model that is not released yet", async () => {
    const live = [model('released', 'Released-1'), model('next', 'Next-2', { candidate: true })];
    const api = { models: { catalog: async () => live } } as unknown as ApiClient;
    render(
      <SetupHarness
        sections={['model']}
        initial={exampleTemplate('answers')}
        api={api}
        modelCatalog={live.map(choice)}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: /Bytt modell|Velg modell/ }));
    await waitFor(() =>
      expect(screen.getAllByText('Next-2 (ikke sluppet)').length).toBeGreaterThan(0),
    );
    expect(screen.queryByText('Released-1 (ikke sluppet)')).toBeNull();
  });
});
