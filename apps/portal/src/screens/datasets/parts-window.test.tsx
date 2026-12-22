// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../App';
import { createApiClient } from '../../api';
import type { DatasetDocumentDetail } from '../../api/datasets';
import { mockAnsattporten } from '../../auth';
import { exampleOrganisations, mockFetch, type FeatureMockOptions } from '../../mock';
import { expectAccessible } from '../../test-utils';
import { DocumentPanel } from './DocumentPanel';
import { PartsWindow } from './PartsWindow';

const { openPdf } = vi.hoisted(() => ({
  openPdf: vi.fn(async (_bytes: Uint8Array) => ({
    draw: async () => {},
    stop: () => {},
    close: () => {},
  })),
}));
vi.mock('../../../../../packages/ui-blocks/src/document-view/pdfjs', () => ({ openPdf }));

document.getAnimations ??= () => [];
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
beforeEach(() => {
  openPdf.mockClear();
});
afterEach(cleanup);

const document1 = (over: Partial<DatasetDocumentDetail> = {}): DatasetDocumentDetail => ({
  id: 'brev',
  title: 'Brev om tilskudd',
  fields: { type: 'Brev', lov: 'forvaltningsloven' },
  status: 'indexed',
  original: { name: 'brev.pdf', size: 2048, type: 'pdf' },
  chunkCount: 1,
  chunks: [{ id: 'c0', position: 0, page: 1, text: 'Slik søker du.' }],
  ...over,
});
const start = async (doc: DatasetDocumentDetail, datasets: FeatureMockOptions['datasets'] = {}) => {
  const fetch = mockFetch(undefined, undefined, undefined, undefined, {
    features: { datasets: { documents: { '999888777/veiledere': [doc] }, ...datasets } },
  });
  const auth = mockAnsattporten({ name: 'Kari Testansatt', organisations: exampleOrganisations });
  await auth.login();
  window.location.hash = `#/datasets/${encodeURIComponent('999888777/veiledere')}/content`;
  render(<App auth={auth} fetch={fetch} live />);
  fireEvent.click(await screen.findByRole('button', { name: doc.title ?? '' }));
  return within(await screen.findByRole('dialog', { name: doc.title ?? '' }));
};
const parts = async () => {
  const details = await screen.findByRole('complementary', { name: 'Detaljer' });
  return details.closest('dialog') as HTMLElement;
};

describe('«Vis deler» in the portal', () => {
  it('opens the document’s parts over the panel, and Escape closes only them', async () => {
    const panel = await start(document1());
    const opener = await panel.findByRole('button', { name: 'Vis deler' });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await parts();
    expect(
      await within(dialog).findByRole('button', { name: 'Avsnitt: Slik søker du.' }),
    ).toBeTruthy();
    expect(within(dialog).getByText(/ikke tatt vare på den opplastede filen/)).toBeTruthy();
    await expectAccessible(dialog);
    fireEvent.click(within(dialog).getByLabelText('Hele dokumentet'));
    expect(within(dialog).getByText('brev.pdf, 2 kB')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent(dialog, new Event('close'));
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Detaljer' })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'Vis deler' })).toBe(document.activeElement);
  });

  it.each([
    ['failed', { status: 'failed', reason: 'empty' }],
    ['waiting', { status: 'pending' }],
  ] as const)('a %s document has no Vis deler', (_state, over) => {
    render(
      <DocumentPanel
        api={createApiClient({ baseUrl: '/api', fetch: mockFetch(), token: () => 'test' })}
        tenant="999888777"
        dataset="veiledere"
        doc={document1({ ...over, chunks: [] } as Partial<DatasetDocumentDetail>)}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Brev om tilskudd' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Vis deler' })).toBeNull();
  });

  it('pdf.js gets the PDF the portal fetched with its login', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', pdf));
    const sha256 = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    const base = mockFetch(undefined, undefined, undefined, undefined, {
      features: {
        datasets: {
          documents: { '999888777/veiledere': [document1()] },
          pdfs: { brev: () => new Response(pdf) },
        },
      },
    });
    const sent: Headers[] = [];
    const api = createApiClient({
      baseUrl: '/api',
      token: () => 'the-login',
      fetch: async (input, init) => {
        sent.push(new Headers(init?.headers));
        return base(input, init);
      },
    });
    const read = vi.spyOn(api.datasets, 'documentParts').mockImplementation(async () => ({
      files: [
        {
          number: 1,
          sha256,
          source: 'index',
          units: 1,
          unitKind: 'page',
          chunks: 0,
          positions: [0, 0],
          pdf: { available: true },
        },
      ],
      file: 1,
      unit: { unit: 1, kind: 'page', label: null, width: 1, height: 1, parts: [], chunks: [] },
    }));
    render(
      <PartsWindow
        api={api}
        tenant="999888777"
        dataset="veiledere"
        doc={document1()}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(openPdf).toHaveBeenCalled());
    expect(new Uint8Array(openPdf.mock.lastCall?.[0] ?? [])).toEqual(new Uint8Array(pdf));
    expect(sent.map((headers) => headers.get('authorization'))).toEqual(['Bearer the-login']);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('closing the window stops the PDF’s download', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const api = createApiClient({
      baseUrl: '/api',
      token: () => 'test',
      fetch: async (_input, init) => {
        signals.push(init?.signal);
        return new Response('%PDF-1.7');
      },
    }).datasets;
    const closing = new AbortController();
    await api.documentPdf('t', 'd', 'x', 1, closing.signal);
    expect(signals).toEqual([closing.signal]);

    const loadPdf = vi.fn(async (..._asked: unknown[]) => new Uint8Array());
    const window1 = render(
      <PartsWindow
        api={
          {
            datasets: {
              documentPdf: loadPdf,
              documentParts: async () => ({
                files: [
                  {
                    number: 1,
                    sha256: 'a',
                    source: 'index',
                    unitKind: 'page',
                    chunks: 0,
                    positions: [0, 0],
                  },
                ],
                file: 1,
              }),
            },
          } as unknown as Parameters<typeof PartsWindow>[0]['api']
        }
        tenant="t"
        dataset="d"
        doc={document1()}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(loadPdf).toHaveBeenCalled());
    const signal = loadPdf.mock.lastCall?.at(-1) as AbortSignal;
    expect(signal.aborted).toBe(false);
    window1.unmount();
    expect(signal.aborted).toBe(true);
  });

  it('says why a file or its parts are refused, in the API’s own reason', async () => {
    const refuse = (status: number, type: string, reason?: string) =>
      new Response(JSON.stringify({ type, title: 'no', status, ...(reason ? { reason } : {}) }), {
        status,
        headers: { 'content-type': 'application/problem+json' },
      });
    const api = (response: () => Response) =>
      createApiClient({ baseUrl: '/api', fetch: async () => response(), token: () => 'test' })
        .datasets;
    const file = 'urn:genai:problem:dataset-document-file';
    await expect(
      api(() => refuse(404, file, 'owner-only')).documentPdf('t', 'd', 'x', 1),
    ).rejects.toMatchObject({ reason: 'owner-only' });
    await expect(
      api(() => refuse(413, 'urn:genai:problem:too-large')).documentPdf('t', 'd', 'x', 1),
    ).rejects.toMatchObject({ reason: 'too-large' });

    const panel = await start(document1(), {
      parts: { brev: () => refuse(503, 'urn:genai:problem:dataset-parts-not-ready') },
    });
    fireEvent.click(await panel.findByRole('button', { name: 'Vis deler' }));
    expect(await screen.findByText(/Databasen er ikke klar til å vise deler ennå/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Prøv igjen' })).toBeTruthy();
  });
});
