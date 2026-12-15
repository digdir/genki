import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  barSeconds,
  clickSound,
  sectionAt,
  sectionGain,
  duckDb,
  duckGain,
  effectsTrack,
  lastBar,
  popSound,
  whooshSound,
  gainTo,
  loudnessTargets,
  mixArgs,
  mixSound,
  parseLoudness,
  reported,
  pulseBed,
  sampleRate,
  voiceStemArgs,
  wavOf,
} from './demo-sound.ts';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const ebur128Log = `[Parsed_ebur128_0 @ 0x1] t: 1.2 TARGET:-23 LUFS M: -20.1
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -15.3 LUFS
    Threshold: -25.4 LUFS

  Loudness range:
    LRA:         4.1 LU

  True peak:
    Peak:       -1.6 dBFS
`;

const at = (seconds: number) => Math.round(seconds * sampleRate);

describe('the film sound', () => {
  it('reads the integrated loudness and the true peak from ffmpeg ebur128', () => {
    expect(parseLoudness(ebur128Log)).toEqual({ integrated: -15.3, peak: -1.6 });
    expect(parseLoudness('Summary:\n I: -inf LUFS\n Peak: -inf dBFS')).toEqual({
      integrated: -Infinity,
      peak: -Infinity,
    });
    expect(() => parseLoudness('nothing measured')).toThrow(/no integrated loudness/);
  });

  it('reports silence as -120, the lowest level a recording keeps', () => {
    expect(reported(-Infinity)).toBe(-120);
    expect(reported(-15.34)).toBe(-15.3);
  });

  it('aims the voice at -15 LUFS and the music at -37 LUFS, and louder music when there is no voice', () => {
    expect(loudnessTargets).toEqual({ voice: -15, music: -37, musicAlone: -23 });
    expect(gainTo(-21, loudnessTargets.voice)).toBe(6);
    expect(gainTo(-Infinity, loudnessTargets.music)).toBe(0);
    expect(gainTo(-200, 0)).toBe(40);
  });

  it('ducks the music by about 9 dB while the voice speaks and leaves it whole in the gaps', () => {
    const gain = duckGain([[2, 5]], 8);
    const db = (i: number) => 20 * Math.log10(gain[i] ?? 1);
    expect(db(at(3.5))).toBeCloseTo(duckDb, 1);
    expect(db(at(0.5))).toBeCloseTo(0, 3);
    expect(db(at(7.5))).toBeCloseTo(0, 3);
    expect(db(at(1.9))).toBeLessThan(0);
    expect(db(at(1.9))).toBeGreaterThan(duckDb);
  });

  it('generates the same music bed every time, so a film sounds the same when rendered again', () => {
    const [a] = pulseBed(6, 1, [2]);
    const [b] = pulseBed(6, 1, [2]);
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true);
    expect(a.some((v) => Math.abs(v) > 0.01)).toBe(true);
    expect(Math.abs(a[0] ?? 1)).toBeLessThan(1e-3);
  });

  it('writes the bed as 16-bit stereo PCM with headroom', () => {
    const wav = wavOf([new Float32Array([0, 2, -2]), new Float32Array([0, 1, -1])]);
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(24)).toBe(sampleRate);
    expect(wav.readInt16LE(44 + 4)).toBe(Math.round(0.5 * 32767));
  });

  it('places each voice clip at its time and hands ffmpeg only the files it was given', () => {
    const args = voiceStemArgs([{ file: '/voices/a.mp3', at: 4.75, seconds: 9 }], 15, 'v.wav');
    expect(args.filter((a, i) => args[i - 1] === '-i')).toEqual(['/voices/a.mp3']);
    const graph = args[args.indexOf('-filter_complex') + 1] ?? '';
    expect(graph).toContain('adelay=4750:all=1');
    expect(graph).toContain('afade=t=in');
    expect(mixArgs([{ file: 'v.wav', gainDb: 6 }], 15, 'm.wav').join(' ')).toContain(
      'volume=6.00dB',
    );
  });

  it.skipIf(!hasFfmpeg)(
    'mixes the voice to about -15 LUFS and the ducked music to about -37 LUFS, measured with ebur128',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'genki-sound-'));
      const voice = join(dir, 'line.wav');
      execFileSync('ffmpeg', [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=220:sample_rate=48000:duration=4',
        '-af',
        'volume=-30dB',
        voice,
      ]);
      const sound = mixSound(
        {
          clips: [{ file: voice, at: 2, seconds: 4 }],
          talk: [[2, 6]],
          length: 10,
          music: 'pulse',
          kickFrom: 0,
          accents: [0],
        },
        dir,
      );
      expect(sound?.report.voice).toBeGreaterThan(-16.5);
      expect(sound?.report.voice).toBeLessThan(-13.5);
      expect(sound?.report.music).toBeGreaterThan(-38.5);
      expect(sound?.report.music).toBeLessThan(-35.5);
      expect(sound?.report.peak).toBeLessThan(0);
      expect(readFileSync(sound?.file ?? '').length).toBeGreaterThan(44);
    },
    30_000,
  );
});

const energy = (x: Float32Array, from: number, to: number) => {
  let sum = 0;
  for (let i = at(from); i < at(to); i++) sum += (x[i] ?? 0) ** 2;
  return sum / Math.max(1, at(to) - at(from));
};

