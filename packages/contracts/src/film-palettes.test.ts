import { describe, expect, it } from 'vitest';
import { filmPalettes } from './demo-scenes.js';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('film palettes', () => {
  it('keeps text readable on both grounds of every film style', () => {
    for (const palette of Object.values(filmPalettes)) {
      expect(
        contrast(palette.neutralTextDefault, palette.neutralBackgroundDefault),
      ).toBeGreaterThan(4.5);
      expect(contrast(palette.accentTextDefault, palette.accentBackgroundTinted)).toBeGreaterThan(
        4.5,
      );
      expect(
        contrast(palette.darkAccentTextDefault, palette.darkAccentBackgroundDefault),
      ).toBeGreaterThan(4.5);
    }
  });
});
