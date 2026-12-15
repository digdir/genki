import { z } from 'zod';

export const themeColorNames = ['accent', 'neutral', 'brand1', 'brand2', 'brand3'] as const;
export type ThemeColorName = (typeof themeColorNames)[number];

export const themeFonts = ['Inter'] as const;
export const themeColorSchemes = ['light', 'dark', 'auto'] as const;
export type ThemeColorScheme = (typeof themeColorSchemes)[number];

export const themeRadius = { min: 0, max: 24 } as const;

export const themeShellBounds = {
  primaryWidth: { min: 200, max: 480 },
  secondaryWidth: { min: 320, max: 720 },
  mainMinWidth: { min: 480, max: 960 },
  mainMaxWidth: { min: 600, max: 1440 },
} as const;
export type ThemeShellName = keyof typeof themeShellBounds;
export const themeShellNames = Object.keys(themeShellBounds) as ThemeShellName[];
export const themeShellMain = { minWidth: 640, maxWidth: 800 } as const;
export type ThemeShell = Partial<Record<ThemeShellName, number>>;

const pixels = (name: ThemeShellName) =>
  z.number().int().min(themeShellBounds[name].min).max(themeShellBounds[name].max).optional();

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour as #rrggbb');

export const themeLayer = z.strictObject({
  colors: z
    .strictObject({
      accent: hex.optional(),
      neutral: hex.optional(),
      brand1: hex.optional(),
      brand2: hex.optional(),
      brand3: hex.optional(),
    })
    .optional(),
  borderRadius: z.number().int().min(themeRadius.min).max(themeRadius.max).optional(),
  typography: z.strictObject({ fontFamily: z.enum(themeFonts).optional() }).optional(),
  colorScheme: z.enum(themeColorSchemes).optional(),
  shell: z
    .strictObject({
      primaryWidth: pixels('primaryWidth'),
      secondaryWidth: pixels('secondaryWidth'),
      mainMinWidth: pixels('mainMinWidth'),
      mainMaxWidth: pixels('mainMaxWidth'),
    })
    .optional(),
});

export type ThemeLayer = z.output<typeof themeLayer>;

export const themeDecorations = z.strictObject({
  christmas: z.boolean(),
  until: z.iso.date().optional(),
});
export type ThemeDecorations = z.output<typeof themeDecorations>;

export const serviceThemeLayer = themeLayer.extend({ decorations: themeDecorations.optional() });
export type ServiceThemeLayer = z.output<typeof serviceThemeLayer>;

export interface EffectiveTheme {
  colors: Record<ThemeColorName, string>;
  borderRadius: number;
  typography: { fontFamily: (typeof themeFonts)[number] };
  colorScheme: ThemeColorScheme;
  shell: ThemeShell;
  decorations?: ThemeDecorations;
}

export const digdirTheme: EffectiveTheme = {
  colors: {
    accent: '#0062BA',
    neutral: '#1E2B3C',
    brand1: '#F45F63',
    brand2: '#E5AA20',
    brand3: '#1E98F5',
  },
  borderRadius: 4,
  typography: { fontFamily: 'Inter' },
  colorScheme: 'auto',
  shell: {},
};

export const effectiveTheme = (
  ...layers: (ServiceThemeLayer | null | undefined)[]
): EffectiveTheme =>
  layers.reduce<EffectiveTheme>((below, layer) => {
    if (!layer) return below;
    const decorations = layer.decorations ?? below.decorations;
    return {
      colors: Object.fromEntries(
        themeColorNames.map((name) => [
          name,
          (layer.colors?.[name] ?? below.colors[name]).toUpperCase(),
        ]),
      ) as Record<ThemeColorName, string>,
      borderRadius: layer.borderRadius ?? below.borderRadius,
      typography: { fontFamily: layer.typography?.fontFamily ?? below.typography.fontFamily },
      colorScheme: layer.colorScheme ?? below.colorScheme,
      shell: Object.fromEntries(
        themeShellNames.flatMap((name) => {
          const value = layer.shell?.[name] ?? below.shell[name];
          return value === undefined ? [] : [[name, value]];
        }),
      ),
      ...(decorations?.christmas ? { decorations } : {}),
    };
  }, digdirTheme);

export const isDefaultTheme = (theme: EffectiveTheme) =>
  themeColorNames.every((name) => theme.colors[name] === digdirTheme.colors[name]) &&
  theme.borderRadius === digdirTheme.borderRadius &&
  theme.typography.fontFamily === digdirTheme.typography.fontFamily;

export const isShellMainInverted = (shell: ThemeShell) =>
  (shell.mainMaxWidth ?? themeShellMain.maxWidth) < (shell.mainMinWidth ?? themeShellMain.minWidth);

export type ThemeConfigResult =
  | { ok: true; layer: ThemeLayer }
  | { ok: false; problem: 'invalid' }
  | { ok: false; problem: 'unknown'; names: string[] }
  | { ok: false; problem: 'font'; font: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const flatColors = (colors: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(colors).flatMap(([name, value]) =>
      (name === 'main' || name === 'support') && isRecord(value)
        ? Object.entries(value)
        : [[name, value]],
    ),
  );

export const themeLayerFromConfig = (config: unknown): ThemeConfigResult => {
  const themes = isRecord(config) && isRecord(config.themes) ? config.themes : undefined;
  const given = themes ? Object.values(themes)[0] : config;
  if (!isRecord(given)) return { ok: false, problem: 'invalid' };
  const colors = isRecord(given.colors) ? flatColors(given.colors) : {};
  const unknown = Object.keys(colors).filter(
    (name) => !(themeColorNames as readonly string[]).includes(name),
  );
  if (unknown.length > 0) return { ok: false, problem: 'unknown', names: unknown };
  const font = isRecord(given.typography) ? given.typography.fontFamily : undefined;
  if (font !== undefined && !(themeFonts as readonly unknown[]).includes(font))
    return { ok: false, problem: 'font', font: String(font) };
  const layer = themeLayer.safeParse({
    ...(Object.keys(colors).length > 0 ? { colors } : {}),
    ...(given.borderRadius === undefined ? {} : { borderRadius: given.borderRadius }),
    ...(font === undefined ? {} : { typography: { fontFamily: font } }),
  });
  return layer.success ? { ok: true, layer: layer.data } : { ok: false, problem: 'invalid' };
};
