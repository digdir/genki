import { describe, expect, it } from 'vitest';
import {
  ChangeRefused,
  checkDirectorDemo,
  diffDemos,
  rebase,
  undoChange,
  withSceneIds,
  type SpecWithIds,
} from './demo-director.js';
import type { DemoSpec } from './demos.js';

const spec = (steps: DemoSpec['steps']): DemoSpec => ({
  title: 'Prøv en tjeneste',
  description: '',
  audience: [],
  language: 'nb-NO',
  voice: 'nb-NO-PernilleNeural',
  app: 'portal',
  path: '/#/playground',
  steps,
});

const ids = () => {
  let n = 0;
  return () => `c${++n}`;
};

describe('scene ids', () => {
  it('gives each scene without an id s and its position, never one that is taken', () => {
    const named = withSceneIds(spec([{ say: 'En.' }, { id: 's1', say: 'To.' }, { say: 'Tre.' }]));
    expect(named.steps.map((s) => s.id)).toEqual(['s2', 's1', 's3']);
  });

  it('refuses a demo that uses a scene id twice', () => {
    expect(
      checkDirectorDemo(
        spec([
          { id: 'a', say: 'En.' },
          { id: 'a', say: 'To.' },
        ]),
        ['/#/playground'],
      ).errors,
    ).toMatchObject([{ message: 'each scene id is used once' }]);
  });

  it('refuses a page outside the screens of the app', () => {
    expect(
      checkDirectorDemo(spec([{ say: 'En.', page: '/#/hemmelig' }]), ['/#/playground']).errors,
    ).toMatchObject([{ path: 'steps.0.page' }]);
  });
});

describe('changes', () => {
  const base = withSceneIds(spec([{ say: 'En.' }, { say: 'To.' }]));
  const [first, second] = base.steps as [
    SpecWithIds['steps'][number],
    SpecWithIds['steps'][number],
  ];

  it('lists field, inserted and removed scenes and film fields', () => {
    const after: SpecWithIds = {
      ...base,
      style: 'walkthrough',
      steps: [
        { id: 's1', say: 'Én.' },
        { id: 's3', say: 'Ny.' },
      ],
    };
    expect(diffDemos(base, after, ids())).toEqual([
      { id: 'c1', sceneId: null, field: 'style', before: null, after: 'walkthrough' },
      {
        id: 'c2',
        sceneId: 's2',
        field: 'step',
        before: { id: 's2', say: 'To.' },
        after: null,
        position: 1,
        afterScene: 's1',
      },
      { id: 'c3', sceneId: 's1', field: 'say', before: 'En.', after: 'Én.' },
      {
        id: 'c4',
        sceneId: 's3',
        field: 'step',
        before: null,
        after: { id: 's3', say: 'Ny.' },
        position: 1,
        afterScene: 's1',
      },
    ]);
  });

  it('applies changes onto a newer version, skipping a scene that changed meanwhile', () => {
    const after: SpecWithIds = {
      ...base,
      steps: [
        { id: 's1', say: 'Én.' },
        { id: 's2', say: 'Tú.' },
      ],
    };
    const latest: SpecWithIds = {
      ...base,
      steps: [
        { id: 's1', say: 'En.' },
        { id: 's2', say: 'To!', chapter: 'Kapittel' },
      ],
    };
    const merged = rebase(base, latest, diffDemos(base, after, ids()));
    expect(merged.spec.steps).toEqual([
      { id: 's1', say: 'Én.' },
      { id: 's2', say: 'To!', chapter: 'Kapittel' },
    ]);
    expect(merged.skipped.map((c) => c.sceneId)).toEqual(['s2']);
  });

  it('skips a change to a scene when another field of that scene changed meanwhile', () => {
    const after: SpecWithIds = { ...base, steps: [first, { id: 's2', say: 'Tú.' }] };
    const latest: SpecWithIds = {
      ...base,
      steps: [first, { id: 's2', say: 'To.', chapter: 'Kapittel' }],
    };
    const merged = rebase(base, latest, diffDemos(base, after, ids()));
    expect(merged.spec.steps[1]).toEqual({ id: 's2', say: 'To.', chapter: 'Kapittel' });
    expect(merged.skipped.map((c) => c.sceneId)).toEqual(['s2']);
  });

  it('undoes a removal by putting the scene back where it was', () => {
    const after: SpecWithIds = { ...base, steps: [{ id: 's2', say: 'To.' }] };
    const [removed] = diffDemos(base, after, ids());
    if (!removed) throw new Error('no change');
    expect(undoChange(after, removed).steps).toEqual(base.steps);
  });

  it('puts a removed scene back after the scene it followed, though scenes were added before it', () => {
    const after: SpecWithIds = { ...base, steps: [{ id: 's1', say: 'En.' }] };
    const [removed] = diffDemos(base, after, ids());
    if (!removed) throw new Error('no change');
    const later: SpecWithIds = { ...after, steps: [{ id: 's0', say: 'Null.' }, ...after.steps] };
    expect(undoChange(later, removed).steps.map((s) => s.id)).toEqual(['s0', 's1', 's2']);
  });

  it('refuses to undo a change once the field holds something else', () => {
    const after: SpecWithIds = { ...base, steps: [{ id: 's1', say: 'Én.' }, second] };
    const [change] = diffDemos(base, after, ids());
    if (!change) throw new Error('no change');
    const later: SpecWithIds = { ...after, steps: [{ id: 's1', say: 'Senere.' }, second] };
    expect(() => undoChange(later, change)).toThrow(ChangeRefused);
  });
});
