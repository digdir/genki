// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

type Route = (call: Call) => [number, unknown] | Promise<[number, unknown]>;

const platform = (routes: Record<string, Route>) => {
  const calls: Call[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const path = `${url.pathname.replace(/^\/api/, '')}${url.search}`;
    const method = init?.method ?? 'GET';
    const call = { method, path, headers: new Headers(init?.headers) };
    calls.push(call);
    const handler = routes[`${method} ${path}`];
    const [status, body] = handler ? await handler(call) : [404, { title: 'Not found' }];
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
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell')[1]?.textContent);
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
    const now = () => Date.parse('2026-11-20T08:02:05Z');
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={30} now={now} />);
    expect(await screen.findByText('Lister dokumenter … (2 min 5 s)')).toBeTruthy();
    runs = [
      run('r1', {
        status: 'running',
        endedAt: undefined,
        report: { stored: 3, skipped: 1, failed: [], new: 6, changed: 4, unchanged: 0 },
      }),
    ];
    expect(await screen.findByText('4 av 10 dokumenter ferdige')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'Dokumenter ferdige' });
    expect(bar.getAttribute('value')).toBe('4');
    expect(bar.getAttribute('max')).toBe('10');
  });

  it('shows documents done without a total once the listing found unchanged documents, since some of them may be sent again', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          status: 'running',
          endedAt: undefined,
          report: { stored: 12, skipped: 1, failed: [], new: 2, changed: 3, unchanged: 400 },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    expect(await screen.findByText('13 dokumenter ferdige så langt')).toBeTruthy();
    expect(screen.queryByText(/av 5 dokumenter/)).toBeNull();
    expect(
      screen.getByRole('progressbar', { name: 'Dokumenter ferdige' }).hasAttribute('value'),
    ).toBe(false);
  });

  it('shows a replacement run as documents done so far, since it has no listing', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          status: 'running',
          endedAt: undefined,
          startedBy: 'replacement',
          replaces: 'r0',
          report: { stored: 120, skipped: 0, failed: [] },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    expect(await screen.findByText('120 dokumenter ferdige så langt')).toBeTruthy();
    expect(screen.queryByText(/Lister dokumenter/)).toBeNull();
  });

  it('shows an upload run as documents done so far, since it lists nothing and counts its documents as they come', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          status: 'running',
          endedAt: undefined,
          push: true,
          report: { stored: 1, skipped: 0, failed: [], new: 2, changed: 0, unchanged: 0 },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    expect(await screen.findByText('1 dokument ferdig så langt')).toBeTruthy();
    expect(screen.queryByText(/av 2 dokumenter/)).toBeNull();
    expect(screen.queryByText(/Lister dokumenter/)).toBeNull();
  });

  it('shows a waiting run as waiting for approval, not as documents done', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          status: 'waiting',
          endedAt: undefined,
          report: { stored: 0, skipped: 0, failed: [], new: 5000, changed: 0, unchanged: 0 },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    expect(await screen.findByText(/Den venter på godkjenning/)).toBeTruthy();
    expect(screen.queryByText(/dokumenter ferdige/)).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('shows a run that does not run as jobs as running with its elapsed time, since its report comes when it ends', async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', { status: 'running', endedAt: undefined, runsAsJobs: false }),
      ]),
    });
    const now = () => Date.parse('2026-11-20T08:00:40Z');
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} now={now} />);
    expect(await screen.findByText(/Pågår \(40 s\)/)).toBeTruthy();
    expect(screen.queryByText(/Lister dokumenter/)).toBeNull();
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

  it("counts an in-process run's failed documents from its report's failed list, since only a run of jobs counts failedDocuments", async () => {
    const { api } = platform({
      [`GET ${list}`]: listing([
        run('r1', {
          runsAsJobs: false,
          report: { stored: 5, skipped: 0, failed: ['a.pdf', 'b.pdf'] },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const row = await rowOf('2 dokumenter feilet');
    expect(row.getByText('Fullført med feilede dokumenter')).toBeTruthy();
    expect(row.queryByRole('button', { name: 'Send feilede på nytt' })).toBeNull();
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
        run('r-sender', { startedAt: '2026-11-20T08:00:00Z', startedByName: 'Kari Sender' }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const push = await rowOf('Opplasting');
    expect(push.getByText('Opplasting')).toBeTruthy();
    const replacement = await rowOf(/Erstatningsløp/);
    const sender = await rowOf('Kari Sender');
    fireEvent.click(
      replacement.getByRole('button', { name: /Gå til innlesingen som startet det/ }),
    );
    expect(
      sender.getByRole('button', { name: /Skjul detaljer/ }).getAttribute('aria-expanded'),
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
        run('r-dead', {
          startedByName: 'Kari Død',
          report: { stored: 4, skipped: 0, failed: [], failedDocuments: 2 },
        }),
      ]),
      [`POST ${action('r-dead', 'redrive')}`]: () => [202, run('r-dead', { status: 'running' })],
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const buttons = await screen.findAllByRole('button', { name: 'Send feilede på nytt' });
    expect(buttons).toHaveLength(1);
    const [resend] = buttons;
    if (!resend) throw new Error('no resend button');
    expect((await rowOf('Kari Død')).getByRole('button', { name: 'Send feilede på nytt' })).toBe(
      resend,
    );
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
          startedByName: 'Kari Låst',
        }),
        run('r-free', { status: 'running', endedAt: undefined }),
      ]),
      [`POST ${action('r-locked', 'readmit')}`]: () => [200, run('r-locked')],
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    const buttons = await screen.findAllByRole('button', { name: 'Slipp inn igjen' });
    expect(buttons).toHaveLength(1);
    const locked = await rowOf('Kari Låst');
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

  const refusable = [
    run('r-open', {
      status: 'running',
      endedAt: undefined,
      admissionRunsOutAt: '2026-11-21T08:00:00Z',
      startedByName: 'Kari Åpen',
    }),
    run('r-ended', {
      startedByName: 'Kari Ferdig',
      report: { stored: 1, skipped: 0, failed: [], failedDocuments: 1 },
    }),
  ];
  const actions = [
    {
      name: 'cancel',
      run: 'r-open',
      who: 'Kari Åpen',
      button: 'Avbryt',
      confirm: 'Avbryt innlesingen',
    },
    {
      name: 'redrive',
      run: 'r-ended',
      who: 'Kari Ferdig',
      button: 'Send feilede på nytt',
      confirm: 'Send på nytt',
    },
    {
      name: 'readmit',
      run: 'r-open',
      who: 'Kari Åpen',
      button: 'Slipp inn igjen',
      confirm: 'Slipp inn',
    },
  ];
  it.each(actions.flatMap((a) => [400, 403, 409].map((status) => ({ ...a, status }))))(
    "shows the API's own message when it refuses $name with $status",
    async ({ name, run: target, who, button, confirm, status }) => {
      const message = `refused with ${status}: wait for the open run`;
      const { api } = platform({
        [`GET ${list}`]: listing(refusable),
        [`POST ${action(target, name)}`]: () => [
          status,
          { title: 'Refused', status, errors: [{ path: 'execution', message }] },
        ],
      });
      render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
      fireEvent.click((await rowOf(who)).getByRole('button', { name: button }));
      typeReason('Docling er oppe igjen');
      fireEvent.click(screen.getByRole('button', { name: confirm }));
      expect((await screen.findByRole('alert')).textContent).toContain(message);
    },
  );

  it("shows the API's own title when a refusal carries no errors", async () => {
    const { api } = platform({
      [`GET ${list}`]: listing(refusable),
      [`POST ${action('r-open', 'cancel')}`]: () => [
        409,
        { title: 'The run has already ended', status: 409 },
      ],
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    fireEvent.click((await rowOf('Kari Åpen')).getByRole('button', { name: 'Avbryt' }));
    typeReason('Feil filter i kilden');
    fireEvent.click(screen.getByRole('button', { name: 'Avbryt innlesingen' }));
    expect((await screen.findByRole('alert')).textContent).toContain('The run has already ended');
  });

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
    const row = await rowOf(/En avbrutt innlesing kan ikke sendes på nytt/);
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
        run('r-sender', {
          startedByName: 'Kari Sender',
          report: { stored: 4, skipped: 0, failed: [], failedDocuments: 2 },
        }),
        run('r-other', {
          startedByName: 'Kari Annen',
          startedAt: '2026-11-19T08:00:00Z',
          report: { stored: 4, skipped: 0, failed: [], failedDocuments: 1 },
        }),
      ]),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={60_000} />);
    fireEvent.click(
      (await rowOf('Kari Annen')).getByRole('button', { name: 'Send feilede på nytt' }),
    );
    let dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/arbeideren starte et erstatningsløp av seg selv/)).toBeTruthy();
    expect(dialog.queryByText(/Sist startet denne innlesingen/)).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: 'Lukk' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(
      (await rowOf('Kari Sender')).getByRole('button', { name: 'Send feilede på nytt' }),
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

  it('keeps the list, the open dialog and its reason, and goes on polling, when one poll fails', async () => {
    let fail = false;
    const { api, calls } = platform({
      [`GET ${list}`]: () =>
        fail
          ? [500, { title: 'Internal error', status: 500 }]
          : listing([run('r1', { status: 'running', endedAt: undefined })])({} as Call),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={20} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Avbryt' }));
    typeReason('Feil filter i kilden');
    const before = calls.filter((c) => c.path === list).length;
    fail = true;
    expect(await screen.findByText(/Klarte ikke å oppdatere listen/)).toBeTruthy();
    await waitFor(() =>
      expect(calls.filter((c) => c.path === list).length).toBeGreaterThan(before + 2),
    );
    expect(screen.getByRole('table', { name: 'Innlesinger' })).toBeTruthy();
    expect(
      (screen.getByRole('textbox', { name: /Begrunnelse/ }) as HTMLTextAreaElement).value,
    ).toBe('Feil filter i kilden');
    fail = false;
    await waitFor(() => expect(screen.queryByText(/Klarte ikke å oppdatere listen/)).toBeNull());
  });

  it('says only that the list could not be updated when a read fails and no run is open, since nothing reads it again', async () => {
    let fail = false;
    const { api } = platform({
      [`GET ${list}`]: () =>
        fail ? [500, { title: 'Internal error', status: 500 }] : listing([run('r1')])({} as Call),
    });
    render(<PipelineRuns api={api} base={base} id="filer" pollMs={20} />);
    await screen.findByText('Fullført');
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: 'Oppdater' }));
    expect(await screen.findByText(/Klarte ikke å oppdatere listen/)).toBeTruthy();
    expect(screen.queryByText(/Prøver igjen/)).toBeNull();
    expect(screen.getByRole('table', { name: 'Innlesinger' })).toBeTruthy();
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
    const row = await rowOf('Motorbytte');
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
    const row = await rowOf('Feilet');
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
    expect(await rowOf(/Lister dokumenter/)).toBeTruthy();
  });
});

