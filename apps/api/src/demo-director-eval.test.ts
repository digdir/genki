import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { platformScope } from './config-store.js';
import { evalBriefs, scoreFilm, scoreOf, type EvalBrief } from './demo-director-eval.js';
import { demoScreens } from './demo-writer.js';
import { defaultDemoSettings, demoKind, demoSpec, settingsId, settingsKind } from './demos.js';
import { bootPlatform, principals, readJson } from './testkit.js';

const config = join(import.meta.dirname, '..', 'config', 'local');
const recordings = join(import.meta.dirname, 'fixtures', 'demo-director-eval');

const examples = (
  parseYaml(readFileSync(join(config, 'skills', 'demo-film-examples.yaml'), 'utf8')) as {
    spec: { examples: { expectedOutput: string }[] };
  }
).spec.examples.map((e) => JSON.parse(e.expectedOutput) as { say: string }[]);

const brief = (id: string) => evalBriefs.find((b) => b.id === id) as EvalBrief;

const film = (steps: unknown[]) => {
  const parsed = demoSpec.safeParse({
    title: 'Eval',
    language: 'nb-NO',
    voice: 'nb-NO-PernilleNeural',
    app: 'portal',
    path: '/#/overview',
    steps,
  });
  if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
  return parsed.data;
};

describe('the demo director rubric', () => {
  it("passes every trait on the craft guide's walkthrough example", () => {
    const traits = scoreFilm(film(examples[0] ?? []), { ...brief('walkthrough'), minutes: 2 });
    expect(traits.filter((t) => !t.pass)).toEqual([]);
  });

  it('flags marketing fluff, an exclamation and a film without a close', () => {
    const steps = film([
      {
        say: 'Hver virksomhet bygger det samme på nytt.',
        scene: { template: 'title', title: 'X' },
      },
      { say: 'Dette er en revolusjonerende plattform!' },
    ]);
    const failed = scoreFilm(steps, brief('new-service'))
      .filter((t) => !t.pass)
      .map((t) => t.trait);
    expect(failed).toEqual(expect.arrayContaining(['board and tone', 'close']));
  });

  it('wants the problem before the product in the opening', () => {
    const steps = film([
      {
        say: 'genki er Digdirs plattform for KI-tjenester.',
        scene: { template: 'title', title: 'X' },
      },
      { say: 'Her ser du oversikten.', page: '/#/overview' },
    ]);
    expect(scoreFilm(steps, brief('new-service')).find((t) => t.trait === 'hook')?.pass).toBe(
      false,
    );
  });
});

interface Recorded {
  brief: string;
  model: string;
  turns: { message: string; reply: string; inputTokens: number; outputTokens: number }[];
  costNok: number;
  spec: unknown;
}

const recorded = existsSync(recordings)
  ? readdirSync(recordings)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(join(recordings, f), 'utf8')) as Recorded)
  : [];

describe('the recorded director films', () => {
  it('has a recording of each fixed brief', () => {
    expect(recorded.map((r) => r.brief).sort()).toEqual(evalBriefs.map((b) => b.id).sort());
  });

  it.each(recorded.map((r) => [r.brief, r] as const))(
    'scores the %s film at least 6 of 8 traits, as a valid demo',
    (id, r) => {
      const spec = demoSpec.parse(r.spec);
      const traits = scoreFilm(spec, brief(id));
      expect(scoreOf(traits), JSON.stringify(traits.filter((t) => !t.pass))).toBeGreaterThanOrEqual(
        6,
      );
    },
  );
});

const live = process.env.DEMO_DIRECTOR_EVAL === 'live';
const capNok = Number(process.env.DEMO_DIRECTOR_EVAL_CAP_NOK ?? 50);
const prices = { input: 0.0000203955, output: 0.0001223732 };
const followUp =
  'Kjør validate og gå gjennom sjekklisten i arbeidsinstruksene. Rett det som mangler, og svar kort.';

