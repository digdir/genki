// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { fromTemplate } from '@genai/ui-blocks/builder';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translator } from '../../i18n';
import { renderLive } from '../../test-utils';
import { changeText } from '../services/setup-change-text';
import { draftChanges } from '../services/setup-diff';
import type { ServiceDefinition } from '../../data/service-definition';
import type { CatalogModel } from '../../api/models';
import { catalogName, designChanges, v3Changes, withDesignChanges } from './design-changes';
import { refusedGateIds } from './publish-refusal';

const v3On = {
  features: { flags: { tenant: { serviceV3: true as const } }, quality: { example: true } },
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

const host = 'kunnskap.apps.example.test';

const withHostIn = (state: () => string) => (url: string, method: string) =>
  method === 'GET' && /\/services\/rapportassistenten\/hostnames$/.test(url)
    ? json({
        client: 'rapportassistenten-web',
        assigns: true,
        hostnames: [
          {
            id: 'h1',
            hostname: host,
            client: 'rapportassistenten-web',
            environment: 'prod',
            redirectTo: null,
            apex: false,
            assigned: true,
            managed: true,
            state: state(),
            failure: null,
            records: [],
            checkedAt: null,
            createdAt: null,
          },
        ],
      })
    : undefined;

const withHost = withHostIn(() => 'active');

const names = { dataset: (r: string) => r, model: (m: string) => m, tool: (r: string) => r };
const t = translator('nb');

const layoutWithout = (block: string) => {
  const layout = fromTemplate('knowledge-assistant-next').layout;
  return {
    ...layout,
    zones: {
      primary: layout.zones.primary.filter((p) => p.block !== block),
      main: layout.zones.main.filter((p) => p.block !== block),
      secondary: layout.zones.secondary.filter((p) => p.block !== block),
    },
  };
};

const definitionWith = (layout: unknown) =>
  ({
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { id: 'x', name: 'X' },
    spec: {
      strategy: { id: 'answer', config: {} },
      input: {},
      output: { kind: 'text' },
      model: { primary: 'm' },
      interface: { layout },
    },
  }) as unknown as ServiceDefinition;

const statusButton = () =>
  screen.findByRole('button', { name: /endring(er)? ikke publisert/ }, { timeout: 12000 });

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  window.localStorage.clear();
  window.location.hash = '';
});
afterEach(cleanup);

describe('design element changes', () => {
  it('names a design element turned on in the testutgave instead of «interface»', () => {
    const inUse = definitionWith(layoutWithout('filter'));
    const test = definitionWith(fromTemplate('knowledge-assistant-next').layout);
    const changes = withDesignChanges(draftChanges(inUse, test), inUse, test);
    expect(changes.map((c) => changeText(t, c, names))).toEqual(['Filter slått på']);
  });

  it('names a design element turned off, and a changed look', () => {
    const full = fromTemplate('knowledge-assistant-next').layout;
    const texts = designChanges(definitionWith(full), {
      spec: { interface: { layout: { ...layoutWithout('sources'), look: 'current' } } },
    }).map((c) => changeText(t, c, names));
    expect(texts).toEqual(['Kilder slått av', 'Utseende endret']);
  });
});

const moved = (
  block: string,
  from: 'primary' | 'main' | 'secondary',
  to: 'primary' | 'main' | 'secondary',
) => {
  const layout = fromTemplate('knowledge-assistant-next').layout;
  const placed = layout.zones[from].find((p) => p.block === block);
  return {
    ...layout,
    zones: {
      ...layout.zones,
      [from]: layout.zones[from].filter((p) => p.block !== block),
      [to]: [...layout.zones[to], ...(placed ? [placed] : [])],
    },
  };
};

const withSpec = (spec: Record<string, unknown>) =>
  ({
    ...definitionWith(fromTemplate('knowledge-assistant-next').layout),
    spec: { ...definitionWith(undefined).spec, ...spec },
  }) as unknown as ServiceDefinition;

