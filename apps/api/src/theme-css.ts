import { themeColorNames, type EffectiveTheme, type ThemeColorName } from '@genai/definitions';
import {
  colorSteps,
  generateColorScale,
  type ColorScale,
  type ColorScheme,
} from './color-scale.js';
import { themeTemplate } from './theme-template.js';

export interface ThemeTemplateValues {
  scale(color: ThemeColorName, scheme: ColorScheme): ColorScale;
  borderRadius: number;
  fontFamily: string;
}

const schemes: readonly ColorScheme[] = ['light', 'dark'];
const placeholder = /\{\{([a-z0-9.-]+)\}\}/g;

const radiusCss = (px: number) => (px === 0 ? '0' : `${px / 16}rem`);

export const fillThemeTemplate = (template: string, values: ThemeTemplateValues): string =>
  template.replace(placeholder, (_, key: string) => {
    if (key === 'radius') return radiusCss(values.borderRadius);
    if (key === 'font') return values.fontFamily;
    const [color, scheme, step] = key.split('.') as [ThemeColorName, ColorScheme, keyof ColorScale];
    if (!themeColorNames.includes(color) || !schemes.includes(scheme) || !colorSteps.includes(step))
      throw new Error(`unknown theme template placeholder ${key}`);
    return values.scale(color, scheme)[step];
  });

export const themeCss = (theme: EffectiveTheme): string => {
  const scales = new Map<string, ColorScale>();
  return fillThemeTemplate(themeTemplate, {
    scale: (color, scheme) => {
      const key = `${color}.${scheme}`;
      const known = scales.get(key);
      if (known) return known;
      const made = generateColorScale(theme.colors[color], scheme);
      scales.set(key, made);
      return made;
    },
    borderRadius: theme.borderRadius,
    fontFamily: theme.typography.fontFamily,
  });
};
