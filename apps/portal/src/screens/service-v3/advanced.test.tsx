// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, type ApiClient } from '../../api';
import { exampleServices, mockFetch } from '../../mock';
import { FlagsOn } from '../../flags';
import { RightsProvider } from '../../Shell';
import { renderLive } from '../../test-utils';
import type { DefinitionWithHistory } from '../../types';
import { UseInService, writeServiceDraft } from '../stepflows/UseInService';
import { oneAtATime } from './step-composer';
import { agentRecipeStep } from './recipe-save';
import { recipeDefinition } from './step-flow';

const tenant = '999888777';

const flowVersion = {
  kind: 'StepFlow' as const,
  tenant,
  id: 'postsortering-flyt',
  version: 1,
  publishedBy: 'employee:ansattporten:kari',
  publishedAt: '2026-10-02T10:00:00Z',
  reason: 'Første versjon',
  definition: {
    apiVersion: 'genai/v1',
    kind: 'StepFlow',
    metadata: { tenant, id: 'postsortering-flyt', name: 'Postsortering', version: 1 },
    spec: {
      purpose: 'Sorter innkommende post',
      steps: [
        {
          id: 'sok',
          name: 'Søk selv',
          block: 'agent@1',
          input: { query: '{{input.query}}' },
          params: { variant: 'bundled', agent: { maxIterations: 4 } },
        },
        { id: 'sorter', name: 'Sorter', block: 'classify@1', input: { text: '{{input.query}}' } },
      ],
    },
  },
};

const postFlow: DefinitionWithHistory = {
  kind: 'StepFlow',
  tenant,
  id: 'postsortering-flyt',
  latest: flowVersion,
  versions: [flowVersion],
};

const flags = { flags: { tenant: { serviceV3: true as const } } };

const withFlow = { stepFlows: [postFlow], features: flags };

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

const menu = () => screen.getByRole('navigation', { name: 'Avanserte innstillinger' });

const openRecipeForm = async () => {
  await renderLive('#/services/rapportassistenten/advanced/how', { features: flags });
  fireEvent.click(await screen.findByRole('button', { name: 'Lagre som teknikk' }));
  return screen.findByRole('dialog');
};

