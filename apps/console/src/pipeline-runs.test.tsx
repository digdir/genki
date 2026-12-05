// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from './api';
import { PipelineRuns } from './screens/config/PipelineRuns';
import { Pipelines } from './screens/config/Pipelines';
import type { PipelineRun } from './types';

document.getAnimations ??= () => [];
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
};
afterEach(cleanup);

interface Call {
  method: string;
  path: string;
  headers: Headers;
}

type Route = (call: Call) => [number, unknown];

const platform = (routes: Record<string, Route>) => {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const path = `${url.pathname.replace(/^\/api/, '')}${url.search}`;
    const method = init?.method ?? 'GET';
    const call = { method, path, headers: new Headers(init?.headers) };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    const [status, body] = handler ? handler(call) : [404, { title: 'Not found' }];
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { calls, api: createApiClient({ baseUrl: '/api', fetch, token: () => 'ops' }) };
};

const base = '/operator/datasets/kudos/pipelines';
const list = `${base}/filer/executions`;
const action = (execution: string, name: string) => `${list}/${execution}/${name}`;

const run = (id: string, more: Partial<PipelineRun> = {}): PipelineRun => ({
  id,
  dataset: 'kudos',
  pipeline: 'filer',
  status: 'succeeded',
  startedBy: 'operator:entra:ola',
  startedByName: 'Ola Drift',
  startedAt: '2026-11-20T08:00:00Z',
  endedAt: '2026-11-20T08:12:30Z',
  runsAsJobs: true,
  ...more,
});

const listing =
  (runs: PipelineRun[]): Route =>
  () => [200, { data: runs, backend: { name: 'knowledge', available: true }, nextRunAt: null }];

const reasonOf = (call: Call | undefined) =>
  decodeURIComponent(call?.headers.get('change-reason') ?? '');

const rowOf = async (text: RegExp | string) => {
  const cell = await screen.findByText(text);
  const row = cell.closest('tr');
  if (!row) throw new Error('no row');
  return within(row);
};

const typeReason = (text: string) =>
  fireEvent.change(screen.getByRole('textbox', { name: /Begrunnelse/ }), {
    target: { value: text },
  });

