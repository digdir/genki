/** The one browser file that imports pdf.js (ADR 0095); it is loaded only when a page is drawn. */
import type { PDFDocumentLoadingTask } from 'pdfjs-dist';

export interface OpenPdf {
  /** Draws a page as the reader sees it, `width` device pixels wide. */
  draw(page: number, canvas: HTMLCanvasElement, width: number): Promise<void>;
  /** Stops what is drawn on a canvas the reader has left. */
  stop(canvas: HTMLCanvasElement): void;
  close(): void;
}

/** How long the file may stand still before the page counts as one that cannot be drawn. */
const stalledMs = 15_000;
/** The most device pixels on a side of a drawn page: over it, some browsers draw nothing. */
const longestSide = 4096;

/** What draws on a canvas now: pdf.js refuses a second drawing on one until the first is stopped. */
const drawings = new WeakMap<HTMLCanvasElement, { stop: () => void }>();

const stop = (canvas: HTMLCanvasElement) => {
  drawings.get(canvas)?.stop();
  drawings.delete(canvas);
};

/** Where the app serves pdf.js's worker, decoders and fonts, as `scripts/vite-pdfjs.ts` puts them. */
const filesOf = (version: string) => {
  const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return new URL(`${base}assets/pdfjs-${version}/`, location.origin).href;
};

/** Opens a PDF from its address, or from its bytes when the host fetches it with a login. */
export const openPdf = async (from: string | Uint8Array): Promise<OpenPdf> => {
  const waits = new Set<{ start: () => void; stop: () => void }>();
  let task: PDFDocumentLoadingTask | undefined;
  const alive = () => waits.forEach((wait) => wait.start());
  document.addEventListener('visibilitychange', alive);
  /** The work, or a failure of its own when the file stands still meanwhile. */
  const moving = <T>(work: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wait = {
        stop: () => clearTimeout(timer),
        start: () => {
          clearTimeout(timer);
          // A browser draws nothing in a background tab, so the wait starts again when the reader is back.
          if (document.hidden) return;
          timer = setTimeout(() => {
            waits.delete(wait);
            reject(new Error('the PDF stopped loading'));
          }, stalledMs);
        },
      };
      waits.add(wait);
      wait.start();
      work.then(resolve, reject).finally(() => {
        wait.stop();
        waits.delete(wait);
      });
    });
  const close = () => {
    waits.forEach((wait) => wait.stop());
    waits.clear();
    document.removeEventListener('visibilitychange', alive);
    void task?.destroy().catch(() => undefined);
  };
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
        stop(canvas);
        const drawing = { stop: () => {} };
        drawings.set(canvas, drawing);
        const page = await moving(pdf.getPage(number));
        if (drawings.get(canvas) !== drawing) throw new Error('another page is drawn instead');
        const natural = page.getViewport({ scale: 1 });
        const scale = Math.min(
          width / natural.width,
          longestSide / Math.max(natural.width, natural.height),
        );
        const viewport = page.getViewport({ scale });
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const rendering = page.render({ canvas, viewport });
        drawing.stop = () => rendering.cancel();
        await moving(rendering.promise);
      },
      stop,
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
};
