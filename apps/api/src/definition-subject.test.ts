import { describe, expect, it } from 'vitest';
import {
  abandonedSince,
  answerSubject,
  definitionSubject,
  ranOn,
  ranOnModel,
  startedAfter,
} from './definition-subject.js';

const spec = { riskClass: 'limited', model: { primary: 'foundry-openai/gpt-5.6-terra' } };

describe('the subject a test run and a publish share', () => {
  it("changes with the chat block's research technique or preset, so earlier runs do not count for it", () => {
    const withResearch = (preset: string, monthlyKr = 50) => ({
      ...spec,
      interface: {
        layout: {
          version: 1,
          zones: {
            primary: [],
            main: [
              { block: 'chat', research: { technique: 'deep-research@1', preset, monthlyKr } },
            ],
            secondary: [],
          },
        },
      },
    });
    expect(definitionSubject(withResearch('standard'))).not.toBe(definitionSubject(spec));
    expect(definitionSubject(withResearch('bred'))).not.toBe(
      definitionSubject(withResearch('standard')),
    );
    expect(answerSubject(withResearch('bred'))).not.toBe(answerSubject(withResearch('standard')));
    expect(definitionSubject(withResearch('standard', 80))).toBe(
      definitionSubject(withResearch('standard')),
    );
    expect(definitionSubject({ ...spec, interface: { icon: 'x' } })).toBe(definitionSubject(spec));
  });

  it("changes with the technique of any of the chat block's modes, and not with its label or cap", () => {
    const withMode = (technique: string, monthlyKr = 50, nb = 'Sammendrag') => ({
      ...spec,
      interface: {
        layout: {
          version: 1,
          zones: {
            primary: [],
            main: [
              {
                block: 'chat',
                modes: [{ id: 'sammendrag', label: { nb, en: 'Summary' }, technique, monthlyKr }],
              },
            ],
            secondary: [],
          },
        },
      },
    });
    expect(definitionSubject(withMode('summary@1'))).not.toBe(definitionSubject(spec));
    expect(definitionSubject(withMode('summary@2'))).not.toBe(
      definitionSubject(withMode('summary@1')),
    );
    expect(definitionSubject(withMode('summary@1', 80, 'Kort'))).toBe(
      definitionSubject(withMode('summary@1')),
    );
  });

  it('ignores who confirmed the risk class and when, which publishing rewrites', () => {
    const draft = {
      ...spec,
      riskConfirmation: { reasons: ['Svarer ansatte'], riskClass: 'limited' },
    };
    const published = {
      ...spec,
      riskConfirmation: {
        reasons: ['Svarer ansatte'],
        riskClass: 'limited',
        by: 'nikolai',
        at: '2026-11-02T15:30:00.000Z',
      },
    };

    expect(definitionSubject(published)).toBe(definitionSubject(draft));
    expect(definitionSubject(published)).toBe(definitionSubject(spec));
  });

  it('ignores the interface, so a change of look alone keeps the eval runs a publish is gated on', () => {
    const layout = { version: 1, zones: { primary: [], main: [{ block: 'chat' }], secondary: [] } };
    expect(definitionSubject({ ...spec, interface: { layout } })).toBe(definitionSubject(spec));
  });

  it('changes when anything the service does changes', () => {
    expect(
      definitionSubject({ ...spec, model: { primary: 'foundry-openai/gpt-5.4-mini' } }),
    ).not.toBe(definitionSubject(spec));
  });
});

