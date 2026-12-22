// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient } from '../../api';
import type { PlaygroundRunRequest, PlaygroundSetup } from '../../api/playground';
import { examplePlaygroundOptions, exampleResult, formatKr } from '../../data/playground';
import { exampleModels } from '../../mock';
import { exampleQualitySetsFor } from '../../mock/quality-example';
import { judgeTokensFor, listCostPerAnswer, typicalTokensFor } from '../../model-cost';
import type { ServiceDefinition } from '../../data/service-definition';
import { translator } from '../../i18n';
import { renderLive } from '../../test-utils';
import type { ModelPrice, TimelineStep } from '../../types';
import { explainSteps, removedClaims } from './run-explain';
import { hasModelDetails, noticeRows } from './run-steps';
import { useTestQuestions } from './try-cases';
import { setupErrorText } from './try-refusal';
import { askTry } from './try-run';
import { differences } from './try-diff';
import type { DraftChange } from '../services/setup-diff';
import { tryStore, type TrySide } from './try-store';
import { playgroundHref } from './TryPane';

const definitionWith = (strategy: string) =>
  ({
    spec: { strategy: { id: strategy }, knowledge: { datasets: [{ dataset: 'digdir/kudos' }] } },
  }) as unknown as ServiceDefinition;
const agentWithSources = definitionWith('agent-loop');
const recipeWithSources = definitionWith('step-flow');

const withRuns = (runs: PlaygroundRunRequest[]) => ({
  features: { flags: { tenant: {} }, playground: { runs } },
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
  tryStore.clear();
});
afterEach(cleanup);

const shownRail = async () =>
  screen.findByRole('complementary', { name: 'Assistent' }, { timeout: 10000 });
const openRail = async () => {
  const opener = await waitFor(
    () =>
      screen.queryByRole('complementary', { name: 'Assistent' }) ??
      screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }),
    { timeout: 10000 },
  );
  if (opener.tagName !== 'ASIDE') fireEvent.click(opener);
  return shownRail();
};
const rail = openRail;
const questionChips = async () => {
  const region = await within(await rail()).findByRole(
    'region',
    { name: 'Mine testspørsmål' },
    { timeout: 10000 },
  );
  await waitFor(() => expect(region.querySelector('.v3-try-chip:not([data-new])')).not.toBeNull(), {
    timeout: 10000,
  });
  return [...region.querySelectorAll<HTMLElement>('.v3-try-chip:not([data-new]):not([data-more])')];
};
const firstChip = async () => (await questionChips())[0];

