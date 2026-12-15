import { describe, expect, it } from 'vitest';
import {
  definitionIdPattern,
  demoMaxSteps,
  demoStepsFor,
  densityProblem,
  filmPaletteOf,
  filmPalettes,
  filmStyleProblem,
  pageProblem,
  stepSoundProblem,
  sceneProblem,
} from './demo-scenes.js';

describe('demo scenes', () => {
  it('plans eight steps a minute, never more than a demo may have', () => {
    expect(demoStepsFor(1)).toBe(8);
    expect(demoStepsFor(5)).toBe(40);
    expect(demoStepsFor(10)).toBe(demoMaxSteps);
  });

  it('accepts each template with its own fields', () => {
    expect(
      sceneProblem({
        template: 'title',
        title: 'Hver KI-tjeneste trenger det samme',
        centre: 'KI-tjeneste',
        items: ['Drift', { text: 'Innlogging', cue: 'innlogging' }],
      }),
    ).toBeUndefined();
    expect(sceneProblem({ template: 'title', logo: true, subtitle: 'Felles' })).toBeUndefined();
    expect(
      sceneProblem({ template: 'screen', title: 'Tjenestene', question: 'Og så?' }),
    ).toBeUndefined();
    expect(
      sceneProblem({
        template: 'board',
        title: 'Hvor langt vi har kommet',
        columns: [{ title: 'Bygget', mark: 'done', items: ['API'] }],
      }),
    ).toBeUndefined();
    expect(
      sceneProblem({
        template: 'code',
        title: 'KA',
        definition: 'kunnskapsassistenten',
        lines: 13,
      }),
    ).toBeUndefined();
    expect(sceneProblem({ template: 'close', address: 'genki.digdir.cloud' })).toBeUndefined();
  });

  it('refuses a scene without a known template, or with a field from another template', () => {
    expect(sceneProblem({ title: 'Uten mal' })).toMatch(/template/);
    expect(sceneProblem({ template: 'video', title: 'X' })).toMatch(/template/);
    expect(sceneProblem({ template: 'screen', title: 'X', columns: [] })).toMatch(/not columns/);
    expect(sceneProblem({ template: 'title' })).toMatch(/title or the logo/);
  });

  it('refuses a board column without a done, now or next mark', () => {
    expect(
      sceneProblem({
        template: 'board',
        title: 'Tavle',
        columns: [{ title: 'Snart', mark: 'soon', items: ['A'] }],
      }),
    ).toMatch(/mark/);
  });

  it('quotes at most 14 lines of a definition, so the code fits beside the caption', () => {
    const code = (lines: number) =>
      sceneProblem({ template: 'code', title: 'KA', definition: 'kunnskapsassistenten', lines });
    expect(code(14)).toBeUndefined();
    expect(code(15)).toMatch(/lines is 3 to 14/);
  });

  it('bounds the number of items and lines a scene may show', () => {
    const items = (n: number) => Array.from({ length: n }, (_, i) => `Punkt ${i}`);
    expect(sceneProblem({ template: 'title', title: 'T', items: items(6) })).toBeUndefined();
    expect(sceneProblem({ template: 'title', title: 'T', items: items(7) })).toMatch(/1 to 6/);
    expect(
      sceneProblem({ template: 'title', title: 'T', items: [{ text: 'A', colour: 'red' }] }),
    ).toMatch(/items/);
    expect(
      sceneProblem({ template: 'code', title: 'KA', definition: 'kunnskapsassistenten', lines: 2 }),
    ).toMatch(/lines is 3/);
  });

  it('checks a page and a definition id in linear time on a long adversarial string', () => {
    const long = `/${'/a'.repeat(50_000)} `;
    const started = performance.now();
    expect(pageProblem(long)).toMatch(/path/);
    expect(definitionIdPattern.test(`${'a-'.repeat(50_000)}!`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('names an example definition by id in a code scene, never a path', () => {
    expect(sceneProblem({ template: 'code', title: 'X', definition: '../../etc/passwd' })).toMatch(
      /definition/,
    );
    expect(sceneProblem({ template: 'code', title: 'X', definition: 'Ka.yaml' })).toMatch(
      /definition/,
    );
  });

  it('takes a page only as a path on the demo app, never another host, also not by a backslash', () => {
    expect(pageProblem('/#/developer/frontends')).toBeUndefined();
    expect(pageProblem('//evil.example/#/x')).toMatch(/path/);
    expect(pageProblem('https://evil.example/')).toMatch(/path/);
    expect(pageProblem('/with space')).toMatch(/path/);
    expect(pageProblem('/\\evil.example')).toMatch(/path/);
    expect(pageProblem('/#/a\\b')).toMatch(/path/);
  });

  const recorded = (scene: unknown) => sceneProblem(scene, 'recorder');

  it('keeps the diagram, the logo reveal and idea dots to the recorder until the API takes them', () => {
    const parts = ['Innlogging'];
    expect(sceneProblem({ template: 'diagram', centre: 'KI', parts })).toMatch(/template/);
    expect(sceneProblem({ template: 'title', logo: true, reveal: true })).toMatch(/not reveal/);
    expect(sceneProblem({ template: 'screen', title: 'T', series: { n: 1, of: 2 } })).toMatch(
      /not series/,
    );
    expect(recorded({ template: 'diagram', centre: 'KI', parts })).toBeUndefined();
  });

  it('reveals the logo only on a title scene that shows it', () => {
    expect(recorded({ template: 'title', logo: true, reveal: true })).toBeUndefined();
    expect(recorded({ template: 'title', title: 'Genki', reveal: true })).toMatch(/logo: true/);
    expect(recorded({ template: 'title', logo: true, reveal: 'yes' })).toMatch(/true or false/);
  });

  it('numbers a screen as idea n of at most 8', () => {
    const screen = (series: unknown) =>
      recorded({ template: 'screen', title: 'Tjenester', series });
    expect(screen({ n: 2, of: 5 })).toBeUndefined();
    for (const bad of [
      { n: 0, of: 5 },
      { n: 6, of: 5 },
      { n: 1, of: 9 },
      { n: 1.5, of: 3 },
      { n: 1 },
    ])
      expect(screen(bad)).toMatch(/series/);
  });

  it('builds a diagram of a centre, 1 to 6 parts and at most 6 groups', () => {
    const parts = ['Innlogging', { text: 'Logging', cue: 'logging' }];
    expect(recorded({ template: 'diagram', centre: 'KI-tjeneste', parts })).toBeUndefined();
    expect(
      recorded({ template: 'diagram', centre: 'KI', parts, groups: ['Nav', 'Skatt'] }),
    ).toBeUndefined();
    expect(recorded({ template: 'diagram', centre: 'KI', parts: [] })).toMatch(/1 to 6 parts/);
    expect(recorded({ template: 'diagram', parts })).toMatch(/centre/);
    expect(
      recorded({ template: 'diagram', centre: 'KI', parts, groups: Array(7).fill('Org') }),
    ).toMatch(/at most 6 groups/);
    expect(recorded({ template: 'diagram', centre: 'KI', parts: ['x'.repeat(25)] })).toMatch(
      /at most 24 characters/,
    );
    expect(recorded({ template: 'diagram', centre: 'x'.repeat(25), parts })).toMatch(/at most 24/);
  });

  it('offers the walkthrough burgundy and the Digdir blue film looks, Digdir by default', () => {
    expect(filmPaletteOf(undefined)).toBe(filmPalettes.digdir);
    expect(filmPalettes.walkthrough.accentBase).toBe('#541321');
    expect(filmPalettes.walkthrough.ring).toBe('#F5898D');
    expect(Object.keys(filmPalettes.walkthrough)).toEqual(Object.keys(filmPalettes.digdir));
    for (const palette of Object.values(filmPalettes))
      for (const colour of Object.values(palette)) expect(colour).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(filmStyleProblem('walkthrough')).toBeUndefined();
    expect(filmStyleProblem('pink')).toMatch(/digdir, walkthrough/);
  });

  it('takes density default or large', () => {
    expect(densityProblem('large')).toBeUndefined();
    expect(densityProblem(undefined)).toBeUndefined();
    expect(densityProblem('huge')).toMatch(/default, large/);
  });

  it('sets the music of a chapter and the card sound only on the step that starts it, and a sound on any step', () => {
    expect(
      stepSoundProblem({ chapter: 'Del 1', music: 'lift', cardEffect: 'none' }),
    ).toBeUndefined();
    expect(stepSoundProblem({ effect: 'click' })).toBeUndefined();
    expect(stepSoundProblem({ music: 'pulse' })).toMatch(/starts a chapter/);
    expect(stepSoundProblem({ cardEffect: 'whoosh' })).toMatch(/starts a chapter/);
    expect(stepSoundProblem({ chapter: 'Del 1', music: 'loud' })).toMatch(/pulse, lift, silent/);
    expect(stepSoundProblem({ effect: 'boom' })).toMatch(/click, pop, none/);
    expect(stepSoundProblem({ chapter: 'Del 1', cardEffect: 'bang' })).toMatch(/whoosh, none/);
  });
});
