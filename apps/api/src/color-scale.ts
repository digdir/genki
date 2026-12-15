// Ported from @digdir/designsystemet 1.24.0 src/colors and hsluv 1.0.2; licences in THIRD_PARTY_NOTICES.md.
import chroma from 'chroma-js';

export type ColorScheme = 'light' | 'dark';

const stepLuminance = {
  'background-default': { light: 1, dark: 0.009 },
  'background-tinted': { light: 0.9, dark: 0.014 },
  'surface-default': { light: 1, dark: 0.021 },
  'surface-tinted': { light: 0.81, dark: 0.027 },
  'surface-hover': { light: 0.7, dark: 0.036 },
  'surface-active': { light: 0.59, dark: 0.056 },
  'border-subtle': { light: 0.5, dark: 0.08 },
  'border-default': { light: 0.19, dark: 0.22 },
  'border-strong': { light: 0.11, dark: 0.39 },
  'text-subtle': { light: 0.11, dark: 0.39 },
  'text-default': { light: 0.0245, dark: 0.84 },
} as const;

export const colorSteps = [
  ...(Object.keys(stepLuminance) as (keyof typeof stepLuminance)[]),
  'base-default',
  'base-hover',
  'base-active',
  'base-contrast-subtle',
  'base-contrast-default',
] as const;
export type ColorStep = (typeof colorSteps)[number];
export type ColorScale = Record<ColorStep, string>;

const hexChars = '0123456789abcdef';
const kappa = 903.2962962;
const epsilon = 0.0088564516;
const refU = 0.19783000664283;
const refV = 0.46831999493879;

const toLinear = (c: number) => (c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92);
const fromLinear = (c: number) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;

const hexChannel = (hex: string, offset: number) =>
  (hexChars.indexOf(hex.charAt(offset)) * 16 + hexChars.indexOf(hex.charAt(offset + 1))) / 255.0;

const channelHex = (channel: number) => {
  const c = Math.round(channel * 255);
  const low = c % 16;
  return hexChars.charAt(((c - low) / 16) | 0) + hexChars.charAt(low);
};

export const getLightnessFromHex = (color: string): number => {
  const hex = color.toLowerCase();
  const y =
    0.21263900587151 * toLinear(hexChannel(hex, 1)) +
    0.71516867876775 * toLinear(hexChannel(hex, 3)) +
    0.072192315360733 * toLinear(hexChannel(hex, 5));
  return y <= epsilon ? y * kappa : 116 * Math.pow(y, 1 / 3) - 16;
};

const greyHex = (lightness: number) => {
  const l = lightness > 99.9999999 ? 100 : lightness < 0.00000001 ? 0 : lightness;
  if (l === 0) return '#000000';
  const y = l <= 8 ? l / kappa : Math.pow((l + 16) / 116, 3);
  const x = 0 - (9 * y * refU) / ((refU - 4) * refV - refU * refV);
  const z = (9 * y - 15 * refV * y - refV * x) / (3 * refV);
  return (
    '#' +
    channelHex(fromLinear(3.240969941904521 * x + -1.537383177570093 * y + -0.498610760293 * z)) +
    channelHex(fromLinear(-0.96924363628087 * x + 1.87596750150772 * y + 0.041555057407175 * z)) +
    channelHex(fromLinear(0.055630079696993 * x + -0.20397695888897 * y + 1.056971514242878 * z))
  );
};

export const getLuminanceFromLightness = (lightness: number): number =>
  chroma(greyHex(lightness)).luminance();

export const getContrastFromHex = (color1: string, color2: string): number => {
  const lum1 = chroma(color1).luminance();
  const lum2 = chroma(color2).luminance();
  return (Math.max(lum1, lum2) + 0.05) / (Math.min(lum1, lum2) + 0.05);
};

export const generateBaseColors = (color: string, scheme: ColorScheme) => {
  let lightness = getLightnessFromHex(color);
  if (scheme !== 'light') lightness = lightness <= 30 ? 70 : 100 - lightness;
  const modifier = lightness <= 30 || (lightness >= 49 && lightness <= 65) ? -8 : 8;
  const at = (target: number) => chroma(color).luminance(getLuminanceFromLightness(target)).hex();
  return {
    default: scheme === 'light' ? color : at(lightness),
    hover: at(lightness - modifier),
    active: at(lightness - modifier * 2),
  };
};

export const generateColorContrast = (color: string, type: 'default' | 'subtle'): string => {
  const onWhite = chroma.contrast(color, '#ffffff');
  const onBlack = chroma.contrast(color, '#000000');
  if (type === 'default') return onWhite >= onBlack ? '#ffffff' : '#000000';
  const lightness = getLightnessFromHex(color);
  const modifier = lightness <= 40 || lightness >= 60 ? 60 : 50;
  const target = onWhite >= onBlack ? lightness + modifier : lightness - modifier;
  return chroma(color).luminance(getLuminanceFromLightness(target)).hex();
};

export const generateColorScale = (color: string, scheme: ColorScheme): ColorScale => {
  let interpolation = color;
  if (scheme === 'dark') {
    const [l, c, h] = chroma(color).oklch();
    interpolation = chroma(l, c * 0.7, h, 'oklch').hex();
  }
  const base = generateBaseColors(color, scheme);
  const steps = Object.fromEntries(
    Object.entries(stepLuminance).map(([step, luminance]) => [
      step,
      chroma(interpolation).luminance(luminance[scheme]).hex(),
    ]),
  ) as Record<keyof typeof stepLuminance, string>;
  return {
    ...steps,
    'base-default': base.default,
    'base-hover': base.hover,
    'base-active': base.active,
    'base-contrast-subtle': generateColorContrast(base.default, 'subtle'),
    'base-contrast-default': generateColorContrast(base.default, 'default'),
  };
};
