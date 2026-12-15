import { join } from 'node:path';
import { demoVoices } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore, platformScope } from './config-store.js';
import {
  demoKind,
  demoSettings,
  defaultDemoSettings,
  isRecorderKey,
  recordingFileType,
  stepsDone,
  readDemo,
  readDemoSeeds,
  recorderKeyDigest,
  seedDemos,
  type DemoSpec,
} from './demos.js';

const yaml = (extra = '') => `title: Prøv en tjeneste
language: nb-NO
voice: nb-NO-PernilleNeural
start: https://portal.genki.digdir.cloud/#/playground
steps:
  - say: Først velger vi hva vi vil prøve.
    do:
      - [wait, --text, Hva vil du prøve?, --timeout, 30000]
${extra}`;

const spec = (title = 'Prøv en tjeneste'): DemoSpec => {
  const read = readDemo(yaml());
  if (!read.ok) throw new Error('fixture is invalid');
  return { ...read.spec, title };
};

describe('demo records', () => {
  it('reads every demo in the repository', () => {
    const { seeds, unreadable } = readDemoSeeds(
      join(import.meta.dirname, '..', '..', '..', 'demos'),
    );

    expect(unreadable).toEqual([]);
    expect(seeds.length).toBeGreaterThan(0);
  });

  it('turns a start URL into the app and a path, so a demo is not tied to one host', () => {
    const read = readDemo(yaml());

    expect(read).toMatchObject({ ok: true, spec: { app: 'portal', path: '/#/playground' } });
  });

  it('reads numbers in a command as text, as the recorder does', () => {
    const read = readDemo(yaml());

    expect(read.ok && read.spec.steps[0]?.do?.[0]).toEqual([
      'wait',
      '--text',
      'Hva vil du prøve?',
      '--timeout',
      '30000',
    ]);
  });

  it('refuses a command outside the browser command allowlist', () => {
    const read = readDemo(
      yaml('  - say: Les en hemmelighet.\n    do:\n      - [eval, document.cookie]\n'),
    );

    expect(read.ok).toBe(false);
    expect(read.ok ? [] : read.errors.map((e) => e.path)).toEqual(['steps.1.do.0']);
  });

  it('refuses a flag in a command outside the flags the demos use', () => {
    const read = readDemo(
      yaml(
        '  - say: Bytt nettleser.\n    do:\n      - [open, https://portal.example, --executable-path, /bin/sh]\n',
      ),
    );

    expect(read.ok).toBe(false);
    expect(read.ok ? [] : read.errors.map((e) => e.path)).toEqual(['steps.1.do.0']);
  });

  it('refuses a field the demo format does not have', () => {
    expect(readDemo(`${yaml()}script: alert(1)\n`).ok).toBe(false);
  });

  it('refuses a start page on a host that is not one of the apps', () => {
    expect(readDemo(yaml().replace('portal.genki.digdir.cloud', 'example.com')).ok).toBe(false);
  });

  it('seeds a demo once, and again only when the file changes', async () => {
    const store = new InMemoryConfigEntryStore();

    const first = await seedDemos(store, [{ id: 'playground', spec: spec() }]);
    const again = await seedDemos(store, [{ id: 'playground', spec: spec() }]);
    const changed = await seedDemos(store, [{ id: 'playground', spec: spec('Ny tittel') }]);

    expect([first, again, changed].map((o) => o[0]?.state)).toEqual([
      'created',
      'present',
      'updated',
    ]);
    expect(await store.history(demoKind, platformScope, 'playground')).toHaveLength(2);
  });

  it('keeps a demo someone saved through the API instead of seeding over it', async () => {
    const store = new InMemoryConfigEntryStore();
    await store.append({
      kind: demoKind,
      scope: platformScope,
      id: 'playground',
      version: 1,
      spec: spec('Endret i konsollet'),
      deleted: false,
      by: 'operator:test:drift',
      at: '2026-11-17T10:00:00.000Z',
      reason: 'kortere fortelling',
    });

    const outcome = await seedDemos(store, [{ id: 'playground', spec: spec() }]);

    expect(outcome).toEqual([{ id: 'playground', state: 'kept' }]);
  });

  it('accepts only the recorder key whose digest is configured', () => {
    const digest = recorderKeyDigest('riktig-nøkkel');

    expect(isRecorderKey('riktig-nøkkel', digest)).toBe(true);
    expect(isRecorderKey('feil-nøkkel', digest)).toBe(false);
    expect(isRecorderKey('riktig-nøkkel', undefined)).toBe(false);
    expect(isRecorderKey(undefined, digest)).toBe(false);
  });

  it('counts the steps a recording has done by the screenshot taken after each step', () => {
    const file = (name: string) => ({ name, size: 1, contentType: 'image/png' });

    expect(stepsDone({ files: [] })).toBe(0);
    expect(
      stepsDone({ files: [file('step-1.png'), file('step-3.png'), file('failed-step-4.png')] }),
    ).toBe(3);
  });
});

