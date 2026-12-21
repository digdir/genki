// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari, renderLive } from '../../test-utils';
import type { ApiClient } from '../../api';
import type { PlaygroundRunRequest } from '../../api/playground';
import type { PlaygroundMockOptions } from '../../mock/playground';
import { friendlyName, saveRecommendedDraft } from './new-draft';
import { forgetChosenEditions } from './ServiceV3Page';
import { forgetSetupNotices } from './SetupV3';
import { withToday } from './setup-instructions';

interface SavedDraft {
  definition: {
    metadata: { name: string };
    spec: {
      purpose: string;
      strategy: {
        id: string;
        config: { flow?: string; languageInstructions?: Record<string, string> };
      };
      audience?: string[];
      riskClass?: string;
      riskConfirmation?: unknown;
    };
  };
}

const flagsOn = (riskStep = false, playground: PlaygroundMockOptions = {}) => ({
  features: { flags: { tenant: { techniques: true as const, riskStep } }, playground },
});

const start = async (
  flagsHeld?: Promise<void>,
  riskStep = false,
  playground?: PlaygroundMockOptions,
) => {
  const base = mockFetch(undefined, undefined, undefined, undefined, flagsOn(riskStep, playground));
  const saved: SavedDraft[] = [];
  const writes: string[] = [];
  const published: SavedDraft[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') writes.push(`${method} ${url}`);
    if (/\/draft$/.test(url) && method === 'PUT')
      saved.push(JSON.parse(String(init?.body)) as SavedDraft);
    if (/\/definitions$/.test(url) && method === 'POST')
      published.push(JSON.parse(String(init?.body)) as SavedDraft);
    if (/\/me\/flags$/.test(url)) await flagsHeld;
    return base(input, init);
  };
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = '#/services/new';
  render(<App auth={auth} fetch={fetch} live />);
  return { saved, writes, published };
};

const onSetup = () =>
  waitFor(() => expect(window.location.hash).toMatch(/^#\/services\/[^/?]+\/setup$/), {
    timeout: 10_000,
  });

const newDraft = async (riskStep = false, playground?: PlaygroundMockOptions) => {
  const run = await start(undefined, riskStep, playground);
  await onSetup();
  await screen.findByRole('textbox', { name: 'Navn' }, { timeout: 10_000 });
  return run;
};