describe('a pipeline run list in the console', () => {
  it('shows each run status: queued, running, waiting, cancel requested, succeeded, succeeded with failed documents, failed, cancelled', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r-queued', { status: 'queued', endedAt: undefined }),
        run('r-running', { status: 'running', endedAt: undefined }),
        run('r-waiting', { status: 'waiting', endedAt: undefined }),
        run('r-ending', {
          status: 'running',
          endedAt: undefined,
          cancelRequestedAt: '2026-11-20T08:05:00Z',
        }),
        run('r-done', { report: { stored: 4, skipped: 0, failed: [] } }),
        run('r-failed-docs', { report: { stored: 4, skipped: 0, failed: [], failedDocuments: 2 } }),
        run('r-failed', { status: 'failed', error: 'listing failed' }),
        run('r-cancelled', { status: 'cancelled' }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const table = await screen.findByRole('table', { name: 'Innlesinger' });
    const statuses = within(table)
      .getAllByTestId('run-status')
      .map((s) => s.textContent);
    expect(statuses).toEqual([
      'I kø',
      'Pågår',
      'Venter',
      'Avbryter …',
      'Fullført',
      'Fullført med feilede dokumenter',
      'Feilet',
      'Avbrutt',
    ]);
  });

  it('shows an open run as listing while its report is empty, then as N of M documents done', async () => {
    let runs = [run('r1', { status: 'running', endedAt: undefined })];
    const { api } = platform({ [`GET ${list}`]: () => listing(runs)({} as Call) });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={30} />);
    expect(await screen.findByText(/Lister dokumenter/)).toBeTruthy();
    runs = [
      run('r1', {
        status: 'running',
        endedAt: undefined,
        report: { stored: 3, skipped: 1, failed: [], new: 6, changed: 4, unchanged: 90 },
      }),
    ];
    expect(await screen.findByText('4 av 10 dokumenter ferdige')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Dokumenter ferdige' });
    expect(bar.getAttribute('value')).toBe('4');
    expect(bar.getAttribute('max')).toBe('10');
  });

  it('shows the count of failed documents of an ended run', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          report: {
            stored: 40,
            skipped: 2,
            failed: [],
            failedDocuments: 3,
            new: 45,
            changed: 0,
            unchanged: 10,
            chunks: 812,
          },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const row = await rowOf('3 dokumenter feilet');
    fireEvent.click(row.getByRole('button', { name: /Vis detaljer/ }));
    const report = screen.getByRole('group', { name: 'Rapport' });
    expect(within(report).getByText('812')).toBeTruthy();
    expect(within(report).getByText('Feilede dokumenter').nextSibling?.textContent).toBe('3');
  });

  it('tags push runs as uploads and links a replacement run to the run that started it', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r-replacement', {
          startedBy: 'replacement',
          startedByName: undefined,
          startedAt: '2026-11-21T02:00:00Z',
          replaces: 'r-sender',
        }),
        run('r-push', { push: true, startedAt: '2026-11-20T12:00:00Z' }),
        run('r-sender', { startedAt: '2026-11-20T08:00:00Z' }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const push = await rowOf('Opplasting');
    expect(push.getByText('Opplasting')).toBeTruthy();
    const replacement = await rowOf(/Erstatningsløp/);
    fireEvent.click(
      replacement.getByRole('button', { name: /Gå til innlesingen som startet det/ }),
    );
    const sender = screen.getByTestId('run-r-sender');
    expect(
      within(sender)
        .getByRole('button', { name: /Skjul detaljer/ })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('cancel sends the typed reason to the cancel route', async () => {
    const { api, calls } = platform({
      [`GET ${list}`]: listing([run('r1', { status: 'running', endedAt: undefined })]),
      [`POST ${action('r1', 'cancel')}`]: () => [200, run('r1', { status: 'running' })],
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    typeReason('Feil filter, starter på nytt');
    fireEvent.click(screen.getByRole('button', { name: 'Avbryt innlesingen' }));
    await waitFor(() =>
      expect(reasonOf(calls.find((c) => c.path === action('r1', 'cancel')))).toBe(
        'Feil filter, starter på nytt',
      ),
    );
  });

  it('resend sends the typed reason to the redrive route, only on an ended run with failed documents or a failed listing', async () => {
    const { api, calls } = platform({
      [`GET ${list}`]: listing([
        run('r-clean', { report: { stored: 4, skipped: 0, failed: [] } }),
        run('r-open', {
          status: 'running',
          endedAt: undefined,
          report: { stored: 1, skipped: 0, failed: [], failedDocuments: 1 },
        }),
        run('r-dead', { report: { stored: 4, skipped: 0, failed: [], failedDocuments: 2 } }),
      ]),
      [`POST ${action('r-dead', 'redrive')}`]: () => [202, run('r-dead', { status: 'running' })],
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const buttons = await screen.findAllByRole('button', { name: 'Send feilede på nytt' });
    expect(buttons).toHaveLength(1);
    const [resend] = buttons;
    if (!resend) throw new Error('no resend button');
    expect(screen.getByTestId('run-r-dead').contains(resend)).toBe(true);
    fireEvent.click(resend);
    typeReason('Docling er oppe igjen');
    fireEvent.click(screen.getByRole('button', { name: 'Send på nytt' }));
    await waitFor(() =>
      expect(reasonOf(calls.find((c) => c.path === action('r-dead', 'redrive')))).toBe(
        'Docling er oppe igjen',
      ),
    );
  });

  it('readmit sends the typed reason to the readmit route, on an open run in lockdown, and shows when its admission runs out', async () => {
    const { api, calls } = platform({
      [`GET ${list}`]: listing([
        run('r-locked', {
          status: 'running',
          endedAt: undefined,
          admissionRunsOutAt: '2026-11-21T08:00:00Z',
        }),
        run('r-free', { status: 'running', endedAt: undefined }),
      ]),
      [`POST ${action('r-locked', 'readmit')}`]: () => [200, run('r-locked')],
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const buttons = await screen.findAllByRole('button', { name: 'Slipp inn igjen' });
    expect(buttons).toHaveLength(1);
    const locked = within(screen.getByTestId('run-r-locked'));
    expect(locked.getByText(/Slipp inn utløper/)).toBeTruthy();
    fireEvent.click(locked.getByRole('button', { name: 'Slipp inn igjen' }));
    typeReason('Fyllingen må gå ferdig i natt');
    fireEvent.click(screen.getByRole('button', { name: 'Slipp inn' }));
    await waitFor(() =>
      expect(reasonOf(calls.find((c) => c.path === action('r-locked', 'readmit')))).toBe(
        'Fyllingen må gå ferdig i natt',
      ),
    );
  });

  it.each([400, 403, 409])(
    "shows the API's own message when it refuses an action with %i",
    async (status) => {
      const message = `refused with ${status}: wait for the open run`;
      const { api } = platform({
        [`GET ${list}`]: listing([
          run('r1', { report: { stored: 1, skipped: 0, failed: [], failedDocuments: 1 } }),
        ]),
        [`POST ${action('r1', 'redrive')}`]: () => [
          status,
          { title: 'Refused', status, errors: [{ path: 'execution', message }] },
        ],
      });
      render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
      fireEvent.click(await screen.findByRole('button', { name: 'Send feilede på nytt' }));
      typeReason('Docling er oppe igjen');
      fireEvent.click(screen.getByRole('button', { name: 'Send på nytt' }));
      expect((await screen.findByRole('alert')).textContent).toContain(message);
    },
  );

  it('explains why a cancelled run cannot be sent again instead of hiding the button', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          status: 'cancelled',
          report: { stored: 1, skipped: 0, failed: [], failedDocuments: 4 },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const row = within(await screen.findByTestId('run-r1'));
    expect(row.getByText(/En avbrutt innlesing kan ikke sendes på nytt/)).toBeTruthy();
    expect(row.queryByRole('button', { name: 'Send feilede på nytt' })).toBeNull();
  });

  it("warns before every resend that a replacement run may follow, and names the run's earlier replacement run", async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r-replacement', {
          startedBy: 'replacement',
          startedAt: '2026-11-21T02:00:00Z',
          replaces: 'r-sender',
        }),
        run('r-sender', { report: { stored: 4, skipped: 0, failed: [], failedDocuments: 2 } }),
        run('r-other', {
          startedAt: '2026-11-19T08:00:00Z',
          report: { stored: 4, skipped: 0, failed: [], failedDocuments: 1 },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    await screen.findByTestId('run-r-other');
    fireEvent.click(
      within(screen.getByTestId('run-r-other')).getByRole('button', {
        name: 'Send feilede på nytt',
      }),
    );
    let dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/arbeideren starte et erstatningsløp av seg selv/)).toBeTruthy();
    expect(dialog.queryByText(/Sist startet denne innlesingen/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Lukk' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(
      within(screen.getByTestId('run-r-sender')).getByRole('button', {
        name: 'Send feilede på nytt',
      }),
    );
    dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/arbeideren starte et erstatningsløp av seg selv/)).toBeTruthy();
    expect(dialog.getByText(/Sist startet denne innlesingen erstatningsløpet fra/)).toBeTruthy();
  });

  it('keeps the typed reason when the run list refetches while a dialog is open', async () => {
    const { api, calls } = platform({
      [`GET ${list}`]: listing([run('r1', { status: 'running', endedAt: undefined })]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={20} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    typeReason('Feil filter i kilden');
    const before = calls.filter((c) => c.path === list).length;
    await waitFor(() =>
      expect(calls.filter((c) => c.path === list).length).toBeGreaterThan(before + 1),
    );
    expect(
      (screen.getByRole('textbox', { name: /Begrunnelse/ }) as HTMLTextAreaElement).value,
    ).toBe('Feil filter i kilden');
  });

  it('polls the run list while a run is open, and stops when none is', async () => {
    let runs = [run('r1', { status: 'running', endedAt: undefined })];
    const { api, calls } = platform({ [`GET ${list}`]: () => listing(runs)({} as Call) });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={20} />);
    await screen.findByText('Pågår');
    await waitFor(() => expect(calls.filter((c) => c.path === list).length).toBeGreaterThan(2));
    runs = [run('r1')];
    await screen.findByText('Fullført');
    const settled = calls.filter((c) => c.path === list).length;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(calls.filter((c) => c.path === list).length).toBe(settled);
    fireEvent.click(screen.getByRole('button', { name: 'Oppdater' }));
    await waitFor(() => expect(calls.filter((c) => c.path === list).length).toBe(settled + 1));
  });

  it("shows an engine switch's fill run without actions and points to the switch", async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r-fill', {
          status: 'running',
          endedAt: undefined,
          engineSwitch: 'sw-1',
          admissionRunsOutAt: '2026-11-21T08:00:00Z',
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const row = within(await screen.findByTestId('run-r-fill'));
    expect(row.getByText('Motorbytte')).toBeTruthy();
    expect(row.getByText(/Styres av byttet av søkemotor/)).toBeTruthy();
    for (const name of ['Avbryt', 'Send feilede på nytt', 'Slipp inn igjen'])
      expect(row.queryByRole('button', { name })).toBeNull();
  });
  it('offers resend on a run whose listing failed, since redrive sends its listing job back', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r-listing', {
          status: 'failed',
          error:
            'listing the source failed after its retries; send the run back once the source answers',
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const row = within(await screen.findByTestId('run-r-listing'));
    expect(row.getByRole('button', { name: 'Send feilede på nytt' })).toBeTruthy();
  });

  it('shows a run started with Kjør in the run list without pressing Oppdater', async () => {
    let runs: PipelineRun[] = [];
    const { api } = platform({
      [`GET ${base}`]: () => [
        200,
        {
          data: [{ id: 'filer', version: 1, spec: { name: 'Filer' } }],
          backend: { name: 'knowledge', available: true },
        },
      ],
      [`GET ${base}/filer/versions`]: () => [200, { data: [] }],
      [`GET ${list}`]: () => listing(runs)({} as Call),
      [`POST ${base}/filer/execute`]: () => {
        runs = [run('r-new', { status: 'running', endedAt: undefined })];
        return [202, runs[0]];
      },
    });
    render(<Pipelines api={api} base={base} />);
    fireEvent.click(await screen.findByRole('button', { name: /Åpne/ }));
    await screen.findByText('Ingen innlesinger ennå.');
    fireEvent.click(screen.getByRole('button', { name: 'Kjør' }));
    expect(await screen.findByTestId('run-r-new')).toBeTruthy();
  });
});
