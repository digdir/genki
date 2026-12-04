// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from '../../api';
import type { InputLimits } from '../../api/blocks';
import { PublishedTest } from './PublishedTest';
import { refusalWords } from './published-files';

document.getAnimations ??= () => [];

afterEach(cleanup);

const model = 'skanner__default';
const mb = 1024 * 1024;
const limits = (accepts: string[]): InputLimits => ({
  accepts,
  max_bytes: 10 * mb,
  max_count: 5,
});

interface Row {
  _files?: InputLimits;
  _media?: InputLimits;
  _documents?: InputLimits;
}

const harness = (
  row: Row,
  answer: () => Response = () =>
    new Response(JSON.stringify({ choices: [{ message: { content: 'Lest.' } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
) => {
  const sent: Record<string, unknown>[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/v1/models'))
      return new Response(JSON.stringify({ object: 'list', data: [{ id: model, ...row }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    if (url.endsWith('/v1/chat/completions')) {
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return answer();
    }
    return new Response('{}', { status: 404 });
  }) as typeof globalThis.fetch;
  const api = createApiClient({ baseUrl: '', fetch, token: () => 'kari' });
  const view = render(<PublishedTest api={api} model={model} version={4} />);
  return Object.assign(sent, {
    /** Publishes a new version: the write empties the cache, as every write does. */
    publish: (version: number) => {
      api.cache.invalidate('kari');
      view.rerender(<PublishedTest api={api} model={model} version={version} />);
    },
  });
};

const file = (name: string, type: string, text = name, size?: number) => {
  const made = new File([text], name, { type });
  if (size !== undefined) Object.defineProperty(made, 'size', { value: size });
  return made;
};

const pick = async (...files: File[]) => {
  const input = await screen.findByLabelText('Last opp dokumenter');
  fireEvent.change(input, { target: { files } });
};

const b64 = (text: string) => btoa(text);

const send = async (sent: Record<string, unknown>[]) => {
  fireEvent.click(screen.getByRole('button', { name: 'Kjør prøve mot v4' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  return sent[0] as {
    messages: { role: string; content: unknown }[];
    genai_documents?: unknown;
  };
};

describe('the published Test page with files', () => {
  it('the Test page sends a file to a published service the way the contract says for its kind', async () => {
    const sent = harness({
      _files: limits(['application/pdf']),
      _media: limits(['image/png', 'audio/wav']),
      _documents: limits(['text/markdown']),
    });
    fireEvent.change(screen.getByLabelText('Spørsmål eller tekst'), {
      target: { value: 'Les brevet' },
    });
    await pick(
      file('brev.pdf', 'application/pdf'),
      file('bilde.png', 'image/png'),
      file('opptak.wav', 'audio/wav'),
      file('notat.md', 'text/markdown'),
    );
    const body = await send(sent);
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Les brevet' },
          {
            type: 'file',
            file: {
              filename: 'brev.pdf',
              file_data: `data:application/pdf;base64,${b64('brev.pdf')}`,
            },
          },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${b64('bilde.png')}` } },
          { type: 'input_audio', input_audio: { data: b64('opptak.wav'), format: 'wav' } },
        ],
      },
    ]);
    expect(body.genai_documents).toEqual([
      { name: 'notat.md', media_type: 'text/markdown', data: b64('notat.md') },
    ]);
  });

  it('sends only a file when the question is empty', async () => {
    const sent = harness({ _files: limits(['application/pdf']) });
    await pick(file('brev.pdf', 'application/pdf'));
    const body = await send(sent);
    expect(body.messages[0]?.content).toEqual([
      {
        type: 'file',
        file: { filename: 'brev.pdf', file_data: `data:application/pdf;base64,${b64('brev.pdf')}` },
      },
    ]);
  });

  it('the Test page sends a type in both _files and _documents as a file part', async () => {
    const sent = harness({
      _files: limits(['application/pdf']),
      _documents: limits(['application/pdf', 'text/plain']),
    });
    await pick(file('brev.pdf', 'application/pdf'));
    const body = await send(sent);
    expect(body.messages[0]?.content).toEqual([
      expect.objectContaining({
        type: 'file',
        file: expect.objectContaining({ filename: 'brev.pdf' }),
      }),
    ]);
    expect(body.genai_documents).toBeUndefined();
  });

  it('the Test page offers a file only when the service takes one', async () => {
    harness({});
    await screen.findByRole('button', { name: 'Kjør prøve mot v4' });
    await waitFor(() => expect(screen.queryByLabelText('Last opp dokumenter')).toBeNull());
    cleanup();

    harness({ _files: limits(['application/pdf']), _media: limits(['audio/wav']) });
    const input = await screen.findByLabelText('Last opp dokumenter');
    expect(input.getAttribute('accept')).toBe('application/pdf,audio/wav');
  });

  it('the Test page refuses a file the service does not take before sending', async () => {
    const sent = harness({ _files: limits(['application/pdf']) });
    await pick(
      file('arkiv.zip', 'application/zip'),
      file('stor.pdf', 'application/pdf', 'x', 11 * mb),
      file('brev.pdf', 'application/pdf'),
    );
    const chips = screen.getByRole('list', { name: 'Vedlegg til spørsmålet' });
    expect(within(chips).getByText('Filtypen støttes ikke. Last opp PDF.')).toBeTruthy();
    expect(within(chips).getByText('Filen er større enn 10 MB.')).toBeTruthy();
    const body = await send(sent);
    expect(body.messages[0]?.content).toEqual([
      expect.objectContaining({ file: expect.objectContaining({ filename: 'brev.pdf' }) }),
    ]);
  });

  it('the Test page refuses more than 5 files in all before sending', async () => {
    const sent = harness({
      _files: limits(['application/pdf']),
      _documents: limits(['text/markdown']),
    });
    await pick(
      file('a.pdf', 'application/pdf'),
      file('b.pdf', 'application/pdf'),
      file('c.pdf', 'application/pdf'),
      file('d.md', 'text/markdown'),
      file('e.md', 'text/markdown'),
      file('f.md', 'text/markdown'),
    );
    const chips = screen.getByRole('list', { name: 'Vedlegg til spørsmålet' });
    expect(within(chips).getAllByText('Du kan sende høyst 5 filer med ett spørsmål.')).toHaveLength(
      1,
    );
    const body = await send(sent);
    expect(body.messages[0]?.content).toHaveLength(3);
    expect(body.genai_documents).toHaveLength(2);
  });

  const refusals: [code: string, words: string][] = [
    ['document_too_large', 'En av filene er større enn tjenesten tar imot.'],
    [
      'unsupported_document_type',
      'Tjenesten tar ikke imot denne filtypen, eller innholdet er ikke den typen filen sier.',
    ],
    ['document_encrypted', 'En av filene er låst med passord. Fjern passordet og send den igjen.'],
    ['document_no_text', 'Fant ingen tekst å lese i filen, for eksempel i en skannet PDF.'],
    ['document_too_long', 'Filene har mer tekst enn tjenesten kan lese med ett spørsmål.'],
    ['document_conversion_timeout', 'Filen ble ikke lest ferdig innen to minutter. Prøv igjen.'],
    ['invalid_documents', 'Filene kunne ikke sendes slik de er, eller det var for mange.'],
    ['documents_not_accepted', 'Tjenesten tar ikke imot filer av denne typen.'],
    ['request_too_large', 'Filene er for store til å sendes sammen.'],
  ];

  it('names every file refusal the API gives', () => {
    expect(Object.keys(refusalWords).sort()).toEqual(refusals.map(([code]) => code).sort());
  });

  it.each(refusals)(
    "the Test page shows the API's file refusals in words, not as a code: %s",
    async (code, words) => {
      harness(
        { _files: limits(['application/pdf']) },
        () =>
          new Response(
            JSON.stringify({
              error: { message: 'Refused.', type: 'invalid_request_error', code },
            }),
            { status: 422, headers: { 'content-type': 'application/json' } },
          ),
      );
      await pick(file('brev.pdf', 'application/pdf'));
      fireEvent.click(screen.getByRole('button', { name: 'Kjør prøve mot v4' }));
      expect(await screen.findByText(new RegExp(escape(words)))).toBeTruthy();
      expect(screen.queryByText(new RegExp(code))).toBeNull();
    },
  );

  it('sends an audio file with the format its media type names, not its file name', async () => {
    const sent = harness({ _media: limits(['audio/mp4', 'audio/mpeg', 'audio/wav']) });
    await pick(
      file('opptak.m4a', 'audio/mp4'),
      file('tale.mp3', 'audio/mpeg'),
      file('klipp.tmp', 'audio/wav'),
    );
    const body = await send(sent);
    expect(body.messages[0]?.content).toEqual([
      { type: 'input_audio', input_audio: { data: b64('opptak.m4a'), format: 'mp4' } },
      { type: 'input_audio', input_audio: { data: b64('tale.mp3'), format: 'mp3' } },
      { type: 'input_audio', input_audio: { data: b64('klipp.tmp'), format: 'wav' } },
    ]);
  });

  it('reads a file type with parameters or capitals, or none, as its bare media type', async () => {
    const sent = harness({
      _files: limits(['text/plain']),
      _documents: limits(['text/csv', 'application/json']),
      _media: limits(['image/gif']),
    });
    await pick(
      file('notat.txt', 'Text/Plain; charset=utf-8'),
      file('data.csv', ''),
      file('data.json', ''),
      file('bilde.gif', ''),
    );
    const chips = screen.getByRole('list', { name: 'Vedlegg til spørsmålet' });
    expect(within(chips).queryByText(/Filtypen støttes ikke/)).toBeNull();
    const body = await send(sent);
    expect(body.messages[0]?.content).toEqual([
      {
        type: 'file',
        file: { filename: 'notat.txt', file_data: `data:text/plain;base64,${b64('notat.txt')}` },
      },
      { type: 'image_url', image_url: { url: `data:image/gif;base64,${b64('bilde.gif')}` } },
    ]);
    expect(body.genai_documents).toEqual([
      { name: 'data.csv', media_type: 'text/csv', data: b64('data.csv') },
      { name: 'data.json', media_type: 'application/json', data: b64('data.json') },
    ]);
  });

  it('says the service takes no more of a kind when its own limit is below 5', async () => {
    harness({ _files: { ...limits(['application/pdf']), max_count: 2 } });
    await pick(
      file('a.pdf', 'application/pdf'),
      file('b.pdf', 'application/pdf'),
      file('c.pdf', 'application/pdf'),
    );
    const chips = screen.getByRole('list', { name: 'Vedlegg til spørsmålet' });
    expect(
      within(chips).getByText('Tjenesten tar ikke flere filer av denne typen med ett spørsmål.'),
    ).toBeTruthy();
    expect(within(chips).queryByText(/høyst 5 filer/)).toBeNull();
  });

  it('refuses files too large to send together before sending', async () => {
    const sent = harness({ _files: limits(['application/pdf']) });
    await pick(
      file('a.pdf', 'application/pdf', 'a', 9 * mb),
      file('b.pdf', 'application/pdf', 'b', 9 * mb),
      file('c.pdf', 'application/pdf', 'c', 9 * mb),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Kjør prøve mot v4' }));
    expect(await screen.findByText(/Filene er for store til å sendes sammen\./)).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it('asks the service again for the files it takes when the published version changes', async () => {
    const row: Row = {};
    const sent = harness(row);
    await screen.findByRole('button', { name: 'Kjør prøve mot v4' });
    await waitFor(() => expect(screen.queryByLabelText('Last opp dokumenter')).toBeNull());
    row._files = limits(['application/pdf']);
    sent.publish(5);
    expect(await screen.findByLabelText('Last opp dokumenter')).toBeTruthy();
  });

  it('asks for a question or a file when nothing is sent, and only a question when the service takes no file', async () => {
    const sent = harness({ _files: limits(['application/pdf']) });
    await screen.findByLabelText('Last opp dokumenter');
    fireEvent.click(screen.getByRole('button', { name: 'Kjør prøve mot v4' }));
    expect(
      await screen.findByText('Skriv noe tjenesten skal svare på, eller legg ved en fil.'),
    ).toBeTruthy();
    expect(sent).toHaveLength(0);
    cleanup();

    const none = harness({});
    await waitFor(() => expect(screen.queryByLabelText('Last opp dokumenter')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Kjør prøve mot v4' }));
    expect(await screen.findByText('Skriv noe tjenesten skal svare på.')).toBeTruthy();
    expect(none).toHaveLength(0);
  });

  it('sends only a document when the question is empty', async () => {
    const sent = harness({ _documents: limits(['text/markdown']) });
    await pick(file('notat.md', 'text/markdown'));
    const body = await send(sent);
    expect(body.messages).toEqual([{ role: 'user', content: '' }]);
    expect(body.genai_documents).toEqual([
      { name: 'notat.md', media_type: 'text/markdown', data: b64('notat.md') },
    ]);
  });
});

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
