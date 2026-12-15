import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issueTitle, runKeyAge } from './key-age.ts';
import { classify, loadKeyClassMap, type Run } from './key-classes.ts';

const map = loadKeyClassMap();
const now = new Date('2027-06-01T00:00:00Z');
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();

interface FakeSecret {
  name: string;
  enabled?: boolean;
  versions: { created: string; enabled?: boolean }[];
}

const fake = (secrets: FakeSecret[], openIssues: { number: number; title: string }[] = []) => {
  const leaked = randomBytes(24).toString('base64');
  const calls: { command: string; args: readonly string[]; input?: string }[] = [];
  const run: Run = (command, args, input) => {
    calls.push({ command, args, input });
    if (command === 'az' && args[2] === 'list')
      return JSON.stringify(
        secrets.map((s) => ({ name: s.name, enabled: s.enabled ?? true, value: leaked })),
      );
    if (command === 'az' && args[2] === 'list-versions') {
      const name = args[args.indexOf('--name') + 1];
      const secret = secrets.find((s) => s.name === name);
      return JSON.stringify(
        (secret?.versions ?? []).map((v) => ({
          created: v.created,
          enabled: v.enabled ?? true,
          value: leaked,
        })),
      );
    }
    if (command === 'gh' && args[0] === 'issue' && args[1] === 'list')
      return JSON.stringify(openIssues);
    return '';
  };
  const lines: string[] = [];
  return { run, calls, lines, write: (line: string) => lines.push(line), leaked };
};

const ghCalls = (calls: { command: string; args: readonly string[] }[], verb: string) =>
  calls.filter((c) => c.command === 'gh' && c.args[0] === 'issue' && c.args[1] === verb);

describe('the key age check', () => {
  it('classifies every secret genki names, and an unknown one as other with the longest age', () => {
    expect(classify(map, 'content-master-key-3')).toMatchObject({
      class: 'content-master-key',
      maxAgeDays: 365,
      rotation: 'rewrap',
    });
    expect(classify(map, 'foundry-claude-key')).toMatchObject({
      class: 'provider-api-key',
      maxAgeDays: 180,
    });
    expect(classify(map, 'altinn-pdp-maskinporten-key')).toMatchObject({
      class: 'maskinporten-client-key',
      maxAgeDays: 365,
      rotation: 'maskinporten',
    });
    expect(classify(map, 'docling-api-key')).toMatchObject({ class: 'hmac-key', maxAgeDays: 365 });
    expect(classify(map, 'something-new')).toMatchObject({
      class: 'other',
      classified: false,
      rotation: 'manual',
    });
  });

  it('a secret past its class age opens an issue', () => {
    const f = fake([
      { name: 'foundry-claude-key', versions: [{ created: daysAgo(181) }] },
      { name: 'foundry-openai-key', versions: [{ created: daysAgo(179) }] },
    ]);
    const plan = runKeyAge(f.run, map, now, f.write);
    expect(plan.open.map((a) => a.secret.name)).toEqual(['foundry-claude-key']);
    const created = ghCalls(f.calls, 'create');
    expect(created).toHaveLength(1);
    expect(created[0]?.args).toContain(issueTitle('foundry-claude-key'));
    expect(created[0]?.args.join(' ')).toContain('181 days old');
  });

  it('a secret already reported updates its issue instead of opening another', () => {
    const f = fake(
      [{ name: 'docling-api-key', versions: [{ created: daysAgo(400) }] }],
      [{ number: 12, title: issueTitle('docling-api-key') }],
    );
    runKeyAge(f.run, map, now, f.write);
    expect(ghCalls(f.calls, 'create')).toHaveLength(0);
    expect(ghCalls(f.calls, 'edit')[0]?.args.slice(0, 3)).toEqual(['issue', 'edit', '12']);
  });

  it('a rotated one closes it', () => {
    const f = fake(
      [
        {
          name: 'altinn-pdp-maskinporten-key',
          versions: [{ created: daysAgo(400) }, { created: daysAgo(2) }],
        },
      ],
      [{ number: 7, title: issueTitle('altinn-pdp-maskinporten-key') }],
    );
    const plan = runKeyAge(f.run, map, now, f.write);
    expect(plan.close).toEqual([{ issue: 7, title: issueTitle('altinn-pdp-maskinporten-key') }]);
    expect(ghCalls(f.calls, 'close')[0]?.args.slice(0, 3)).toEqual(['issue', 'close', '7']);
    expect(ghCalls(f.calls, 'create')).toHaveLength(0);
  });

  it('a secret disabled or deleted closes its issue, and disabled versions do not count as rotation', () => {
    const f = fake(
      [
        { name: 'content-master-key', enabled: false, versions: [{ created: daysAgo(500) }] },
        {
          name: 'content-master-key-2',
          versions: [{ created: daysAgo(400) }, { created: daysAgo(1), enabled: false }],
        },
      ],
      [
        { number: 3, title: issueTitle('content-master-key') },
        { number: 4, title: issueTitle('langfuse-secret-key') },
      ],
    );
    const plan = runKeyAge(f.run, map, now, f.write);
    expect(plan.close.map((c) => c.issue)).toEqual([3, 4]);
    expect(plan.open.map((a) => a.secret.name)).toEqual(['content-master-key-2']);
  });

  it('no secret value ever appears in output', () => {
    const f = fake(
      [
        { name: 'foundry-claude-key', versions: [{ created: daysAgo(300) }] },
        { name: 'docling-api-key', versions: [{ created: daysAgo(10) }] },
      ],
      [{ number: 9, title: issueTitle('docling-api-key') }],
    );
    runKeyAge(f.run, map, now, f.write);
    const everything = [...f.lines, ...f.calls.flatMap((c) => [...c.args, c.input ?? ''])].join(
      '\n',
    );
    expect(everything).not.toContain(f.leaked);
    const azVerbs = f.calls
      .filter((c) => c.command === 'az')
      .map((c) => c.args.slice(0, 3).join(' '));
    expect(new Set(azVerbs)).toEqual(
      new Set(['keyvault secret list', 'keyvault secret list-versions']),
    );
  });
});
