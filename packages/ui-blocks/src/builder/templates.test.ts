import { describe, expect, it } from 'vitest';
import { blockSpec, looks, zones } from './catalogue.js';
import {
  blocksIn,
  layoutProblems,
  lookOf,
  optionInForce,
  placedAt,
  settingsOf,
  templateLook,
  turnOff,
  withLook,
} from './layout.js';
import { en, nb } from '../i18n.js';
import {
  changeTemplate,
  fromTemplate,
  listedTemplateIds,
  lookKey,
  templateIds,
  templates,
  templateSetups,
} from './templates.js';

describe('the templates', () => {
  it('are the design’s eight, in its order, with Kunnskapsassistenten’s next look after it', () => {
    expect(templateIds).toEqual([
      'knowledge-assistant',
      'knowledge-assistant-next',
      'sources-only',
      'approach-only',
      'without-filter',
      'with-projects',
      'without-secondary',
      'without-primary',
      'chat-only',
    ]);
  });

  it('list one Kunnskapsassistenten, the one genki runs, and keep the other known for stored layouts', () => {
    expect(listedTemplateIds).toEqual(templateIds.filter((id) => id !== 'knowledge-assistant'));
    expect(fromTemplate('knowledge-assistant').layout.template).toBe('knowledge-assistant');
  });

  it('put every block only in a zone it may stand in', () => {
    for (const id of templateIds)
      for (const zone of zones)
        for (const block of templates[id][zone])
          expect(blockSpec(block).zones, `${id}: ${block}`).toContain(zone);
  });

  it('build a layout with no problems, leaving out the blocks that are not built', () => {
    for (const id of templateIds) {
      const { layout } = fromTemplate(id);
      expect(
        layoutProblems(layout, () => true),
        id,
      ).toEqual([]);
      expect(layout.template).toBe(id);
    }
  });

  it('give Kunnskapsassistenten threads, filter and settings, approach and chat, and the sources, with no document view, as it has none', () => {
    const { layout } = fromTemplate('knowledge-assistant');
    expect(blocksIn(layout, 'primary')).toEqual(['threads', 'filter', 'settings']);
    expect(blocksIn(layout, 'main')).toEqual(['approach', 'chat']);
    expect(blocksIn(layout, 'secondary')).toEqual(['sources']);
  });

  it('give Kunnskapsassistenten’s next look Fremgangsmåte only over each answer, and Dokumentvisning after Kilder in the panel', () => {
    const next = templates['knowledge-assistant-next'];
    const today = templates['knowledge-assistant'];
    expect(next.primary).toEqual(today.primary);
    expect(next.main).toEqual(today.main);
    expect(next.secondary).toEqual(['sources', 'document-view']);
    expect(placedAt(fromTemplate('knowledge-assistant-next').layout, 'approach')).toBe('main');
    expect(blocksIn(fromTemplate('knowledge-assistant-next').layout, 'secondary')).toEqual([
      'sources',
      'document-view',
    ]);
  });

  it('draw every template in the next look, the one genki runs', () => {
    for (const id of templateIds) {
      expect(templateLook(id), id).toBe('next');
      expect(lookOf(fromTemplate(id).layout), id).toBe('next');
    }
    expect(templateLook(undefined)).toBe('next');
  });

  it('list only blocks that are built, so no template shows one as coming', () => {
    for (const id of templateIds)
      for (const block of Object.values(templates[id]).flat())
        expect(blockSpec(block).status, `${id}: ${block}`).toBe('built');
  });

  it('list one Kunnskapsassistenten, the one genki runs, and keep the previous one known for stored layouts', () => {
    expect(listedTemplateIds).not.toContain('knowledge-assistant');
    expect(listedTemplateIds).toContain('knowledge-assistant-next');
    expect(templateIds).toContain('knowledge-assistant');
    expect(blocksIn(fromTemplate('knowledge-assistant').layout, 'primary')).toContain('settings');
  });

  it('turn feedback on and follow-ups off in knowledge-assistant-next, as kunnskapsassistenten’s next client runs', () => {
    const { layout } = fromTemplate('knowledge-assistant-next');
    expect(settingsOf(layout, 'chat')).toMatchObject({ feedback: true });
    expect(optionInForce(layout, 'chat', 'feedback')).toBe(true);
    expect(optionInForce(layout, 'chat', 'followUps')).toBe(false);
    // «Kunnskapsassistenten» keeps the catalogue's defaults.
    const today = fromTemplate('knowledge-assistant').layout;
    expect(settingsOf(today, 'chat')).toMatchObject({ feedback: false, followUps: false });
  });

  it('keep Approach at the standard level in knowledge-assistant-next, its tool the detailed one by its place', () => {
    expect(settingsOf(fromTemplate('knowledge-assistant-next').layout, 'approach').level).toBe(
      'standard',
    );
  });

  it('set only options that differ from the catalogue’s defaults, and only for blocks the template places', () => {
    for (const [id, setup] of Object.entries(templateSetups))
      for (const [block, settings] of Object.entries(setup.settings ?? {})) {
        const placed = Object.values(templates[id as keyof typeof templates]).flat();
        expect(placed, `${id}: ${block}`).toContain(block);
        for (const [option, value] of Object.entries(settings ?? {})) {
          const spec = blockSpec(block as never).options.find((one) => one.id === option);
          expect(spec, `${id}: ${block}.${option}`).toBeDefined();
          expect(value, `${id}: ${block}.${option}`).not.toBe(spec?.default);
        }
      }
  });

  it('take the look of a template that sets one, whatever look the layout had', () => {
    const current = withLook(fromTemplate('chat-only'), 'current');
    expect(lookOf(changeTemplate(current, 'knowledge-assistant-next').layout)).toBe('next');
  });

  it('draw a layout stored with the classic look in the next look', () => {
    const stored = withLook(fromTemplate('knowledge-assistant-next'), 'current');
    expect(stored.layout.look).toBe('current');
    expect(lookOf(stored.layout)).toBe('next');
    expect(lookOf(turnOff(stored, 'sources').layout)).toBe('next');
  });

  it('name every look in both languages', () => {
    for (const look of looks) {
      const name = lookKey(look).slice('builder.'.length);
      expect(name in nb.builder && name in en.builder, look).toBe(true);
    }
  });

  it('put Approach in the secondary panel in «Bare fremgangsmåte»', () => {
    const { layout } = fromTemplate('approach-only');
    expect(blocksIn(layout, 'secondary')).toEqual(['approach']);
    expect(blocksIn(layout, 'main')).toEqual(['chat']);
  });

  it('leave both panels empty in «Bare chat»', () => {
    const { layout } = fromTemplate('chat-only');
    expect(blocksIn(layout, 'primary')).toEqual([]);
    expect(blocksIn(layout, 'secondary')).toEqual([]);
  });

  it('leave out the blocks the service is not offered', () => {
    const { layout } = fromTemplate('knowledge-assistant', (block) => block !== 'filter');
    expect(blocksIn(layout, 'primary')).toEqual(['threads', 'settings']);
  });
});