describe('music sections and sound effects', () => {
  it('ends the music on a bar of 2.4 seconds at 100 bpm', () => {
    expect(barSeconds).toBeCloseTo(2.4, 5);
    expect(lastBar(30)).toBeCloseTo(26.4, 5);
    expect(lastBar(1)).toBeCloseTo(barSeconds, 5);
  });

  it('keeps a pad under the opening and starts the beat at the first chapter', () => {
    const [left] = pulseBed(20, 1, [], { beatFrom: 8 });
    const opening = energy(left, 2, 7.5);
    const beat = energy(left, 9, 14);
    expect(opening).toBeGreaterThan(0);
    expect(beat).toBeGreaterThan(opening * 1.5);
  });

  it('is silent after the last bar has rung out', () => {
    const [left] = pulseBed(20, 1, [], { beatFrom: 4 });
    expect(energy(left, 19.9, 20)).toBeLessThan(1e-4);
  });

  it('lifts the melody an octave into the close', () => {
    const [a] = pulseBed(20, 1, [], { beatFrom: 4 });
    const [b] = pulseBed(20, 1, [], { beatFrom: 4, liftFrom: 10 });
    expect(Buffer.from(a.buffer, 0, at(9) * 4).equals(Buffer.from(b.buffer, 0, at(9) * 4))).toBe(
      true,
    );
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(false);
  });

  it('generates a short pop and a soft whoosh, the same every time, with no samples', () => {
    expect(popSound().length).toBe(at(0.14));
    expect(whooshSound().length).toBe(at(0.6));
    expect(Buffer.from(whooshSound().buffer).equals(Buffer.from(whooshSound().buffer))).toBe(true);
    const w = whooshSound();
    expect(Math.abs(w[0] ?? 1)).toBeLessThan(1e-6);
    expect(Math.abs(w.at(-1) ?? 1)).toBeLessThan(1e-3);
  });

  it('places a pop on its time and a whoosh so that it peaks on the chapter change', () => {
    const track = effectsTrack(6, [
      { at: 1, kind: 'pop' },
      { at: 4, kind: 'whoosh' },
    ]);
    expect(energy(track, 0, 0.95)).toBe(0);
    expect(energy(track, 1, 1.1)).toBeGreaterThan(0);
    expect(energy(track, 3.6, 4.4)).toBeGreaterThan(0);
    expect(energy(track, 2, 3.6)).toBe(0);
  });
});

describe('the effects stem', () => {
  it.skipIf(!hasFfmpeg)(
    'adds the sound effects as their own stem, with or without music, and nothing without effects',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'genki-effects-'));
      const effects = [
        { at: 1, kind: 'pop' as const },
        { at: 4, kind: 'whoosh' as const },
      ];
      const scored = { clips: [], talk: [], length: 6, kickFrom: 0, accents: [], effects };
      mixSound({ ...scored, music: 'pulse' }, dir);
      expect(existsSync(join(dir, 'effects-stem.wav'))).toBe(true);
      const bare = mkdtempSync(join(tmpdir(), 'genki-effects-'));
      expect(mixSound(scored, bare)).toBeDefined();
      expect(existsSync(join(bare, 'music-stem.wav'))).toBe(false);
      const quiet = mkdtempSync(join(tmpdir(), 'genki-effects-'));
      expect(mixSound({ ...scored, effects: [] }, quiet)).toBeUndefined();
      expect(existsSync(join(quiet, 'effects-stem.wav'))).toBe(false);
    },
    30_000,
  );
});

describe('music sections', () => {
  const sections = [
    { from: 10, music: 'silent' as const },
    { from: 20, music: 'lift' as const },
  ];

  it('plays the pulse before the first section, fades out a silent chapter and back in after it', () => {
    expect(sectionAt(sections, 5)).toBe('pulse');
    expect(sectionAt(sections, 12)).toBe('silent');
    expect(sectionAt(sections, 25)).toBe('lift');
    expect(sectionGain(sections, 5)).toBe(1);
    expect(sectionGain(sections, 10.2)).toBeCloseTo(0.5, 5);
    expect(sectionGain(sections, 15)).toBe(0);
    expect(sectionGain(sections, 20.2)).toBeCloseTo(0.5, 5);
    expect(sectionGain(sections, 21)).toBe(1);
    expect(sectionGain(undefined, 15)).toBe(1);
  });

  it('keeps a silent chapter silent in the bed and plays the rest', () => {
    const [left] = pulseBed(30, 0, [], { beatFrom: 2, sections });
    const peak = (from: number, to: number) => {
      let p = 0;
      for (let i = Math.round(from * sampleRate); i < Math.round(to * sampleRate); i++)
        p = Math.max(p, Math.abs(left[i] ?? 0));
      return p;
    };
    expect(peak(11, 19)).toBe(0);
    expect(peak(4, 9)).toBeGreaterThan(0.01);
    expect(peak(21, 26)).toBeGreaterThan(0.01);
  });

  it('lifts the melody an octave in a lift chapter and leaves the music before it as it was', () => {
    const [plain] = pulseBed(20, 1, [], { beatFrom: 4 });
    const [lifted] = pulseBed(20, 1, [], { beatFrom: 4, sections: [{ from: 10, music: 'lift' }] });
    const at = (s: number) => Math.round(s * sampleRate);
    expect(Array.from(lifted.slice(at(5), at(9)))).toEqual(Array.from(plain.slice(at(5), at(9))));
    expect(Array.from(lifted.slice(at(11), at(15)))).not.toEqual(
      Array.from(plain.slice(at(11), at(15))),
    );
  });

  it('places a short click where a step asks for one', () => {
    expect(clickSound().length).toBeLessThan(0.05 * sampleRate);
    const track = effectsTrack(2, [{ at: 1, kind: 'click' }]);
    const at = Math.round(sampleRate);
    expect(Math.max(...track.slice(at, at + 200).map(Math.abs))).toBeGreaterThan(0);
    expect(Math.max(...track.slice(0, at - 10).map(Math.abs))).toBe(0);
  });
});