describe('what a publish needs a new quality run for', () => {
  it('keeps the answers the same when only channels, schedules, access or gates change', () => {
    const moved = {
      ...spec,
      exposure: { a2a: true, chat: true },
      triggers: [{ kind: 'schedule', cron: '0 6 * * 1' }],
      availableTo: '*',
      visibility: 'shared',
      audience: ['public'],
      batch: { enabled: true },
      evaluation: { testSets: ['mini'], gates: ['pattern-no-regression'] },
    };
    expect(answerSubject(moved)).toBe(answerSubject(spec));
  });

  it('changes the answers when instructions, model or prompt files change', () => {
    const instructed = { ...spec, strategy: { config: { instructions: 'Svar kort.' } } };
    expect(answerSubject(instructed)).not.toBe(answerSubject(spec));
    expect(answerSubject({ ...spec, model: { primary: 'other' } })).not.toBe(answerSubject(spec));
    expect(answerSubject(spec, { 'prompts/a.md': 'Ny' })).not.toBe(
      answerSubject(spec, { 'prompts/a.md': 'Gammel' }),
    );
  });
});

describe('versions whose earlier runs no longer count', () => {
  const version = (n: number, answers: string) => ({
    version: n,
    publishedAt: `2026-12-0${n}T10:00:00.000Z`,
    answers,
  });

  it('marks the answers of a version a later publish went back from, from the time of that publish', () => {
    const published = [version(1, 'a'), version(2, 'b'), version(3, 'a')];
    expect([...abandonedSince(published, [])]).toEqual([['b', '2026-12-03T10:00:00.000Z']]);
  });

  it('marks the answers of a version an environment left behind, from the time it was left', () => {
    const published = [version(1, 'a'), version(2, 'b')];
    const at = '2026-12-05T08:00:00.000Z';
    expect([...abandonedSince(published, [{ version: 2, at }])]).toEqual([['b', at]]);
  });

  it('marks the answers, not the spec, so every version with those answers loses its runs', () => {
    const published = [version(1, 'a'), version(2, 'b'), version(3, 'b')];
    const at = '2026-12-05T08:00:00.000Z';
    expect(abandonedSince(published, [{ version: 3, at }]).get('b')).toBe(at);
  });

  it('marks nothing for a channel change that keeps the answers', () => {
    expect(abandonedSince([version(1, 'a'), version(2, 'a'), version(3, 'b')], []).size).toBe(0);
  });

  it('counts a run only if it started after the answers were left, not one that only ended after', () => {
    const counts = startedAfter('2026-12-05T08:00:00.000Z');
    expect(counts({ startedAt: '2026-12-05T07:59:00.000Z' })).toBe(false);
    expect(counts({ startedAt: '2026-12-05T08:01:00.000Z' })).toBe(true);
    expect(startedAfter(undefined)({ startedAt: '2026-12-01T00:00:00.000Z' })).toBe(true);
  });

  it('counts a run on a service with files only when it recorded the same answers and files', () => {
    expect(ranOn('a', true)({ tested: { answers: 'a' } })).toBe(true);
    expect(ranOn('a', true)({ tested: { answers: 'b' } })).toBe(false);
    expect(ranOn('a', true)({ tested: {} })).toBe(false);
    expect(ranOn('a', false)({ tested: {} })).toBe(true);
    expect(ranOn('a', false)({ tested: { answers: 'b' } })).toBe(false);
  });
});

describe('which model a quality run measured', () => {
  const counts = ranOnModel('primary-model');

  it('a service test run counts only when it was set to answer with the model being published', () => {
    expect(counts({ tested: { model: 'primary-model' } })).toBe(true);
    expect(counts({ tested: { model: 'other-model' } })).toBe(false);
  });

  it('a run started with a subject counts only when the published model is among the models it served, embedding and rerank models beside it', () => {
    expect(counts({ provenance: { servedModels: ['primary-model', 'embed-model'] } })).toBe(true);
    expect(counts({ provenance: { servedModels: ['fallback-model', 'embed-model'] } })).toBe(false);
  });

  it('a run that recorded no model never counts', () => {
    expect(counts({})).toBe(false);
    expect(counts({ provenance: { servedModels: [] } })).toBe(false);
  });

  it('no run counts for a version without a model to answer with', () => {
    expect(ranOnModel(undefined)({ tested: { model: 'primary-model' } })).toBe(false);
    expect(ranOnModel('')({ provenance: { servedModels: [''] } })).toBe(false);
  });
});
