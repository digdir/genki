// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { defaultLayout, fromTemplate, type AssistantLayout } from '@genai/ui-blocks/builder';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../../api/error';
import type { PlaygroundStreamEvent } from '../../../api/playground';
import { answered, definition, fakeClient, gate, result } from './draft.test-utils';
import { bridgeOf, drawPreviewFrames, previewFrame } from './frame.test-utils';
import { ServicePreview } from './ServicePreview';
import { appPreviewPath } from './TryView';
import { ResidencyFixProvider, type ResidencyFix } from '../../service-v3/residency';

// A wide window, so the assistant's panels stand beside its main column.
beforeEach(() => {
  window.matchMedia = ((media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.scrollTo ??= () => {};
  document.getAnimations ??= () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);
drawPreviewFrames();

const noop = () => undefined;

// The draft the try view runs, or `null` for nothing to run it on.
const preview = (
  client: ReturnType<typeof fakeClient>,
  layout: AssistantLayout,
  draft: Record<string, unknown> | null = definition,
) => (
  <ServicePreview
    layout={layout}
    mode="try"
    address="byggesak.genki.no"
    run={draft ? { api: client.api, tenant: 'eksempel', source: { definition: draft } } : undefined}
    onMode={noop}
    onRemove={noop}
  />
);

const tryOut = (layout: AssistantLayout, text = 'Ja, en garasje over 50 m² trenger søknad.') => {
  const client = fakeClient(answered(text));
  render(preview(client, layout));
  return {
    ...client,
    restart: () =>
      act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Start samtalen på nytt' }));
      }),
  };
};

// «Spørsmål til …» in the current look, «Still et spørsmål» or «Spør videre» in the next.
const questionField = /^(Spørsmål til Byggesaksveileder|Still et spørsmål|Spør videre)$/;

const ask = async (question: string) => {
  const field = await screen.findByRole('textbox', { name: questionField });
  fireEvent.change(field, { target: { value: question } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send spørsmålet' }));
  });
};

const answer = /en garasje over 50 m² trenger søknad/;

describe('the try view', () => {
  it('draws the assistant the layout describes, and asks the draft through the playground', async () => {
    const { requests } = tryOut(defaultLayout);
    await ask('Trenger jeg søknad for en garasje?');
    expect(await screen.findByText(answer)).toBeTruthy();
    expect(requests[0]?.setup.service).toMatchObject({ id: 'byggesak', version: 'draft' });
    expect(requests[0]?.input).toEqual({ text: 'Trenger jeg søknad for en garasje?' });
  });

  it('shows the answer’s sources in the right panel, from the run', async () => {
    tryOut(defaultLayout);
    await ask('Trenger jeg søknad for en garasje?');
    const panel = await screen.findByRole('complementary', {
      name: 'Kilder, dokumentvisning og notater',
    });
    await waitFor(() =>
      expect(within(panel).getAllByText('Plan- og bygningsloven').length).toBeGreaterThan(0),
    );
  });

  it('pairs a footnote in the answer with the excerpt it cites in the right panel', async () => {
    const cited = result('Ja, en garasje over 50 m² trenger søknad [1].');
    if (cited.event !== 'result') throw new Error('expected a result');
    cited.result.citations = [{ index: 1, chunkId: 'c2' }];
    cited.result.markers = [{ marker: '1', chunk_id: 'c2', document: 'pbl' }];
    render(
      preview(
        fakeClient(() => [cited]),
        defaultLayout,
      ),
    );
    await ask('Trenger jeg søknad for en garasje?');
    const footnote = await screen.findByLabelText('Utdrag 1: Plan- og bygningsloven');
    expect(footnote.textContent).toBe('[1]');
    const panel = screen.getByRole('complementary', { name: 'Kilder, dokumentvisning og notater' });
    const excerpt = within(panel)
      .getByText('Andre utdrag')
      .closest('.uib-sources-excerpt') as HTMLElement;
    expect(within(excerpt).getByText('Utdrag 1')).toBeTruthy();
  });

  it('draws no right panel and no sources when the layout leaves them out', async () => {
    tryOut(fromTemplate('chat-only').layout);
    await ask('Trenger jeg søknad for en garasje?');
    await screen.findByText(answer);
    expect(screen.queryAllByRole('complementary')).toEqual([]);
    expect(screen.queryByText('Plan- og bygningsloven')).toBeNull();
  });

  it('starts the conversation again when asked to', async () => {
    const { restart } = tryOut(fromTemplate('chat-only').layout);
    await ask('Trenger jeg søknad for en garasje?');
    await screen.findByText(answer);
    await restart();
    await screen.findByRole('textbox', { name: /Spørsmål til Byggesaksveileder/ });
    expect(screen.queryByText(answer)).toBeNull();
  });

  it('keeps no assistant, not even out of sight, once there is nothing to run it on', async () => {
    const client = fakeClient(answered('Ja.'));
    const view = render(preview(client, fromTemplate('chat-only').layout));
    await ask('Trenger jeg søknad for en garasje?');
    const asked = () => screen.queryByText('Trenger jeg søknad for en garasje?', { selector: 'p' });
    await waitFor(() => expect(asked()).toBeTruthy());
    view.rerender(preview(client, fromTemplate('chat-only').layout, null));
    // Text in an assistant kept out of sight would still be found here.
    await waitFor(() => expect(asked()).toBeNull());
    expect(document.querySelector('.uib-answer-text')).toBeNull();
  });

  it('says what to do when the layout has no Chat, and shows no example content', async () => {
    tryOut({ version: 1, zones: { primary: [{ block: 'threads' }], main: [], secondary: [] } });
    expect(await screen.findByText('Legg Samtale i midten for å prøve assistenten.')).toBeTruthy();
    expect(screen.queryByText(/Eksempelinnhold/)).toBeNull();
  });
});

describe('a draft the playground cannot run yet', () => {
  it('says what the draft lacks, in the portal’s words, above the try view', async () => {
    const client = fakeClient(() => [
      {
        event: 'failed',
        setup: 'setup',
        problem: {
          status: 422,
          title: 'Invalid setup',
          errors: [
            {
              path: 'setup.spec.purpose',
              message: 'Too small: expected string to have >=1 characters',
            },
          ],
        },
      },
    ]);
    render(preview(client, defaultLayout));
    await ask('Trenger jeg søknad for en garasje?');
    const notice = await screen.findByText(/Oppsettet er ikke klart til å prøves ennå\./);
    expect(notice.closest('.service-preview-frame')).toBeNull();
  });

  it('offers to allow EU/EEA when a Norway requirement is what stops the try', async () => {
    const client = fakeClient(() => [
      {
        event: 'failed',
        setup: 'setup',
        problem: {
          status: 422,
          title: 'Invalid setup',
          errors: [
            {
              path: 'setup.spec.model.primary',
              message: 'model foundry/gpt runs in eu, outside norway',
            },
          ],
        },
      },
    ]);
    const allowed: string[] = [];
    const fix: ResidencyFix = {
      required: 'norway',
      needed: 'eu',
      othersNeed: 'eu',
      norwayModel: undefined,
      onAllow: (r) => allowed.push(r),
      onModel: noop,
    };
    render(
      <ResidencyFixProvider value={fix}>{preview(client, defaultLayout)}</ResidencyFixProvider>,
    );
    await ask('Trenger jeg søknad for en garasje?');
    await screen.findByText(/Tjenesten tillater bare behandling i Norge\./);
    fireEvent.click(screen.getByRole('button', { name: 'Tillat EU/EØS' }));
    expect(allowed).toEqual(['eu']);
  });

  it('offers no residency way out when the try is stopped by something else', async () => {
    const client = fakeClient(() => [
      {
        event: 'failed',
        setup: 'setup',
        problem: {
          status: 422,
          title: 'Invalid setup',
          errors: [{ path: 'setup.spec.purpose', message: 'Too small' }],
        },
      },
    ]);
    const fix: ResidencyFix = {
      required: 'norway',
      needed: 'eu',
      othersNeed: 'eu',
      norwayModel: undefined,
      onAllow: noop,
      onModel: noop,
    };
    render(
      <ResidencyFixProvider value={fix}>{preview(client, defaultLayout)}</ResidencyFixProvider>,
    );
    await ask('Trenger jeg søknad for en garasje?');
    await screen.findByText(/Oppsettet er ikke klart til å prøves ennå\./);
    expect(screen.queryByRole('button', { name: 'Tillat EU/EØS' })).toBeNull();
  });

  it('shows a refused file by its own reason, not as a setup that is not ready', async () => {
    const client = fakeClient(() => {
      throw new ApiError(422, {
        type: 'about:blank',
        title: 'Invalid input',
        status: 422,
        errors: [
          {
            path: 'input.files.0',
            message: 'Filene har 100001 tegn tekst, og et spørsmål kan ta høyst 100000.',
          },
        ],
      });
    });
    render(preview(client, fromTemplate('knowledge-assistant-next').layout));
    await ask('Hva står her?');

    await screen.findByText(/Filene har 100001 tegn tekst/);
    expect(screen.queryByText(/Oppsettet er ikke klart/)).toBeNull();
  });

  it('shows only the refusal’s reason: no failed answer, no missing thread, and no thread kept', async () => {
    const client = fakeClient(() => {
      throw new ApiError(422, {
        type: 'about:blank',
        title: 'Invalid setup',
        status: 422,
        errors: [{ path: 'setup.spec.purpose', message: 'Too small' }],
      });
    });
    render(preview(client, fromTemplate('knowledge-assistant-next').layout));
    await ask('Trenger jeg søknad for en garasje?');
    await screen.findByText(/Oppsettet er ikke klart til å prøves ennå\./);
    const frame = document.querySelector('.service-preview-frame') as HTMLElement;
    await within(frame).findByRole('textbox', { name: questionField });
    expect(within(frame).queryByText('Fant ikke tråden')).toBeNull();
    expect(within(frame).queryByText('Tråden har ingen meldinger ennå')).toBeNull();
    expect(within(frame).queryByText('Svaret kom ikke fram')).toBeNull();
    expect(
      within(frame).queryByText(/Trenger jeg søknad for en garasje/, { selector: 'p' }),
    ).toBeNull();
  });
});

describe('this visit’s threads', () => {
  it('are kept when the try view goes and comes back, as when the reader leaves the service page', async () => {
    const client = fakeClient(answered('Ja.'));
    const threadsOnly = fromTemplate('approach-only').layout;
    const first = render(preview(client, threadsOnly));
    await ask('Trenger jeg søknad for en garasje?');
    await screen.findByRole('link', { name: /Trenger jeg søknad for en garasje/ });
    first.unmount();
    render(preview(client, threadsOnly));
    expect(
      await screen.findByRole('link', { name: /Trenger jeg søknad for en garasje/ }),
    ).toBeTruthy();
  });
});

describe('answers in more than one thread', () => {
  const threadsAndChat: AssistantLayout = {
    version: 1,
    zones: { primary: [{ block: 'threads' }], main: [{ block: 'chat' }], secondary: [] },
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
  const refused: PlaygroundStreamEvent = {
    event: 'failed',
    setup: 'setup',
    problem: {
      status: 422,
      title: 'Invalid setup',
      errors: [{ path: 'setup.spec.purpose', message: 'Too small' }],
    },
  };
  const notReady = /Oppsettet er ikke klart til å prøves ennå\./;
  const failure = 'Tjenesten feilet underveis.';
  // Each question's run, by its text.
  const runs = (byQuestion: Record<string, readonly (PlaygroundStreamEvent | Promise<void>)[]>) =>
    fakeClient((request) =>
      'text' in request.input ? (byQuestion[request.input.text ?? ''] ?? []) : [],
    );
  // Every event up to the next gate is read, and what it changes drawn, before the test goes on.
  const release = (held: { open: () => void }) =>
    act(async () => {
      held.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const answerText = () =>
    [...document.querySelectorAll('.uib-answer-text')].map((text) => text.textContent).join(' ');
  const newThread = async () => {
    // «Ny tråd» is «Start din første tråd» while the list is empty.
    const link = await screen.findByRole('link', { name: /^(Ny tråd|Start din første tråd)$/ });
    await act(async () => {
      fireEvent.click(link);
    });
  };
  const open = async (name: RegExp) => {
    const link = await screen.findByRole('link', { name });
    await act(async () => {
      fireEvent.click(link);
    });
  };

  it('shows why an answer failed over its own thread only, not over the thread the reader went to', async () => {
    const first = gate();
    render(
      preview(runs({ 'Første spørsmål': [delta('Første '), first.shut, failed] }), threadsAndChat),
    );
    await ask('Første spørsmål');
    await waitFor(() => expect(answerText()).toContain('Første'));
    await newThread();
    await release(first);
    expect(screen.queryByText(failure)).toBeNull();
    await open(/Første spørsmål/);
    expect(await screen.findByText(failure)).toBeTruthy();
  });

  it('keeps why an answer failed over its thread when an answer in another thread comes', async () => {
    const first = gate();
    render(
      preview(
        runs({
          'Første spørsmål': [delta('Første '), first.shut, result('Første svar.'), finished],
          'Andre spørsmål': [delta('Andre '), failed],
        }),
        threadsAndChat,
      ),
    );
    await ask('Første spørsmål');
    await waitFor(() => expect(answerText()).toContain('Første'));
    await newThread();
    await ask('Andre spørsmål');
    await screen.findByText(failure);
    await release(first);
    expect(screen.getByText(failure)).toBeTruthy();
  });

  it('shows no refusal of a question over the answer to one asked after it', async () => {
    const first = gate();
    render(
      preview(
        runs({
          'Første spørsmål': [first.shut, refused],
          'Andre spørsmål': [delta('Andre '), result('Andre svar.'), finished],
        }),
        threadsAndChat,
      ),
    );
    await ask('Første spørsmål');
    await newThread();
    await ask('Andre spørsmål');
    await waitFor(() => expect(answerText()).toBe('Andre svar.'));
    await release(first);
    expect(screen.queryByText(notReady)).toBeNull();
  });

  it('shows the playground’s refusal over every thread until the next question goes', async () => {
    const held = gate();
    render(
      preview(
        runs({
          'Første spørsmål': [delta('Første '), result('Første svar.'), finished],
          'Andre spørsmål': [refused],
          'Tredje spørsmål': [delta('Tredje '), held.shut, result('Tredje svar.'), finished],
        }),
        threadsAndChat,
      ),
    );
    await ask('Første spørsmål');
    await waitFor(() => expect(answerText()).toBe('Første svar.'));
    await newThread();
    await ask('Andre spørsmål');
    await screen.findByText(notReady);
    await open(/Første spørsmål/);
    await waitFor(() => expect(answerText()).toBe('Første svar.'));
    expect(screen.getByText(notReady)).toBeTruthy();
    await ask('Tredje spørsmål');
    await waitFor(() => expect(screen.queryByText(notReady)).toBeNull());
    await release(held);
  });

  it('keeps the question of an answer stopped when the try view goes, in its thread', async () => {
    const first = gate();
    const client = runs({
      'Første spørsmål': [delta('Første '), first.shut, result('Første svar.'), finished],
    });
    const view = render(preview(client, threadsAndChat));
    await ask('Første spørsmål');
    await waitFor(() => expect(answerText()).toContain('Første'));
    view.unmount();
    await release(first);
    render(preview(client, threadsAndChat));
    await open(/Første spørsmål/);
    expect(await screen.findByText('Første spørsmål', { selector: 'p' })).toBeTruthy();
    expect(answerText().trim()).toBe('Første');
    expect(screen.queryByText('Tråden har ingen meldinger ennå')).toBeNull();
  });

  it('shows no failure from the draft of another service over a thread of this one', async () => {
    const client = runs({
      'Første spørsmål': [delta('Første '), failed],
      'Andre spørsmål': [delta('Andre '), result('Andre svar.'), finished],
    });
    const view = render(preview(client, threadsAndChat));
    await ask('Første spørsmål');
    await screen.findByText(failure);
    // A new service's id follows its name, so a rename makes it another draft, with new threads.
    const renamed = { ...definition, metadata: { ...definition.metadata, id: 'byggesak-to' } };
    // The new service's frame loads before anything is asked in it.
    await act(async () => view.rerender(preview(client, threadsAndChat, renamed)));
    await ask('Andre spørsmål');
    await waitFor(() => expect(answerText()).toBe('Andre svar.'));
    expect(screen.queryByText(failure)).toBeNull();
  });

  it('keeps the question of a failed answer, and why, in its thread when the reader comes back', async () => {
    render(preview(runs({ 'Første spørsmål': [delta('Første '), failed] }), threadsAndChat));
    await ask('Første spørsmål');
    await screen.findByText(failure);
    await newThread();
    await open(/Første spørsmål/);
    expect(await screen.findByText('Første spørsmål', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('Svaret kom ikke fram')).toBeTruthy();
    expect(screen.queryByText('Tråden har ingen meldinger ennå')).toBeNull();
  });

  it('lets the answers in other threads go on when the playground refuses the question on screen', async () => {
    const first = gate();
    render(
      preview(
        runs({
          'Første spørsmål': [delta('Første '), first.shut, result('Første svar.'), finished],
          'Andre spørsmål': [refused],
        }),
        threadsAndChat,
      ),
    );
    await ask('Første spørsmål');
    await waitFor(() => expect(answerText()).toContain('Første'));
    await newThread();
    await ask('Andre spørsmål');
    expect(await screen.findByText(notReady)).toBeTruthy();
    await release(first);
    await open(/Første spørsmål/);
    await waitFor(() => expect(answerText()).toBe('Første svar.'));
  });
});

describe('a run of the draft that fails', () => {
  it('says why in the platform’s words above the try view', async () => {
    const client = fakeClient(() => [
      {
        event: 'failed',
        setup: 'setup',
        problem: {
          status: 502,
          title: 'Tjenesten feilet underveis.',
          detail: 'the service has no dataset to search',
        },
      },
    ]);
    render(preview(client, fromTemplate('chat-only').layout));
    await ask('Trenger jeg søknad for en garasje?');
    const notice = await screen.findByText(
      'Tjenesten feilet underveis. the service has no dataset to search',
    );
    expect(notice.closest('.service-preview-frame')).toBeNull();
  });

  it('sets a title with no stop at its end apart from the detail, with a colon', async () => {
    const client = fakeClient(() => [
      {
        event: 'failed',
        setup: 'setup',
        problem: {
          status: 502,
          title: 'Tjenesten feilet underveis',
          detail: 'the service has no dataset to search',
        },
      },
    ]);
    render(preview(client, fromTemplate('chat-only').layout));
    await ask('Trenger jeg søknad for en garasje?');
    expect(
      await screen.findByText('Tjenesten feilet underveis: the service has no dataset to search'),
    ).toBeTruthy();
  });

  it('says the detail alone when the title has no words', async () => {
    const client = fakeClient(() => [
      {
        event: 'failed',
        setup: 'setup',
        problem: { status: 502, title: ' ', detail: 'the service has no dataset to search' },
      },
    ]);
    render(preview(client, fromTemplate('chat-only').layout));
    await ask('Trenger jeg søknad for en garasje?');
    expect(await screen.findByText('the service has no dataset to search')).toBeTruthy();
  });

  it('takes why away once the thread’s next question is on its way', async () => {
    const held = gate();
    let runs = 0;
    const client = fakeClient(() => {
      runs += 1;
      return runs === 1
        ? [
            { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
            { event: 'failed', setup: 'setup', problem: { status: 502, title: 'Feilet.' } },
          ]
        : [
            { event: 'delta', setup: 'setup', text: 'Ja', channel: 'answer' },
            held.shut,
            result('Ja.'),
            { event: 'done', quota: { usedPercent: 0, monthlyTokens: 0 } },
          ];
    });
    render(preview(client, fromTemplate('chat-only').layout));
    await ask('Trenger jeg søknad for en garasje?');
    const again = await screen.findByRole('button', { name: 'Prøv igjen' });
    expect(screen.getByText('Feilet.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(again);
    });
    await waitFor(() => expect(screen.queryByText('Feilet.')).toBeNull());
    expect(runs).toBe(2);
    await act(async () => {
      held.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });
});

describe('the service’s app in the preview frame', () => {
  it('draws the draft in the preview frame with the host’s own app, served from this origin', () => {
    const client = fakeClient(answered('Ja.'));
    render(preview(client, defaultLayout));
    const frame = previewFrame();
    // The app's own build at the portal's /preview/, not the builder's full-screen route.
    expect(appPreviewPath).toBe('/preview/');
    expect(frame?.getAttribute('src')).toBe('/preview/');
    expect(frame?.title).toBe('Tjenesten slik den ser ut for brukerne, med utkastet');
    const offered = bridgeOf(frame).current();
    expect(offered).toMatchObject({ tenant: 'eksempel', service: 'byggesak', language: 'nb' });
    expect(offered.layout.zones).toEqual(defaultLayout.zones);
    expect(offered.api.ask).toBeTypeOf('function');
  });

  it('names the frame for the edition in use when it shows the edition in use', async () => {
    const client = fakeClient(answered('Ja.'));
    render(
      <ServicePreview
        layout={defaultLayout}
        mode="try"
        address="byggesak.genki.no"
        run={{ api: client.api, tenant: 'eksempel', source: { definition }, inUse: true }}
        onMode={noop}
        onRemove={noop}
      />,
    );
    await waitFor(() =>
      expect(previewFrame()?.title).toBe(
        'Tjenesten slik den ser ut for brukerne, utgaven som er i bruk',
      ),
    );
  });

  it('gives the focus to «Vis mindre» once «Vis større» is pressed, and back', async () => {
    const client = fakeClient(answered('Ja.'));
    const run = { api: client.api, tenant: 'eksempel', source: { definition } };
    const Sized = () => {
      const [larger, setLarger] = useState(false);
      // Each size is its own page, as the builder's routes draw it.
      return (
        <ServicePreview
          key={larger ? 'larger' : 'builder'}
          layout={defaultLayout}
          mode="try"
          address="byggesak.genki.no"
          run={run}
          onMode={noop}
          onRemove={noop}
          {...(larger
            ? { onExitFullscreen: () => setLarger(false) }
            : { onFullscreen: () => setLarger(true) })}
        />
      );
    };
    render(<Sized />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vis større' }));
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Vis mindre' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vis mindre' }));
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Vis større' }));
  });

  it('leaves the focus where the reader put it when the other size is drawn later', async () => {
    const client = fakeClient(answered('Ja.'));
    const run = { api: client.api, tenant: 'eksempel', source: { definition } };
    const draw = (props: { onFullscreen?: () => void; onExitFullscreen?: () => void }) => (
      <ServicePreview
        layout={defaultLayout}
        mode="try"
        address="byggesak.genki.no"
        run={run}
        onMode={noop}
        onRemove={noop}
        {...props}
      />
    );
    // «Vis mindre» on a narrow screen goes back to the design elements, not to the preview.
    const first = render(draw({ onExitFullscreen: noop }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Vis mindre' }));
    });
    first.unmount();
    const tab = document.body.appendChild(document.createElement('button'));
    tab.textContent = 'Forhåndsvisning';
    tab.focus();
    render(draw({ onFullscreen: noop }));
    expect(document.activeElement).toBe(tab);
    tab.remove();
  });

  it('draws each change of the layout in the same frame, without loading it again', async () => {
    const client = fakeClient(answered('Ja.'));
    const base = fromTemplate('chat-only').layout;
    const view = render(preview(client, base));
    const frame = previewFrame();
    const bridge = bridgeOf(frame);
    let changes = 0;
    bridge.subscribe(() => (changes += 1));
    await act(async () =>
      view.rerender(
        preview(client, { ...base, profile: { ...base.profile, assistantName: 'Byggehjelpen' } }),
      ),
    );
    expect(previewFrame()).toBe(frame);
    expect(changes).toBeGreaterThan(0);
    expect(bridge.current().layout.profile?.assistantName).toBe('Byggehjelpen');
  });
});