describe('Prøv', () => {
  it('a saved testspørsmål chip asks the testutgave in one click', { timeout: 30000 }, async () => {
    const runs: PlaygroundRunRequest[] = [];
    await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
    const chip = (await firstChip()) as HTMLElement;
    const question = chip.getAttribute('title') ?? '';
    fireEvent.click(chip);
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.input).toEqual({ text: question });
    expect(runs[0]?.setup.service?.version).toBe('draft');
    expect(runs[0]?.setup.service?.definition).toBeDefined();
    expect(runs[0]?.compareWith).toBeUndefined();
    const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
    await waitFor(() => expect(answer.textContent).toMatch(/kr/u));
  });

  it(
    '«Sammenlign med I bruk» shows two answers with cost on each meta line and no summed cost',
    { timeout: 30000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      fireEvent.click((await firstChip()) as HTMLElement);
      await waitFor(() => expect(runs).toHaveLength(1));
      expect(runs[0]?.setup.service?.version).toBe('draft');
      expect(typeof runs[0]?.compareWith?.service?.version).toBe('number');
      const inUse = await within(await rail()).findByRole('region', { name: 'I bruk' });
      const test = within(await rail()).getByRole('region', { name: 'Testutgave' });
      await waitFor(() => {
        expect(inUse.querySelector('.v3-run-meta')?.textContent).toMatch(/kr/u);
        expect(test.querySelector('.v3-run-meta')?.textContent).toMatch(/kr/u);
      });
      expect(within(await rail()).queryByText(/^Begge svar/u)).toBeNull();
    },
  );

  it(
    '«Se stegene» under an answer opens the drawer on Steg, with the model by its catalogue name',
    { timeout: 30000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
      fireEvent.click((await firstChip()) as HTMLElement);
      fireEvent.click(
        await within(await rail()).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 }),
      );
      const drawer = await rail();
      expect(await within(drawer).findByRole('tab', { name: 'Steg', selected: true })).toBeTruthy();
      const trace = await within(drawer).findByRole('list', { name: 'Steg' });
      expect(within(drawer).getByRole('heading', { name: /^Svar / })).toBeTruthy();
      expect(trace.textContent).toMatch(/Borealis 27B/u);
      expect(trace.textContent).not.toMatch(/Borealis-27B/u);
      fireEvent.click(within(drawer).getByRole('tab', { name: 'Forklar' }));
      expect(
        await within(drawer).findByRole('list', { name: 'Slik kom svaret fram' }),
      ).toBeTruthy();
    },
  );

  it(
    '«Tilbake til Prøv» leaves the steps and the answer is still there',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click((await firstChip()) as HTMLElement);
      fireEvent.click(
        await within(await rail()).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 }),
      );
      fireEvent.click(
        await within(await rail()).findByRole('button', { name: 'Tilbake til Prøv' }),
      );
      expect(await within(await rail()).findByRole('article', { name: 'Svar' })).toBeTruthy();
      expect(within(await rail()).getByRole('button', { name: 'Se stegene' })).toBeTruthy();
    },
  );

  it(
    'in compare each answer has its own «Se stegene» named by its edition',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      fireEvent.click((await firstChip()) as HTMLElement);
      const inUse = await within(await rail()).findByRole('region', { name: 'I bruk' });
      const test = within(await rail()).getByRole('region', { name: 'Testutgave' });
      expect(
        await within(inUse).findByRole(
          'button',
          { name: 'Se stegene for I bruk' },
          { timeout: 10000 },
        ),
      ).toBeTruthy();
      expect(
        await within(test).findByRole('button', { name: 'Se stegene for Testutgave' }),
      ).toBeTruthy();
    },
  );

  it(
    '«Kjør alle» prices every edition the run starts, judge calls included',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      const runAll = () =>
        within(document.body).findByRole(
          'link',
          { name: /^Kjør alle \d+ testspørsmål \(ca\./u },
          { timeout: 10000 },
        );
      const link = await runAll();
      const count = Number(/Kjør alle (\d+)/u.exec(link.textContent ?? '')?.[1]);
      const price = exampleModels.find((m) => m.id === 'aivar/borealis-27b')?.price as ModelPrice;
      const judge = exampleModels.find((m) => m.id === 'aivar/nora-70b')?.price as ModelPrice;
      const tokens = typicalTokensFor(agentWithSources);
      const perCase =
        listCostPerAnswer(price, tokens) + listCostPerAnswer(judge, judgeTokensFor(tokens));
      expect(link.textContent).toContain(`(ca. ${formatKr(perCase * count)})`);
      fireEvent.change(
        await screen.findByRole('textbox', { name: 'Instruksjoner' }, { timeout: 10000 }),
        { target: { value: 'Svar kort.' } },
      );
      await waitFor(async () =>
        expect((await runAll()).textContent).toContain(`(ca. ${formatKr(2 * perCase * count)})`),
      );
    },
  );

  it(
    'answers made before a change are marked «Laget før endringen»',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click((await firstChip()) as HTMLElement);
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      await within(answer).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 });
      expect(within(answer).queryByText('Laget før endringen')).toBeNull();
      fireEvent.change(
        await screen.findByRole('textbox', { name: 'Instruksjoner' }, { timeout: 10000 }),
        { target: { value: 'Svar kort.' } },
      );
      expect(
        await within(await rail()).findByText('Laget før endringen', {}, { timeout: 10000 }),
      ).toBeTruthy();
      expect(within(await rail()).getByRole('note').textContent).toBe(
        'Svarene under ble laget før siste endring.',
      );
    },
  );

  it(
    'an answer that matches the current setup again is not marked as made before the change',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click((await firstChip()) as HTMLElement);
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      await within(answer).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 });
      const box = (await screen.findByRole(
        'textbox',
        { name: 'Instruksjoner' },
        { timeout: 10000 },
      )) as HTMLTextAreaElement;
      const original = box.value;
      fireEvent.change(box, { target: { value: 'Svar kort.' } });
      await within(await rail()).findByText('Laget før endringen', {}, { timeout: 10000 });
      fireEvent.change(box, { target: { value: original } });
      await waitFor(() => expect(within(answer).queryByText('Laget før endringen')).toBeNull());
    },
  );

  it(
    'the explanation of a compared answer does not change after a later change',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      fireEvent.click((await firstChip()) as HTMLElement);
      fireEvent.click(
        await within(await rail()).findByRole(
          'button',
          { name: 'Forklar forskjellen' },
          { timeout: 10000 },
        ),
      );
      const list = () =>
        within(screen.getByRole('complementary')).getByRole('list', {
          name: 'Forklar forskjellen',
        });
      const before = list().textContent;
      fireEvent.change(
        await screen.findByRole('textbox', { name: 'Instruksjoner' }, { timeout: 10000 }),
        { target: { value: 'Svar med høyst én setning.' } },
      );
      await within(await rail()).findByText('Laget før endringen', {}, { timeout: 10000 });
      expect(list().textContent).toBe(before);
    },
  );

  it(
    'the steps name the answer step «Skriv svaret», leave the search note unnumbered, and mark a trace from before a change',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.change(
        await within(await rail()).findByRole('textbox', { name: 'Spørsmål til tjenesten' }),
        { target: { value: 'Hva sier evalueringene om digital veiledning?' } },
      );
      fireEvent.click(within(await rail()).getByRole('button', { name: 'Send' }));
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      await within(answer).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 });
      expect(answer.querySelector('ol li')).not.toBeNull();
      for (const cite of answer.querySelectorAll('.v3-run-cite'))
        expect(cite.previousSibling?.textContent ?? '').not.toMatch(/\s$/u);
      expect(within(await rail()).queryAllByText('Testutgave')).toHaveLength(1);
      fireEvent.click(within(answer).getByRole('button', { name: 'Se stegene' }));
      const trace = await within(await rail()).findByRole('list', { name: 'Steg' });
      const heads = [...trace.querySelectorAll('.v3-steps-head strong')].map((h) => h.textContent);
      expect(heads).toContain('Søkemerknad');
      expect(heads.filter((h) => /^\d+ Skriv svaret$/u.test(h ?? ''))).toHaveLength(1);
      fireEvent.change(
        await screen.findByRole('textbox', { name: 'Instruksjoner' }, { timeout: 10000 }),
        { target: { value: 'Svar kort.' } },
      );
      expect(
        await within(await rail()).findByText('Laget før endringen', {}, { timeout: 10000 }),
      ).toBeTruthy();
    },
  );

  it(
    '«Prøv i testutgaven» is not offered on a run that was made in the testutgave',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click((await firstChip()) as HTMLElement);
      fireEvent.click(
        await within(await rail()).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 }),
      );
      fireEvent.click(await within(await rail()).findByRole('tab', { name: 'Forklar' }));
      await within(await rail()).findByRole('list', { name: 'Slik kom svaret fram' });
      expect(
        within(await rail()).queryByRole('button', { name: /^Prøv i testutgaven/u }),
      ).toBeNull();
    },
  );

  it('the «Forklar forskjellen» list sits below its button', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', withRuns([]));
    fireEvent.click(
      await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
    );
    fireEvent.click((await firstChip()) as HTMLElement);
    const button = await within(await rail()).findByRole(
      'button',
      { name: 'Forklar forskjellen' },
      { timeout: 10000 },
    );
    fireEvent.click(button);
    const list = within(await rail()).getByRole('list', { name: 'Forklar forskjellen' });
    expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it(
    'each citation marker is a button named «Kilde N: title» that moves focus to its source under the answer',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      await firstChip();
      fireEvent.click(
        (await questionChips()).find((b) => /digital veiledning/u.test(b.title)) as HTMLElement,
      );
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      const marker = await within(answer).findByRole(
        'button',
        { name: /^Kilde 2: /u },
        { timeout: 10000 },
      );
      const title = (marker.getAttribute('aria-label') ?? '').replace(/^Kilde 2: /u, '');
      expect(within(answer).getByText('Kilder')).toBeTruthy();
      fireEvent.click(marker);
      expect(document.activeElement?.tagName).toBe('LI');
      expect(document.activeElement?.textContent).toContain(title);
    },
  );

  it(
    'in I bruk, Prøv asks I bruk and every answer shows which edition answered',
    { timeout: 30000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup?edition=in-use', withRuns(runs));
      await openRail();
      fireEvent.click((await firstChip()) as HTMLElement);
      await waitFor(() => expect(runs).toHaveLength(1));
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      expect(within(answer).getByText('I bruk')).toBeTruthy();
    },
  );

  it('a test question button is named by the question alone', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', withRuns([]));
    const chip = (await firstChip()) as HTMLElement;
    expect(within(await rail()).getByRole('button', { name: chip.title })).toBe(chip);
  });

  it(
    'the rail lists the questions of the test set Kvalitet runs, so the counts agree',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      const runAll = await within(await rail()).findByRole(
        'link',
        { name: /^Kjør alle \d+ testspørsmål/u },
        { timeout: 10000 },
      );
      const total = Number(/Kjør alle (\d+)/u.exec(runAll.textContent ?? '')?.[1]);
      const shown = (await questionChips()).length;
      const more = within(await rail()).queryByRole('button', { name: /^\d+ til$/u });
      expect(shown + Number(/\d+/u.exec(more?.textContent ?? '0')?.[0])).toBe(total);
    },
  );

  it(
    'in I bruk, answers from the testutgave are marked «Fra testutgaven»',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click((await firstChip()) as HTMLElement);
      await within(await rail()).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 });
      window.location.hash = '#/services/rapportassistenten/setup?edition=in-use';
      await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull());
      await openRail();
      expect(
        await within(await rail()).findByText('Fra testutgaven', {}, { timeout: 10000 }),
      ).toBeTruthy();
    },
  );

  it(
    'the previous answer to the same question stays under a rerun',
    { timeout: 30000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
      const chip = (await firstChip()) as HTMLElement;
      fireEvent.click(chip);
      await within(await rail()).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 });
      fireEvent.click(chip);
      await waitFor(() => expect(runs).toHaveLength(2));
      expect(
        await within(await rail()).findByText(
          'Forrige svar på samme spørsmål',
          {},
          { timeout: 10000 },
        ),
      ).toBeTruthy();
    },
  );
});

