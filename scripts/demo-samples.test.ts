import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clipOf,
  keep,
  queuedOf,
  queuedSamplesOf,
  sampleLineOf,
  sampleSpend,
  uploadSamples,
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
