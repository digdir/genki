import { readFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import {
  backdropOf,
  boardColumnX,
  chapterRows,
  cueTimes,
  definitionExcerpt,
  filmLayout,
  sectionLabel,
  blinksFrom,
  diagramParts,
  eyesAt,
  fitted,
  groupColumns,
  mouthAt,
  paintBoardScene,
  paintDiagramScene,
  paintMascot,
  paintSeries,
  revealWidth,
  rgba,
  softHyphen,
  tokens,
  useFilmStyle,
  wrapText,
} from './demo-scenes.ts';
import { diagramText, filmPalettes } from '../packages/contracts/src/demo-scenes.ts';

describe('film scenes', () => {
  it('takes every colour of the Digdir film look from the Digdir theme the portal and console load', () => {
    const theme = readFileSync(
      new URL('../node_modules/@digdir/designsystemet-theme/brand/digdir.css', import.meta.url),
      'utf8',
    ).toLowerCase();
    for (const [name, colour] of Object.entries(filmPalettes.digdir))
      expect(theme, `${name} ${colour}`).toContain(colour.toLowerCase());
  });

  it('frames the app at 120,200 in 1560 by 730, under the section label at 120,54 and the title at 120,104', () => {
    expect(filmLayout.frame).toEqual({ x: 120, y: 200, width: 1560, height: 730 });
    expect(filmLayout.eyebrow).toMatchObject({ x: 120, y: 54 });
    expect(filmLayout.title).toMatchObject({ x: 120, y: 104 });
    expect(filmLayout.narrator).toMatchObject({ x: 1716, y: 890 });
  });

  it('lays the board out in three columns 580 apart from the left margin', () => {
    expect([0, 1, 2].map(boardColumnX)).toEqual([120, 700, 1280]);
  });

  it('puts screens and boards on the light background, and titles, cards, code and the close on the dark one', () => {
    expect(backdropOf('screen')).toBe('light');
    expect(backdropOf('board')).toBe('light');
    expect(['title', 'chapter', 'code', 'close'].map((t) => backdropOf(t as 'title'))).toEqual([
      'dark',
      'dark',
      'dark',
      'dark',
    ]);
  });

  it('fits every chapter of a chapter card on the screen, however many there are', () => {
    for (let count = 1; count <= 12; count++) {
      const { top, gap, size } = chapterRows(count);
      expect(top + (count - 1) * gap + size * 1.33).toBeLessThan(1000);
    }
    expect(chapterRows(2).size).toBe(84);
  });

  it('labels a section with its part number and chapter in the language of the demo', () => {
    expect(sectionLabel(2, 'Hvor langt vi har kommet', 'nb-NO')).toBe(
      'Del 2 · Hvor langt vi har kommet',
    );
    expect(sectionLabel(1, 'The platform', 'en-GB')).toBe('Part 1 · The platform');
  });

  it('shows each item when its cue word is said, in order, and a missing cue just after the one before', () => {
    const words = ['Innlogging,', 'logging,', 'avtaler', 'og', 'drift.'].map((text, i) => ({
      text,
      at: 10 + i,
    }));
    expect(cueTimes(words, ['innlogging', 'logging', 'drift'], 9)).toEqual([10, 11, 14]);
    expect(cueTimes(words, ['logging', 'innlogging'], 9)).toEqual([11, 11.12]);
    expect(cueTimes(words, [undefined, 'avtaler'], 9)).toEqual([9, 12]);
  });

  it('breaks a title that is too wide at its soft hyphen', () => {
    const ctx = createCanvas(10, 10).getContext('2d');
    ctx.font = '600 72px sans-serif';
    const lines = wrapText(ctx, `Kunnskaps${softHyphen}assistenten`, 500);
    expect(lines).toEqual(['Kunnskaps-', 'assistenten']);
    expect(wrapText(ctx, `Kunnskaps${softHyphen}assistenten`, 5000)).toEqual([
      'Kunnskapsassistenten',
    ]);
  });

  it('quotes an example definition without its comments, and nothing outside the examples', () => {
    const excerpt = definitionExcerpt('kunnskapsassistenten', 13);
    expect(excerpt).toHaveLength(13);
    expect(excerpt.some((l) => l.trimStart().startsWith('#'))).toBe(false);
    expect(excerpt.every((l) => l.length <= 52)).toBe(true);
    expect(() => definitionExcerpt('../../package')).toThrow(/not an example/);
  });
});

const pixels = (
  paint: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void,
) => {
  const canvas = createCanvas(1920, 1080);
  const ctx = canvas.getContext('2d');
  paint(ctx);
  return Buffer.from(ctx.getImageData(0, 0, 1920, 1080).data);
};

describe('walkthrough scenes', () => {
  it('switches the film look between the Digdir blue and the walkthrough burgundy', () => {
    expect(useFilmStyle('walkthrough').accentBase).toBe('#541321');
    expect(tokens.ring).toBe('#F5898D');
    expect(useFilmStyle(undefined)).toBe(filmPalettes.digdir);
    expect(tokens.accentBase).toBe('#0062BA');
    expect(rgba('#F5898D', 0.22)).toBe('rgba(245,137,141,0.22)');
  });

  it('opens the mascot mouth on each spoken word and closes it between words', () => {
    const words = [
      { text: 'Genki', at: 1, seconds: 0.4 },
      { text: 'er', at: 2, seconds: 0.2 },
    ];
    expect(mouthAt(words, 0.5)).toBe(1);
    expect(mouthAt(words, 1.1)).toBeGreaterThan(1.5);
    expect(mouthAt(words, 1.6)).toBe(1);
    expect(mouthAt(words, 2.05)).toBeGreaterThan(1.5);
    expect(mouthAt(words, 3)).toBe(1);
  });

  it('blinks every 3 to 4.5 seconds, shut for under a fifth of a second', () => {
    const blinks = blinksFrom(0, 30);
    expect(blinks[0]).toBeCloseTo(1.3, 5);
    for (let i = 1; i < blinks.length; i++) {
      const gap = (blinks[i] as number) - (blinks[i - 1] as number);
      expect(gap).toBeGreaterThanOrEqual(3.1);
      expect(gap).toBeLessThan(4.5);
    }
    const b = blinks[0] as number;
    expect(eyesAt(blinks, b - 0.1)).toBe(1);
    expect(eyesAt(blinks, b + 0.08)).toBeCloseTo(0.15, 5);
    expect(eyesAt(blinks, b + 0.2)).toBe(1);
  });

  it('draws the mascot with the mouth and eyes it is given', () => {
    const at = { x: 100, y: 100, width: 420, height: 400 };
    const shut = pixels((ctx) => paintMascot(ctx, at));
    const open = pixels((ctx) => paintMascot(ctx, at, { mouth: 2.3, eyes: 1, glow: 0 }));
    const blink = pixels((ctx) => paintMascot(ctx, at, { mouth: 1, eyes: 0.15, glow: 0 }));
    expect(shut.some((v) => v > 0)).toBe(true);
    expect(open.equals(shut)).toBe(false);
    expect(blink.equals(shut)).toBe(false);
  });

  it('wipes the logo in from the left over about a second', () => {
    expect(revealWidth(0)).toBe(0);
    expect(revealWidth(0.3)).toBe(0);
    expect(revealWidth(0.7)).toBeGreaterThan(0.5);
    expect(revealWidth(1.3)).toBe(1);
  });

  it('marks idea n of the series and leaves the rest open', () => {
    const draw = (n: number) =>
      pixels((ctx) =>
        paintSeries({ ctx, assets: {} as never, language: 'nb-NO' }, { n, of: 5 }, 2, 0),
      );
    expect(draw(2).equals(draw(3))).toBe(false);
    expect(draw(2).some((v) => v > 0)).toBe(true);
  });

  it('places diagram parts around the centre and the groups side by side inside the frame', () => {
    const spots = diagramParts(4, false);
    expect(spots).toHaveLength(4);
    expect(spots[0]?.x).toBeCloseTo(960, 5);
    expect(spots[0]?.y).toBeLessThan(540);
    for (const count of [1, 5, 6]) {
      const columns = groupColumns(count);
      expect(columns[0]?.x).toBeGreaterThanOrEqual(120);
      const last = columns.at(-1) as { x: number; width: number };
      expect(last.x + last.width).toBeLessThanOrEqual(1800);
    }
  });

  it('builds the diagram on its cue words, the groups after the parts', () => {
    const scene = {
      template: 'diagram' as const,
      centre: 'KI-tjeneste',
      parts: [
        { text: 'Innlogging', cue: 'innlogging' },
        { text: 'Drift', cue: 'drift' },
      ],
      groups: [{ text: 'Nav', cue: 'nav' }],
    };
    const words = [
      { text: 'Innlogging', at: 1 },
      { text: 'drift', at: 2 },
      { text: 'Nav', at: 4 },
    ];
    const at = (t: number) =>
      pixels((ctx) =>
        paintDiagramScene({ ctx, assets: {} as never, language: 'nb-NO' }, scene, {
          t,
          start: 0,
          end: 10,
          words,
        }),
      );
    expect(at(1.5).equals(at(3))).toBe(false);
    expect(at(3).equals(at(5))).toBe(false);
    expect(at(6).equals(at(7))).toBe(true);
  });
});

describe('board marks', () => {
  it('draws board marks in the colours of the film style', () => {
    const scene = {
      template: 'board' as const,
      title: 'Tavle',
      columns: [{ title: 'Bygget', mark: 'done' as const, items: ['API'] }],
    };
    const markAt = (style: 'digdir' | 'walkthrough') => {
      useFilmStyle(style);
      const canvas = createCanvas(1920, 1080);
      const ctx = canvas.getContext('2d');
      paintBoardScene({ ctx, assets: {} as never, language: 'nb-NO' }, scene, {
        t: 5,
        start: 0,
        end: 10,
        words: [],
      });
      return Array.from(ctx.getImageData(boardColumnX(0) + 4, filmLayout.board.y + 21, 1, 1).data);
    };
    expect(markAt('walkthrough').slice(0, 3)).toEqual([0x54, 0x13, 0x21]);
    expect(markAt('digdir').slice(0, 3)).toEqual([0x00, 0x62, 0xba]);
  });
});

describe('diagram text', () => {
  it('shrinks the longest text a diagram takes until it fits its pill, and leaves short text as it is', () => {
    const ctx = createCanvas(10, 10).getContext('2d');
    const font = (size: number) => `600 ${size}px Inter`;
    const widest = 'Innlogging med ID-porten';
    expect(widest).toHaveLength(diagramText);
    const fit = fitted(ctx, widest, 232, 32, font);
    ctx.font = fit.font;
    expect(ctx.measureText(widest).width).toBeLessThanOrEqual(232);
    expect(fit.shift).toBeGreaterThan(0);
    const mid = fitted(ctx, 'Drift og overvåkning', 232, 32, font);
    ctx.font = mid.font;
    expect(ctx.measureText('Drift og overvåkning').width).toBeLessThanOrEqual(232);
    expect(fitted(ctx, 'KI', 232, 32, font)).toEqual({ font: font(32), shift: 0 });
  });
});