describe('Prøv composer', () => {
  it('Enter sends the question and Shift+Enter keeps writing', { timeout: 30000 }, async () => {
    const runs: PlaygroundRunRequest[] = [];
    await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
    const box = await within(await rail()).findByRole('textbox', {
      name: 'Spørsmål til tjenesten',
    });
    fireEvent.change(box, { target: { value: 'Hva er fristen?' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(runs).toHaveLength(0);
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]?.input).toEqual({ text: 'Hva er fristen?' });
  });

  it('sends nothing more while an answer is on its way', { timeout: 30000 }, async () => {
    const runs: PlaygroundRunRequest[] = [];
    await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
    const box = await within(await rail()).findByRole('textbox', {
      name: 'Spørsmål til tjenesten',
    });
    fireEvent.change(box, { target: { value: 'Hva er fristen?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.change(box, { target: { value: 'Hvem kan søke?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(runs).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(runs).toHaveLength(1);
  });

  it('a new service opens the rail on Prøv', { timeout: 30000 }, async () => {
    await renderLive('#/services/new?start=blank', withRuns([]));
    expect(
      await within(await rail()).findByRole(
        'tab',
        { name: 'Prøv tjenesten', selected: true },
        { timeout: 10000 },
      ),
    ).toBeTruthy();
  });

  it(
    'a service without testspørsmål says in one line how to add one',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]), (url) =>
        /\/test-sets$/u.test(new URL(url, 'http://x').pathname)
          ? Response.json({ data: [] })
          : undefined,
      );
      expect(
        await within(await rail()).findByText(
          'Ingen ennå. Send et spørsmål, eller legg det til med Nytt.',
          {},
          { timeout: 10000 },
        ),
      ).toBeTruthy();
    },
  );
});

describe('comparing when a model is refused', () => {
  const edition = (model: string) => ({
    definition: { spec: { model: { primary: model }, output: { kind: 'text' } } },
    version: 'draft' as const,
  });

  it('shows the refusal only in the refused column and still answers from I bruk', async () => {
    const calls: unknown[] = [];
    const api = {
      playground: {
        runStream: async (
          _tenant: string,
          body: { compareWith?: unknown },
          onEvent: (event: unknown) => void,
        ) => {
          calls.push(body);
          if (body.compareWith)
            throw new ApiError(403, { title: 'refused', status: 403, setup: 'setup' } as never);
          onEvent({
            event: 'result',
            setup: 'setup',
            result: { runId: 'r1', text: 'Svar fra I bruk', steps: [], timeMs: 1, costNok: 0 },
          });
        },
      },
    } as unknown as ApiClient;
    const key = 'tenant/refused';
    await askTry({
      api,
      tenant: 'tenant',
      id: 'refused',
      key,
      question: 'Hva er fristen?',
      primary: 'test',
      primaryEdition: edition('foundry-openai/gpt-4.1') as never,
      compareWith: { ...edition('ai-gateway/borealis-27b'), version: 3 } as never,
      failedText: 'Fikk ikke svar.',
      refusedText: (model) => `${model} kan ikke prøves her.`,
      setupErrorText: () => '',
    });
    const answer = tryStore.read(key).answers[0];
    expect(calls).toHaveLength(2);
    expect(answer?.sides.test).toMatchObject({
      status: 'failed',
      refused: true,
      error: 'foundry-openai/gpt-4.1 kan ikke prøves her.',
    });
    expect(answer?.sides.inUse).toMatchObject({ status: 'done', text: 'Svar fra I bruk' });
    expect(answer?.sides.inUse?.error).toBeUndefined();
  });

  it('names the setting only on the side the refusal is about, and still answers from the other', async () => {
    const compared = async (path: string) => {
      const calls: { compareWith?: unknown }[] = [];
      const api = {
        playground: {
          runStream: async (
            _tenant: string,
            body: { compareWith?: unknown },
            onEvent: (event: unknown) => void,
          ) => {
            calls.push(body);
            if (body.compareWith)
              throw new ApiError(422, {
                title: 'Invalid setup',
                status: 422,
                errors: [{ path, message: 'Required' }],
              } as never);
            onEvent({
              event: 'result',
              setup: 'setup',
              result: { runId: 'r1', text: 'Svar', steps: [], timeMs: 1, costNok: 0 },
            });
          },
        },
      } as unknown as ApiClient;
      const key = `tenant/${path}`;
      await askTry({
        api,
        tenant: 'tenant',
        id: 'compared',
        key,
        question: 'Hva er fristen?',
        primary: 'test',
        primaryEdition: edition('m') as never,
        compareWith: { ...edition('m'), version: 3 } as never,
        failedText: 'Fikk ikke svar.',
        setupErrorText: (errors) => setupErrorText(errors, translator('nb')),
      });
      expect(calls).toHaveLength(2);
      return tryStore.read(key).answers[0]?.sides;
    };

    const second = await compared('compareWith.spec.model.primary');
    expect(second?.inUse).toMatchObject({ status: 'failed', error: 'Modell: Må fylles ut.' });
    expect(second?.test).toMatchObject({ status: 'done', text: 'Svar' });
    const first = await compared('setup.spec.model.primary');
    expect(first?.test).toMatchObject({ status: 'failed', error: 'Modell: Må fylles ut.' });
    expect(first?.inUse).toMatchObject({ status: 'done', text: 'Svar' });
  });
});