describe('Kjør in the console', () => {
  /** Opens the pipeline Filer with the given execute route and an empty or given run list. */
  const openPipeline = async (execute: Route, before: PipelineRun[] = []) => {
    let runs = before;
    const platformOf = platform({
      [`GET ${base}`]: () => [
        200,
        {
          data: [{ id: 'filer', version: 1, spec: { name: 'Filer' } }],
          backend: { name: 'knowledge', available: true },
        },
      ],
      [`GET ${base}/filer/versions`]: () => [200, { data: [] }],
      [`GET ${list}`]: () => listing(runs)({} as Call),
      [`POST ${base}/filer/execute`]: async (call) => {
        const answer = await execute(call);
        if (answer[0] === 202) runs = [answer[1] as PipelineRun, ...runs];
        return answer;
      },
    });
    render(<Pipelines api={platformOf.api} base={base} />);
    fireEvent.click(await screen.findByRole('button', { name: /Åpne/ }));
    await screen.findByRole('button', { name: 'Kjør' });
    return platformOf;
  };

  const held = () => {
    let answer: (value: [number, unknown]) => void = () => undefined;
    const answered = new Promise<[number, unknown]>((resolve) => (answer = resolve));
    return { route: (() => answered) as Route, answer };
  };

  const executes = (calls: Call[]) =>
    calls.filter((c) => c.method === 'POST' && c.path.endsWith('/execute')).length;

  it('sends one execute request when Kjør is clicked twice while the first runs', async () => {
    const pending = held();
    const { calls } = await openPipeline(pending.route);
    const kjor = screen.getByRole('button', { name: 'Kjør' });
    // Both clicks in one act, so the second comes before React shows Kjør busy.
    act(() => {
      kjor.click();
      kjor.click();
    });
    await waitFor(() => expect(executes(calls)).toBe(1));
    pending.answer([202, run('r-new', { status: 'running', endedAt: undefined })]);
    await screen.findByText('Innlesingen er startet.');
    expect(executes(calls)).toBe(1);
  });

  it('shows Kjør busy and disabled until the execute request answers', async () => {
    const pending = held();
    await openPipeline(pending.route);
    fireEvent.click(screen.getByRole('button', { name: 'Kjør' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Kjør' }).getAttribute('aria-busy')).toBe('true'),
    );
    expect(screen.getByRole('button', { name: 'Kjør' }).getAttribute('aria-disabled')).toBe('true');
    pending.answer([202, run('r-new', { status: 'running', endedAt: undefined })]);
    await screen.findByText('Innlesingen er startet.');
    const kjor = screen.getByRole('button', { name: 'Kjør' });
    expect(kjor.getAttribute('aria-busy')).not.toBe('true');
    expect(kjor.getAttribute('aria-disabled')).not.toBe('true');
  });

  it("opens the new run's row in the run list after Kjør starts it", async () => {
    await openPipeline(
      () => [202, run('r-new', { status: 'running', endedAt: undefined })],
      [run('r-old')],
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kjør' }));
    const row = await rowOf(/Lister dokumenter/);
    await waitFor(() =>
      expect(
        row.getByRole('button', { name: 'Skjul detaljer' }).getAttribute('aria-expanded'),
      ).toBe('true'),
    );
    expect(await rowOf('Fullført')).toBeTruthy();
  });

  it('keeps focus on Kjør after it starts a run and opens its row', async () => {
    await openPipeline(
      () => [202, run('r-new', { status: 'running', endedAt: undefined })],
      [run('r-old')],
    );
    const kjor = screen.getByRole('button', { name: 'Kjør' });
    kjor.focus();
    fireEvent.click(kjor);
    const row = await rowOf(/Lister dokumenter/);
    await waitFor(() =>
      expect(
        row.getByRole('button', { name: 'Skjul detaljer' }).getAttribute('aria-expanded'),
      ).toBe('true'),
    );
    await new Promise((done) => requestAnimationFrame(() => done(undefined)));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Kjør' }));
  });

  it('keeps reading the run list until it holds the run Kjør started', async () => {
    let reads = 0;
    const { api } = platform({
      [`GET ${list}`]: () => {
        reads += 1;
        return listing(
          reads <= 2
            ? [run('r-old')]
            : [run('r-new', { status: 'running', endedAt: undefined }), run('r-old')],
        )({} as Call);
      },
    });
    render(
      <PipelineRuns api={api} base={base} id="filer" pollMs={20} started={1} startedRun="r-new" />,
    );
    const row = await rowOf(/Lister dokumenter/);
    await waitFor(() =>
      expect(
        row.getByRole('button', { name: 'Skjul detaljer' }).getAttribute('aria-expanded'),
      ).toBe('true'),
    );
  });

  it('stops reading the run list when the run Kjør started never shows', async () => {
    let reads = 0;
    const { api } = platform({
      [`GET ${list}`]: () => {
        reads += 1;
        return listing([run('r-old')])({} as Call);
      },
    });
    render(
      <PipelineRuns api={api} base={base} id="filer" pollMs={5} started={1} startedRun="r-new" />,
    );
    await rowOf('Fullført');
    await new Promise((done) => setTimeout(done, 300));
    const settled = reads;
    await new Promise((done) => setTimeout(done, 100));
    expect(reads).toBe(settled);
    expect(reads).toBeLessThan(15);
  });

  it('waits again for the next run Kjør starts after an earlier one never showed', async () => {
    let reads = 0;
    let later = Number.POSITIVE_INFINITY;
    const { api } = platform({
      [`GET ${list}`]: () => {
        reads += 1;
        return listing(
          reads >= later
            ? [run('r-b', { status: 'running', endedAt: undefined }), run('r-old')]
            : [run('r-old')],
        )({} as Call);
      },
    });
    const view = render(
      <PipelineRuns api={api} base={base} id="filer" pollMs={5} started={1} startedRun="r-a" />,
    );
    await rowOf('Fullført');
    await new Promise((done) => setTimeout(done, 300));
    later = reads + 2;
    view.rerender(
      <PipelineRuns api={api} base={base} id="filer" pollMs={5} started={2} startedRun="r-b" />,
    );
    const row = await rowOf(/Lister dokumenter/);
    await waitFor(() =>
      expect(
        row.getByRole('button', { name: 'Skjul detaljer' }).getAttribute('aria-expanded'),
      ).toBe('true'),
    );
  });

  it("says the run is queued when Kjør's run waits for the open one", async () => {
    await openPipeline(
      () => [202, run('r-new', { status: 'queued', endedAt: undefined })],
      [run('r-open', { status: 'running', endedAt: undefined })],
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kjør' }));
    expect(
      await screen.findByText(
        'Innlesingen står i kø og starter når den åpne innlesingen er ferdig.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('Innlesingen er startet.')).toBeNull();
  });

  it("shows a run conflict's own text with the API's words, not the write-key notice", async () => {
    const words = 'pipeline filer of kudos already has a queued run';
    await openPipeline(() => [
      409,
      { title: 'Conflict', errors: [{ path: 'pipeline', message: words }] },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Kjør' }));
    const alert = await screen.findByText(/Innlesingen ble ikke startet fordi en annen/);
    expect(alert.textContent).toContain(words);
    expect(screen.queryByText('Krever egen skrivenøkkel og en beslutning')).toBeNull();
  });

  it('keeps the write-key notice when ingestion is not available', async () => {
    await openPipeline(() => [
      409,
      {
        title: 'Ingestion is not available',
        errors: [{ path: 'backend', message: 'no write key' }],
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Kjør' }));
    expect(
      await screen.findByRole('heading', { name: 'Krever egen skrivenøkkel og en beslutning' }),
    ).toBeTruthy();
    expect(screen.queryByText(/Innlesingen ble ikke startet fordi en annen/)).toBeNull();
  });
});
