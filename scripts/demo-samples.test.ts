import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clipOf,
  keep,
  queuedOf,
  queuedPreviewsOf,
  queuedSamplesOf,
  sampleLineOf,
  sampleSpend,
  spentFile,
  uploadPreviews,
  uploadSamples,
  voicePreviews,
  type QueuedPreview,
} from './demo.ts';
import { keyAuth } from './demo-auth.ts';
import { approved } from './demo-voice.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const recordingId = '44444444-4444-4444-8444-444444444444';

describe('a queued retake', () => {
  it('voices only the steps it takes again, in the voice of the film', async () => {
    const send = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('status=queued'))
        return Response.json({ data: [{ id: recordingId, demo: 'tour' }] });
      return Response.json({
        id: recordingId,
        demo: 'tour',
        status: 'queued',
        narrated: true,
        voice: 'cedar',
        retakeOf: '55555555-5555-4555-8555-555555555555',
        retakeSteps: [2],
        costCapUsd: 1,
        demoSpec: {
          title: 'T',
          language: 'nb-NO',
          voice: 'nb-NO-FinnNeural',
          app: 'portal',
          path: '/',
          steps: [{ say: 'En.' }, { say: 'To.' }, { say: 'Tre.' }],
        },
        settings: { viewport: [1280, 720], tenant: null },
      });
    }) as typeof fetch;

    const [queued] = await queuedOf('https://api.example', keyAuth('k'), send);

    expect(queued).toMatchObject({ voice: 'cedar', lines: [{ say: 'To.' }], costCapUsd: 1 });
  });
});

describe('voice samples in the recorder', () => {
  const lists = (queued: unknown[], missing: unknown[]) =>
    (async (input: string | URL | Request) =>
      Response.json({
        data: String(input).endsWith('status=queued') ? queued : missing,
      })) as typeof fetch;

  it('makes the samples that were asked for and of the Azure Speech voices without one, never a priced voice unasked', async () => {
    const samples = await queuedSamplesOf(
      'https://api.example',
      keyAuth('k'),
      lists(
        [{ voice: 'elevenlabs-film', costCapUsd: 1 }, { voice: 'nb-NO-../x' }],
        [{ voice: 'en-GB-RyanNeural' }, { voice: 'cedar' }],
      ),
    );

    expect(samples).toEqual([
      { voice: 'elevenlabs-film', language: 'nb-NO', requested: true, costCapUsd: 1 },
      { voice: 'en-GB-RyanNeural', language: 'en-GB', requested: false },
    ]);
  });

  it('spends on a sample only within the cap the person approved', () => {
    expect(
      approved(sampleSpend({ voice: 'cedar', language: 'nb-NO', requested: true, costCapUsd: 1 })),
    ).toBe(true);
    expect(approved(sampleSpend({ voice: 'cedar', language: 'nb-NO', requested: false }))).toBe(
      false,
    );
  });

  it('stores a voiced sample and fails a requested one the voice job did not make', async () => {
    const cache = mkdtempSync(join(tmpdir(), 'genki-samples-'));
    dirs.push(cache);
    const made = { voice: 'nb-NO-FinnNeural', language: 'nb-NO' };
    keep(clipOf(cache, made, { say: sampleLineOf('nb-NO') }), Buffer.from([1, 2]));
    const calls: [string, string][] = [];
    const send = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push([init?.method ?? 'GET', String(input)]);
      return Response.json({});
    }) as typeof fetch;

    await uploadSamples(
      'https://api.example/',
      keyAuth('k'),
      cache,
      [
        { ...made, requested: false },
        { voice: 'cedar', language: 'nb-NO', requested: true, costCapUsd: 1 },
        { voice: 'en-US-GuyNeural', language: 'en-US', requested: false },
      ],
      send,
    );

    expect(calls).toEqual([
      ['PUT', 'https://api.example/recorder/voice-samples/nb-NO-FinnNeural?costUsd=0'],
      ['POST', 'https://api.example/recorder/voice-samples/cedar/fail'],
    ]);
  });
});