describe('a run the playground refuses with 422', () => {
  const invalid = {
    type: 'about:blank',
    title: 'Invalid setup',
    status: 422,
    errors: [
      {
        path: 'setup.spec.purpose',
        message: 'Too small: expected string to have >=1 characters',
      },
    ],
  };

  const askedWith = async (
    runStream: (onEvent: (event: unknown) => void) => void,
    language: 'nb' | 'en' = 'nb',
  ) => {
    const key = 'tenant/invalid';
    tryStore.clear();
    await askTry({
      api: {
        playground: {
          runStream: async (_tenant: string, _body: unknown, onEvent: (event: unknown) => void) =>
            runStream(onEvent),
        },
      } as unknown as ApiClient,
      tenant: 'tenant',
      id: 'invalid',
      key,
      question: 'Hva er fristen?',
      primary: 'test',
      primaryEdition: {
        definition: { spec: { model: { primary: 'm' }, output: { kind: 'text' } } },
        version: 'draft',
      } as never,
      failedText: 'Fikk ikke svar.',
      setupErrorText: (errors) => setupErrorText(errors, translator(language)),
    });
    return tryStore.read(key).answers[0]?.sides.test;
  };
  const refusedWith = (problem: object) => () => {
    throw new ApiError(422, problem as never);
  };

  it('names the setting to fix in bokmål and English, never only the English title', async () => {
    expect(await askedWith(refusedWith(invalid))).toMatchObject({
      status: 'failed',
      error: 'Formål og målgruppe: Må fylles ut.',
    });
    expect((await askedWith(refusedWith(invalid), 'en'))?.error).toBe(
      'Purpose and audience: This field is required.',
    );
  });

  it('names the setting to fix when the refusal comes as a failed event', async () => {
    const side = await askedWith((onEvent) =>
      onEvent({ event: 'failed', setup: 'setup', problem: invalid }),
    );
    expect(side?.error).toBe('Formål og målgruppe: Må fylles ut.');
  });

  const said = (errors: { path: string; message: string }[], language: 'nb' | 'en' = 'nb') =>
    setupErrorText(errors, translator(language));

  it('names the part to fix, never the English message of the API, when it has no wording for it', () => {
    const unknown = [{ path: 'setup.spec.model.primary', message: 'unknown model foundry/x' }];
    expect(said(unknown)).toBe('Noe i delen «Modell» passer ikke med dette oppsettet.');
    expect(said(unknown, 'en')).toBe('Something in the “Model” part does not fit this setup.');
  });

  it('names the document collection that is not available, under Kunnskap', () => {
    const message =
      'Dokumentsamlingen a/b finnes ikke, eller virksomheten har ikke tilgang til den.';
    expect(said([{ path: 'compareWith.datasets[0]', message }])).toBe(`Kunnskap: ${message}`);
  });

  it('writes each setting to fix as its own sentence, once', () => {
    const model = { path: 'setup.spec.model.primary', message: 'Required' };
    expect(said([model, model, { path: 'setup.spec.purpose', message: 'Required' }])).toBe(
      'Modell: Må fylles ut. Formål og målgruppe: Må fylles ut.',
    );
  });

  it('says it got no answer when the refusal names no setting', async () => {
    expect((await askedWith(refusedWith({ ...invalid, errors: [] })))?.error).toBe(
      'Fikk ikke svar.',
    );
  });

  it('keeps the title of an outdated version, which is already in the language of the reader', async () => {
    const outdated = {
      ...invalid,
      type: 'urn:genai:problem:definition-outdated',
      title: 'Versjon 1 passer ikke lenger.',
    };
    expect((await askedWith(refusedWith(outdated)))?.error).toBe('Versjon 1 passer ikke lenger.');
  });
});

describe('saving a testspørsmål', () => {
  it('refuses to save while the test sets are loading, so no second set is made', async () => {
    const createTestSet = vi.fn();
    const addCase = vi.fn();
    const api = {
      quality: {
        testSets: () => new Promise(() => undefined),
        createTestSet,
        addCase,
      },
    } as unknown as ApiClient;
    const { result } = renderHook(() => useTestQuestions(api, '999888777', 'ka', true));
    expect(result.current.state.status).toBe('loading');
    await expect(
      result.current.add({
        question: 'Hva er fristen?',
        expected: 'Svarer med fristen',
        setName: 'Testspørsmål',
        setReason: 'Ny',
        caseReason: () => 'Ny',
      }),
    ).rejects.toThrow();
    expect(createTestSet).not.toHaveBeenCalled();
    expect(addCase).not.toHaveBeenCalled();
  });
});

describe('saving two testspørsmål quickly', () => {
  it('makes one test set and adds both questions to it', async () => {
    let release: (set: { id: string; name: string }) => void = () => undefined;
    const createTestSet = vi.fn(
      () => new Promise<{ id: string; name: string }>((resolve) => (release = resolve)),
    );
    const added: string[] = [];
    const api = {
      quality: {
        testSets: async () => [],
        cases: async () => [],
        createTestSet,
        addCase: async (_tenant: string, set: string) => {
          added.push(set);
        },
      },
    } as unknown as ApiClient;
    const { result } = renderHook(() => useTestQuestions(api, '999888777', 'ka', true));
    await waitFor(() => expect(result.current.state.status).toBe('ready'));
    const save = (question: string) =>
      result.current.add({
        question,
        expected: 'Svarer',
        setName: 'Testspørsmål',
        setReason: 'Ny',
        caseReason: () => 'Ny',
      });
    const first = save('Hva er fristen?');
    const second = save('Hvem kan søke?');
    release({ id: 'ka-testsporsmal', name: 'Testspørsmål' });
    await Promise.all([first, second]);
    expect(createTestSet).toHaveBeenCalledTimes(1);
    expect(added).toEqual(['ka-testsporsmal', 'ka-testsporsmal']);
  });
});