describe('changes named in the words the page uses', () => {
  it('names a model by its catalogue name, not its id', () => {
    const catalog = [
      { id: 'aivar/borealis-27b', residency: 'norway' },
      { id: 'ai-gateway/borealis-27b', name: 'Borealis 27B', residency: 'norway' },
    ] as unknown as CatalogModel[];
    expect(catalogName(catalog, 'aivar/borealis-27b')).toBe('Borealis 27B');
  });

  it('says where a design element moved from and to, never a bare «Plassering endret»', () => {
    const full = fromTemplate('knowledge-assistant-next').layout;
    const block = full.zones.secondary[0]?.block ?? '';
    const texts = designChanges(
      definitionWith(full),
      definitionWith(moved(block, 'secondary', 'main')),
    ).map((c) => changeText(t, c, names));
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(/ flyttet fra Høyre panel til Midten$/);
    expect(texts.join()).not.toContain('Plassering endret');
  });

  it('names the move even when the edition in use has no stored layout', () => {
    const full = fromTemplate('knowledge-assistant-next').layout;
    const block = full.zones.secondary[0]?.block ?? '';
    const inUse = { spec: {} };
    const texts = designChanges(inUse, definitionWith(moved(block, 'secondary', 'main'))).map((c) =>
      changeText(t, c, names),
    );
    expect(texts[0]).toMatch(/ flyttet fra Høyre panel til Midten$/);
  });

  it('says which area an element was turned on in when it already shows elsewhere', () => {
    const full = fromTemplate('knowledge-assistant-next').layout;
    const placed = full.zones.main[0];
    const both = placed
      ? { ...full, zones: { ...full.zones, secondary: [...full.zones.secondary, placed] } }
      : full;
    const texts = designChanges(definitionWith(full), definitionWith(both)).map((c) =>
      changeText(t, c, names),
    );
    expect(texts[0]).toMatch(/ slått på i Høyre panel$/);
  });

  it('names the source requirement as Oppsett does, with before and after', () => {
    const inUse = withSpec({ guardrails: { 'require-sources': true } });
    const test = withSpec({ guardrails: {} });
    const texts = v3Changes(draftChanges(inUse, test), inUse, test).map((c) =>
      changeText(t, c, names),
    );
    expect(texts).toEqual(['Krav om kilde: Påkrevd → Ikke påkrevd']);
  });

  it('names each quality requirement turned on, not «Kravene til kvalitet er endret»', () => {
    const inUse = withSpec({});
    const test = withSpec({ evaluation: { gates: ['avslag-uten-kilde'] } });
    const texts = v3Changes(draftChanges(inUse, test), inUse, test).map((c) =>
      changeText(t, c, { ...names, gate: () => 'Avslag uten kilde minst 90 %' }),
    );
    expect(texts).toEqual(['Krav før publisering: «Avslag uten kilde minst 90 %» slått på']);
  });
});

