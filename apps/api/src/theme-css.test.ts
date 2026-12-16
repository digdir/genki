import { readFileSync } from 'node:fs';
import {
  configSchema,
  generateColorScale as libraryScale,
  getContrastFromHex as libraryContrast,
  validateConfig,
  type CssColor,
} from '@digdir/designsystemet/internal';
import { digdirTheme, themeFonts, themeRadius, type EffectiveTheme } from '@genai/definitions';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import apiPackage from '../package.json' with { type: 'json' };
import { libraryCss } from '../../../scripts/theme-template.js';
import { generateColorScale, getContrastFromHex } from './color-scale.js';
import { fillThemeTemplate, themeCss } from './theme-css.js';
import { themeTemplateVersion } from './theme-template.js';
import { themeInput } from './themes.js';

const upgradeHint = `differs from @digdir/designsystemet ${apiPackage.devDependencies['@digdir/designsystemet']}: after a Designsystemet upgrade, run npm run theme:template`;

const anyCase = (hex: string, upper: boolean[]) =>
  [...hex].map((ch, i) => (upper[i] ? ch.toUpperCase() : ch)).join('');

const hexColor = fc
  .tuple(fc.integer({ min: 0, max: 0xffffff }), fc.array(fc.boolean(), { minLength: 7 }))
  .map(([n, upper]) => anyCase(`#${n.toString(16).padStart(6, '0')}`, upper));

const anyTheme = fc
  .record({
    accent: hexColor,
    neutral: hexColor,
    brand1: hexColor,
    brand2: hexColor,
    brand3: hexColor,
    borderRadius: fc.integer({ min: themeRadius.min, max: themeRadius.max }),
    fontFamily: fc.constantFrom(...themeFonts),
  })
  .map(({ borderRadius, fontFamily, ...colors }): EffectiveTheme => ({
    ...digdirTheme,
    colors,
    borderRadius,
    typography: { fontFamily },
  }));

const allColors = (hex: string, borderRadius = 4): EffectiveTheme => ({
  ...digdirTheme,
  colors: { accent: hex, neutral: hex, brand1: hex, brand2: hex, brand3: hex },
  borderRadius,
});

const libraryHexes = (hex: string, scheme: 'light' | 'dark') =>
  Object.fromEntries(
    Object.entries(libraryScale(hex as CssColor, scheme)).map(([step, c]) => [step, c.hex]),
  );

describe('the theme stylesheet without the Designsystemet CLI', () => {
  it('pins the template to the library version the API tests against', () => {
    expect(themeTemplateVersion, upgradeHint).toBe(
      apiPackage.devDependencies['@digdir/designsystemet'],
    );
  });

  it('makes the same colour scale as the library for any colour and scheme', () => {
    fc.assert(
      fc.property(hexColor, fc.constantFrom('light' as const, 'dark' as const), (hex, scheme) => {
        expect(generateColorScale(hex, scheme), upgradeHint).toEqual(libraryHexes(hex, scheme));
      }),
      { numRuns: 1000 },
    );
  });

  it('measures the same contrast as the library for any two colours', () => {
    fc.assert(
      fc.property(hexColor, hexColor, (a, b) => {
        expect(getContrastFromHex(a, b)).toBe(libraryContrast(a as CssColor, b as CssColor));
      }),
    );
  });

  it.each([
    ['black', allColors('#000000')],
    ['white', allColors('#ffffff', 24)],
    ['uppercase hex', allColors('#7A2E8E', 0)],
    ['Digdir’s default', digdirTheme],
  ])(
    'writes the library’s CSS byte for byte for %s',
    async (_, theme) => {
      expect(themeCss(theme), upgradeHint).toBe(await libraryCss(theme));
    },
    30_000,
  );

  it('writes the library’s CSS byte for byte for any theme genki accepts', async () => {
    await fc.assert(
      fc.asyncProperty(anyTheme, async (theme) => {
        expect(themeCss(theme), upgradeHint).toBe(await libraryCss(theme));
      }),
      { numRuns: 8 },
    );
  }, 60_000);

  it('accepts only themes the library’s schema accepts too', () => {
    const mostly = <T, U>(valid: fc.Arbitrary<T>, other: fc.Arbitrary<U>) =>
      fc.oneof({ arbitrary: valid, weight: 9 }, { arbitrary: other, weight: 1 });
    const maybeColor = mostly(hexColor, fc.oneof(fc.string(), fc.constant('red')));
    let accepted = 0;
    fc.assert(
      fc.property(
        fc.record({
          colors: fc.record({
            accent: maybeColor,
            neutral: maybeColor,
            brand1: maybeColor,
            brand2: maybeColor,
            brand3: maybeColor,
          }),
          borderRadius: mostly(
            fc.integer({ min: themeRadius.min, max: themeRadius.max }),
            fc.oneof(fc.integer({ min: -4, max: 40 }), fc.double()),
          ),
          typography: fc.record({
            fontFamily: mostly(fc.constantFrom(...themeFonts), fc.string()),
          }),
        }),
        (config) => {
          if (!themeInput.safeParse(config).success) return;
          accepted += 1;
          expect(() => validateConfig(configSchema, { themes: { service: config } })).not.toThrow();
        },
      ),
      { numRuns: 500 },
    );
    expect(accepted).toBeGreaterThan(50);
  });

  it('ships the apps the CSS it builds for Digdir’s default theme', () => {
    const shipped = readFileSync(
      new URL('../../../packages/ui-blocks/src/digdir-theme.css', import.meta.url),
      'utf8',
    );
    expect(shipped, 'run npm run theme:template').toBe(themeCss(digdirTheme));
  });

  it('refuses a template placeholder it does not know', () => {
    const values = { scale: () => ({}) as never, borderRadius: 0, fontFamily: 'Inter' };
    expect(() => fillThemeTemplate('{{accent.contrast.base-default}}', values)).toThrow(
      /unknown theme template placeholder/,
    );
  });
});