describe('Prøv answers', () => {
  it(
    'an answer whose tool gave a figure draws it under the answer, with its table',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      const box = await within(await rail()).findByRole('textbox', {
        name: 'Spørsmål til tjenesten',
      });
      await firstChip();
      fireEvent.change(box, {
        target: { value: 'Hvilke virksomheter ligger under DFD, ifølge statens organisering?' },
      });
      fireEvent.keyDown(box, { key: 'Enter' });
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      const figure = await within(answer).findByRole(
        'figure',
        { name: 'Virksomheter under Digitaliserings- og forvaltningsdepartementet' },
        { timeout: 10000 },
      );
      fireEvent.click(within(figure).getByRole('radio', { name: 'Tabell' }));
      const table = within(figure).getByRole('table');
      expect(within(table).getByRole('cell', { name: 'Digitaliseringsdirektoratet' })).toBeTruthy();
      expect(within(table).getByRole('cell', { name: '991825827' })).toBeTruthy();
      expect(within(figure).getByText(/Kilde:/u)).toBeTruthy();
    },
  );

  it(
    'an answer to a question that is already a testspørsmål offers no «Lagre som testspørsmål»',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.click((await firstChip()) as HTMLElement);
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      await within(answer).findByRole('button', { name: 'Se stegene' }, { timeout: 10000 });
      expect(within(answer).queryByRole('button', { name: 'Lagre som testspørsmål' })).toBeNull();
      expect(within(answer).queryByText('Lagret som testspørsmål')).toBeNull();
    },
  );

  it(
    'an answer to a new question offers «Lagre som testspørsmål»',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      const box = await within(await rail()).findByRole('textbox', {
        name: 'Spørsmål til tjenesten',
      });
      await firstChip();
      fireEvent.change(box, { target: { value: 'Hva er fristen for klage?' } });
      fireEvent.keyDown(box, { key: 'Enter' });
      const answer = await within(await rail()).findByRole('article', { name: 'Svar' });
      expect(
        await within(answer).findByRole(
          'button',
          { name: 'Lagre som testspørsmål' },
          { timeout: 10000 },
        ),
      ).toBeTruthy();
    },
  );

  it(
    '«Sammenlign med I bruk» names what differs in the testutgave, not only the model',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup', withRuns([]));
      fireEvent.change(
        await screen.findByRole('textbox', { name: 'Instruksjoner' }, { timeout: 10000 }),
        { target: { value: 'Svar kort.' } },
      );
      await screen.findByText(/endring(er)? ikke publisert/u, {}, { timeout: 10000 });
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      expect(
        await screen.findByText(/^\d+ endring(er)?: .*Instruksjoner/u, {}, { timeout: 10000 }),
      ).toBeTruthy();
    },
  );

  it(
    'compare columns name the model by its catalogue name and «Forklar forskjellen» says when the answers are the same',
    { timeout: 30000 },
    async () => {
      const runs: PlaygroundRunRequest[] = [];
      await renderLive('#/services/rapportassistenten/setup', withRuns(runs));
      fireEvent.click(
        await within(await rail()).findByRole('switch', { name: 'Sammenlign med I bruk' }),
      );
      fireEvent.click((await firstChip()) as HTMLElement);
      const inUse = await within(await rail()).findByRole('region', { name: 'I bruk' });
      await waitFor(() =>
        expect(inUse.querySelector('.v3-try-column-label')?.textContent).toBe(
          'I bruk · Borealis 27B',
        ),
      );
      fireEvent.click(
        await within(await rail()).findByRole(
          'button',
          { name: 'Forklar forskjellen' },
          { timeout: 10000 },
        ),
      );
      expect(within(await rail()).getByText('Svarene er like.')).toBeTruthy();
    },
  );
});