describe('Avansert', () => {
  it('names a tool under Verktøy by what it does, with its id only as the second line', async () => {
    await renderLive('#/services/rapportassistenten/setup', { features: flags });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Legg til fra Katalog' }, { timeout: 15_000 }),
    );
    fireEvent.change(screen.getByPlaceholderText('Søk i Katalog'), { target: { value: 'arkiv' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Legg til arkiv.sok' }));
    window.location.hash = '#/services/rapportassistenten/advanced/tools';
    const title = await screen.findByText('Søk i saksarkivet', undefined, { timeout: 8000 });
    expect(title.closest('main')?.textContent).toContain('arkiv.sok');
    expect(screen.getByText('Søk i dokumentsamlingene')).toBeTruthy();
    expect(screen.queryByText(/datasett/i)).toBeNull();
    expect(screen.queryByText('arkiv.sok', { selector: 'strong, b, .item-name, h3' })).toBeNull();
  });

  it('lands on Teknikk and never redirects to another tab', async () => {
    await renderLive('#/services/rapportassistenten/advanced', { features: flags });
    expect(await screen.findByRole('heading', { level: 2, name: 'Teknikk' })).toBeTruthy();
    await waitFor(() =>
      expect(
        within(menu()).getByRole('link', { name: 'Teknikk' }).getAttribute('aria-current'),
      ).toBe('page'),
    );
    expect(window.location.hash).toBe('#/services/rapportassistenten/advanced');
  });

  it('names the model each phase calls under Teknikk instead of one model for the service', async () => {
    await renderLive('#/services/rapportassistenten/advanced', { features: flags });
    await screen.findByRole('heading', { level: 2, name: 'Teknikk' });
    const phases = await screen.findAllByText(/^Modell: /, undefined, { timeout: 12000 });
    expect(phases.length).toBeGreaterThan(1);
    expect(screen.queryByText(/^Som tjenesten/)).toBeNull();
  });

  it('lists Standard first under Varianter, with its model as the line under it', async () => {
    await renderLive('#/services/rapportassistenten/advanced/variants', { features: flags });
    const standard = await screen.findByText('Standard', undefined, { timeout: 12000 });
    const row = standard.closest('li') as HTMLElement;
    expect(row.textContent).not.toBe('Standard');
    expect(row.parentElement?.firstElementChild).toBe(row);
  });

  it('Risiko og sikkerhet has a control for where data may be processed', async () => {
    await renderLive('#/services/rapportassistenten/advanced/access', { features: flags });
    const control = await screen.findByRole('combobox', { name: 'Hvor data kan behandles' });
    expect(within(control).getAllByRole('option').length).toBe(3);
  });

  it('shows the other items as links in the submenu', async () => {
    await renderLive('#/services/rapportassistenten/advanced/how', { features: flags });
    await screen.findByRole('heading', { level: 2, name: 'Teknikk' });
    const links = within(menu())
      .getAllByRole('link')
      .map((a) => a.textContent);
    expect(links).toEqual([
      'Teknikk',
      'Instruksjoner',
      'Verktøy',
      'Varianter',
      'Minne',
      'Begrensninger',
      'Nøkler og kanaler',
      'Utgaver i bruk',
      'App og innlogging',
      'Risiko og sikkerhet',
      'Effektiv konfigurasjon',
    ]);
  });

  it('agent step settings come from the agent-loop schema with plain labels and no free key/value fields', async () => {
    await renderLive('#/services/postsortering/advanced/how', withFlow);
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    expect(await screen.findByLabelText(/^Flest runder/)).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Samlet' })).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Trinnvis' })).toBeTruthy();
    expect(screen.getByText('Innstillinger for agenten')).toBeTruthy();
    expect(screen.queryByText('Tjeneste som søker selv i steget')).toBeNull();
    expect(screen.queryByLabelText(/Nøkkel 1/)).toBeNull();
    expect(screen.queryByLabelText(/Verdi 1/)).toBeNull();
  });

  it('a step edit goes to the testutgave as a new flow version', async () => {
    await renderLive('#/services/postsortering/advanced/how', withFlow);
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Trinnvis' }));
    expect(
      await screen.findByText(/Lagret som versjon 2 av Postsortering i testutgaven/),
    ).toBeTruthy();
    fireEvent.click(within(menu()).getByRole('link', { name: 'Effektiv konfigurasjon' }));
    const yaml = await screen.findByLabelText('Konfigurasjonen som kjører i testutgaven');
    expect(yaml.textContent).toContain('postsortering-flyt@2');
  });

  it('a step edit on a service made from our own recipe goes to a flow of its own and leaves the recipe as it was', async () => {
    const recipeVersion = {
      ...flowVersion,
      definition: {
        ...flowVersion.definition,
        spec: {
          ...flowVersion.definition.spec,
          recipe: { title: { nb: 'Post', en: 'Post' }, summary: { nb: 'Post', en: 'Post' } },
        },
      },
    };
    await renderLive('#/services/postsortering/advanced/how', {
      stepFlows: [{ ...postFlow, latest: recipeVersion, versions: [recipeVersion] }],
      features: flags,
    });
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Trinnvis' }));
    expect(await screen.findByText(/Lagret som versjon 1 av/)).toBeTruthy();
    fireEvent.click(within(menu()).getByRole('link', { name: 'Effektiv konfigurasjon' }));
    const yaml = await screen.findByLabelText('Konfigurasjonen som kjører i testutgaven');
    expect(yaml.textContent).toContain('postsortering-flow@1');
    expect(yaml.textContent).not.toContain('postsortering-flyt@2');
  });

  it('keeps a step edit in the testutgave when the person leaves the service right after it', async () => {
    const urls = await renderLive('#/services/postsortering/advanced/how', withFlow);
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Trinnvis' }));
    window.location.hash = '#/services';
    await screen.findByRole('heading', { name: 'Tjenester', level: 1 }, { timeout: 12000 });
    await waitFor(
      () => expect(urls.filter((u) => /\/definitions$/.test(u)).length).toBeGreaterThan(0),
      { timeout: 12000 },
    );
    window.location.hash = '#/services/postsortering/advanced/config';
    const yaml = await screen.findByLabelText(
      'Konfigurasjonen som kjører i testutgaven',
      undefined,
      { timeout: 12000 },
    );
    await waitFor(() => expect(yaml.textContent).toContain('postsortering-flyt@2'), {
      timeout: 12000,
    });
  });

  it('a step edit made right before leaving goes to the service on the address, never to the id inside its definition', async () => {
    const found = exampleServices.find((d) => d.id === 'postsortering') as DefinitionWithHistory;
    const latest = found.latest.definition as { metadata: Record<string, unknown> };
    const misnamed = {
      ...found,
      latest: {
        ...found.latest,
        definition: { ...latest, metadata: { ...latest.metadata, id: 'ny-tjeneste' } },
      },
    };
    const writes: string[] = [];
    const urls = await renderLive(
      '#/services/postsortering/advanced/how',
      withFlow,
      (url, method) => {
        if (method !== 'GET') writes.push(url);
        return method === 'GET' && /\/definitions\/services\/postsortering$/.test(url)
          ? new Response(JSON.stringify(misnamed), {
              headers: { 'content-type': 'application/json' },
            })
          : undefined;
      },
    );
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Trinnvis' }));
    window.location.hash = '#/services';
    await screen.findByRole('heading', { name: 'Tjenester', level: 1 }, { timeout: 12000 });
    await waitFor(
      () => expect(writes.some((u) => /\/services\/postsortering\/draft$/.test(u))).toBe(true),
      { timeout: 12000 },
    );
    expect(urls.some((u) => /ny-tjeneste/.test(u))).toBe(false);
  });

  it('an edit to an old pinned version of a shared flow goes to a flow of its own and leaves the shared latest alone', async () => {
    const third = {
      ...flowVersion,
      version: 3,
      definition: {
        ...flowVersion.definition,
        metadata: { ...flowVersion.definition.metadata, version: 3 },
      },
    };
    await renderLive('#/services/postsortering/advanced/how', {
      stepFlows: [{ ...postFlow, latest: third, versions: [flowVersion, third] }],
      features: flags,
    });
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Trinnvis' }));
    expect(await screen.findByText(/Lagret som versjon 1 av/)).toBeTruthy();
    fireEvent.click(within(menu()).getByRole('link', { name: 'Effektiv konfigurasjon' }));
    const yaml = await screen.findByLabelText('Konfigurasjonen som kjører i testutgaven');
    expect(yaml.textContent).toContain('postsortering-flow@1');
    expect(yaml.textContent).not.toContain('postsortering-flyt@4');
  });

  it('offers no way to change, add, move or remove a step in the I bruk view', async () => {
    await renderLive('#/services/postsortering/advanced/how?edition=in-use', withFlow);
    fireEvent.click(await screen.findByRole('button', { name: /^Søk selv/ }));
    expect((screen.getByRole('radio', { name: 'Trinnvis' }) as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole('button', { name: /^Flytt / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Legg til steg etter/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fjern steget' })).toBeNull();
  });

  it('moves a step with Alt and the arrow keys', async () => {
    await renderLive('#/services/postsortering/advanced/how', withFlow);
    const handle = await screen.findByRole('button', { name: /Flytt Sorter/ });
    fireEvent.keyDown(handle, { key: 'ArrowUp', altKey: true });
    const steps = screen.getByRole('list', { name: 'Steg' });
    const names = within(steps)
      .getAllByRole('button', { expanded: false })
      .map((b) => b.querySelector('.v3-adv-step-name')?.textContent);
    expect(names).toEqual(['Sorter', 'Søk selv']);
    expect(screen.getByText(/Sorter er flyttet til plass 1/)).toBeTruthy();
  });

  it('says why steps cannot be moved for a way of working that is not step-based', async () => {
    await renderLive('#/services/rapportassistenten/advanced/how', { features: flags });
    expect(await screen.findByText('Fasene under er faste og kan ikke flyttes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Flytt / })).toBeNull();
  });

  it('offers no «Kjør steget», since a single step cannot run on its own', async () => {
    await renderLive('#/services/rapportassistenten/advanced/how', { features: flags });
    await screen.findByText('Fasene under er faste og kan ikke flyttes.');
    expect(screen.queryByRole('button', { name: 'Kjør steget' })).toBeNull();
  });

  it('Effektiv konfigurasjon shows the diff against I bruk', async () => {
    await renderLive('#/services/rapportassistenten/advanced/how', { features: flags });
    const rounds = await screen.findByLabelText(/^Flest runder/);
    fireEvent.change(rounds, { target: { value: '9' } });
    fireEvent.click(within(menu()).getByRole('link', { name: 'Effektiv konfigurasjon' }));
    fireEvent.click(await screen.findByRole('switch', { name: 'Vis endring mot I bruk' }));
    await waitFor(() => {
      const added = [...document.querySelectorAll('.v3-adv-yaml ins')].map((n) => {
        const line = n.parentElement?.cloneNode(true) as HTMLElement | undefined;
        line?.querySelectorAll('del').forEach((d) => d.remove());
        return line?.textContent;
      });
      expect(added.join(' ')).toContain('maxIterations: 9');
    });
    expect(document.querySelector('[data-op="change"], [data-op="add"]')).toBeTruthy();
  });

  it('«Lagre som teknikk» saves for our organisation without offering to share with everyone', async () => {
    const dialog = await openRecipeForm();
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(within(dialog).queryByText(/Alle virksomheter|Bare vi/)).toBeNull();
  });
});

describe('Utgaver i bruk', () => {
  it('an owner can promote and roll back from the new service page', async () => {
    const urls = await renderLive('#/services/rapportassistenten/advanced/environments', {
      features: {
        ...flags,
        environments: { initial: { rapportassistenten: { prod: { version: 1 }, test: {} } } },
      },
    });
    fireEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Ta i bruk utgaven test kjører' },
        { timeout: 12_000 },
      ),
    );
    expect(
      within(menu()).getByRole('link', { name: 'Utgaver i bruk' }).getAttribute('aria-current'),
    ).toBe('page');
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Testerne er fornøyde' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Ta i bruk' }));
    expect(await screen.findByText(/^Utgave \d+ er i bruk nå\.$/)).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Angre publisering (I bruk)' }));
    fireEvent.change(screen.getByLabelText('Begrunnelse'), {
      target: { value: 'Den nye svarer feil' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Angre publisering (I bruk)' }));
    expect(await screen.findByText(/^I bruk: utgave \d+ kjører nå\.$/)).toBeTruthy();
    expect(urls.some((u) => u.endsWith('/environments/prod/promote'))).toBe(true);
    expect(urls.some((u) => u.endsWith('/environments/prod/rollback'))).toBe(true);
  });

  it('sends the old Miljøer address to Avansert › Utgaver i bruk', async () => {
    await renderLive('#/services/rapportassistenten/environments', { features: flags });
    await waitFor(() =>
      expect(window.location.hash).toBe('#/services/rapportassistenten/advanced/environments'),
    );
  });
});

describe('auto-publishing step edits', () => {
  it('runs one publish at a time, in the order the edits came, even after a failure', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const queue = oneAtATime();
    const first = queue(async () => {
      order.push('first start');
      await held;
      order.push('first end');
      throw new Error('refused');
    });
    const second = queue(async () => {
      order.push('second');
    });
    release();
    await expect(first).rejects.toThrow();
    await second;
    expect(order).toEqual(['first start', 'first end', 'second']);
  });
});

describe('Lagre som teknikk', () => {
  const fill = () => {
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Søk og svar' } });
    fireEvent.change(screen.getByLabelText('Passer når'), {
      target: { value: 'Spørsmål om rapporter' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre teknikk' }));
  };

  it('opens as a dialog where the person is, without leaving the page', async () => {
    const dialog = await openRecipeForm();
    expect(within(dialog).getByRole('heading', { name: 'Lagre som teknikk' })).toBeTruthy();
    expect(window.location.hash).toBe('#/services/rapportassistenten/advanced/how');
  });

  it('moves focus to Navn when the form opens', async () => {
    await openRecipeForm();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Navn')));
  });

  it('says the recipe takes the instructions with the way of working, and leaves model, sources and keys', async () => {
    const dialog = await openRecipeForm();
    const takes = await within(dialog).findByText(/^Tar med stegene, instruksjonene/);
    expect(takes.textContent).toContain('Ikke med: modell, det den slår opp i og nøkler.');
    expect(takes.textContent).not.toMatch(/Ikke med:.*instruksjoner/);
  });

  it("carries the agent service's own instructions into the recipe's agent step", () => {
    const step = agentRecipeStep({ instructions: 'Svar kort.', maxIterations: 4 });
    expect(step.params.agent).toMatchObject({ instructions: 'Svar kort.', maxIterations: 4 });
  });

  it('a recipe saved for us is listed in Katalog as from us', async () => {
    await openRecipeForm();
    fill();
    const find = await screen.findByRole('link', { name: 'Se den i Katalog' });
    window.location.hash = find.getAttribute('href') ?? '';
    const card = (await screen.findByRole('heading', { name: 'Søk og svar' })).closest(
      'li',
    ) as HTMLElement;
    expect(within(card).getByText(/^Fra oss/)).toBeTruthy();
  });

  it('never saves a recipe under the id of a shared recipe', async () => {
    const published: string[] = [];
    await renderLive(
      '#/services/rapportassistenten/advanced/how',
      { features: flags },
      (url, method, init) => {
        if (method === 'POST' && /\/definitions$/.test(url))
          published.push(
            (JSON.parse(String(init?.body)) as { definition: { metadata: { id: string } } })
              .definition.metadata.id,
          );
        return undefined;
      },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Lagre som teknikk' }));
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Compare documents' } });
    fireEvent.change(screen.getByLabelText('Passer når'), { target: { value: 'Sammenligning' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre teknikk' }));
    await screen.findByRole('link', { name: 'Se den i Katalog' });
    expect(published).toHaveLength(1);
    expect(published[0]).not.toBe('compare-documents');
  });

  it('keeps the setting values the service has now as the recipe defaults', () => {
    const saved = recipeDefinition({
      tenant,
      id: 'kort',
      name: 'Kort',
      fits: 'Korte svar',
      steps: [],
      settings: {
        type: 'object',
        properties: { answerLength: { type: 'string', default: 'short' } },
      },
      values: { answerLength: 'long' },
    });
    expect(saved.spec.settings).toMatchObject({
      properties: { answerLength: { default: 'long' } },
    });
  });
});

describe('Bruk i en tjeneste', () => {
  const withDraft = () => {
    const base = createApiClient({ baseUrl: '', fetch: mockFetch(), token: () => 'kari' });
    return {
      ...base,
      services: async () => ({
        data: [
          ...(await base.services(tenant)).data,
          {
            id: 'utkasttjeneste',
            name: 'Utkasttjeneste',
            purpose: '',
            outputKind: 'answer',
            channels: [],
            latestVersion: null,
            status: 'active' as const,
            statusReason: null,
            lifecycle: 'active' as const,
            updatedAt: null,
            updatedBy: null,
            runsThisWeek: 0,
          },
        ],
      }),
    };
  };
  const useIn = (
    api: ApiClient,
    service: string,
    flow: Parameters<typeof UseInService>[0]['flow'] = {
      id: 'postruting',
      version: 2,
      name: 'Postruting',
    },
    v3 = true,
  ) =>
    render(
      <FlagsOn flags={v3 ? ['serviceV3'] : []}>
        <RightsProvider value={['manage-services']}>
          <UseInService
            api={api}
            tenant={tenant}
            flow={flow}
            service={service}
            onClose={() => undefined}
          />
        </RightsProvider>
      </FlagsOn>,
    );
  const brokenFlow = {
    id: 'postruting',
    version: 2,
    name: 'Postruting',
    input: [],
    steps: [
      {
        kind: 'block' as const,
        id: 'a',
        label: 'A',
        block: '',
        in: {},
        p: {},
        err: 'stop' as const,
      },
    ],
  };
  const strategyOf = (definition: Record<string, unknown>, id: string) => {
    const d = definition as { spec: { strategy: Record<string, unknown> } };
    return { ...d, spec: { ...d.spec, strategy: { ...d.spec.strategy, id } } };
  };

  it('says the way of working changes', async () => {
    useIn(withDraft(), 'rapportassistenten');
    expect(
      await screen.findByText(/Teknikken endres fra «.+» til «Fast arbeidsflyt»/),
    ).toBeTruthy();
  });

  it('lists services that are not published yet as such', async () => {
    useIn(withDraft(), 'rapportassistenten');
    await waitFor(() =>
      expect(screen.getAllByText('Utkasttjeneste (ikke publisert)').length).toBeGreaterThan(0),
    );
  });

  it('warns about the way of working from the open draft before the published definition', async () => {
    const base = withDraft();
    const published = (await base.getDefinition(tenant, 'Service', 'rapportassistenten')).latest;
    const api = {
      ...base,
      getDefinition: async () => ({
        latest: { ...published, definition: strategyOf(published.definition, 'step-flow') },
      }),
      quality: {
        ...base.quality,
        draft: async () => ({
          definition: published.definition as Record<string, unknown>,
          files: {},
          revision: 3,
        }),
      },
    } as unknown as ApiClient;
    useIn(api, 'rapportassistenten');
    expect(
      await screen.findByText(/Teknikken endres fra «.+» til «Fast arbeidsflyt»/),
    ).toBeTruthy();
  });

  it('names a service that is not published by its plain name once the flow is connected', async () => {
    const base = withDraft();
    const published = (await base.getDefinition(tenant, 'Service', 'rapportassistenten')).latest;
    const draft = {
      definition: published.definition as Record<string, unknown>,
      files: {},
      revision: 1,
      behind: false,
      conflicts: [],
    };
    const api = {
      ...base,
      getDefinition: async () => {
        throw new ApiError(404, undefined);
      },
      quality: {
        ...base.quality,
        draft: async () => draft,
        openDraft: async () => draft,
        saveDraft: async () => ({ revision: 2 }),
      },
    } as unknown as ApiClient;
    useIn(api, 'utkasttjeneste');
    await screen.findAllByText('Utkasttjeneste (ikke publisert)');
    fireEvent.click(screen.getByRole('button', { name: 'Koble til tjenesten' }));
    expect(await screen.findByText(/er koblet til Utkasttjeneste i et utkast/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Åpne Utkasttjeneste' })).toBeTruthy();
  });

  it('saves a service the API has not published as its first version', async () => {
    const base = withDraft();
    const published = (await base.getDefinition(tenant, 'Service', 'rapportassistenten')).latest;
    const saveDraft = vi.fn(async () => ({ revision: 2 }));
    const api = {
      ...base,
      getDefinition: async () => {
        throw new ApiError(404, undefined);
      },
      quality: {
        ...base.quality,
        openDraft: async () => ({
          definition: published.definition,
          files: {},
          revision: 1,
          behind: false,
          conflicts: [],
        }),
        saveDraft,
      },
    } as unknown as ApiClient;
    await writeServiceDraft(api, tenant, 'utkasttjeneste', () => ({}), 'Ny');
    const body = (
      saveDraft.mock.calls[0] as unknown as [
        string,
        string,
        { definition: { metadata: { version: number } }; revision: number },
      ]
    )[2];
    expect(body.definition.metadata.version).toBe(1);
    expect(body.revision).toBe(1);
  });

  it('blocks a flow with errors', async () => {
    const writes: string[] = [];
    const base = mockFetch();
    const fetch: typeof globalThis.fetch = (input, init) => {
      if (init?.method && init.method !== 'GET') writes.push(`${init.method} ${String(input)}`);
      return base(input, init);
    };
    useIn(
      createApiClient({ baseUrl: '', fetch, token: () => 'kari' }),
      'rapportassistenten',
      brokenFlow,
    );
    expect(await screen.findByText(/Arbeidsflyten har \d+ feil/)).toBeTruthy();
    const connect = screen.getByRole('button', { name: 'Koble til tjenesten' });
    expect(connect.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(connect);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(writes).toEqual([]);
  });

  it('with serviceV3 off, works as before: published services only, no way-of-working or error check', async () => {
    const getDraft = vi.fn();
    const base = withDraft();
    const api = { ...base, quality: { ...base.quality, draft: getDraft } } as unknown as ApiClient;
    useIn(api, 'rapportassistenten', brokenFlow, false);
    const connect = await screen.findByRole('button', { name: 'Koble til tjenesten' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.queryByText(/Utkasttjeneste/)).toBeNull();
    expect(screen.queryByText(/Teknikken endres/)).toBeNull();
    expect(screen.queryByText(/Arbeidsflyten har \d+ feil/)).toBeNull();
    expect(connect.getAttribute('aria-disabled')).toBeNull();
    expect(getDraft).not.toHaveBeenCalled();
  });
});
