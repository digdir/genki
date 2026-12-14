// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaygroundRunRequest, PlaygroundStreamEvent } from '../../../api/playground';
import { sseOf } from '../../../data/playground';
import { mockFetch } from '../../../mock';
import { go, renderAt } from '../../../test-utils';
import { gate, result } from './draft.test-utils';
import { drawPreviewFrames } from './frame.test-utils';
import { keptOutOfSightMs, moveInto } from './TryViewKeeper';

const wide = 1440;
beforeEach(() => {
  window.location.hash = '';
  sessionStorage.clear();
  window.innerWidth = wide;
  window.scrollTo = () => {};
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

/** The mock portal, with each question's run streamed from its events, or refused. */
const streamed = (
  byQuestion: Record<string, readonly (PlaygroundStreamEvent | Promise<void>)[] | 'refused'>,
) => {
  const base = mockFetch();
  // The questions whose answer the portal stopped reading before it ended.
  const stopped: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!/\/playground\/runs\/stream$/.test(url)) return base(input, init);
    const { input: asked } = JSON.parse(String(init?.body)) as PlaygroundRunRequest;
    const question = 'text' in asked ? (asked.text ?? '') : '';
    const events = byQuestion[question] ?? [];
    if (events === 'refused')
      return new Response(JSON.stringify(refusal), {
        status: 422,
        headers: { 'content-type': 'application/problem+json' },
      });
    const encoder = new TextEncoder();
    let gone = false;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const event of events) {
          if (event instanceof Promise) await event;
          if (gone) return;
          if (!(event instanceof Promise)) controller.enqueue(encoder.encode(sseOf([event])));
        }
        controller.close();
      },
      cancel() {
        gone = true;
        stopped.push(question);
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetch, stopped };
};

const delta = (text: string): PlaygroundStreamEvent => ({
  event: 'delta',
  setup: 'setup',
  text,
  channel: 'answer',
});
const finished: PlaygroundStreamEvent = {
  event: 'done',
  quota: { usedPercent: 0, monthlyTokens: 0 },
};
const failed: PlaygroundStreamEvent = {
  event: 'failed',
  setup: 'setup',
  problem: { status: 502, title: 'Tjenesten feilet underveis.' },
};
const refusal = {
  type: 'about:blank',
  title: 'Invalid setup',
  status: 422,
  errors: [{ path: 'setup.spec.purpose', message: 'Too small' }],
};

const question = 'Første spørsmål';
// What the preview on screen shows; an assistant kept out of sight is not in it.
const frame = () => document.querySelector<HTMLElement>('.service-preview-frame');
const answerText = () =>
  [...(frame()?.querySelectorAll('.uib-answer-text') ?? [])]
    .map((text) => text.textContent)
    .join(' ');
const questionOnScreen = () => {
  const shown = frame();
  return shown ? within(shown).queryByText(question, { selector: 'p' }) : null;
};

const openTry = async (fetch: typeof globalThis.fetch) => {
  await renderAt('#/services/rapportassistenten/interface', fetch);
  await screen.findByRole('group', { name: 'Designelementer og struktur' });
};

// «Spørsmål til …» in the current look, «Still et spørsmål» or «Spør videre» in the next.
const questionField = /^(Spørsmål til|Still et spørsmål|Spør videre)/;

