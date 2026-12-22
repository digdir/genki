// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleServices } from '../../mock';
import { renderLive } from '../../test-utils';
import type { TaskRow } from '../../types';
import { diffLines, filesToRemove, publishesOf, tagLabels } from './log-changes';
import { runTitle } from './log-answers';
import { translator } from '../../i18n';
import type { PublishedDefinition } from '../../types';

const nbT = translator('nb');
const hourMs = 3_600_000;
const now = new Date('2026-12-01T12:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * hourMs).toISOString();

const run = (id: string, hours: number, excerpt: string, status = 'completed'): TaskRow => ({
  id,
  status,
  service: 'rapportassistenten',
  serviceName: 'Rapportassistenten',
  excerpt,
  capability: 'answer',
  version: 7,
  environment: 'prod',
  createdAt: ago(hours),
  endedAt: ago(hours - 0.001),
  channel: 'api',
  actor: { kind: 'person', name: 'Kari' },
});

const tasks = [
  run('run-middle', 30, 'Hva sier evalueringene?'),
  run('run-old', 24 * 12, 'Gammelt spørsmål som feilet', 'failed'),
  run('run-new', 2, 'Hvem eier Altinn?'),
  run('run-failed', 50, 'Hva koster tjenesten?', 'failed'),
];

const v3On = { features: { flags: { tenant: {} } }, tasks };

const questions = (table: HTMLElement) =>
  within(table)
    .getAllByRole('button')
    .map((b) => b.textContent);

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
  window.localStorage.clear();
  window.location.hash = '';
  vi.useFakeTimers({ toFake: ['Date'], now });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Logg › Svar', () => {
  it('lists runs newest first', { timeout: 30000 }, async () => {
    await renderLive('#/services/rapportassistenten/log', v3On);
    const table = await screen.findByRole('table', {}, { timeout: 20000 });
    await waitFor(() =>
      expect(questions(table)).toEqual([
        'Hvem eier Altinn?',
        'Hva sier evalueringene?',
        'Hva koster tjenesten?',
      ]),
    );
  });

  it('keeps the «Feilet» filter when the period changes', async () => {
    const urls = await renderLive('#/services/rapportassistenten/log', v3On);
    await screen.findByRole('table', {}, { timeout: 10000 });
    fireEvent.click(screen.getByRole('radio', { name: /^Feilet/ }));
    await waitFor(() =>
      expect(questions(screen.getByRole('table'))).toEqual(['Hva koster tjenesten?']),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Periode: Siste 7 dager' }));
    fireEvent.click(screen.getByRole('button', { name: 'Siste 30 dager', hidden: true }));
    await waitFor(() =>
      expect(questions(screen.getByRole('table'))).toEqual([
        'Hva koster tjenesten?',
        'Gammelt spørsmål som feilet',
      ]),
    );
    expect((screen.getByRole('radio', { name: /^Feilet/ }) as HTMLInputElement).checked).toBe(true);
    expect(urls.filter((u) => u.includes('/tasks?') && u.includes('limit=25')).at(-1)).toContain(
      'status=failed',
    );
  });

  it('opens the run drawer in the rail when a run is clicked', async () => {
    await renderLive('#/services/rapportassistenten/log', v3On);
    const table = await screen.findByRole('table', {}, { timeout: 10000 });
    const row = await within(table).findByRole('button', { name: 'Hvem eier Altinn?' });
    fireEvent.click(row);
    await waitFor(() => expect(row.getAttribute('aria-current')).toBe('true'));
    expect(screen.getByRole('complementary', { name: 'Assistent' })).toBeTruthy();
  });

  it('closing the panel puts focus back on the run that opened it', async () => {
    await renderLive('#/services/rapportassistenten/log', v3On);
    const table = await screen.findByRole('table', {}, { timeout: 10000 });
    const row = await within(table).findByRole('button', { name: 'Hvem eier Altinn?' });
    row.focus();
    fireEvent.click(row);
    const rail = await screen.findByRole('complementary', { name: 'Assistent' });
    fireEvent.click(await within(rail).findByRole('button', { name: 'Lukk svaret' }));
    fireEvent.click(await within(rail).findByRole('button', { name: 'Lukk' }));
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it('shows «Venter» only when a run waits for approval, and asks the API for interrupted runs', async () => {
    const waiting: TaskRow = {
      ...run('run-waiting', 1, 'Vedtak om tilskudd', 'interrupted'),
      endedAt: null,
      cancellable: true,
      interrupt: { id: 'run-waiting-approval', reason: 'approval' },
    };
    const urls = await renderLive('#/services/rapportassistenten/log', {
      ...v3On,
      tasks: [...tasks, waiting],
    });
    await screen.findByRole('table', {}, { timeout: 10000 });
    fireEvent.click(await screen.findByRole('radio', { name: /^Venter/ }));
    await waitFor(() =>
      expect(questions(screen.getByRole('table'))).toEqual(['Vedtak om tilskudd']),
    );
    expect(urls.some((u) => /\/tasks\?.*status=interrupted/.test(u))).toBe(true);
  });

  it('hides «Venter» when no run waits for approval', async () => {
    await renderLive('#/services/rapportassistenten/log', v3On);
    await screen.findByRole('table', {}, { timeout: 10000 });
    await screen.findByRole('radio', { name: /^Feilet\s*\d/ });
    expect(screen.queryByRole('radio', { name: /^Venter/ })).toBeNull();
  });

  it('approves a waiting run from the drawer, refreshes the list and links to the run page', async () => {
    const waiting: TaskRow = {
      ...run('t2', 1, 'Vedtak om tilskudd', 'interrupted'),
      endedAt: null,
      cancellable: true,
      interrupt: { id: 't2-approval', reason: 'approval' },
    };
    await renderLive('#/services/rapportassistenten/log', { ...v3On, tasks: [...tasks, waiting] });
    const table = await screen.findByRole('table', {}, { timeout: 10000 });
    fireEvent.click(await within(table).findByRole('button', { name: 'Vedtak om tilskudd' }));
    const link = await screen.findByRole('link', { name: 'Åpne kjøringen ›' });
    expect(link.getAttribute('href')).toBe('#/log/t2?service=rapportassistenten');
    expect(screen.getByRole('button', { name: 'Stopp kjøringen' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Godkjenn' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Begrunnelse'), {
      target: { value: 'Utkastet er sjekket mot regelverket' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Godkjenn' }));
    expect(await screen.findByText('Godkjent. Kjøringen fortsetter.')).toBeTruthy();
    await waitFor(() => expect(within(table).getByText('Kjører')).toBeTruthy());
  });

  it('says honestly that «Dekker ikke» cannot be filtered yet', async () => {
    await renderLive('#/services/rapportassistenten/log', v3On);
    await screen.findByRole('table', {}, { timeout: 10000 });
    fireEvent.click(screen.getByRole('radio', { name: 'Dekker ikke' }));
    expect(await screen.findByText(/vet ikke ennå/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

const rapport = exampleServices.find((s) => s.id === 'rapportassistenten');

const withoutLatestReason = (url: string, method: string) => {
  if (method !== 'GET' || !rapport || !/\/definitions\/services\/rapportassistenten$/.test(url))
    return undefined;
  const latest = rapport.latest.version;
  return new Response(
    JSON.stringify({
      ...rapport,
      latest: { ...rapport.latest, reason: '' },
      versions: rapport.versions.map((v) => (v.version === latest ? { ...v, reason: '' } : v)),
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

const olderModel = (url: string, method: string) => {
  if (
    method !== 'GET' ||
    !rapport ||
    !/\/definitions\/services\/rapportassistenten\/versions\/6$/.test(url)
  )
    return undefined;
  const definition = rapport.latest.definition as { spec: Record<string, unknown> };
  return new Response(
    JSON.stringify({
      ...rapport.latest,
      ...rapport.versions.find((v) => v.version === 6),
      definition: {
        ...definition,
        spec: { ...definition.spec, model: { primary: 'aivar/qwen3-8', residency: 'norway' } },
      },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
};

describe('runTitle', () => {
  it('names a run without a question by where it came from, and an erased run as erased', () => {
    const backOffice = { ...run('run-a2a', 1, ''), channel: null };
    expect(runTitle(backOffice, nbT)).toBe('Kjøring fra Utløser');
    expect(runTitle({ ...backOffice, channel: 'batch' }, nbT)).toBe('Kjøring fra Massekjøring');
    expect(runTitle({ ...backOffice, erasure: { reason: 'retention', at: ago(1) } }, nbT)).toBe(
      'Innhold slettet',
    );
    expect(runTitle(run('run-q', 1, 'Hvem eier Altinn?'), nbT)).toBe('Hvem eier Altinn?');
  });
});

describe('Logg › Endringer', () => {
  it('lists one row per publish with its reason, and «Ingen begrunnelse» when it is empty', async () => {
    await renderLive('#/services/rapportassistenten/log/changes', v3On, withoutLatestReason);
    await screen.findByText('Nye kilder fra Kudos', {}, { timeout: 10000 });
    const publishes = screen
      .getAllByRole('listitem')
      .filter((r) => r.classList.contains('v3-log-publish'));
    expect(publishes).toHaveLength(rapport?.versions.length ?? 0);
    expect(within(publishes[0] as HTMLElement).getByText('Ingen begrunnelse')).toBeTruthy();
    expect(within(publishes[1] as HTMLElement).getByText('Nye kilder fra Kudos')).toBeTruthy();
    expect(screen.getByText(/Én rad per publisering/)).toBeTruthy();
  });

  it('«Gjenopprett i testutgaven» changes the testutgave and publishes nothing', async () => {
    const writes: string[] = [];
    await renderLive('#/services/rapportassistenten/log/changes', v3On, (url, method) => {
      if (method !== 'GET') writes.push(`${method} ${url}`);
      return olderModel(url, method);
    });
    const older = await screen.findByText('Nye kilder fra Kudos', {}, { timeout: 10000 });
    expect(screen.queryByText(/ikke publisert/)).toBeNull();
    const row = older.closest('li') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Gjenopprett i testutgaven' }));
    expect(
      await screen.findByText(/er lagt i testutgaven\. Ingenting er publisert\./),
    ).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/endring(er)? ikke publisert/)).toBeTruthy());
    expect(writes.filter((w) => /POST \S*\/definitions(\?|$)/.test(w))).toEqual([]);
    expect(writes.filter((w) => /environments\/.*rollback/.test(w))).toEqual([]);
  });
});

const version = (n: number, spec: Record<string, unknown>, reason = ''): PublishedDefinition => ({
  kind: 'Service',
  tenant: 't',
  id: 's',
  version: n,
  publishedBy: 'employee:x',
  publishedAt: `2026-11-${10 + n}T10:00:00Z`,
  reason,
  definition: {
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: 't', id: 's' },
    spec: {
      purpose: 'p',
      input: { accepts: ['text/plain'] },
      output: { kind: 'answer' },
      strategy: { id: 'agent-loop', version: 1, config: { instructions: 'Svar kort.' } },
      model: { primary: 'a' },
      ...spec,
    },
  },
});

describe('restoring an older publish', () => {
  it('removes the files only the testutgave has, and keeps the rest', () => {
    expect(
      filesToRemove(
        { 'prompts/ny.md': 'Ny', 'prompts/felles.md': 'Nå' },
        { 'prompts/felles.md': 'Før' },
      ),
    ).toEqual(['prompts/ny.md']);
  });
});

describe('Endringer tags and diff', () => {
  const names = {
    dataset: (r: string) => r,
    model: (m: string) => m.toUpperCase(),
    tool: (r: string) => r,
  };

  it('tags a model swap as Modell and shows it as before and after rows', () => {
    const [latest] = publishesOf([version(1, {}), version(2, { model: { primary: 'b' } })]);
    expect(tagLabels(nbT, latest?.changes ?? [])).toEqual(['Modell']);
    expect(diffLines(nbT, latest?.changes ?? [], names)).toEqual([
      { op: 'remove', text: 'Modell: A' },
      { op: 'add', text: 'Modell: B' },
    ]);
  });

  it('shows instructions as a line diff', () => {
    const [latest] = publishesOf([
      version(1, {}),
      version(2, {
        strategy: {
          id: 'agent-loop',
          version: 1,
          config: { instructions: 'Svar kort.\nBruk kilder.' },
        },
      }),
    ]);
    expect(tagLabels(nbT, latest?.changes ?? [])).toEqual(['Instruksjoner']);
    expect(diffLines(nbT, latest?.changes ?? [], names)).toEqual([
      { op: 'add', text: 'Bruk kilder.' },
    ]);
  });

  it('tags Utforming, Kildekrav and Slår opp i from what changed', () => {
    const [latest] = publishesOf([
      version(1, {}),
      version(2, {
        interface: { layout: { kind: 'chat' } },
        guardrails: { 'require-sources': true },
        knowledge: { datasets: [{ dataset: 'kudos' }] },
      }),
    ]);
    expect(new Set(tagLabels(nbT, latest?.changes ?? []))).toEqual(
      new Set(['Utforming', 'Kildekrav', 'Slår opp i']),
    );
  });
});