describe('demo production', () => {
  it('keeps a title card, a closing card, chapters and focus on a demo', () => {
    const read = readDemo(
      yaml('    chapter: Hva er Genki\n    focus: [role, table]\n').replace(
        'steps:',
        "intro:\n  title: Genki\n  presenter: Ola, Digdir\noutro:\n  title: 'Først ut: Simen'\nsteps:",
      ),
    );
    expect(read.ok && read.spec.intro).toEqual({ title: 'Genki', presenter: 'Ola, Digdir' });
    expect(read.ok && read.spec.outro).toEqual({ title: 'Først ut: Simen' });
    expect(read.ok && read.spec.steps[0]).toMatchObject({
      chapter: 'Hva er Genki',
      focus: ['role', 'table'],
    });
  });

  it('refuses a focus that is not a role, text, label or CSS selector, and a card with a logo', () => {
    expect(readDemo(yaml('    focus: [eval, x]\n')).ok).toBe(false);
    expect(readDemo(yaml('    focus: [text, a, b]\n')).ok).toBe(false);
    expect(readDemo(yaml().replace('steps:', 'intro:\n  title: T\n  logo: x.png\nsteps:')).ok).toBe(
      false,
    );
  });
});

describe('demo scenes', () => {
  it("keeps a step's scene and page, and the demo's colour scheme", () => {
    const read = readDemo(
      yaml(
        '    page: /#/developer/frontends\n    scene:\n      template: board\n      title: Hvor langt\n      columns:\n        - { title: Bygget, mark: done, items: [API, { text: Logg, cue: logg }] }\n',
      ).replace('steps:', 'colorScheme: light\nsteps:'),
    );
    expect(read.ok && read.spec.colorScheme).toBe('light');
    expect(read.ok && read.spec.steps[0]).toMatchObject({
      page: '/#/developer/frontends',
      scene: {
        template: 'board',
        columns: [{ title: 'Bygget', mark: 'done', items: ['API', { text: 'Logg', cue: 'logg' }] }],
      },
    });
  });

  it('refuses a scene field from another template, a page on another host, a definition path and an unknown colour scheme', () => {
    expect(readDemo(yaml('    scene: { template: screen, title: T, columns: [] }\n')).ok).toBe(
      false,
    );
    expect(readDemo(yaml('    page: //evil.example/\n')).ok).toBe(false);
    expect(readDemo(yaml('    page: /\\evil.example/\n')).ok).toBe(false);
    expect(readDemo(`colorScheme: sepia\n${yaml()}`).ok).toBe(false);
    expect(readDemo(`colorScheme: light\n${yaml()}`).ok).toBe(true);
    expect(
      readDemo(yaml('    scene: { template: code, title: T, definition: ../../etc/passwd }\n')).ok,
    ).toBe(false);
  });
});

