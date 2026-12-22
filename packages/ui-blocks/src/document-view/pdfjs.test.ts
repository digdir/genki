// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPdf } from './pdfjs.js';

const render = vi.fn();
const cancel = vi.fn();
const page = vi.fn(async (_number: number) => {});
const asked = vi.fn((_options: unknown) => ({}));
const destroy = vi.fn(async () => {});
vi.mock('pdfjs-dist', () => ({
  version: '0',
  GlobalWorkerOptions: {},
  getDocument: (options: unknown) => ({
    ...asked(options),
    promise: Promise.resolve({
      getPage: async (number: number) => ({
        ...(await page(number)),
        getViewport: ({ scale }: { scale: number }) => ({
          width: 100 * scale,
          height: 200 * scale,
        }),
        render: () => ({ promise: render(), cancel }),
      }),
    }),
    destroy,
  }),
}));

let hidden = false;
const show = (visible: boolean) => {
  hidden = !visible;
  document.dispatchEvent(new Event('visibilitychange'));
};
beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const drawing = async () => {
  let finish = () => {};
  render.mockReturnValue(new Promise<void>((done) => (finish = done)));
  const pdf = await openPdf('/file.pdf');
  const state = { now: 'drawing' };
  const canvas = document.createElement('canvas');
  void pdf.draw(5, canvas, 300).then(
    () => (state.now = 'drawn'),
    () => (state.now = 'failed'),
  );
  await vi.advanceTimersByTimeAsync(0);
  return { state, canvas, pdf, finish: () => finish() };
};

describe('drawing a page with pdf.js', () => {
  it('draws at the width asked for, and at most 4096 pixels on a side', async () => {
    const { canvas, pdf } = await drawing();
    expect([canvas.width, canvas.height]).toEqual([300, 600]);
    void pdf.draw(5, canvas, 9000).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(canvas.height).toBe(4096);
  });

  it('stops the drawing before it on the same canvas, which pdf.js draws on only once at a time', async () => {
    const { canvas, pdf, state } = await drawing();
    cancel.mockClear();
    render.mockReturnValue(Promise.resolve());
    const second = pdf.draw(6, canvas, 300);
    await vi.advanceTimersByTimeAsync(0);
    await second;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(state.now).not.toBe('drawn');
  });

  it('leaves the canvas to the last page asked for, also when an earlier one is read later', async () => {
    const { pdf } = await drawing();
    const canvas = document.createElement('canvas');
    let arrive = () => {};
    page.mockImplementationOnce(() => new Promise<void>((done) => (arrive = done)));
    render.mockClear();
    render.mockReturnValue(Promise.resolve());
    const early = pdf.draw(1, canvas, 300).then(
      () => 'drawn',
      () => 'given up',
    );
    await pdf.draw(2, canvas, 300);
    arrive();
    expect(await early).toBe('given up');
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('still gives up on a page that stands still when the drawing before it was stopped', async () => {
    const { canvas, pdf } = await drawing();
    let stop = () => {};
    render.mockReturnValueOnce(
      new Promise<void>((_, reject) => (stop = () => reject(new Error()))),
    );
    void pdf.draw(6, canvas, 300).catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    render.mockReturnValue(new Promise(() => {}));
    let state = 'drawing';
    void pdf.draw(7, canvas, 300).catch(() => (state = 'failed'));
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(state).toBe('failed');
  });

  it('a page that stands still after the reader has left it fails no later page', async () => {
    const { pdf } = await drawing();
    await vi.advanceTimersByTimeAsync(2000);
    render.mockReturnValue(Promise.resolve());
    await pdf.draw(2, document.createElement('canvas'), 300);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(pdf.draw(3, document.createElement('canvas'), 300)).resolves.toBeUndefined();
  });

  it('stops a page that is read or drawn when it is left', async () => {
    const { canvas, pdf } = await drawing();
    cancel.mockClear();
    pdf.stop(canvas);
    expect(cancel).toHaveBeenCalledTimes(1);
    render.mockClear();
    const early = pdf.draw(2, canvas, 300).catch(() => 'given up');
    pdf.stop(canvas);
    expect(await early).toBe('given up');
    expect(render).not.toHaveBeenCalled();
  });

  it('opens a PDF from its address, or from the bytes a host fetched with its login', async () => {
    await openPdf('/file.pdf');
    expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ url: '/file.pdf' }));
    const bytes = new Uint8Array([37, 80, 68, 70]);
    await openPdf(bytes);
    expect(asked).toHaveBeenLastCalledWith(expect.objectContaining({ data: bytes }));
    expect(asked.mock.lastCall?.[0]).not.toHaveProperty('url');
  });

  it('gives up on a page that stands still for 15 seconds', async () => {
    const { state } = await drawing();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(state.now).toBe('drawing');
    await vi.advanceTimersByTimeAsync(1);
    expect(state.now).toBe('failed');
  });

  it('does not give up while the tab is in the background, where browsers draw nothing', async () => {
    const { state, finish } = await drawing();
    await vi.advanceTimersByTimeAsync(10_000);
    show(false);
    await vi.advanceTimersByTimeAsync(60_000);
    show(true);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(state.now).toBe('drawing');
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.now).toBe('drawn');
  });

  it('stops listening to the tab once the PDF is closed', async () => {
    const off = vi.spyOn(document, 'removeEventListener');
    const { pdf } = await drawing();
    pdf.close();
    expect(off).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(destroy).toHaveBeenCalled();
  });

  // Last: it puts a pdf.js that never arrives in the place of the one above.
  it('gives up when pdf.js itself does not arrive in 15 seconds', async () => {
    vi.resetModules();
    vi.doMock('pdfjs-dist', () => new Promise(() => {}));
    const fresh = await import('./pdfjs.js');
    let failed = false;
    void fresh.openPdf('/file.pdf').catch(() => (failed = true));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(failed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toBe(true);
  });
});
