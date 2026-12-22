/** The one browser file that imports pdf.js (ADR 0095); it is loaded only when a page is drawn. */
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';

export interface OpenPdf {
  /** Draws a page as the reader sees it, `width` device pixels wide. */
  draw(page: number, canvas: HTMLCanvasElement, width: number): Promise<void>;
  close(): void;
}

/** How long the file may stand still before the page counts as one that cannot be drawn. */
const stalledMs = 15_000;
/** The most device pixels on a side of a drawn page: over it, some browsers draw nothing. */
const longestSide = 4096;

/** Where the app serves pdf.js's worker, decoders and fonts, as `scripts/vite-pdfjs.ts` puts them. */
const filesOf = (version: string) => {
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return new URL(`${base}assets/pdfjs-${version}/`, location.origin).href;
};

/** Opens a PDF from its address, or from its bytes when the host fetches it with a login. */
export const openPdf = async (from: string | Uint8Array): Promise<OpenPdf> => {
  let fail: (error: Error) => void = () => {};
  const stalled = new Promise<never>((_, reject) => {
    fail = reject;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let working = false;
  let task: PDFDocumentLoadingTask | undefined;
  const alive = () => {
    clearTimeout(timer);
    // A browser draws nothing in a background tab, so the wait starts again when the reader is back.
    if (!working || document.hidden) return;
    timer = setTimeout(() => fail(new Error('the PDF stopped loading')), stalledMs);
  };
  document.addEventListener('visibilitychange', alive);
  /** The work, or the failure when the file stands still meanwhile. */
  const moving = async <T>(work: Promise<T>) => {
    working = true;
    alive();
    try {
      return await Promise.race([work, stalled]);
    } finally {
      working = false;
      clearTimeout(timer);
    }
  };
  const close = () => {
    working = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', alive);
    void task?.destroy().catch(() => undefined);
  };
  stalled.catch(() => undefined);
  try {
    const { getDocument, GlobalWorkerOptions, version } = await moving(import('pdfjs-dist'));
    const files = filesOf(version);
    GlobalWorkerOptions.workerSrc = `${files}pdf.worker.js`;
    task = getDocument({
      ...(typeof from === 'string' ? { url: from } : { data: from }),
      wasmUrl: `${files}wasm/`,
      cMapUrl: `${files}cmaps/`,
      standardFontDataUrl: `${files}standard_fonts/`,
      disableAutoFetch: true,
    });
    task.onProgress = alive;
    const pdf = await moving(task.promise);
    return {
      draw: async (number, canvas, width) => {
        const page = await moving(pdf.getPage(number));
        const natural = page.getViewport({ scale: 1 });
        const scale = Math.min(
          width / natural.width,
          longestSide / Math.max(natural.width, natural.height),
        );
        const viewport = page.getViewport({ scale });
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await moving(page.render({ canvas, viewport }).promise);
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
};
