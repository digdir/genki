import { describe, expect, it } from 'vitest';
import {
  digdirTheme,
  effectiveTheme,
  isDefaultTheme,
  isShellMainInverted,
  serviceThemeLayer,
  themeLayer,
  themeLayerFromConfig,
} from './theme.js';

describe('theme layers', () => {
  it('takes each value from the nearest layer that sets it, colour by colour', () => {
    const organisation = { colors: { accent: '#1a6b3f', neutral: '#1C2A33' }, borderRadius: 8 };
    const service = { colors: { accent: '#7A2E8E' }, colorScheme: 'dark' as const };
    expect(effectiveTheme(organisation, service)).toEqual({
      colors: { ...digdirTheme.colors, accent: '#7A2E8E', neutral: '#1C2A33' },
      borderRadius: 8,
      typography: { fontFamily: 'Inter' },
      colorScheme: 'dark',
      shell: {},
    });
  });

  it('takes each shell size from the nearest layer that sets it', () => {
    const organisation = { shell: { primaryWidth: 300, mainMaxWidth: 960 } };
    const service = { shell: { primaryWidth: 280 } };
    expect(effectiveTheme(organisation, service).shell).toEqual({
      primaryWidth: 280,
      mainMaxWidth: 960,
    });
  });

  it('refuses a shell size outside its bounds or of a part it does not know', () => {
    expect(themeLayer.safeParse({ shell: { primaryWidth: 199 } }).success).toBe(false);
    expect(themeLayer.safeParse({ shell: { secondaryWidth: 721 } }).success).toBe(false);
    expect(themeLayer.safeParse({ shell: { mainMinWidth: 640.5 } }).success).toBe(false);
    expect(themeLayer.safeParse({ shell: { breakpoint: 900 } }).success).toBe(false);
    expect(themeLayer.safeParse({ shell: { mainMinWidth: 480, mainMaxWidth: 1440 } }).success).toBe(
      true,
    );
  });

  it('finds a reading width narrower than the main column’s floor, counting the shell’s own sizes', () => {
    expect(isShellMainInverted({ mainMaxWidth: 600 })).toBe(true);
    expect(isShellMainInverted({ mainMinWidth: 900 })).toBe(true);
    expect(isShellMainInverted({ mainMinWidth: 700, mainMaxWidth: 700 })).toBe(false);
  });

  it('is Digdir’s default when no layer changes a colour, the radius or the font', () => {
    expect(isDefaultTheme(effectiveTheme(null, undefined))).toBe(true);
    expect(isDefaultTheme(effectiveTheme({ colorScheme: 'dark' }))).toBe(true);
    expect(isDefaultTheme(effectiveTheme({ borderRadius: 0 }))).toBe(false);
    expect(isDefaultTheme(effectiveTheme({ shell: { primaryWidth: 300 } }))).toBe(true);
  });

  it('has no Christmas decorations unless the service’s own layer turns them on', () => {
    expect(effectiveTheme(null, { colorScheme: 'dark' }).decorations).toBeUndefined();
    expect(effectiveTheme(null, { decorations: { christmas: false } }).decorations).toBeUndefined();
    expect(effectiveTheme(null, { decorations: { christmas: true } }).decorations).toEqual({
      christmas: true,
    });
    expect(themeLayer.safeParse({ decorations: { christmas: true } }).success).toBe(false);
    expect(
      serviceThemeLayer.safeParse({ decorations: { christmas: true, until: '2027-01-06' } })
        .success,
    ).toBe(true);
    expect(
      serviceThemeLayer.safeParse({ decorations: { christmas: true, until: '6. januar' } }).success,
    ).toBe(false);
  });

  it('refuses any key Designsystemet’s theme has that genki does not take', () => {
    expect(themeLayer.safeParse({ overrides: {} }).success).toBe(false);
    expect(themeLayer.safeParse({ name: 'mine' }).success).toBe(false);
    expect(themeLayer.safeParse({ colors: { danger: '#C01B1B' } }).success).toBe(false);
  });

  it('reads a pasted theme-builder config, whole or one theme, and refuses what the layer refuses with the reason', () => {
    const theme = { colors: { main: { accent: '#1A6B3F' }, neutral: '#1E2B3C' }, borderRadius: 8 };
    const layer = { colors: { accent: '#1A6B3F', neutral: '#1E2B3C' }, borderRadius: 8 };
    expect(themeLayerFromConfig({ themes: { etaten: theme } })).toEqual({ ok: true, layer });
    expect(themeLayerFromConfig(theme)).toEqual({ ok: true, layer });
    expect(themeLayerFromConfig({ colors: { accent: 'red' } })).toEqual({
      ok: false,
      problem: 'invalid',
    });
    expect(themeLayerFromConfig({ colors: { danger: '#C01B1B' } })).toEqual({
      ok: false,
      problem: 'unknown',
      names: ['danger'],
    });
    expect(themeLayerFromConfig({ typography: { fontFamily: 'Comic Sans' } })).toEqual({
      ok: false,
      problem: 'font',
      font: 'Comic Sans',
    });
  });
});