const ask = async (text: string) => {
  const field = await screen.findByRole('textbox', { name: questionField });
  fireEvent.change(field, { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

/** Asks the question, whose answer comes as far as «Første» and waits there for the gate. */
const askHeld = async () => {
  const held = gate();
  const portal = streamed({
    [question]: [delta('Første '), held.shut, result('Første svar.'), finished],
  });
  await openTry(portal.fetch);
  await ask(question);
  await waitFor(() => expect(answerText()).toContain('Første'));
  const release = () =>
    act(async () => {
      held.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { ...portal, release };
};

const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });

const resizeTo = (width: number) =>
  act(async () => {
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
  });

/** The answer on its way, and its thread, are on screen, and come in full once the run goes on. */
const stillComing = async ({ release, stopped }: Awaited<ReturnType<typeof askHeld>>) => {
  await waitFor(() => expect(questionOnScreen()).toBeTruthy());
  expect(answerText()).toContain('Første');
  await release();
  await waitFor(() => expect(answerText()).toBe('Første svar.'));
  expect(stopped).toEqual([]);
};

describe('the try view drawn again, in a browser that moves a frame with its page', () => {
  drawPreviewFrames('kept');

  it('keeps the answer coming, and its thread on screen, while the preview is shown larger and smaller', async () => {
    const run = await askHeld();
    await click(screen.getByRole('button', { name: 'Vis større' }));
    await screen.findByRole('button', { name: 'Vis mindre' });
    await stillComing(run);
    await click(screen.getByRole('button', { name: 'Vis mindre' }));
    await screen.findByRole('button', { name: 'Vis større' });
    expect(questionOnScreen()).toBeTruthy();
    expect(answerText()).toBe('Første svar.');
  });

  it('keeps the answer coming, and its thread on screen, while the reader looks at «Oppsett»', async () => {
    const run = await askHeld();
    await click(screen.getByRole('radio', { name: 'Plasser' }));
    expect(questionOnScreen()).toBeNull();
    expect(screen.queryByRole('textbox', { name: questionField })).toBeNull();
    // Out of sight, but in the page.
    expect(screen.getByText(question, { selector: 'p' }).closest('[hidden]')).not.toBeNull();
    await click(screen.getByRole('radio', { name: 'Prøv' }));
    await stillComing(run);
  });

  it('keeps the answer coming, and its thread on screen, while the reader is on another tab of the service', async () => {
    const run = await askHeld();
    go('#/services/rapportassistenten/setup');
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Designelementer og struktur' })).toBeNull(),
    );
    await run.release();
    go('#/services/rapportassistenten/interface');
    await screen.findByRole('group', { name: 'Designelementer og struktur' });
    await waitFor(() => expect(answerText()).toBe('Første svar.'));
    expect(questionOnScreen()).toBeTruthy();
    expect(run.stopped).toEqual([]);
  });

  it('takes the assistant out of the page a while after the reader left Grensesnitt, and brings the thread back on return', async () => {
    await openTry(streamed({ [question]: [delta('Ja.'), result('Ja.'), finished] }).fetch);
    await ask(question);
    await waitFor(() => expect(answerText()).toBe('Ja.'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    try {
      go('#/services/rapportassistenten/setup');
      await waitFor(() =>
        expect(screen.queryByRole('group', { name: 'Designelementer og struktur' })).toBeNull(),
      );
      expect(screen.queryByText(question, { selector: 'p' })).not.toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(keptOutOfSightMs + 1);
      });
      expect(screen.queryByText(question, { selector: 'p' })).toBeNull();
      expect(document.querySelector('.uib-shell-main')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    go('#/services/rapportassistenten/interface');
    await screen.findByRole('group', { name: 'Designelementer og struktur' });
    expect(await screen.findByRole('link', { name: new RegExp(question) })).toBeTruthy();
  });

  it('keeps the answer coming, and its thread on screen, when the window turns narrow and wide again', async () => {
    const run = await askHeld();
    await resizeTo(390);
    await click(await screen.findByRole('tab', { name: 'Forhåndsvisning' }));
    await stillComing(run);
    await resizeTo(wide);
    await screen.findByRole('group', { name: 'Designelementer og struktur' });
    expect(questionOnScreen()).toBeTruthy();
    expect(answerText()).toBe('Første svar.');
  });

  it('keeps why the answer on screen failed above the preview when it is shown larger', async () => {
    await openTry(streamed({ [question]: [delta('Første '), failed] }).fetch);
    await ask(question);
    await screen.findByText('Tjenesten feilet underveis.');
    await click(screen.getByRole('button', { name: 'Vis større' }));
    await screen.findByRole('button', { name: 'Vis mindre' });
    const why = screen.getByText('Tjenesten feilet underveis.');
    expect(why.closest('.service-preview')).not.toBeNull();
    expect(why.closest('.service-preview-frame')).toBeNull();
    expect(questionOnScreen()).toBeTruthy();
  });

  it('starts the conversation again on «Start samtalen på nytt», on a new thread, and stops the answer on its way', async () => {
    const { stopped } = await askHeld();
    await click(screen.getByRole('button', { name: 'Start samtalen på nytt' }));
    await waitFor(() => expect(stopped).toEqual([question]));
    await screen.findByRole('textbox', { name: questionField });
    expect(questionOnScreen()).toBeNull();
    expect(answerText()).toBe('');
  });
});

describe('the try view drawn again, in a browser that loads a moved frame again', () => {
  drawPreviewFrames('loaded again');

  it('keeps the thread on screen when the preview is shown larger, with the question of the answer it stopped', async () => {
    const { stopped } = await askHeld();
    await click(screen.getByRole('button', { name: 'Vis større' }));
    await screen.findByRole('button', { name: 'Vis mindre' });
    await waitFor(() => expect(questionOnScreen()).toBeTruthy());
    expect(stopped).toEqual([question]);
    await click(screen.getByRole('button', { name: 'Vis mindre' }));
    await waitFor(() => expect(questionOnScreen()).toBeTruthy());
  });

  it('opens a new thread in the frame after «Start samtalen på nytt», not the one it had', async () => {
    await openTry(streamed({ [question]: [delta('Ja.'), result('Ja.'), finished] }).fetch);
    await ask(question);
    await waitFor(() => expect(answerText()).toBe('Ja.'));
    await click(screen.getByRole('button', { name: 'Start samtalen på nytt' }));
    await screen.findByRole('textbox', { name: questionField });
    await click(screen.getByRole('button', { name: 'Vis større' }));
    await screen.findByRole('button', { name: 'Vis mindre' });
    await screen.findByRole('textbox', { name: questionField });
    expect(questionOnScreen()).toBeNull();
  });
});

describe('moving the kept frame', () => {
  it('moves it with its page where the browser can, and puts it in the old way where it cannot', () => {
    const from = document.createElement('div');
    const to = document.createElement('div');
    document.body.append(from, to);
    const frame = document.createElement('iframe');
    from.append(frame);
    const kept = vi.fn(function (this: Element, node: Node) {
      this.insertBefore(node, null);
    });
    const own = Element.prototype.moveBefore;
    Element.prototype.moveBefore = kept;
    try {
      moveInto(to, frame);
      expect(kept).toHaveBeenCalledWith(frame, null);
      expect(frame.parentNode).toBe(to);
      // A frame not yet in the page cannot be moved with its page, only put in.
      const fresh = document.createElement('iframe');
      moveInto(from, fresh);
      expect(kept).toHaveBeenCalledTimes(1);
      expect(fresh.parentNode).toBe(from);
      Element.prototype.moveBefore = () => {
        throw new DOMException('Not in the same document', 'HierarchyRequestError');
      };
      moveInto(from, frame);
      expect(frame.parentNode).toBe(from);
    } finally {
      if (own) Element.prototype.moveBefore = own;
      else Reflect.deleteProperty(Element.prototype, 'moveBefore');
      from.remove();
      to.remove();
    }
  });
});
