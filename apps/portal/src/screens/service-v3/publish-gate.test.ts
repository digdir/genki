import { describe, expect, it } from 'vitest';
import type { ServiceDefinition } from '../../data/service-definition';
import { translator } from '../../i18n';
import { changeText } from '../services/setup-change-text';
import { draftChanges } from '../services/setup-diff';
import { v3Changes } from './design-changes';
import { publishRows } from './publish-changes';
import {
  changesAnswers,
  measuredStale,
  needsQualityRun,
  noRunText,
  skipsQualityRun,
} from './publish-gate';

const spec = {
  purpose: 'Svar på spørsmål',
  audience: ['employees'],
  input: { kind: 'question' },
  output: { kind: 'answer' },
  strategy: { id: 'single-call', version: 1, config: { instructions: 'Svar kort.' } },
  model: { primary: 'a/one' },
  exposure: { chat: true },
};

const service = (changed: Record<string, unknown> = {}) =>
  ({
    apiVersion: 'genai/v1',
    kind: 'Service',
    metadata: { tenant: '1', id: 'x', name: 'X' },
    spec: { ...spec, ...changed },
  }) as unknown as ServiceDefinition;

const names = { dataset: (r: string) => r, model: (m: string) => m, tool: (r: string) => r };

describe('when publishing needs a new quality run', () => {
  it('needs none when only channels, schedules, access or gates change', () => {
    const draft = service({
      exposure: { chat: true, a2a: true },
      triggers: [{ kind: 'schedule', cron: '0 6 * * 1' }],
      availableTo: '*',
      evaluation: { testSets: ['mini'], gates: ['andel-bestatt'] },
    });
    expect(needsQualityRun(draft, [service()])).toBe(false);
  });

  it('needs none to restore a version that was published before', () => {
    const v1 = service();
    const v2 = service({ strategy: { ...spec.strategy, config: { instructions: 'Svar langt.' } } });
    expect(needsQualityRun(service({ exposure: { chat: false } }), [v1, v2])).toBe(false);
  });

  it('needs one when instructions, the model or a prompt file change', () => {
    const published = [{ ...service(), files: { 'prompts/a.md': 'Gammel' } }];
    expect(
      needsQualityRun(
        service({ strategy: { ...spec.strategy, config: { instructions: 'Svar langt.' } } }),
        published,
      ),
    ).toBe(true);
    expect(needsQualityRun(service({ model: { primary: 'a/two' } }), published)).toBe(true);
    expect(needsQualityRun({ ...service(), files: { 'prompts/a.md': 'Ny' } }, published)).toBe(
      true,
    );
  });

  it('keeps the quality blockers when the API refuses a gate, even for answers published before', () => {
    expect(skipsQualityRun(true, { refusedGates: ['andel-bestatt'], blockers: [] })).toBe(false);
    expect(skipsQualityRun(true, { blockers: [{ gate: true }] })).toBe(false);
    expect(skipsQualityRun(true, { blockers: [] })).toBe(true);
    expect(skipsQualityRun(false, { blockers: [] })).toBe(false);
  });

  it('needs none for the first publish', () => {
    expect(needsQualityRun(service(), [])).toBe(false);
  });

  it('counts a channel change as not changing answers and a model change as changing them', () => {
    const changes = draftChanges(
      service(),
      service({ exposure: { chat: false }, model: { primary: 'a/two' } }),
    );
    expect(changes.filter(changesAnswers).map((c) => c.topic)).toEqual(['model']);
  });

  it('never says the changes leave answers alone when restoring an earlier version changes them', () => {
    const restored = draftChanges(service(), service({ model: { primary: 'a/two' } }));
    expect(noRunText(restored)).toBe('v3Publish.sameAsEarlier');
    expect(noRunText(draftChanges(service(), service({ exposure: { chat: false } })))).toBe(
      'v3Publish.noRunNeeded',
    );
  });
});

describe('change summaries on Publiser', () => {
  it('reports an edit of own instructions as an instruction change, not a technique change', () => {
    const was = service();
    const now = service({
      strategy: {
        ...spec.strategy,
        config: { instructions: 'Svar kort.', languageInstructions: { nb: 'Bruk du-form.' } },
      },
    });
    const changes = v3Changes(draftChanges(was, now), was, now);
    expect(changes).toEqual([
      expect.objectContaining({
        topic: 'instructions',
        before: 'Svar kort.',
        after: 'Svar kort.\n\nBruk du-form.',
      }),
    ]);
  });

  it('calls a changed technique «Teknikken er endret»', () => {
    const was = service();
    const now = service({ strategy: { ...spec.strategy, id: 'rag' } });
    const rows = publishRows(translator('nb'), v3Changes(draftChanges(was, now), was, now), names);
    expect(rows.map((r) => [r.label, r.after])).toEqual([['Teknikk', 'Teknikken er endret']]);
  });

  it('lists one row per change the Publiser badge counts', () => {
    const was = service();
    const now = service({
      languages: ['nb', 'nn'],
      strategy: {
        ...spec.strategy,
        config: { instructions: 'Svar langt.', examples: [{ q: 'a', a: 'b' }] },
      },
    });
    const t = translator('nb');
    const changes = v3Changes(draftChanges(was, now), was, now);
    const badge = new Set(changes.map((c) => changeText(t, c, names))).size;
    expect(publishRows(t, changes, names)).toHaveLength(badge);
    expect(badge).toBe(3);
  });
});

describe('measured before the last change', () => {
  it('counts only when the publish gate would ask for a run, or before the first publish', () => {
    expect(measuredStale(true, true, true)).toBe(true);
    expect(measuredStale(true, undefined, true)).toBe(true);
    expect(measuredStale(true, false, true)).toBe(false);
    expect(measuredStale(true, false, false)).toBe(true);
    expect(measuredStale(false, true, true)).toBe(false);
  });
});