describe('Sporing', () => {
  const t = translator('nb');

  it('names skipped documents in plain words and never names one outside the access', () => {
    const rows = noticeRows(
      [
        ['Skannet.pdf', 'no_text'],
        ['Budsjett.xlsx', 'unsupported_type'],
        ['Personalsak 2023.docx', 'outside_access'],
        ['Notat.docx', 'Utenfor tilgangen til tjenesten'],
      ],
      t,
    );
    expect(rows).toEqual([
      ['Skannet.pdf', 'Dokumentet har ingen tekst'],
      ['Budsjett.xlsx', 'Filtypen kan ikke søkes i'],
      ['2 dokumenter utenfor tilgangen til tjenesten', ''],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/Personalsak|Notat/u);
  });
});

describe('Modellkall', () => {
  const model = (s: Partial<TimelineStep>): TimelineStep => ({
    id: 'm1',
    type: 'model',
    title: 'Modellkall',
    summary: 'Borealis 27B · 4 120 inn, 350 ut',
    at: 0,
    blocks: [],
    ...s,
  });

  it('offers «Vis detaljer» only when there is more than the line above', () => {
    expect(
      hasModelDetails(model({ blocks: [{ kind: 'kv', rows: [['Modell', 'Borealis']] }] })),
    ).toBe(false);
    expect(
      hasModelDetails(
        model({ blocks: [{ kind: 'answer', text: 'Borealis 27B · 4 120 inn, 350 ut' }] }),
      ),
    ).toBe(false);
    expect(
      hasModelDetails(model({ blocks: [{ kind: 'answer', text: 'Fristen er 1. mai.' }] })),
    ).toBe(true);
    expect(hasModelDetails(model({ raw: { prompt: 'x' } }))).toBe(true);
  });
});

describe('Forklar', () => {
  const t = translator('nb');
  const step = (s: Partial<TimelineStep> & Pick<TimelineStep, 'id' | 'type'>): TimelineStep => ({
    title: '',
    summary: '',
    at: 0,
    blocks: [],
    ...s,
  });

  it('links a source check that removed claims to Kildekrav and marks it as deciding', () => {
    const lines = explainSteps(
      [
        step({ id: 's1', type: 'search' }),
        step({ id: 'g1', type: 'guard', title: 'Kildesjekk', summary: '1 påstand fjernet' }),
        step({ id: 'm1', type: 'model', model: 'Opus' }),
      ],
      t,
      { routeId: 'kudos', edition: 'test', modelName: (id) => id },
    );
    const guard = lines.find((l) => l.text.startsWith('Kildesjekk'));
    expect(guard?.deciding).toBe(true);
    expect(guard?.link?.href).toBe('#/services/kudos/advanced/config');
    expect(lines.at(-1)?.text).toBe('Skriv svaret: Opus.');
  });

  it('a router or planner call is named as planning, never as writing the answer', () => {
    const lines = explainSteps(
      [
        step({ id: 'm1', type: 'model', model: 'GPT-5.4 Mini', role: 'planner' }),
        step({ id: 'g1', type: 'guard', title: 'Garanti', summary: 'Holdt tilbake' }),
      ],
      t,
      { routeId: 'kudos', edition: 'test', modelName: (id) => id },
    );
    expect(lines.map((l) => l.text)).toContain('Planla søket med GPT-5.4 Mini.');
    expect(lines.some((l) => l.text.startsWith('Skriv svaret'))).toBe(false);
  });

  it('a checker call is named as checking the claims, never as writing the answer', () => {
    const lines = explainSteps(
      [
        step({ id: 'm1', type: 'model', model: 'Opus' }),
        step({ id: 'm2', type: 'model', model: 'GPT-5.4 Mini', role: 'checker' }),
      ],
      t,
      { routeId: 'kudos', edition: 'test', modelName: (id) => id },
    );
    expect(lines.map((l) => l.text)).toEqual(
      expect.arrayContaining(['Skriv svaret: Opus.', 'Kontrollerte påstandene med GPT-5.4 Mini.']),
    );
    expect(lines.filter((l) => l.text.startsWith('Skriv svaret'))).toHaveLength(1);
  });

  it('says in plain words how many documents were skipped and why, never naming one', () => {
    const lines = explainSteps(
      [
        step({
          id: 'n1',
          type: 'searchnote',
          title: 'Søkemerknad',
          summary: '3 dokumenter hoppet over',
          warning: true,
          blocks: [
            {
              kind: 'list',
              items: [
                ['Skannet.pdf', 'no_text'],
                ['Budsjett.xlsx', 'unsupported_type'],
                ['Personalsak 2023.docx', 'outside_access'],
              ],
            },
          ],
        }),
      ],
      t,
      { routeId: 'kudos', edition: 'test', modelName: (id) => id },
    );
    expect(lines[0]?.text).toBe(
      '3 dokumenter ble hoppet over: uten tekst, feil filtype, utenfor tilgangen.',
    );
    expect(JSON.stringify(lines)).not.toMatch(/Personalsak|Skannet|Budsjett/u);
  });

  it('lists sentences the source check took back', () => {
    expect(removedClaims('A er sant. B er sant.', 'A er sant.')).toEqual(['B er sant.']);
    expect(removedClaims(undefined, 'A.')).toEqual([]);
  });
});

describe('Prøv mock answers', () => {
  const t = translator('nb');
  const options = {
    ...examplePlaygroundOptions,
    models: [
      ...examplePlaygroundOptions.models,
      {
        id: 'aivar/nora-70b',
        name: 'Nora 70B',
        dataLocation: 'norway' as const,
        status: 'allowed' as const,
        price: { inputPerThousand: 0.0238, outputPerThousand: 0.119 },
      },
    ],
  };
  const setup = (model: string, strategy = 'agent-loop', instructions = ''): PlaygroundSetup => ({
    service: {
      id: 'rapportassistenten',
      version: 'draft',
      definition: { spec: { strategy: { id: strategy, config: { instructions } } } },
    },
    model,
    datasets: ['digdir/kudos'],
    skills: [],
    blocks: [],
    output: 'text',
  });
  const ask = (model: string, text: string, strategy?: string) =>
    exampleResult(options, setup(model, strategy), { text });
  const questions = [
    'Hva sier evalueringene om tilsyn med barnehager?',
    'Hvilke svakheter har klagebehandlingen?',
    'Hvilke anbefalinger ble gitt om internkontroll?',
    'Hva er hovedfunnene om sykefravær?',
    'Hvor mange tilsyn hadde vi i 2025?',
    'Hvordan går det med arkivet?',
  ];

  it('answers different questions differently and never pastes the question', () => {
    const texts = questions.map((q) => ask('aivar/borealis-27b', q).text ?? '');
    expect(new Set(texts).size).toBe(texts.length);
    texts.forEach((text, i) => {
      const asked = (questions[i] ?? '').replace(/[?.!]$/u, '').toLowerCase();
      expect(text.toLowerCase()).not.toContain(asked);
      expect(text.charAt(0)).toBe(text.charAt(0).toUpperCase());
    });
    expect(ask('aivar/borealis-27b', questions[1] ?? '').text).toBe(texts[1]);
  });

  it('each model counts tokens its own way, and a run costs the list price of its own tokens', () => {
    const question = questions[0] ?? '';
    const borealis = ask('aivar/borealis-27b', question);
    const nora = ask('aivar/nora-70b', question);
    expect(nora.tokensIn).not.toBe(borealis.tokensIn);
    for (const [run, price] of [
      [borealis, { inputPerThousand: 0.0119, outputPerThousand: 0.0952 }],
      [nora, { inputPerThousand: 0.0238, outputPerThousand: 0.119 }],
    ] as const)
      expect(run.costNok).toBeCloseTo(
        listCostPerAnswer(price, { input: run.tokensIn, output: run.tokensOut }),
        10,
      );
  });

  it('a mock run lands within 10 % of the estimate for its way of working', () => {
    const prices: Record<string, ModelPrice> = {
      'aivar/borealis-27b': { inputPerThousand: 0.0119, outputPerThousand: 0.0952 },
      'aivar/nora-70b': { inputPerThousand: 0.0238, outputPerThousand: 0.119 },
      'aivar/qwen3-8': { inputPerThousand: 0.0076, outputPerThousand: 0.0459 },
    };
    const off: string[] = [];
    for (const [strategy, definition] of [
      ['agent-loop', agentWithSources],
      ['step-flow', recipeWithSources],
    ] as const) {
      for (const question of questions)
        for (const [model, price] of Object.entries(prices)) {
          const estimate = listCostPerAnswer(price, typicalTokensFor(definition));
          const run = ask(model, question, strategy);
          const own = listCostPerAnswer(price, { input: run.tokensIn, output: run.tokensOut });
          if (Math.abs(own - estimate) / estimate >= 0.1)
            off.push(`${strategy} ${model} ${question}`);
        }
    }
    expect(off).toEqual([]);
  });

  it('models word the same answer slightly differently', () => {
    const question = questions[1] ?? '';
    expect(ask('aivar/nora-70b', question).text).not.toBe(ask('aivar/borealis-27b', question).text);
  });

  it('a length rule in the instructions shortens the answer', () => {
    const question = questions[1] ?? '';
    const plain = exampleResult(options, setup('aivar/borealis-27b'), { text: question });
    const ruled = exampleResult(
      options,
      setup('aivar/borealis-27b', 'agent-loop', 'Svar med høyst én setning.'),
      { text: question },
    );
    expect(ruled.text).not.toBe(plain.text);
    expect(ruled.text?.split(/(?<=[\p{L}\]]\.)\s+/u)).toHaveLength(1);
  });

  it('agent round 2 searches its own query and finds other documents, and each assessment is a priced model call', () => {
    const steps = ask('aivar/borealis-27b', questions[1] ?? '').steps ?? [];
    const searches = steps.filter((s) => s.type === 'search');
    const hits = searches.map((s) =>
      (s.raw as { hits: { id: string }[] }).hits.map((h) => h.id).join(),
    );
    expect(searches).toHaveLength(2);
    expect((searches[0]?.raw as { query: string }).query).not.toBe(
      (searches[1]?.raw as { query: string }).query,
    );
    expect(hits[0]).not.toBe(hits[1]);
    for (const assess of steps.filter((s) => s.type === 'assess')) {
      expect(assess.model).toBe('Borealis 27B');
      expect(assess.tokens).toBeGreaterThan(0);
      const rows = assess.blocks.find((b) => b.kind === 'kv')?.rows ?? [];
      expect(rows.map(([k]) => k)).toEqual(['Tokens', 'Kostnad']);
    }
  });

  it('Forklar follows the order of Steg, and a search shows its query once', () => {
    const steps = ask('aivar/borealis-27b', questions[1] ?? '').steps ?? [];
    const lines = explainSteps(steps, t, {
      routeId: 'rapportassistenten',
      edition: 'test',
      modelName: (id) => id,
    }).map((l) => l.text);
    const kinds = lines.map((l) =>
      l.startsWith('Planla')
        ? 'plan'
        : l.startsWith('Søkte')
          ? 'search'
          : l.startsWith('Leste')
            ? 'read'
            : l.startsWith('Grunnlaget')
              ? 'assess'
              : l.startsWith('Skriv svaret')
                ? 'model'
                : l.startsWith('Ranger treff')
                  ? 'rank'
                  : 'other',
    );
    expect(kinds).toEqual([
      'plan',
      'search',
      'rank',
      'read',
      'assess',
      'search',
      'rank',
      'read',
      'assess',
      'model',
    ]);
    for (const search of steps.filter((s) => s.type === 'search')) {
      const query = (search.raw as { query: string }).query;
      const shown = [search.summary, ...search.blocks.map((b) => b.text ?? '')].join(' ');
      expect(shown.split(query)).toHaveLength(2);
    }
  });

  it('evaluation questions cite evaluation reports, and different questions cite different pages', () => {
    const asked = [
      'Hva sier evalueringene om klagebehandlingen?',
      'Hva sier evalueringene om tilsyn?',
      'Hvilke svakheter fant evalueringen av internkontrollen?',
    ];
    const cited = asked.map((q) => ask('aivar/borealis-27b', q).sources);
    for (const sources of cited) {
      expect(sources.length).toBeGreaterThan(0);
      for (const s of sources) expect(s.title).toMatch(/evaluering/iu);
    }
    const page = (s: { title?: string; position?: number }) => `${s.title}:${s.position}`;
    expect(new Set(cited.map((sources) => page(sources[0] ?? {}))).size).toBe(asked.length);
    const everywhere = cited
      .flat()
      .map(page)
      .filter((p) => cited.every((sources) => sources.map(page).includes(p)));
    expect(everywhere).toEqual([]);
  });

  it('a bigger model is slower, and an agent run with two searches costs more than a one-search recipe', () => {
    const question = questions[0] ?? '';
    const borealis = ask('aivar/borealis-27b', question);
    expect(ask('aivar/nora-70b', question).timeMs).toBeGreaterThan(borealis.timeMs);
    expect(ask('aivar/qwen3-8', question).timeMs).toBeLessThan(borealis.timeMs);
    const recipe = ask('aivar/borealis-27b', question, 'step-flow');
    expect(recipe.steps?.filter((s) => s.type === 'search')).toHaveLength(1);
    expect(borealis.steps?.filter((s) => s.type === 'search')).toHaveLength(2);
    expect(borealis.costNok ?? 0).toBeGreaterThan(recipe.costNok ?? 0);
  });

  it('planning tokens vary with the question', () => {
    const plan = (q: string) =>
      ask('aivar/borealis-27b', q).steps?.find((s) => s.type === 'plan')?.tokens;
    expect(plan(questions[0] ?? '')).not.toBe(plan(questions[1] ?? ''));
  });

  it('judge calls count their own tokens, which vary with what they judge', () => {
    const judged = ask('aivar/borealis-27b', questions[1] ?? '')
      .steps?.filter((s) => s.type === 'assess')
      .map((s) => s.tokens);
    expect(new Set(judged).size).toBe(judged?.length);
  });

  it('search queries keep the key terms of the question, and the answer addresses them', () => {
    const run = ask(
      'aivar/borealis-27b',
      'Hva sier evalueringene om digitalisering i små kommuner?',
    );
    const first = run.steps?.find((s) => s.type === 'search');
    expect((first?.raw as { query: string }).query).toBe(
      'digitalisering små kommuner evalueringer',
    );
    expect(run.text).toMatch(/digitalisering/iu);
    expect(run.text).toMatch(/små kommuner/iu);
    expect(ask('aivar/borealis-27b', 'Hva sier rapportene om arkivplanen?').text).toMatch(
      /^Dokumentene sier lite om arkivplanen\./u,
    );
  });

  it('a search lists raw hits, and «Ranger treff» holds the relevance with evaluation reports on top for evaluation questions', () => {
    for (const question of [
      'Hva sier evalueringene om klagebehandlingen?',
      'Hva sier evalueringene om digital veiledning?',
      'Hvilke anbefalinger gir evalueringene om tilskudd?',
    ]) {
      const steps = ask('aivar/borealis-27b', question).steps ?? [];
      for (const search of steps.filter((s) => s.type === 'search'))
        expect(JSON.stringify(search.blocks)).not.toMatch(/relevans/u);
      for (const rank of steps.filter((s) => s.type === 'rank')) {
        const titles = (rank.blocks[0]?.items ?? []).map((x) => (Array.isArray(x) ? x[0] : x));
        expect(new Set(titles).size).toBe(titles.length);
        expect(titles[0]).toMatch(/evaluering/iu);
      }
    }
  });

  it('two citations in one answer never cite the same page', () => {
    for (const question of [...questions, 'Hva sier evalueringene om tilsyn?']) {
      const sources = ask('aivar/borealis-27b', question).sources;
      const pages = sources.map((s) => `${s.title}:${s.position}`);
      expect(new Set(pages).size).toBe(pages.length);
    }
  });

  it('the steps take exactly the time the answer took', () => {
    for (const strategy of ['agent-loop', 'step-flow', 'single-call']) {
      const run = ask('aivar/borealis-27b', questions[2] ?? '', strategy);
      const sum = (run.steps ?? []).reduce((total, s) => total + (s.durationSeconds ?? 0), 0);
      expect(Math.abs(sum * 1000 - run.timeMs)).toBeLessThan(60);
    }
  });

  it('a recipe is traced by its own steps, and Forklar lists the same steps', () => {
    const run = ask('aivar/borealis-27b', questions[1] ?? '', 'step-flow');
    const shown = (run.steps ?? []).filter((s) => s.type !== 'trigger' && s.type !== 'result');
    expect(shown.map((s) => s.type)).toEqual(['search', 'rank', 'model', 'deliver']);
    const lines = explainSteps(run.steps ?? [], t, {
      routeId: 'rapportassistenten',
      edition: 'test',
      modelName: (id) => id,
    }).map((l) => l.text);
    expect(lines[0]).toMatch(/^Søkte etter «.+»: \d+ treff\.$/u);
    expect(lines.some((l) => l.startsWith('Ranger treff:'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Skriv svaret:'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Lever svar med kilder:'))).toBe(true);
  });

  it('an agent run is traced in rounds, Forklar names its planning call, and hits are sorted by relevance', () => {
    const run = ask('aivar/borealis-27b', questions[3] ?? '');
    const steps = run.steps ?? [];
    expect([...new Set(steps.map((s) => s.iteration).filter((n) => n !== undefined))]).toEqual([
      1, 2,
    ]);
    const lines = explainSteps(steps, t, {
      routeId: 'rapportassistenten',
      edition: 'test',
      modelName: (id) => id,
    });
    expect(lines[0]?.text).toBe('Planla søket med Borealis 27B.');
    expect(lines.filter((l) => l.text.startsWith('Søkte etter'))).toHaveLength(2);
    const hits = steps.find((s) => s.type === 'rank')?.blocks.find((b) => b.kind === 'list');
    expect(hits?.label).toBe('Etter rangering (relevans 0 til 1)');
    const scores = (hits?.items ?? []).map((x) =>
      Number(
        String(Array.isArray(x) ? x[1] : '')
          .replace(/[^\d,]/gu, '')
          .replace(',', '.'),
      ),
    );
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it('Rapportassistenten has no off-topic test questions', () => {
    const inputs = exampleQualitySetsFor('rapportassistenten').flatMap((set) =>
      set.cases.map((c) => c.input),
    );
    expect(
      inputs.filter((q) => /vedtak|dikt|oversett|pressemelding|regjeringen/iu.test(q)),
    ).toEqual([]);
  });
});

describe('Forklar forskjellen', () => {
  const t = translator('nb');
  const format = {
    kr: (n: number) => `${n.toFixed(2)} kr`,
    seconds: (ms: number) => `${ms / 1000} s`,
  };
  const side = (
    edition: 'test' | 'inUse',
    text: string,
    model: string,
    costNok = 0.1,
    timeMs = 3000,
  ): TrySide => ({
    edition,
    status: 'done',
    text,
    steps: [],
    model,
    result: {
      runId: edition,
      sources: [],
      searchNotes: [],
      timeMs,
      tokensIn: 0,
      tokensOut: 0,
      costNok,
      dataLocation: null,
    },
  });

  it('names the model and the length when the answers differ', () => {
    const lines = differences(
      side('inUse', 'Fristen er tre uker fra vedtaket.', 'Borealis'),
      side('test', 'Fristen er tre uker.', 'Qwen'),
      t,
      (id) => id,
      format,
    );
    expect(lines).toEqual([
      'Modell: Borealis i I bruk, Qwen i testutgaven.',
      'Testutgaven svarte kortere: 4 mot 6 ord.',
    ]);
  });

  it('says «Svarene er like.» only when text, cost and time are all close', () => {
    expect(
      differences(side('inUse', 'Ja.', 'A'), side('test', 'Ja.', 'A'), t, (id) => id, format),
    ).toEqual(['Svarene er like.']);
    expect(
      differences(
        side('inUse', 'Ja.', 'A', 0.05),
        side('test', 'Ja.', 'A', 0.25),
        t,
        (id) => id,
        format,
      ),
    ).toEqual(['Samme tekst.', 'Testutgaven kostet 0.25 kr mot 0.05 kr.']);
  });

  it('never says one edition cost more when both costs print the same', () => {
    expect(
      differences(
        side('inUse', 'Ja.', 'A', 0.016),
        side('test', 'Ja.', 'A', 0.024),
        t,
        (id) => id,
        format,
      ),
    ).toEqual(['Svarene er like.']);
  });

  it('names every changed area that can change the answer, not only the model', () => {
    const changes = [
      { topic: 'model', before: 'A', after: 'B' },
      { topic: 'instructions' },
      { topic: 'gate', subject: 'g1' },
    ] as unknown as DraftChange[];
    expect(
      differences(
        side('inUse', 'Ja.', 'A'),
        side('test', 'Nei, aldri.', 'B'),
        t,
        (id) => id,
        format,
        changes,
      ).slice(0, 2),
    ).toEqual([
      'Modell: A i I bruk, B i testutgaven.',
      'Testutgaven har også endret instruksjonene.',
    ]);
    expect(
      differences(side('inUse', 'Ja.', 'A'), side('test', 'Ja.', 'A'), t, (id) => id, format, [
        { topic: 'instructions' },
      ] as unknown as DraftChange[]),
    ).toEqual(['Svarene er like.', 'Testutgaven har endret instruksjonene.']);
  });
});

describe('Åpne i Prøveområdet', () => {
  it('links to the Playground with the service and the edition being viewed', () => {
    expect(playgroundHref('rapportassistenten', 'test')).toBe(
      '#/playground?service=rapportassistenten&edition=test',
    );
    expect(playgroundHref('rapportassistenten', 'inUse')).toBe(
      '#/playground?service=rapportassistenten&edition=live',
    );
  });

  it('links Prøv to Prøveområdet', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', withRuns([]));
    const link = await within(await openRail()).findByRole('link', {
      name: 'Åpne i Prøveområdet',
    });
    expect(link.getAttribute('href')).toBe('#/playground?service=rapportassistenten&edition=test');
  });
});