describe('the edition on the v3 service page', () => {
  it('the header lists each unpublished change by name', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On);
    fireEvent.click(await statusButton());
    const popover = document.querySelector('.v3-status-pop') as HTMLElement;
    expect(within(popover).getByText('Instruksjonene er endret: 1 linje lagt til')).toBeTruthy();
    expect(popover.textContent).not.toMatch(/\d+ endringer/);
    expect(
      within(popover)
        .getByRole('link', { name: /Se hva Publiser endrer/, hidden: true })
        .getAttribute('href'),
    ).toBe('#/services/rapportassistenten/setup/publish');
  });

  it(
    'a design element changed in Utforming is listed as unpublished and on the Publiser page',
    { timeout: 40000 },
    async () => {
      await renderLive('#/services/rapportassistenten/interface', v3On);
      const blocks = (await screen.findByRole(
        'radio',
        { name: 'Designelementer' },
        { timeout: 12000 },
      )) as HTMLInputElement;
      fireEvent.click(blocks);
      const filter = within(
        await screen.findByRole('group', { name: 'Venstre panel' }, { timeout: 12000 }),
      ).getByRole('switch', { name: 'Filter' });
      fireEvent.click(filter);
      await waitFor(
        () =>
          expect(document.querySelector('.v3-status-list')?.textContent).toContain(
            'Filter slått av',
          ),
        { timeout: 12000 },
      );
      const publish = screen.getByRole('link', { name: 'Publiser' });
      expect(publish.getAttribute('aria-describedby')).toBeTruthy();

      window.location.hash = '#/services/rapportassistenten/setup/publish';
      const heading = await screen.findByRole('heading', { name: 'Endringer' }, { timeout: 12000 });
      const section = heading.closest('section') as HTMLElement;
      await waitFor(() => expect(within(section).getByText('Filter slått av')).toBeTruthy());
      expect(section.textContent).not.toMatch(/interface/);
      expect(within(section).getByRole('link', { name: 'Utforming ›' }).getAttribute('href')).toBe(
        '#/services/rapportassistenten/interface',
      );
    },
  );

  it(
    'the preview never shows the published address for the testutgave',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/interface', v3On, withHost);
      await waitFor(
        () =>
          expect(document.querySelector('.service-preview-address')?.textContent).toBe(
            'Testutgave · vises bare her',
          ),
        { timeout: 12000 },
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(document.querySelector('.service-preview-address')?.textContent).not.toContain(host);
    },
  );

  it('the I bruk preview shows the address that serves it', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/interface?edition=in-use', v3On, withHost);
    await waitFor(
      () =>
        expect(document.querySelector('.service-preview-address')?.textContent).toBe(
          `I bruk · ${host}`,
        ),
      { timeout: 12000 },
    );
  });

  it('«Åpne tjenesten» says it opens what users have now', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/setup', v3On, withHost);
    const more = await screen.findByRole(
      'button',
      { name: /Flere valg for Rapportassistenten/ },
      { timeout: 12000 },
    );
    fireEvent.click(more);
    expect(
      await screen.findByRole(
        'button',
        { name: 'Åpne det brukerne har', hidden: true },
        { timeout: 12000 },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Åpne tjenesten', hidden: true })).toBeNull();
  });

  it('every preview and open link names its edition', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/advanced/app', v3On, withHost);
    const open = await screen.findByRole(
      'link',
      { name: /^Åpne det brukerne har/ },
      { timeout: 12000 },
    );
    expect(open.getAttribute('href')).toBe(`https://${host}/`);
    const item = screen
      .getAllByRole('link', { name: host })
      .map((link) => link.closest('li'))
      .find(Boolean) as HTMLElement;
    expect(within(item).getByText('I bruk')).toBeTruthy();
    const rail = screen.getByRole('complementary', { name: 'Prøv og Spør' });
    expect(within(rail).getByText('Testutgave')).toBeTruthy();
  });
});

describe('Utforming in the I bruk edition', () => {
  it('is read-only and never says only you see the draft', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/interface?edition=in-use', v3On);
    fireEvent.click(
      await screen.findByRole('radio', { name: 'Designelementer' }, { timeout: 12000 }),
    );
    const switches = (await screen.findAllByRole('switch', undefined, { timeout: 12000 })).filter(
      (s) => s.closest('.blocks-left'),
    );
    expect(switches.length).toBeGreaterThan(0);
    expect(switches.every((s) => s.matches(':disabled'))).toBe(true);
    expect(screen.queryByText(/Bare du ser utkastet/)).toBeNull();
    expect(screen.queryByRole('complementary', { name: 'Prøv og Spør' })?.hidden ?? true).toBe(
      true,
    );
  });
});