describe.runIf(live)('the live director eval', () => {
  it(
    'runs each fixed brief through the director on the configured model and records the result',
    async () => {
      const token = process.env.DEMO_DIRECTOR_EVAL_TOKEN ?? '';
      const base = process.env.DEMO_DIRECTOR_EVAL_URL ?? '';
      expect(token && base).toBeTruthy();
      expect(Number.isFinite(capNok) && capNok > 0).toBe(true);
      const platform = await bootPlatform({
        people: principals,
        fakeKey: token,
        models: {
          endpoints: {
            foundry: {
              families: { openai: '' },
              baseURL: base,
              auth: { kind: 'bearer', secret: 'secret://env/fake-key' },
            },
          },
          models: [
            {
              id: 'foundry-openai/gpt-5.6-terra',
              endpoint: 'foundry',
              deployment: 'gpt-5.6-terra',
              residency: 'global',
              capabilities: ['stream', 'tools', 'json-schema'],
            },
          ],
        },
      });
      const definitions = platform.platform.definitions;
      for (const file of readdirSync(join(config, 'skills')))
        await definitions.publish(
          parseYaml(readFileSync(join(config, 'skills', file), 'utf8')),
          'eval',
          'eval',
        );
      const prompt = 'prompts/demo-director.nb.md';
      const published = await definitions.publish(
        parseYaml(readFileSync(join(config, 'services', 'demo-director.yaml'), 'utf8')),
        'eval',
        'eval',
        { [prompt]: readFileSync(join(config, prompt), 'utf8') },
      );
      expect(published.ok).toBe(true);
      await platform.configEntries.append({
        kind: settingsKind,
        scope: platformScope,
        id: settingsId,
        version: 1,
        spec: { ...defaultDemoSettings, writerDailyTokens: 2_000_000 },
        deleted: false,
        by: 'eval',
        at: new Date().toISOString(),
        reason: 'eval',
      });
      mkdirSync(recordings, { recursive: true });
      let spent = 0;
      for (const b of evalBriefs) {
        await platform.configEntries.append({
          kind: demoKind,
          scope: platformScope,
          id: b.id,
          version: 1,
          spec: {
            title: b.id,
            description: '',
            audience: [],
            language: 'nb-NO',
            voice: 'nb-NO-PernilleNeural',
            app: b.app,
            path: demoScreens[b.app][0] as string,
            steps: [{ say: 'Utkast.' }],
          },
          deleted: false,
          by: 'eval',
          at: new Date().toISOString(),
          reason: 'eval',
        });
        const turns: Recorded['turns'] = [];
        for (const message of [`${b.brief} Filmen bør vare omtrent ${b.minutes} min.`, followUp]) {
          if (spent >= capNok * 0.8) break;
          const response = await platform.send(`/operator/demos/${b.id}/director`, 'operator', {
            body: { message },
          });
          const body = await readJson<{
            reply: string;
            usage: { inputTokens: number; outputTokens: number };
          }>(response);
          expect(response.status).toBe(200);
          spent += body.usage.inputTokens * prices.input + body.usage.outputTokens * prices.output;
          turns.push({ message, reply: body.reply, ...body.usage });
        }
        const stored = (await platform.configEntries.history(demoKind, platformScope, b.id)).at(-1);
        const result: Recorded = {
          brief: b.id,
          model: 'foundry-openai/gpt-5.6-terra',
          turns,
          costNok:
            Math.round(
              turns.reduce(
                (n, t) => n + t.inputTokens * prices.input + t.outputTokens * prices.output,
                0,
              ) * 100,
            ) / 100,
          spec: stored?.spec,
        };
        writeFileSync(join(recordings, `${b.id}.json`), `${JSON.stringify(result, null, 2)}\n`);
      }
      expect(spent).toBeLessThanOrEqual(capNok);
    },
    30 * 60_000,
  );
});
