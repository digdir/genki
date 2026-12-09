// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { createApiClient } from '../api';
import { parseRoute } from '../hooks';
import { BuildingBlocks } from './BuildingBlocks';
import { mockAnsattporten } from '../auth';
import type {} from '../api/blocks';
import type { CatalogItem, CatalogProposal } from '../api/building-blocks';
import { exampleBlocks } from '../data/building-blocks';
import { mockFetch } from '../mock';
import type { BuildingBlocksMockOptions } from '../mock/building-blocks';
import { translator } from '../i18n';
import { versionText } from './buildingblocks/common';
import { expectAccessible, renderAt } from '../test-utils';

const blocksFetch = (options: BuildingBlocksMockOptions = {}) =>
  mockFetch(undefined, undefined, undefined, undefined, {
    features: { buildingBlocks: options },
  });

const open = async (path: string, options: BuildingBlocksMockOptions = {}) => {
  await renderAt(path, blocksFetch(options));
};

const openAs = async (path: string, actions: string[], options: BuildingBlocksMockOptions = {}) => {
  const auth = mockAnsattporten({
    name: 'Erik Larsen',
    organisations: [{ orgNumber: '999888777', name: 'Testetaten', actions }],
  });
  await auth.login();
  window.location.hash = path;
  render(<App auth={auth} fetch={blocksFetch(options)} />);
};

const openAsViewer = (path: string) => openAs(path, ['Bruke tjenester']);

const proposalSection = async (name = 'Oppslag i Enhetsregisteret') =>
  (await screen.findByRole('heading', { name })).closest('section') as HTMLElement;

const connectorProposal: CatalogProposal = {
  id: 'fagsystem',
  level: 2,
  createdBy: 'assistant',
  forService: { id: 'soknadsuttrekk', name: 'Søknadsuttrekk' },
  createdAt: '2026-10-06T12:30:00Z',
  state: 'pending',
  mapping: [
    { table: 'soknad', becomes: 'document', fields: ['soknad_id → ID', 'belop → Omsøkt beløp'] },
    {
      table: 'saksbehandler_notat',
      becomes: 'excluded',
      reason: 'Interne notater som kan inneholde personopplysninger',
    },
  ],
  permissions: [{ type: 'network', value: 'db.fagsystem.testetaten.example.no, port 5432' }],
  tests: [{ name: 'Testlesing: 50 søknader lest uten feil.', passed: true }],
  item: {
    ...(exampleBlocks.find((b) => b.kind === 'dataset') as CatalogItem),
    id: 'fagsystem',
    name: 'Kobling for Søknadsuttrekk',
    status: 'available',
    usedBy: [],
  },
};

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  window.location.hash = '';
});
afterEach(() => cleanup());

const nbT = translator('nb');

