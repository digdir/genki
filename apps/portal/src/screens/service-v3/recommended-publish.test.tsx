// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { translator } from '../../i18n';
import { exampleServices, serviceTemplate } from '../../mock';
import { platformRecipes } from '../../mock/recipes';
import { renderLive } from '../../test-utils';
import { describeProblem } from '../service/publish';
import { firstReadyRecipe } from './recommended';
import { recommendedDraft } from './recommended-draft';

// The API's own messages (`packages/definitions/src/dataset-needs.ts`, `flow-settings.ts`).
const flowSearches = (block: string, step: string) => ({
  path: 'spec.knowledge.datasets',
  message: `the step flow answer-briefly-with-sources@1 searches a dataset in step ${step} (${block}), and spec.knowledge.datasets is empty`,
});
const strategySearches = {
  path: 'spec.strategy',
  message: 'rag-single-shot searches a dataset, and spec.knowledge.datasets is empty',
};
const settingMissing = {
  path: 'spec.strategy.config.settings.documentTypes',
  message: 'documentTypes is required (step flow compare-documents@1)',
};

const english = /searches|dataset|required|step flow/;

describe('the publish check on the technique and the document collections', () => {
  it('names a missing document collection in bokmål under Kunnskap, from a step flow or the strategy', () => {
    for (const problem of [flowSearches('retrieve@1', 'retrieve'), strategySearches]) {
      const said = describeProblem(problem);
      expect(said).toEqual({
        section: 'Kunnskap',
        message:
          'Teknikken søker i dokumenter, men tjenesten har ingen dokumentsamling. Velg en dokumentsamling under Kunnskap.',
      });
      expect(said.message).not.toMatch(english);
    }
  });

  it('names a technique setting without a value in bokmål under Teknikk', () => {
    const said = describeProblem(settingMissing);
    expect(said).toEqual({
      section: 'Teknikk',
      message: 'Teknikken trenger et valg som ikke er gjort. Velg det under Teknikk.',
    });
  });

  it('names both in English for an English page', () => {
    const t = translator('en');
    expect(describeProblem(strategySearches, t)).toEqual({
      section: 'Knowledge',
      message:
        'The technique searches documents, but the service has no document collection. Choose a document collection under Knowledge.',
    });
    expect(describeProblem(settingMissing, t).message).toBe(
      'The technique needs a choice that has not been made. Make it under Technique.',
    );
  });
});

const published = (exampleServices.find((x) => x.id === 'rapportassistenten')?.latest.definition ??
  {}) as { spec: Record<string, unknown> };

// «Ny tjeneste» on the recommended setup: the first technique that needs no choices, no collections.
const recommendedSpec = () => {
  const recipe = firstReadyRecipe(platformRecipes);
  const draft = recommendedDraft({
    tenant: 't',
    template: serviceTemplate('t'),
    recipe,
    name: 'Rolig Rev',
  });
  return { recipe, spec: { ...draft.spec, purpose: 'Svarer på spørsmål om rapporter.' } };
};

const withDraft = (spec: Record<string, unknown>) => ({
  features: {
    flags: { tenant: {} },
    quality: {
      drafts: { rapportassistenten: { definition: { ...published, spec } } },
    },
  },
});

const json = (body: unknown) => Response.json(body);

const checksSay =
  (problems: { path: string; message: string }[]) => (url: string, method: string) =>
    method === 'GET' && /\/tenants\/[^/]+\/gates$/.test(url)
      ? json({ data: [] })
      : method === 'GET' && /\/services\/rapportassistenten\/draft\/checks$/.test(url)
        ? json({ service: 'rapportassistenten', revision: 1, ready: false, problems })
        : method === 'GET' && /\/playground\/options$/.test(url)
          ? json({ models: [] })
          : undefined;

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(cleanup);

describe('a new service on the recommended setup', () => {
  it('starts on a technique that needs no choices, with no document collection', () => {
    const { recipe, spec } = recommendedSpec();
    expect(recipe?.settings.required ?? []).toEqual([]);
    expect(recipe?.id).toBe('answer-briefly-with-sources');
    expect((spec.knowledge as { datasets: unknown[] }).datasets).toEqual([]);
  });

  it(
    'says in Oppsett › Kunnskap that the technique needs a document collection, before «Publiser»',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten/setup',
        withDraft(recommendedSpec().spec),
        checksSay([flowSearches('retrieve@1', 'retrieve'), flowSearches('rerank@1', 'rerank')]),
      );
      const heading = await screen.findByRole(
        'heading',
        { level: 2, name: 'Kunnskap' },
        { timeout: 15000 },
      );
      const knowledge = heading.closest('section') as HTMLElement;
      expect(
        await within(knowledge).findByText(
          'Teknikken søker i dokumenter. Velg en dokumentsamling før du publiserer.',
          undefined,
          { timeout: 12000 },
        ),
      ).toBeTruthy();
    },
  );

  it(
    'says nothing in Kunnskap when the check finds no missing collection',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten/setup',
        withDraft(recommendedSpec().spec),
        checksSay([settingMissing]),
      );
      const heading = await screen.findByRole(
        'heading',
        { level: 2, name: 'Kunnskap' },
        { timeout: 15000 },
      );
      const knowledge = heading.closest('section') as HTMLElement;
      await waitFor(() => expect(within(knowledge).queryByRole('alert')).toBeNull());
      expect(within(knowledge).queryByText(/Velg en dokumentsamling/)).toBeNull();
    },
  );

  it(
    'lists the missing collection once on Publiser, in bokmål, linked to Oppsett › Kunnskap',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten/setup/publish',
        withDraft(recommendedSpec().spec),
        checksSay([flowSearches('retrieve@1', 'retrieve'), flowSearches('rerank@1', 'rerank')]),
      );
      const item = await screen.findByText(
        /Teknikken søker i dokumenter, men tjenesten har ingen dokumentsamling/,
        undefined,
        { timeout: 15000 },
      );
      const blockers = item.closest('ul') as HTMLElement;
      expect(within(blockers).getAllByText(/Teknikken søker i dokumenter/)).toHaveLength(1);
      expect(blockers.textContent).not.toMatch(english);
      const link = within(item.closest('li') as HTMLElement).getByRole('link', { name: /Gå dit/ });
      expect(link.getAttribute('href')).toBe('#/services/rapportassistenten/setup/sources');
    },
  );

  it(
    'links a technique problem on Publiser to Oppsett › Teknikk, not Avansert',
    { timeout: 30000 },
    async () => {
      await renderLive(
        '#/services/rapportassistenten/setup/publish',
        withDraft(recommendedSpec().spec),
        checksSay([settingMissing]),
      );
      const item = await screen.findByText(
        /Teknikken trenger et valg som ikke er gjort/,
        undefined,
        {
          timeout: 15000,
        },
      );
      const link = within(item.closest('li') as HTMLElement).getByRole('link', { name: /Gå dit/ });
      expect(link.getAttribute('href')).toBe('#/services/rapportassistenten/setup/way-of-working');
    },
  );
});
