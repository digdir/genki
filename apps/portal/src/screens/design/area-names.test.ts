import { enBuilder, nbBuilder } from '@genai/ui-blocks/builder';
import { describe, expect, it } from 'vitest';
import { blocksUi as enBlocks } from '../../i18n/en/build-blocksUi';
import { designUi as enDesign } from '../../i18n/en/build-designUi';
import { themeUi as enTheme } from '../../i18n/en/build-themeUi';
import { blocksUi as nbBlocks } from '../../i18n/nb/build-blocksUi';
import { designUi as nbDesign } from '../../i18n/nb/build-designUi';
import { themeUi as nbTheme } from '../../i18n/nb/build-themeUi';

describe('the three assistant areas', () => {
  it('have one set of names in the builder, the library and Tema, in both languages', () => {
    for (const [builder, blocks, design, theme] of [
      [nbBuilder, nbBlocks.builderBlocks, nbDesign.design, nbTheme.theme],
      [enBuilder, enBlocks.builderBlocks, enDesign.design, enTheme.theme],
    ] as const) {
      expect([blocks.groupLeft, blocks.groupMain, blocks.groupRight]).toEqual([
        builder.zonePrimary,
        builder.zoneMain,
        builder.zoneSecondary,
      ]);
      expect([blocks.panelLeft, blocks.panelMain, blocks.panelRight]).toEqual([
        builder.zonePrimary,
        builder.zoneMain,
        builder.zoneSecondary,
      ]);
      expect(design.zonePrimary).toBe(builder.zonePrimary);
      expect(design.zoneMain).toBe(builder.zoneMain);
      expect(design.zoneSecondary).toBe(builder.zoneSecondary);
      expect(theme.primaryWidth.startsWith(builder.zonePrimary)).toBe(true);
      expect(theme.secondaryWidth.startsWith(builder.zoneSecondary)).toBe(true);
      expect(theme.mainMinWidth.startsWith(builder.zoneMain)).toBe(true);
    }
  });
});