describe('Katalog: én type', () => {
  it('Ta i bruk in the catalogue asks why, takes the block into use and links to it under I bruk', async () => {
    await open('#/building-blocks/search_engine?show=catalogue', { proposals: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Ta i bruk Grafsøk' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Ta i bruk Grafsøk?' })).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Hvorfor tar dere den i bruk?'), {
      target: { value: 'Trengs for søk i relasjoner' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ta i bruk' }));
    expect(await screen.findByText(/Grafsøk er tatt i bruk\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Se den under I bruk' }).getAttribute('href')).toBe(
      '#/building-blocks/search_engine',
    );
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Grafsøk' })).toBeNull());
  });

  it('closing the adopt dialog with a typed reason asks before discarding it', async () => {
    await open('#/building-blocks/search_engine?show=catalogue', { proposals: [] });
    fireEvent.click(await screen.findByRole('button', { name: 'Ta i bruk Grafsøk' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Hvorfor tar dere den i bruk?'), {
      target: { value: 'Noe jeg skrev' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Avbryt' }));
    expect(within(dialog).getByText('Forkaste det du har skrevet?')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fortsett å skrive' }));
    expect(
      (within(dialog).getByLabelText('Hvorfor tar dere den i bruk?') as HTMLTextAreaElement).value,
    ).toBe('Noe jeg skrev');
  });

  it('keeps the typed search when a render of an older address arrives after typing', async () => {
    const props = {
      api: createApiClient({
        baseUrl: '/api',
        fetch: blocksFetch({ proposals: [] }),
        token: () => 'test',
      }),
      tenant: '999888777',
      tenantName: 'Testetaten',
      live: true,
    };
    window.location.hash = '#/building-blocks/tool';
    const { rerender } = render(
      <BuildingBlocks {...props} route={parseRoute('#/building-blocks/tool')} />,
    );
    await screen.findByRole('link', { name: 'Lovdata' });
    fireEvent.change(screen.getByLabelText('Søk i verktøy'), { target: { value: 'lov' } });
    rerender(<BuildingBlocks {...props} route={parseRoute('#/building-blocks/tool?q=l')} />);
    expect((screen.getByLabelText('Søk i verktøy') as HTMLInputElement).value).toBe('lov');
    expect(screen.queryByRole('link', { name: 'Saksarkivet' })).toBeNull();
  });
});

describe('Katalog: gamle adresser', () => {
  const lands = async (from: string, to: string) => {
    await open(from, { proposals: [] });
    await waitFor(() => expect(window.location.hash).toBe(to));
    cleanup();
  };

  it('sends the old I bruk and Alle tabs to the overview or to the type they filtered', async () => {
    await lands('#/building-blocks/in-use', '#/building-blocks');
    await lands('#/building-blocks/catalogue?q=qwen', '#/building-blocks?q=qwen');
    await lands('#/building-blocks/in-use?type=tool', '#/building-blocks/tool');
    await lands(
      '#/building-blocks/catalogue?type=guardrail&q=pii',
      '#/building-blocks/guardrail?show=catalogue&q=pii',
    );
    await lands('#/building-blocks/in-use?type=model', '#/building-blocks/models/in-use');
    await lands('#/building-blocks/catalogue?type=model', '#/building-blocks/models');
  });
});

describe('Katalog: forslag fra byggeassistenten', () => {
  it('without the right, the connector proposal shows what the tables become and can be sent for approval', async () => {
    await openAsViewer('#/building-blocks/connectors');
    expect(await screen.findByRole('heading', { level: 1, name: 'Koblinger' })).toBeTruthy();
    cleanup();
    await openAs(
      '#/building-blocks/connectors',
      ['Bruke tjenester', 'Administrere dokumentsamlinger'],
      {
        proposals: [connectorProposal],
      },
    );
    const section = await proposalSection('Kobling for Søknadsuttrekk');
    const table = within(section).getByRole('region', { name: 'Hva tabellene blir' });
    expect(within(table).getByRole('row', { name: /soknad Dokument/ })).toBeTruthy();
    expect(within(table).getByText('Tas ikke med')).toBeTruthy();
    expect(within(section).getByText('db.fagsystem.testetaten.example.no, port 5432')).toBeTruthy();
    expect(within(section).getByRole('button', { name: 'Send til godkjenning' })).toBeTruthy();
    expectAccessible();
  });
});

const withSource: CatalogProposal = {
  ...connectorProposal,
  source: {
    engine: 'postgres',
    host: 'db.fagsystem.testetaten.example.no',
    database: 'fagsystem',
    table: 'saker',
    fields: { id: 'id', title: 'tittel', text: ['sammendrag'] },
    filter: [{ column: 'status', op: 'eq', value: 'avsluttet' }],
  },
};

const approvalForm = async () =>
  (
    await screen.findByRole('heading', { name: 'Godkjenn ny kobling: Kobling for Søknadsuttrekk' })
  ).closest('section') as HTMLElement;

const fillAndApprove = (section: HTMLElement, typed = 'Hemmelig-passord-1') => {
  fireEvent.change(within(section).getByLabelText('Bruker', { exact: false }), {
    target: { value: 'leser' },
  });
  fireEvent.change(within(section).getByLabelText('Passord', { exact: false }), {
    target: { value: typed },
  });
  fireEvent.change(within(section).getByLabelText('Begrunnelse'), {
    target: { value: 'Avsluttede saker til saksinnsyn' },
  });
  fireEvent.click(within(section).getByRole('button', { name: 'Godkjenn og koble til' }));
};

const connectorCard = async (name = 'Kobling for Søknadsuttrekk') =>
  (await screen.findByRole('heading', { level: 3, name })).closest('article') as HTMLElement;

const approveConnector = async () => {
  fillAndApprove(await approvalForm());
  return connectorCard();
};

const waitForSync = { timeout: 4000 };

describe('Katalog: koblinger', () => {
  it('approving a connector asks where the database is and how to log in, then shows its sync status', async () => {
    await open('#/building-blocks/connectors', { proposals: [withSource] });
    expect(await screen.findByRole('heading', { level: 1, name: 'Koblinger' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Brødsmuler' })).toBeNull();
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: 'Katalog' }).getAttribute('href'),
    ).toBe('#/building-blocks');
    const section = await approvalForm();
    expect(within(section).getByText('Det plattformen skal lese').parentElement?.textContent).toBe(
      'Det plattformen skal leseTabellen saker: tittel fra tittel, tekst fra sammendrag, bare der status er avsluttet. Fyller dokumentsamlingen «Kobling for Søknadsuttrekk».',
    );
    expect((within(section).getByLabelText('Vert') as HTMLInputElement).value).toBe(
      'db.fagsystem.testetaten.example.no',
    );
    expect(within(section).getByText(/Den sender aldri INSERT, UPDATE eller DELETE/)).toBeTruthy();
    fireEvent.change(within(section).getByLabelText('Begrunnelse'), {
      target: { value: 'Avsluttede saker til saksinnsyn' },
    });
    fireEvent.click(within(section).getByRole('button', { name: 'Godkjenn og koble til' }));
    expect(within(section).getByText('Skriv brukernavnet plattformen logger på med.')).toBeTruthy();
    expectAccessible();
    expect(within(section).getByLabelText('Passord', { exact: false }).getAttribute('type')).toBe(
      'password',
    );
    fillAndApprove(section);
    expect(
      await screen.findByText(/Koblingen er godkjent. Første synkronisering er i gang/),
    ).toBeTruthy();
    const connector = await connectorCard();
    expect(within(connector).getByText(/^Synkroniserer … Startet/)).toBeTruthy();
    expect(await within(connector).findByText('Tilkoblet', {}, waitForSync)).toBeTruthy();
    expect(within(connector).getByText('50')).toBeTruthy();
    expect(within(connector).getByText('saker i fagsystem')).toBeTruthy();
    expect(within(connector).getByText(/passord lagret i hvelvet/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Hemmelig-passord-1');
    fireEvent.click(within(connector).getByRole('button', { name: 'Synkroniser nå' }));
    expect(await within(connector).findByText(/^Synkroniserer … Startet/)).toBeTruthy();
    expect(await within(connector).findByText('Tilkoblet', {}, waitForSync)).toBeTruthy();
    expectAccessible();
  });

  it.each([
    [
      { path: 'connection', message: 'the database refused the login', code: 'auth' as const },
      'Feil brukernavn eller passord',
      /Databasen avviste innloggingen for brukeren leser\. Sjekk passordet, og at brukeren finnes i databasen fagsystem\./,
    ],
    [
      {
        path: 'connection',
        message: 'unknown columns',
        code: 'columns' as const,
        missing: ['sammendrag'],
        known: ['id', 'tittel', 'status', 'beskrivelse'],
      },
      'Fant ikke kolonnen sammendrag',
      /Tabellen saker har kolonnene id, tittel, status, beskrivelse\./,
    ],
    [
      { path: 'connection', message: 'the user cannot read the table', code: 'table' as const },
      'Tabellen saker kan ikke leses',
      /Gi brukeren SELECT på tabellen, og prøv igjen\./,
    ],
  ])('shows what failed when the test read fails (%#)', async (checkFailure, title, text) => {
    await open('#/building-blocks/connectors', { proposals: [withSource], checkFailure });
    const section = await approvalForm();
    fillAndApprove(section);
    const alert = (await within(section).findByRole('heading', { name: title })).closest(
      '.ds-alert',
    ) as HTMLElement;
    expect(within(alert).getByText(text)).toBeTruthy();
    expect(
      within(alert).getByText('Ingenting er lagret, og passordet er ikke tatt vare på.'),
    ).toBeTruthy();
    expect(
      (within(section).getByLabelText('Passord', { exact: false }) as HTMLInputElement).value,
    ).toBe('');
    expect(
      screen.queryByRole('heading', { level: 3, name: 'Kobling for Søknadsuttrekk' }),
    ).toBeNull();
    expectAccessible();
  });

  it('says when the host is on a private network Digdir has not opened, or has opened, and warns when TLS is off', async () => {
    await open('#/building-blocks/connectors', {
      proposals: [withSource],
      privateNetworks: ['arkiv.intern'],
    });
    const section = await approvalForm();
    const host = within(section).getByLabelText('Vert');
    fireEvent.change(host, { target: { value: 'fagsystem.intern' } });
    fireEvent.blur(host);
    expect(
      await within(section).findByRole('heading', { name: 'Databasen ligger på et privat nett' }),
    ).toBeTruthy();
    expect(within(section).getByText(/Digdir har ikke åpnet den for Testetaten/)).toBeTruthy();
    expect(within(section).getByText(/Digdir kan åpne adressen/)).toBeTruthy();
    fillAndApprove(section);
    expect(screen.queryByText(/Koblingen er godkjent/)).toBeNull();

    fireEvent.change(host, { target: { value: 'arkiv.intern' } });
    fireEvent.blur(host);
    expect(
      await within(section).findByRole('heading', {
        name: 'Databasen ligger på et privat nett Digdir har åpnet',
      }),
    ).toBeTruthy();

    expect(within(section).queryByText(/Passord og data sendes ukryptert/)).toBeNull();
    fireEvent.change(within(section).getByLabelText('TLS'), { target: { value: 'off' } });
    expect(within(section).getByText(/Passord og data sendes ukryptert/)).toBeTruthy();
    expectAccessible();

    fillAndApprove(section);
    const connector = await connectorCard();
    expect(within(connector).getByText('Ukryptert')).toBeTruthy();
    expect(within(connector).getByText('Privat nett, åpnet av Digdir')).toBeTruthy();
    expect(within(connector).getByText(/TLS ble slått av/)).toBeTruthy();
    expect(
      await screen.findByText(/Private nett Digdir har åpnet for virksomheten: arkiv.intern/),
    ).toBeTruthy();
  });

  it('marks the connector failed with the error when the first sync fails, and offers to try again or change the password', async () => {
    await open('#/building-blocks/connectors', {
      proposals: [withSource],
      firstSyncError: 'Databasen svarte ikke innen 15 sekunder.',
    });
    const connector = await approveConnector();

    expect(await within(connector).findByText('Feilet', {}, waitForSync)).toBeTruthy();
    expect(within(connector).getByText('Databasen svarte ikke innen 15 sekunder.')).toBeTruthy();
    expect(within(connector).getByText(/\(feilet\)$/)).toBeTruthy();
    expectAccessible();

    fireEvent.click(within(connector).getByRole('button', { name: 'Bytt passord' }));
    fireEvent.click(within(connector).getByRole('button', { name: 'Lagre passordet' }));
    expect(within(connector).getByText('Skriv det nye passordet.')).toBeTruthy();
    fireEvent.change(within(connector).getByLabelText('Nytt passord', { exact: false }), {
      target: { value: 'Nytt-passord-2' },
    });
    fireEvent.click(within(connector).getByRole('button', { name: 'Lagre passordet' }));
    expect(await within(connector).findByText(/Passordet er byttet/)).toBeTruthy();

    fireEvent.click(within(connector).getByRole('button', { name: 'Prøv igjen' }));
    expect(await within(connector).findByText('Tilkoblet', {}, waitForSync)).toBeTruthy();
  });

  it('Avbryt folds the form away until you continue', async () => {
    await open('#/building-blocks/connectors', { proposals: [withSource] });
    const section = await approvalForm();
    fireEvent.click(within(section).getByRole('button', { name: 'Avbryt' }));
    expect(
      await screen.findByRole('heading', { name: 'Ny kobling: Kobling for Søknadsuttrekk' }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fortsett godkjenningen' }));
    expect(await approvalForm()).toBeTruthy();
  });
});

describe('Katalog: detalj', () => {
  it('shows dataset versions as utgave N, or uten utgaver for version 0', () => {
    const dataset = (version: string) => ({ kind: 'dataset', version }) as CatalogItem;
    expect(versionText(nbT, dataset('0'))).toBe('uten utgaver');
    expect(versionText(nbT, dataset('3'))).toBe('utgave 3');
    expect(versionText(nbT, dataset('Lest inn 5. okt'))).toBe('lest inn 5. okt');
  });

  it('hides the access table of a block that gets access to nothing', async () => {
    const empty: CatalogItem = {
      ...(exampleBlocks.find((b) => b.id === 'sf-hoering') as CatalogItem),
      permissions: [],
    };
    await open('#/building-blocks/step_flow/sf-hoering', {
      items: [...exampleBlocks.filter((b) => b.id !== 'sf-hoering'), empty],
    });
    await screen.findByRole('heading', { level: 1, name: 'Høringsoppsummering' });
    expect(screen.queryByRole('heading', { name: 'Hva den får tilgang til' })).toBeNull();
  });
});

describe('Katalog: versjoner og overlevering', () => {
  it('links a block to services without a hand-off the builder does not read', async () => {
    await open('#/building-blocks/model/aivar%2Fborealis-27b');
    await screen.findByRole('heading', { level: 1, name: 'Borealis 27B' });
    expect(screen.queryByRole('button', { name: 'Legg til i en tjeneste' })).toBeNull();
    const hrefs = screen.getAllByRole('link').map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.filter((h) => h.includes('byggekloss='))).toEqual([]);
  });
});

describe('Katalog: legg til egen', () => {
  it('Registrer delen stays disabled until the contract test passes and clears on edit', async () => {
    await open('#/building-blocks/new');
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    const register = () => screen.getByRole('button', { name: 'Registrer delen' });
    expect(register().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(screen.getByText('Skriv et navn.')).toBeTruthy();
    expect(screen.getByText('Skriv en adresse som begynner med https://')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Saksarkivet (MCP)' } });
    fireEvent.change(screen.getByLabelText('Adresse til MCP-serveren'), {
      target: { value: 'https://mcp.saksarkiv.testetaten.example.no' },
    });
    expect(await screen.findByText('mcp.saksarkiv.testetaten.example.no')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(await screen.findByText('Kontrakttest ikke bestått: 2 av 5 feilet')).toBeTruthy();
    expect(
      screen.getByText('2 av 6 verktøy mangler inputSchema: hent_vedlegg, sok_journal.'),
    ).toBeTruthy();
    expect(register().getAttribute('aria-disabled')).toBe('true');
    expectAccessible();

    fireEvent.change(screen.getByLabelText('Adresse til MCP-serveren'), {
      target: { value: 'https://mcp.arkiv.testetaten.example.no' },
    });
    expect(screen.queryByText('Kontrakttest ikke bestått: 2 av 5 feilet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(await screen.findByText('Kontrakttest bestått')).toBeTruthy();
    expect(register().getAttribute('aria-disabled')).toBeNull();

    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Saksarkivet' } });
    expect(screen.queryByText('Kontrakttest bestått')).toBeNull();
    expect(register().getAttribute('aria-disabled')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    await screen.findByText('Kontrakttest bestått');
    fireEvent.click(register());
    expect(screen.getByText('Skriv en begrunnelse på minst 10 tegn.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Begrunnelse', { exact: false }), {
      target: { value: 'Nytt arkiv for vedtak' },
    });
    fireEvent.click(register());
    await waitFor(() => expect(window.location.hash).toBe('#/building-blocks/tool/saksarkivet'));
  });

  it('shows the failed contract tests when registering is refused with 422', async () => {
    const base = blocksFetch();
    const fetch: typeof globalThis.fetch = (input, init) =>
      init?.method === 'POST' && /\/building-blocks$/.test(String(input))
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                type: 'about:blank',
                title: 'Kontrakttesten er ikke bestått',
                status: 422,
                contractTests: [
                  { name: 'Svarer på tools/list', passed: true },
                  { name: 'Alle verktøy har inputSchema', passed: false, reason: 'sok mangler' },
                ],
              }),
              { status: 422, headers: { 'content-type': 'application/problem+json' } },
            ),
          )
        : base(input, init);
    await renderAt('#/building-blocks/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Saksarkivet' } });
    fireEvent.change(screen.getByLabelText('Adresse til MCP-serveren'), {
      target: { value: 'https://mcp.arkiv.testetaten.example.no' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    await screen.findByText('Kontrakttest bestått');
    fireEvent.change(screen.getByLabelText('Begrunnelse', { exact: false }), {
      target: { value: 'Nytt arkiv for vedtak' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrer delen' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /^Kontrakttesten feilet da delen skulle registreres/,
    );
    expect(screen.getByText('sok mangler')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Registrer delen' }).getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('names the missing right when registering is refused', async () => {
    const base = blocksFetch();
    const fetch: typeof globalThis.fetch = (input, init) =>
      init?.method === 'POST' && /\/building-blocks$/.test(String(input))
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                type: 'about:blank',
                title: 'Du trenger rettigheten «Legge til i katalogen»',
                status: 403,
              }),
              { status: 403, headers: { 'content-type': 'application/problem+json' } },
            ),
          )
        : base(input, init);
    await renderAt('#/building-blocks/new', fetch);
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Saksarkivet' } });
    fireEvent.change(screen.getByLabelText('Adresse til MCP-serveren'), {
      target: { value: 'https://mcp.arkiv.testetaten.example.no' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    await screen.findByText('Kontrakttest bestått');
    fireEvent.change(screen.getByLabelText('Begrunnelse', { exact: false }), {
      target: { value: 'Nytt arkiv for vedtak' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrer delen' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Du trenger rettigheten «Legge til i katalogen»',
    );
  });

  it('offers only the three types the API can register, with no internal tags', async () => {
    await open('#/building-blocks/new');
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    expect(screen.getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual([
      expect.stringContaining('MCP'),
      expect.stringContaining('OpenAPI'),
      expect.stringContaining('A2A'),
    ]);
    expect(screen.queryByText('API ikke bestemt')).toBeNull();
    expect(screen.queryByRole('radio', { name: /Utvidelsespunkt/ })).toBeNull();
    expectAccessible();
  });

  it('asks where the data is processed without an extra list request, and sends it with the registration', async () => {
    const calls: { path: string; body: string }[] = [];
    const fetch = blocksFetch();
    await renderAt('#/building-blocks/new', (input, init) => {
      const url = String(input);
      if (/\/building-blocks(\?|$)/.test(url)) calls.push({ path: url, body: '' });
      if (init?.body && url.includes('manifest-preview'))
        calls.push({ path: url, body: String(init.body) });
      return fetch(input, init);
    });
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    const where = (await screen.findByLabelText('Hvor behandles dataene?')) as HTMLSelectElement;
    expect(where.value).toBe('norway');
    fireEvent.change(where, { target: { value: 'eu' } });
    await waitFor(() => expect(calls.at(-1)?.body).toContain('"residency":"eu"'));
    expect(calls.filter((c) => !c.body)).toEqual([]);
  });

  it('shows how the block will look in Katalog, built from the form', async () => {
    await open('#/building-blocks/new');
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    fireEvent.change(screen.getByLabelText('Navn'), {
      target: { value: 'Saksbehandlingssystemet' },
    });
    const card = within(
      screen
        .getByRole('heading', { name: 'Slik blir den seende ut' })
        .closest('section') as HTMLElement,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Slik blir den seende ut' })).toBeTruthy();
    expect(card.getByText('Saksbehandlingssystemet')).toBeTruthy();
    expect(card.getByText('Data i Norge')).toBeTruthy();
    expect(card.getByText('Verktøy · koblet til av Testetaten med MCP')).toBeTruthy();
    expect(screen.queryByLabelText('Manifest')).toBeNull();
  });

  it('MCP defaults to Ingen, marks Maskinporten unavailable and picks a stored secret', async () => {
    await open('#/building-blocks/new', { secrets: ['saks-api', 'arkiv-nokkel'] });
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    const auth = screen.getByLabelText('Innlogging') as HTMLSelectElement;
    expect(auth.value).toBe('none');
    expect([...auth.options].map((o) => [o.value, o.textContent, o.disabled])).toEqual([
      ['maskinporten', 'Maskinporten (støttes ikke ennå)', true],
      ['api-key', 'API-nøkkel fra hemmelighetene', false],
      ['oauth-client-credentials', 'OAuth-klient (client credentials)', false],
      ['none', 'Ingen', false],
    ]);
    const note = 'Maskinporten støttes ikke ennå for MCP-servere, A2A-agenter og REST-verktøy.';
    expect(screen.getByText(note)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Arkiv' } });
    fireEvent.change(screen.getByLabelText('Adresse til MCP-serveren'), {
      target: { value: 'https://mcp.arkiv.testetaten.example.no' },
    });
    fireEvent.change(auth, { target: { value: 'api-key' } });
    const secret = (await screen.findByLabelText('Hemmelighet')) as HTMLSelectElement;
    await waitFor(() =>
      expect([...secret.options].map((o) => o.textContent)).toEqual([
        'Velg hemmelighet',
        'arkiv-nokkel',
        'saks-api',
      ]),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(screen.getByText('Velg en hemmelighet.')).toBeTruthy();

    fireEvent.change(secret, { target: { value: 'secret://tenant/999888777/saks-api' } });
    fireEvent.change(screen.getByLabelText('Navn på header (valgfritt)'), {
      target: { value: 'x-arkiv-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(await screen.findByText('Kontrakttest bestått')).toBeTruthy();
    expectAccessible();

    fireEvent.click(screen.getByRole('radio', { name: /A2A-agent/ }));
    expect((screen.getByLabelText('Innlogging') as HTMLSelectElement).value).toBe('api-key');
    expect(screen.getByLabelText('Adressen til agenten')).toBeTruthy();
  });

  it('the mock refuses Maskinporten and secrets of other tenants for MCP like the API', async () => {
    const fetch = blocksFetch();
    const test = async (auth: Record<string, string>) => {
      const res = await fetch('/api/tenants/999888777/building-blocks/contract-tests', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type: 'mcp',
          name: 'Arkiv',
          endpoint: 'https://mcp.arkiv.testetaten.example.no',
          auth,
        }),
      });
      return (await res.json()) as { passed: boolean; results: unknown[] };
    };

    expect(await test({ kind: 'maskinporten' })).toMatchObject({
      passed: false,
      results: [
        {
          name: 'Oppsettet er gyldig',
          passed: false,
          reason: 'Innlogging med Maskinporten støttes ikke ennå for MCP-servere.',
        },
      ],
    });
    expect(await test({ kind: 'api-key', secret: 'secret://env/FOUNDRY_KEY' })).toMatchObject({
      passed: false,
      results: [{ reason: 'Velg en av hemmelighetene til virksomheten.' }],
    });
    expect(await test({ kind: 'none' })).toMatchObject({ passed: true });
  });

  it('imports an OpenAPI file with read operations picked and writes off until turned on', async () => {
    await open('#/building-blocks/new', { secrets: ['saks-api'] });
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    fireEvent.click(screen.getByRole('radio', { name: /REST-verktøy fra OpenAPI-fil/ }));
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Saks-API' } });
    fireEvent.change(screen.getByLabelText('Adresse til API-et'), {
      target: { value: 'https://api.testetaten.example.no/v1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(screen.getByText('Velg en OpenAPI-fil eller skriv adressen til den.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Eller adresse til OpenAPI-fila'), {
      target: { value: 'https://api.testetaten.example.no/openapi.json' },
    });
    expect(screen.queryByLabelText('OpenAPI-fil (JSON eller YAML)')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    expect(await screen.findByText('Kontrakttest bestått')).toBeTruthy();

    const read = screen.getByRole('checkbox', { name: /GET \/saker\/\{id\}/ }) as HTMLInputElement;
    const write = screen.getByRole('checkbox', { name: /POST \/saker/ }) as HTMLInputElement;
    expect(read.checked).toBe(true);
    expect(write.checked).toBe(false);
    expect(write.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText(/Endrer data\. Slå på skriving først\./)).toBeTruthy();
    expectAccessible();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Tillat operasjoner som endrer data' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /POST \/saker/ }));
    expect(screen.queryByText('Kontrakttest bestått')).toBeNull();
    expect(
      (screen.getByRole('checkbox', { name: /POST \/saker/ }) as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));
    await screen.findByText('Kontrakttest bestått');
    fireEvent.change(screen.getByLabelText('Begrunnelse', { exact: false }), {
      target: { value: 'REST-verktøy for saker' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrer delen' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/building-blocks\/tool\//));
  });

  it('registers an A2A agent from its agent card', async () => {
    await open('#/building-blocks/new');
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    fireEvent.click(screen.getByRole('radio', { name: /A2A-agent/ }));
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Skatteveilederen' } });
    fireEvent.change(screen.getByLabelText('Adressen til agenten'), {
      target: { value: 'https://agent.skatt.example.no' },
    });
    expect(
      within(
        screen
          .getByRole('heading', { name: 'Slik blir den seende ut' })
          .closest('section') as HTMLElement,
      ).getByText('Verktøy · koblet til av Testetaten med A2A'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hent agentkortet' }));
    expect(await screen.findByText('Kontrakttest bestått')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Skatteveilederen' })).toBeTruthy();
    expect(screen.getByText('Utgave 0.3')).toBeTruthy();
    expect(
      screen.getByText(/Skatt på tilskudd: svarer på om et tilskudd er skattepliktig/),
    ).toBeTruthy();
    expect(screen.getByText('Har et gyldig agentkort (A2A 1.0)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Begrunnelse', { exact: false }), {
      target: { value: 'Ny agent for skatt' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Registrer delen' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Skatteveilederen' })).toBeTruthy();
  });

  it('asks for the token address and client id with an OAuth client', async () => {
    await open('#/building-blocks/new', { secrets: ['saks-api'] });
    await screen.findByRole('heading', { level: 1, name: 'Legg til i katalogen' });
    fireEvent.change(screen.getByLabelText('Navn'), { target: { value: 'Arkiv' } });
    fireEvent.change(screen.getByLabelText('Adresse til MCP-serveren'), {
      target: { value: 'https://mcp.arkiv.testetaten.example.no' },
    });
    fireEvent.change(screen.getByLabelText('Innlogging'), {
      target: { value: 'oauth-client-credentials' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Kjør kontrakttest' }));

    expect(screen.getByText('Skriv klient-ID-en.')).toBeTruthy();
    expect(screen.getByText('Velg en hemmelighet.')).toBeTruthy();
    expect(screen.queryByLabelText('Navn på header (valgfritt)')).toBeNull();
    expectAccessible();
  });

  it('users without the register right cannot open the form', async () => {
    await openAsViewer('#/building-blocks/new');
    expect(await screen.findByText(/trenger du rettigheten «Legge til i katalogen»/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Registrer delen' })).toBeNull();
    expectAccessible();
  });
});

describe('skills in Katalog', () => {
  it('opens a Digdir skill from a link without its owner', async () => {
    await open('#/building-blocks/skill/klarsprak-i-brev');
    expect(await screen.findByRole('heading', { level: 1, name: 'Klarspråk i brev' })).toBeTruthy();
  });
});

describe('a step flow in Katalog', () => {
  const flow = exampleBlocks.find((b) => b.id === 'postruting') as CatalogItem;
  const stepType: CatalogItem = { ...flow, id: 'call-operation@1', name: 'Kall en operasjon' };

  const lands = async (from: string, to: string) => {
    await open(from);
    await waitFor(() => expect(window.location.hash).toBe(to));
    cleanup();
  };

  it('sends every old step flow address to the flow under Utviklerverktøy, keeping the query', async () => {
    await lands('#/building-blocks/step_flow/postruting', '#/developer/step-flows/postruting');
    await lands(
      '#/building-blocks/step_flow/postruting/edit?flyt=sak',
      '#/developer/step-flows/postruting?flyt=sak',
    );
    await lands('#/building-blocks/step_flow/postruting/yaml', '#/developer/step-flows/postruting');
    await lands('#/building-blocks/step-flow/postruting', '#/developer/step-flows/postruting');
    await lands('#/step-flows/postruting?flyt=sak', '#/developer/step-flows/postruting?flyt=sak');
    await lands('#/step-flows', '#/developer/step-flows');
  });

  it('opens a step type as a building block under Stegtyper, with no link to the step-flow editor', async () => {
    await open(`#/building-blocks/step_flow/${encodeURIComponent(stepType.id)}`, {
      items: [...exampleBlocks, stepType],
    });
    await screen.findByRole('heading', { level: 1, name: 'Kall en operasjon' });
    const crumbs = screen.getByRole('navigation', { name: 'Brødsmuler' });
    expect(within(crumbs).getByRole('link', { name: 'Stegtyper' }).getAttribute('href')).toBe(
      '#/building-blocks/step-types',
    );
    expect(window.location.hash).toBe('#/building-blocks/step_flow/call-operation%401');
    expect(screen.queryByRole('link', { name: /stegflyteditoren/ })).toBeNull();
  });
});

describe('Katalog: modell, verktøy og fart', () => {
  it('leaves out who made and runs a model while the API does not say', async () => {
    await open('#/building-blocks/model/aivar%2Fborealis-27b');
    await screen.findByRole('heading', { level: 1, name: 'Borealis 27B' });
    expect(screen.queryByText('Laget av')).toBeNull();
    expect(screen.queryByText('Drives av')).toBeNull();
  });

  it('shows the block without waiting for the slow overview', async () => {
    const fetch = blocksFetch();
    await renderAt('#/building-blocks/model/aivar%2Fborealis-27b', (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return url.includes('/overview')
        ? new Promise<Response>(() => undefined)
        : fetch(input, init);
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Borealis 27B' })).toBeTruthy();
  });
});
