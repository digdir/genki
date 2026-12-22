import { useEffect, useRef, useState } from 'react';
import { openPdf, type OpenPdf } from '../document-view/pdfjs.js';
import { ChangedPdf, samePdf } from './parts.js';
import type { DocumentPartsFileItem } from './types.js';

/** Why the PDF is not under its boxes: the API's reasons, and what the browser finds out itself. */
export const blankReasons = [
  'owner-only',
  'not-kept',
  'not-listed',
  'too-large',
  'changed',
  'undrawable',
  'failed',
] as const;
export type BlankReason = (typeof blankReasons)[number];

export type PdfState =
  | { status: 'none' | 'loading' }
  | { status: 'ready'; pdf: OpenPdf }
  | { status: 'blank'; why: BlankReason };

const reasonIn = (value: unknown): BlankReason => {
  const reason = (value as { reason?: unknown } | undefined)?.reason;
  return blankReasons.find((known) => known === reason) ?? 'failed';
};

/** Opens a file's PDF once its bytes are known to be those the boxes were read from. */
export const usePdf = (
  file: DocumentPartsFileItem | undefined,
  load: (file: number, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>,
) => {
  const [state, setState] = useState<PdfState>({ status: 'none' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  const number = file?.unitKind === 'page' ? file.number : undefined;
  const refused = file?.pdf?.available === false ? reasonIn(file.pdf) : undefined;
  const sha256 = file?.sha256 ?? null;

  useEffect(() => {
    if (number === undefined) return setState({ status: 'none' });
    if (refused) return setState({ status: 'blank', why: refused });
    const leaving = new AbortController();
    let opened: OpenPdf | undefined;
    const open = async () => {
      const bytes = await samePdf(await latest.current(number, leaving.signal), sha256);
      const pdf = await openPdf(bytes).catch(() => undefined);
      if (leaving.signal.aborted) return pdf?.close();
      opened = pdf;
      setState(pdf ? { status: 'ready', pdf } : { status: 'blank', why: 'undrawable' });
    };
    setState({ status: 'loading' });
    open().catch((error: unknown) => {
      if (leaving.signal.aborted) return;
      setState({
        status: 'blank',
        why: error instanceof ChangedPdf ? 'changed' : reasonIn(error),
      });
    });
    return () => {
      leaving.abort();
      opened?.close();
    };
  }, [number, refused, sha256, attempt]);

  return {
    state,
    retry: () => setAttempt((n) => n + 1),
    cannotDraw: () => setState({ status: 'blank', why: 'undrawable' }),
  };
};