describe('a gate refusal on Publiser', () => {
  const refusingGate = (url: string, method: string) =>
    method === 'GET' && /\/tenants\/[^/]+\/gates$/.test(url)
      ? json({
          data: [
            {
              id: 'krav-avslag',
              scope: '999888777',
              version: 1,
              mandatory: false,
              spec: { id: 'krav-avslag', metric: 'refusal', kind: 'threshold', threshold: 0.95 },
            },
          ],
        })
      : method === 'GET' && /\/services\/rapportassistenten\/draft\/checks$/.test(url)
        ? json({
            service: 'rapportassistenten',
            revision: 3,
            ready: false,
            problems: [
              {
                path: 'spec.evaluation',
                message:
                  'refused by evaluation gates (krav-avslag); run the test sets with subject draft-rapportassistenten-3 first',
              },
            ],
          })
        : undefined;

  it('reads the gate ids out of a refusal, and none from other problems', () => {
    expect(
      refusedGateIds([
        { path: 'spec.evaluation', message: 'refused by evaluation gates (a, b); run x first' },
        { path: 'spec.model', message: 'unknown model (c)' },
      ]),
    ).toEqual(['a', 'b']);
    expect(refusedGateIds([{ path: 'spec.model', message: 'x' }])).toBeUndefined();
  });

  it(
    'names the requirement that stopped publishing in plain words, never its id',
    { timeout: 30000 },
    async () => {
      await renderLive('#/services/rapportassistenten/setup/publish', v3On, refusingGate);
      const text = await screen.findByText(/^Kravet «.+» er ikke nådd/, undefined, {
        timeout: 12000,
      });
      const row = text.closest('li') as HTMLElement;
      expect(within(row).getByRole('link').getAttribute('href')).toBe(
        '#/services/rapportassistenten/quality',
      );
      expect(document.querySelector('main')?.textContent).not.toMatch(
        /krav-avslag|evaluation gates|evalueringsportene|draft-rapportassistenten/,
      );
    },
  );
});

describe('the address in the v3 header', () => {
  afterEach(() => vi.useRealTimers());

  const header = () => document.querySelector('.v3-address');

  it('shows the hostname and the waiting label while DNS is pending, not a link', async () => {
    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      withHostIn(() => 'pending-dns'),
    );
    await waitFor(() => expect(header()?.textContent).toBe(`${host}Venter på DNS`), {
      timeout: 12000,
    });
    expect(screen.queryByRole('link', { name: host })).toBeNull();
  });

  it('shows the certificate label while binding', async () => {
    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      withHostIn(() => 'binding'),
    );
    await waitFor(() => expect(header()?.textContent).toBe(`${host}Venter på sertifikat`), {
      timeout: 12000,
    });
  });

  it('shows the hostname as failed when the address failed', async () => {
    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      withHostIn(() => 'failed'),
    );
    await waitFor(() => expect(header()?.textContent).toBe(`${host}Feilet`), { timeout: 12000 });
  });

  it('shows a link once the address is active', async () => {
    await renderLive('#/services/rapportassistenten', v3On, withHost);
    const link = await screen.findByRole('link', { name: host }, { timeout: 12000 });
    expect(link.getAttribute('href')).toBe(`https://${host}/`);
    expect(header()?.textContent).toBe(host);
  });

  it('leaves the address out of the header on App og innlogging, which shows it once', async () => {
    await renderLive('#/services/rapportassistenten/advanced/app', v3On, withHost);
    await screen.findByRole('heading', { level: 2, name: 'App og innlogging' }, { timeout: 12000 });
    await waitFor(() => expect(screen.getAllByRole('link', { name: host })).toHaveLength(1), {
      timeout: 12000,
    });
    expect(header()).toBeNull();
  });

  it('turns into the link by itself when the address becomes active', async () => {
    let state = 'binding';
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    await renderLive(
      '#/services/rapportassistenten',
      v3On,
      withHostIn(() => state),
    );
    await waitFor(() => expect(header()?.textContent).toContain('Venter på sertifikat'), {
      timeout: 12000,
    });
    state = 'active';
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    vi.useRealTimers();
    await screen.findByRole('link', { name: host }, { timeout: 2000 });
  });
});