const tryFromHeader = async () => {
  const head = document.querySelector('.v3-head') as HTMLElement;
  fireEvent.click(await within(head).findByRole('button', { name: 'Prøv tjenesten' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Spørsmål til tjenesten' }), {
    target: { value: 'Hva kan du hjelpe med?' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  return head;
};

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => undefined;
  window.matchMedia ??= (media: string) =>
    ({
      matches: false,
      media,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  forgetChosenEditions();
  forgetSetupNotices();
});

describe('a new service in v3', { timeout: 30_000 }, () => {
  it('Ny tjeneste opens Oppsett of a new draft', async () => {
    const { saved } = await start();
    await onSetup();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.definition.spec.strategy.config.flow).toMatch(/^answer-briefly-with-sources@/);
    expect(await screen.findByRole('tab', { name: 'Oppsett', selected: true })).toBeTruthy();
  });

  it('Ny tjeneste saves one draft when the flags arrive late', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { saved } = await start(held);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(saved).toHaveLength(0);
    release();
    await onSetup();
    expect(saved).toHaveLength(1);
  });

  it('a new draft gets a friendly name nobody else has', async () => {
    const { saved } = await newDraft();
    const name = saved[0]?.definition.metadata.name ?? '';
    expect(name).toMatch(/^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u);
    expect((screen.getByRole('textbox', { name: 'Navn' }) as HTMLInputElement).value).toBe(name);
    expect(friendlyName('nb', new Set(['rolig rev']), () => 0)).not.toBe('Rolig Rev');
    expect(friendlyName('en', new Set(), () => 0)).toBe('Calm Fox');
    const everyName = new Set<string>();
    for (const first of [
      'Rolig',
      'Kvikk',
      'Lun',
      'Klok',
      'Modig',
      'Flittig',
      'Vennlig',
      'Nysgjerrig',
      'Stødig',
      'Lys',
    ])
      for (const last of [
        'Rev',
        'Ugle',
        'Oter',
        'Bever',
        'Elg',
        'Lunde',
        'Ekorn',
        'Hare',
        'Gaupe',
        'Måke',
      ])
        everyName.add(`${first} ${last}`.toLowerCase());
    expect(friendlyName('nb', everyName, () => 0)).toBe('Rolig Rev 2');
  });

  it("a new draft's Oppsett is a form without Endre, with Navn and Språk and no Formål", async () => {
    await newDraft();
    const about = document.getElementById('omrade-purpose') as HTMLElement;
    expect(within(about).getByRole('textbox', { name: 'Navn' })).toBeTruthy();
    expect(within(about).getByRole('group', { name: /^Språk/ })).toBeTruthy();
    expect(within(about).queryByRole('textbox', { name: /^Formål/ })).toBeNull();
    expect(within(about).queryByText('Brukere')).toBeNull();
    expect(within(about).queryByText('Risiko')).toBeNull();
    expect(screen.queryAllByRole('button', { name: /^Endre/ })).toHaveLength(0);
    expect(await screen.findByRole('button', { name: 'Bytt modell' })).toBeTruthy();
  });

  it('Oppsett offers no Historikk before the first publish, since there is no Logg to open', async () => {
    await newDraft();
    await screen.findByRole('textbox', { name: /^Egne instruksjoner/ });
    expect(screen.queryByRole('link', { name: 'Historikk' })).toBeNull();
  });

  it('Oppsett has no side panel and no Kildekrav section', async () => {
    await newDraft();
    expect(document.querySelector('.v3-setup .v3-layout-side')).toBeNull();
    expect(screen.queryByText('På denne siden')).toBeNull();
    expect(screen.queryByText('Andre steder')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Kildekrav' })).toBeNull();
  });

  it("the built-in step instruction is shown read-only and never saved as the service's own", async () => {
    const { saved } = await newDraft();
    const own = (await screen.findByRole('textbox', {
      name: /^Egne instruksjoner/,
    })) as HTMLTextAreaElement;
    expect(own.value).toBe('');
    const builtIn = screen.getByText(/^Kommer i tillegg til standardinstruksen/);
    expect(builtIn.closest('details')?.open).toBe(false);
    fireEvent.change(own, { target: { value: 'Svar på bokmål.' } });
    await waitFor(() => expect(saved.length).toBeGreaterThan(1), { timeout: 5000 });
    const last = saved.at(-1)?.definition.spec.strategy.config.languageInstructions ?? {};
    expect(Object.values(last).join('\n')).toBe('Svar på bokmål.');
  });

  it("fills {date} with the date in Norwegian time, the way the step's prompt does", () => {
    expect(withToday('is {date} (Norwegian time).', new Date('2026-12-08T23:30:00Z'))).toBe(
      'is 9. desember 2026 (Norwegian time).',
    );
  });

  it("the built-in step instruction says what it does in plain words, and shows the text with today's date", async () => {
    await newDraft();
    await screen.findByRole('textbox', { name: /^Egne instruksjoner/ });
    const fold = screen
      .getByText(/^Kommer i tillegg til standardinstruksen/)
      .closest('details') as HTMLElement;
    expect(
      within(fold).getByText(
        'Skriver et svar med kildehenvisninger fra grunnlaget. Modellen får vite dagens dato.',
      ),
    ).toBeTruthy();
    expect(fold.textContent).not.toContain('Answer the question');
    fireEvent.click(within(fold).getByRole('button', { name: 'Se teksten modellen får' }));
    expect(fold.textContent).not.toContain('{date}');
    expect(fold.textContent).toContain(withToday('{date}', new Date()));
  });

  const loadFile = (name: string, text: string) =>
    fireEvent.change(screen.getByTestId('instructions-file'), {
      target: { files: [new File([text], name, { type: 'text/plain' })] },
    });

  const ownText = async () =>
    (
      (await screen.findByRole('textbox', {
        name: /^Egne instruksjoner/,
      })) as HTMLTextAreaElement
    ).value;

  it('Last opp fil fills empty own instructions from a .md file at once, and «Angre» takes it back', async () => {
    await newDraft();
    await ownText();
    loadFile('instrukser.md', '# Rolle\nSvar kort.');
    await waitFor(async () => expect(await ownText()).toBe('# Rolle\nSvar kort.'));
    fireEvent.click(screen.getByRole('button', { name: 'Angre' }));
    await waitFor(async () => expect(await ownText()).toBe(''));
    expect(screen.getByRole('button', { name: 'Last opp fil' })).toBeTruthy();
  });

  it('Last opp fil over existing own instructions asks «Erstatt» or «Avbryt» first', async () => {
    await newDraft();
    fireEvent.change(await screen.findByRole('textbox', { name: /^Egne instruksjoner/ }), {
      target: { value: 'Svar på bokmål.' },
    });
    loadFile('ny.txt', 'Svar på nynorsk.');
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    expect(await ownText()).toBe('Svar på bokmål.');
    loadFile('ny.txt', 'Svar på nynorsk.');
    fireEvent.click(await screen.findByRole('button', { name: 'Erstatt teksten med ny.txt' }));
    await waitFor(async () => expect(await ownText()).toBe('Svar på nynorsk.'));
  });

  it('Last opp fil takes only .txt and .md files', async () => {
    await newDraft();
    await ownText();
    loadFile('svar.docx', 'binary');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await ownText()).toBe('');
    expect(screen.queryByRole('button', { name: /^Erstatt/ })).toBeNull();
  });

  it('Spør on Instruksjoner starts improving the text only once there is some', async () => {
    const { writes } = await newDraft();
    const ask = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Spør om Instruksjoner' }));
    await ownText();
    ask();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(writes.filter((w) => /assistant/.test(w))).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Lukk' }));
    fireEvent.change(screen.getByRole('textbox', { name: /^Egne instruksjoner/ }), {
      target: { value: 'Svar på bokmål.' },
    });
    ask();
    await waitFor(() => expect(writes.filter((w) => /assistant/.test(w))).toHaveLength(1));
  });

  it("an owner's instructions survive choosing a technique", async () => {
    const { saved } = await newDraft();
    const own = (await screen.findByRole('textbox', {
      name: /^Egne instruksjoner/,
    })) as HTMLTextAreaElement;
    fireEvent.change(own, { target: { value: 'Svar kort og høflig.' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Bytt teknikk' }, { timeout: 8000 }));
    const dialog = await screen.findByRole('dialog', { name: 'Bytt teknikk' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /^AgentDigdir/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Bruk denne' }));
    await waitFor(
      () =>
        expect(JSON.stringify(saved.at(-1)?.definition.spec.strategy)).toMatch(
          /"flow":"[^"]*agent/,
        ),
      { timeout: 8000 },
    );
    const strategy = saved.at(-1)?.definition.spec.strategy;
    expect(Object.values(strategy?.config.languageInstructions ?? {})).toContain(
      'Svar kort og høflig.',
    );
    const section = document.getElementById('omrade-instructions') as HTMLElement;
    const after = within(section).getByRole('textbox', {
      name: /^Egne instruksjoner/,
    }) as HTMLTextAreaElement;
    expect(after.value).toBe('Svar kort og høflig.');
  });

  it('an accepted Spør rewrite changes the instructions the owner sees', async () => {
    const { saved } = await newDraft();
    const section = document.getElementById('omrade-instructions') as HTMLElement;
    const own = (await within(section).findByRole('textbox', {
      name: /^Egne instruksjoner/,
    })) as HTMLTextAreaElement;
    fireEvent.change(own, { target: { value: 'Svar kort og høflig.' } });
    const opener = await waitFor(
      () =>
        screen.queryByRole('complementary') ??
        screen.getByRole('button', { name: 'Prøv tjenesten eller få hjelp' }),
      { timeout: 10000 },
    );
    if (opener.tagName !== 'ASIDE') fireEvent.click(opener);
    const rail = await screen.findByRole('complementary', {}, { timeout: 10000 });
    fireEvent.click(within(rail).getByRole('tab', { name: 'Hjelp med oppsettet' }));
    fireEvent.click(await within(rail).findByRole('button', { name: 'Forbedre instruksjonene' }));
    const card = await within(rail).findByRole(
      'article',
      { name: 'Forslag: Instruksjoner' },
      { timeout: 10000 },
    );
    fireEvent.click(within(card).getByRole('button', { name: 'Bruk' }));
    const improved = 'Svar kort og høflig.\n\nNår du er usikker, si det. Ikke gjett.';
    await waitFor(() => expect(own.value).toBe(improved));
    await waitFor(
      () =>
        expect(
          Object.values(saved.at(-1)?.definition.spec.strategy.config.languageInstructions ?? {}),
        ).toContain(improved),
      { timeout: 5000 },
    );
    expect(JSON.stringify(saved.at(-1)?.definition.spec.strategy.config)).not.toContain(
      '"instructions"',
    );
  });

  it('the way of working says what it does by default in one closed fold-out, «Leser høyst 6 utdrag»', async () => {
    await newDraft();
    const summary = await screen.findByText('Dette gjør den som standard', undefined, {
      timeout: 8000,
    });
    const fold = summary.closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(within(fold).getByText('Leser høyst')).toBeTruthy();
    expect(within(fold).getByText('6 utdrag')).toBeTruthy();
    expect(within(fold).queryByText('Flest kilder i grunnlaget')).toBeNull();
  });

  it('Kvalitet is hidden until the service is published', async () => {
    await newDraft();
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent);
    expect(tabs).toContain('Oppsett');
    expect(tabs).not.toContain('Kvalitet');
  });

  it('opening Publiser makes no draft change', async () => {
    const { writes } = await newDraft();
    const before = writes.length;
    window.location.hash = window.location.hash.replace(/\/setup$/, '/setup/publish');
    await screen.findByRole('heading', { name: 'Hvem er tjenesten for' }, { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(writes.slice(before).filter((w) => /\/draft$/.test(w))).toEqual([]);
  });

  it('a new minimal service publishes with no risk step while the risk step is off', async () => {
    const { published } = await newDraft();
    window.location.hash = window.location.hash.replace(/\/setup$/, '/setup/publish');
    const reason = await screen.findByRole(
      'textbox',
      { name: 'Hvorfor publiserer du?' },
      { timeout: 8000 },
    );
    expect(screen.queryByRole('heading', { name: 'Risikonivå' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Minimal risiko' })).toBeNull();
    expect(screen.queryByText(/risikonivå/i)).toBeNull();
    fireEvent.change(reason, { target: { value: 'Første utgave av tjenesten' } });
    const publish = screen.getAllByRole('button', { name: 'Publiser' }).at(-1) as HTMLElement;
    await waitFor(() => expect(publish.getAttribute('aria-disabled')).toBeNull(), {
      timeout: 8000,
    });
    fireEvent.click(publish);
    await waitFor(() => expect(published).toHaveLength(1), { timeout: 8000 });
    expect(published[0]?.definition.spec.riskClass).toBe('minimal');
    expect(published[0]?.definition.spec.riskConfirmation).toBeUndefined();
  });

  it('the publish step asks who the service is for and the risk level while the risk step is on', async () => {
    const { saved } = await newDraft(true);
    window.location.hash = window.location.hash.replace(/\/setup$/, '/setup/publish');
    const audience = await screen.findByRole(
      'group',
      { name: 'Hvem er tjenesten for' },
      { timeout: 8000 },
    );
    fireEvent.click(within(audience).getByRole('radio', { name: 'Ansatte i virksomheten' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'Begrenset risiko' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Bekreft risikonivå' }));
    await waitFor(
      () => {
        const spec = saved.at(-1)?.definition.spec;
        expect(spec?.audience).toEqual(['employees']);
        expect(spec?.riskClass).toBe('limited');
        expect(spec?.riskConfirmation).toBeTruthy();
      },
      { timeout: 5000 },
    );
  });

  it('the v3 publish step shows the risk level once while the risk step is on', async () => {
    await newDraft(true);
    window.location.hash = window.location.hash.replace(/\/setup$/, '/setup/publish');
    fireEvent.click(
      await screen.findByRole('radio', { name: 'Begrenset risiko' }, { timeout: 8000 }),
    );
    await screen.findByRole('button', { name: 'Bekreft risikonivå' }, { timeout: 8000 });
    const section = document.getElementById('v3-publish-risk')?.closest('section') as HTMLElement;
    expect(within(section).getAllByText('Begrenset risiko')).toHaveLength(1);
    expect(
      within(section)
        .queryAllByRole('radio')
        .filter((radio) => radio.getAttribute('name') !== 'v3-publish-audience'),
    ).toHaveLength(0);
  });

  it('a new draft with no Formål can be tried, and the header then leads to Gå til publisering', async () => {
    const runs: PlaygroundRunRequest[] = [];
    await newDraft(false, { runs });
    const head = await tryFromHeader();
    expect(
      await within(head).findByRole('link', { name: 'Gå til publisering' }, { timeout: 8000 }),
    ).toBeTruthy();
    const sent = runs[0]?.setup.service?.definition as SavedDraft['definition'] | undefined;
    expect(sent?.spec.purpose).toBe('');
  });

  it('a refused try shows which setting to fix, and the header still leads to Prøv tjenesten', async () => {
    await newDraft(false, {
      invalidSetup: {
        title: 'Invalid setup',
        errors: [{ path: 'setup.spec.model.primary', message: 'Required' }],
      },
    });
    const head = await tryFromHeader();
    expect(await screen.findByText('Modell: Må fylles ut.', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByText('Invalid setup')).toBeNull();
    expect(within(head).queryByRole('link', { name: 'Gå til publisering' })).toBeNull();
  });

  it('the publish step asks for Formål under Risiko og KI-forordningen and saves it as the purpose', async () => {
    const { saved } = await newDraft();
    window.location.hash = window.location.hash.replace(/\/setup$/, '/setup/publish');
    const purpose = await screen.findByRole('textbox', { name: 'Formål' }, { timeout: 8000 });
    const section = purpose.closest('section') as HTMLElement;
    expect(
      within(section).getByRole('heading', { level: 2, name: 'Risiko og KI-forordningen' }),
    ).toBeTruthy();
    expect(
      within(section)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Hvem er tjenesten for', 'Formål']);
    fireEvent.change(purpose, { target: { value: 'Svarer på spørsmål om permisjon.' } });
    await waitFor(
      () => expect(saved.at(-1)?.definition.spec.purpose).toBe('Svarer på spørsmål om permisjon.'),
      { timeout: 5000 },
    );
  });

  it('a prohibited use on the publish step blocks the risk confirmation while the risk step is on', async () => {
    await newDraft(true);
    window.location.hash = window.location.hash.replace(/\/setup$/, '/setup/publish');
    fireEvent.click(
      await screen.findByRole('radio', { name: 'Begrenset risiko' }, { timeout: 8000 }),
    );
    await screen.findByRole('button', { name: 'Bekreft risikonivå' }, { timeout: 8000 });
    fireEvent.click(await screen.findByRole('button', { name: 'Velg et annet nivå' }));
    const prohibited = await screen.findByRole('group', {
      name: 'Først: skal tjenesten gjøre noe av dette?',
    });
    fireEvent.click(within(prohibited).getAllByRole('checkbox')[0] as HTMLElement);
    expect(await screen.findByText(/^Fjern det som er forbudt i KI-forordningen/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Bekreft risikonivå' })).toBeNull();
  });
});

const fakeApi = (drafts: () => Promise<{ id: string; name: string | null }[]>) => {
  const saved: { id: string; name: string; flow: unknown }[] = [];
  const recipe = (ref: string) => ({
    ref,
    origin: 'shared',
    steps: [],
    params: [],
    settings: { type: 'object', properties: {} },
  });
  const api = {
    recipes: { list: async () => [recipe('svar@1'), recipe('sammendrag@1')] },
    definitionTemplate: async () => ({}),
    services: async () => ({ data: [{ id: 'svar', name: 'Rolig Rev' }] }),
    quality: {
      drafts,
      saveDraft: async (
        _tenant: string,
        id: string,
        body: { definition: { metadata: { name: string }; spec: { strategy: unknown } } },
      ) => {
        saved.push({
          id,
          name: body.definition.metadata.name,
          flow: body.definition.spec.strategy,
        });
      },
    },
  } as unknown as ApiClient;
  return { api, saved };
};

describe('saving the recommended draft', () => {
  const save = (api: ApiClient, start?: string) =>
    saveRecommendedDraft({
      api,
      tenant: 'kommune',
      start,
      locale: 'nb',
      reason: 'ny',
      random: () => 0,
    });

  it('?start= picks the recipe it names', async () => {
    const { api, saved } = fakeApi(async () => []);
    await save(api, 'sammendrag@1');
    expect(JSON.stringify(saved[0]?.flow)).toContain('sammendrag@1');
  });

  it('starts from the first ready technique only with techniques on', async () => {
    const on = fakeApi(async () => []);
    await save(on.api);
    expect(JSON.stringify(on.saved[0]?.flow)).toContain('svar@1');
    const off = fakeApi(async () => []);
    await saveRecommendedDraft({
      api: off.api,
      tenant: 'kommune',
      start: undefined,
      locale: 'nb',
      reason: 'ny',
      techniques: false,
      random: () => 0,
    });
    expect(JSON.stringify(off.saved[0]?.flow ?? null)).not.toContain('svar@1');
  });

  it('a name another draft has counts as taken', async () => {
    const { api, saved } = fakeApi(async () => [{ id: 'utkast-1', name: 'Rolig Ugle' }]);
    await save(api);
    expect(saved[0]?.name).not.toMatch(/^Rolig (Rev|Ugle)$/);
  });

  it('a draft list that cannot be read still saves the draft', async () => {
    const { api, saved } = fakeApi(() => Promise.reject(new Error('503')));
    await save(api);
    expect(saved).toHaveLength(1);
  });

  it('a draft is not saved after Ny tjeneste is left', async () => {
    const { api, saved } = fakeApi(async () => []);
    await expect(
      saveRecommendedDraft({
        api,
        tenant: 'kommune',
        start: undefined,
        locale: 'nb',
        reason: 'ny',
        stillOpen: () => false,
      }),
    ).rejects.toThrow();
    expect(saved).toHaveLength(0);
  });
});

describe('a published service in v3', { timeout: 30_000 }, () => {
  it('the header shows the address and the edition in use', async () => {
    const renderLiveUrls = renderLive('#/services/rapportassistenten/setup', {}, (url, method) =>
      method === 'GET' && /\/services\/rapportassistenten\/hostnames$/.test(url)
        ? Response.json({
            hostnames: [{ hostname: 'rapport.example.no', state: 'active', environment: 'prod' }],
          })
        : undefined,
    );
    await renderLiveUrls;
    await screen.findByRole('tab', { name: 'Oppsett' }, { timeout: 15_000 });
    const header = document.querySelector('.v3-head') as HTMLElement;
    expect(
      await within(header).findByRole('link', { name: 'rapport.example.no' }, { timeout: 8000 }),
    ).toBeTruthy();
    const row = document.querySelector('.v3-tab-row') as HTMLElement;
    const edition = within(row).getByRole('radio', { name: /^I bruk/ });
    expect(edition.closest('label')?.textContent).toBe('I brukv7');
    expect(within(row).getByRole('radio', { name: 'Testutgave' })).toBeTruthy();
  });

  it('Brukere and Risiko leave Oppsett for a published service too', async () => {
    await renderLive('#/services/rapportassistenten/setup', {});
    const about = await waitFor(
      () => {
        const el = document.getElementById('omrade-purpose');
        expect(el).not.toBeNull();
        return el as HTMLElement;
      },
      { timeout: 15_000 },
    );
    expect(within(about).queryByText('Brukere')).toBeNull();
    expect(within(about).queryByText('Risiko')).toBeNull();
    expect(within(about).getByRole('button', { name: 'Endre Språk' })).toBeTruthy();
  });

  it('Kvalitet shows once the service is published', async () => {
    await renderLive('#/services/rapportassistenten/setup', {});
    expect(await screen.findByRole('tab', { name: 'Kvalitet' }, { timeout: 15_000 })).toBeTruthy();
  });
});