describe('line previews in the recorder', () => {
  const previewId = 'ab'.repeat(8);
  const cacheOf = () => {
    const cache = mkdtempSync(join(tmpdir(), 'genki-previews-'));
    dirs.push(cache);
    return cache;
  };
  const noSpeech = () => Promise.reject(new Error('speech was called'));
  const recorded = () => {
    const calls: [string, string, string?][] = [];
    const send = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push([
        init?.method ?? 'GET',
        String(input),
        ...(typeof init?.body === 'string' ? [init.body] : []),
      ]);
      return Response.json({});
    }) as typeof fetch;
    return { calls, send };
  };

  it('lists the queued previews and voices each line once in its voice with the demo respelling', async () => {
    const send = (async (input: string | URL | Request) => {
      expect(String(input)).toBe('https://api.example/recorder/line-previews?status=queued');
      return Response.json({
        data: [
          {
            id: previewId,
            voice: 'nb-NO-FinnNeural',
            language: 'nb-NO',
            text: 'Hei genki.',
            respell: { genki: 'gen-ki' },
          },
          { id: 'not-an-id', voice: 'nb-NO-FinnNeural', language: 'nb-NO', text: 'x' },
          { id: 'cd'.repeat(8), voice: 'nb-NO-../x', language: 'nb-NO', text: 'x' },
        ],
      });
    }) as typeof fetch;
    const previews = await queuedPreviewsOf('https://api.example/', keyAuth('k'), send);
    const voiced: [string, string, number | undefined][] = [];

    const spent = await voicePreviews(
      cacheOf(),
      previews,
      noSpeech,
      async (line, demo, _dir, _speech, spend) => {
        voiced.push([line.say, demo.voice, spend.capUsd]);
        spend.spentUsd += 0.5;
        return '';
      },
    );

    expect(previews).toEqual([
      {
        id: previewId,
        voice: 'nb-NO-FinnNeural',
        language: 'nb-NO',
        text: 'Hei genki.',
        respell: { 'azure-speech': { genki: 'gen-ki' } },
      },
    ]);
    expect(voiced).toEqual([['Hei genki.', 'nb-NO-FinnNeural', undefined]]);
    expect(spent).toEqual({ [`preview:${previewId}`]: 0.5 });
  });

  it('never voices a preview in a voice that needs approval without a cost cap', async () => {
    const voiced: string[] = [];
    const preview: QueuedPreview = {
      id: previewId,
      voice: 'cedar',
      language: 'nb-NO',
      text: 'Hei.',
    };

    const spent = await voicePreviews(cacheOf(), [preview], noSpeech, async (line) => {
      voiced.push(line.say);
      return '';
    });

    expect(voiced).toEqual([]);
    expect(spent).toEqual({});
  });

  it('voices a preview in a voice that needs approval within its cap', async () => {
    const caps: (number | undefined)[] = [];
    const preview: QueuedPreview = {
      id: previewId,
      voice: 'cedar',
      language: 'nb-NO',
      text: 'Hei.',
      costCapUsd: 0.25,
    };

    await voicePreviews(
      cacheOf(),
      [preview],
      noSpeech,
      async (_line, _demo, _dir, _speech, spend) => {
        caps.push(spend.capUsd);
        return '';
      },
    );

    expect(caps).toEqual([0.25]);
  });

  it('a cached line of the same voice and text costs nothing', async () => {
    const cache = cacheOf();
    const preview: QueuedPreview = {
      id: previewId,
      voice: 'cedar',
      language: 'nb-NO',
      text: 'Hei.',
      costCapUsd: 1,
    };
    keep(clipOf(cache, { voice: 'cedar', language: 'nb-NO' }, { say: 'Hei.' }), Buffer.from([1]));

    let asked = 0;

    const spent = await voicePreviews(cache, [preview], () => {
      asked++;
      return noSpeech();
    });

    expect(asked).toBe(0);
    expect(spent).toEqual({ [`preview:${previewId}`]: 0 });
  });

  it('uploads a voiced preview with what it cost', async () => {
    const cache = cacheOf();
    const preview: QueuedPreview = {
      id: previewId,
      voice: 'nb-NO-FinnNeural',
      language: 'nb-NO',
      text: 'Hei.',
    };
    keep(clipOf(cache, preview, { say: 'Hei.' }), Buffer.from([1, 2]));
    writeFileSync(spentFile(cache), JSON.stringify({ [`preview:${previewId}`]: 0.123 }));
    const { calls, send } = recorded();

    await uploadPreviews('https://api.example/', keyAuth('k'), cache, [preview], send);

    expect(calls).toEqual([
      ['PUT', `https://api.example/recorder/line-previews/${previewId}?costUsd=0.12`],
    ]);
  });

  it('reports a failure for a preview the voice job made no clip of', async () => {
    const preview: QueuedPreview = {
      id: previewId,
      voice: 'cedar',
      language: 'nb-NO',
      text: 'Hei.',
    };
    const { calls, send } = recorded();

    await uploadPreviews('https://api.example', keyAuth('k'), cacheOf(), [preview], send);

    expect(calls).toEqual([
      [
        'POST',
        `https://api.example/recorder/line-previews/${previewId}/fail`,
        JSON.stringify({ message: 'the voice job made no clip of this line' }),
      ],
    ]);
  });
});
