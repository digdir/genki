// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient } from '../../api';
import type { InputLimits } from '../../api/blocks';
import { PublishedTest } from './PublishedTest';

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
  render(<PublishedTest api={api} model={model} version={4} />);
  return sent;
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

  it("the Test page shows the API's file refusals in words, not as a code", async () => {
    harness(
      { _files: limits(['application/pdf']) },
      () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'A file needs a password.',
              type: 'invalid_request_error',
              code: 'document_encrypted',
            },
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
    );
    await pick(file('låst.pdf', 'application/pdf'));
    fireEvent.click(screen.getByRole('button', { name: 'Kjør prøve mot v4' }));
    expect(
      await screen.findByText(
        /En av filene er låst med passord\. Fjern passordet og send den igjen\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/document_encrypted/)).toBeNull();
  });
});