describe('recorder fields', () => {
  const messages = (text: string) => {
    const read = readDemo(text);
    return read.ok ? [] : read.errors.map((e) => e.message);
  };

  it('takes the film style digdir or walkthrough and refuses any other', () => {
    const read = readDemo(`style: walkthrough\n${yaml()}`);

    expect(read.ok && read.spec.style).toBe('walkthrough');
    expect(readDemo(`style: digdir\n${yaml()}`).ok).toBe(true);
    expect(messages(`style: pink\n${yaml()}`)).toEqual([
      'style must be one of digdir, walkthrough',
    ]);
    expect(readDemo(`look: walkthrough\n${yaml()}`).ok).toBe(false);
  });

  it('takes the density default or large and refuses any other', () => {
    expect(readDemo(`density: large\n${yaml()}`).ok).toBe(true);
    expect(messages(`density: huge\n${yaml()}`)).toEqual(['density must be one of default, large']);
  });

  it('holds the picture only with still: true', () => {
    const read = readDemo(yaml('    still: true\n'));

    expect(read.ok && read.spec.steps[0]?.still).toBe(true);
    expect(messages(yaml('    still: false\n'))).toEqual(['still is true or left out']);
  });

  it('sets the music and the card sound of a chapter only on the step that starts it', () => {
    const read = readDemo(yaml('    chapter: Del 1\n    music: lift\n    cardEffect: none\n'));

    expect(read.ok && read.spec.steps[0]).toMatchObject({ music: 'lift', cardEffect: 'none' });
    expect(messages(yaml('    music: pulse\n'))).toEqual([
      'music and cardEffect belong on a step that starts a chapter',
    ]);
    expect(messages(yaml('    cardEffect: whoosh\n'))).toEqual([
      'music and cardEffect belong on a step that starts a chapter',
    ]);
    expect(messages(yaml('    chapter: Del 1\n    music: loud\n'))).toEqual([
      'music must be one of pulse, lift, silent',
    ]);
    expect(messages(yaml('    chapter: Del 1\n    cardEffect: bang\n'))).toEqual([
      'cardEffect must be one of whoosh, none',
    ]);
  });

  it('takes a sound effect on any step: click, pop or none', () => {
    for (const effect of ['click', 'pop', 'none'])
      expect(readDemo(yaml(`    effect: ${effect}\n`)).ok).toBe(true);
    expect(messages(yaml('    effect: boom\n'))).toEqual([
      'effect must be one of click, pop, none',
    ]);
  });

  it('takes the scenes the recorder draws: a diagram, a logo reveal and a screen in a series', () => {
    const diagram = readDemo(
      yaml(
        '    scene: { template: diagram, centre: KI-tjeneste, parts: [Innlogging, Logging], groups: [Nav] }\n',
      ),
    );

    expect(diagram.ok && diagram.spec.steps[0]?.scene).toMatchObject({ template: 'diagram' });
    expect(readDemo(yaml('    scene: { template: title, logo: true, reveal: true }\n')).ok).toBe(
      true,
    );
    expect(
      readDemo(yaml('    scene: { template: screen, title: T, series: { n: 2, of: 5 } }\n')).ok,
    ).toBe(true);
    expect(messages(yaml('    scene: { template: title, title: T, reveal: true }\n'))).toEqual([
      'reveal wipes in the logo, so it needs logo: true',
    ]);
    expect(
      messages(yaml('    scene: { template: screen, title: T, series: { n: 6, of: 5 } }\n')),
    ).toEqual(['series is {n, of}: idea n of at most 8']);
    expect(
      messages(yaml('    scene: { template: screen, title: T, series: { n: 0, of: 9 } }\n')),
    ).toEqual(['series is {n, of}: idea n of at most 8']);
    expect(
      readDemo(yaml(`    scene: { template: diagram, centre: KI, parts: [${'x'.repeat(25)}] }\n`))
        .ok,
    ).toBe(false);
  });

  it('takes the contact sheet the render writes as a JPEG upload', () => {
    expect(recordingFileType('contact.jpg')).toEqual({
      contentType: 'image/jpeg',
      maxBytes: 2 * 1024 * 1024,
    });
  });
});

describe('demo voices', () => {
  it('accepts every voice in the console list, in a demo and as the default voice', () => {
    for (const voice of demoVoices) {
      const read = readDemo(yaml().replace('nb-NO-PernilleNeural', voice.id));
      expect(read.ok).toBe(true);
      expect(demoSettings.safeParse({ ...defaultDemoSettings, voice: voice.id }).success).toBe(
        true,
      );
      expect(voice.provider !== 'azure-speech' || voice.id.startsWith(`${voice.language}-`)).toBe(
        true,
      );
    }
    expect(readDemo(yaml().replace('nb-NO-PernilleNeural', 'none')).ok).toBe(true);
  });

  it('still accepts a voice name that is not in the console list', () => {
    const read = readDemo(yaml().replace('nb-NO-PernilleNeural', 'de-DE-KatjaNeural'));

    expect(read.ok && read.spec.voice).toBe('de-DE-KatjaNeural');
  });
});

describe("a demo of a service's app", () => {
  const spec = (extra: Record<string, unknown>) =>
    readDemo(
      [
        'title: Spør assistenten',
        'language: nb-NO',
        'voice: nb-NO-PernilleNeural',
        'path: /',
        'steps:',
        '  - say: Vi stiller et spørsmål.',
        ...Object.entries(extra).map(([k, v]) => `${k}: ${String(v)}`),
      ].join('\n'),
    );

  it('refuses a demo of a service app that names no service', () => {
    expect(spec({ app: 'service-app' }).ok).toBe(false);
  });

  it('refuses a service on a demo of the portal or the console', () => {
    expect(spec({ app: 'portal', service: 'kunnskap' }).ok).toBe(false);
    expect(spec({ app: 'console', service: 'kunnskap' }).ok).toBe(false);
  });

  it('refuses example data in a demo of a service app', () => {
    expect(spec({ app: 'service-app', service: 'kunnskap', exampleData: true }).ok).toBe(false);
  });

  it('reads a demo of a service app that names its service, and portal demos as before', () => {
    expect(spec({ app: 'service-app', service: 'kunnskap' })).toMatchObject({
      ok: true,
      spec: { app: 'service-app', service: 'kunnskap' },
    });
    expect(spec({ app: 'portal' }).ok).toBe(true);
  });
});
