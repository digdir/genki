import { pathToFileURL } from 'node:url';
import {
  classify,
  loadKeyClassMap,
  runCommand,
  type ClassifiedSecret,
  type KeyClassMap,
  type Run,
} from './key-classes.ts';

export const issueLabel = 'key-age';
export const issueTitle = (name: string) => `Key past its rotation age: ${name}`;

export interface SecretAge {
  secret: ClassifiedSecret;
  created: Date;
  ageDays: number;
  overdue: boolean;
}

interface Issue {
  number: number;
  title: string;
}

const day = 86_400_000;

const parseList = (raw: string): unknown[] => {
  const value = JSON.parse(raw || '[]') as unknown;
  return Array.isArray(value) ? value : [];
};

export const listSecretAges = (
  run: Run,
  map: KeyClassMap,
  now: Date,
  vault = map.vault,
): SecretAge[] => {
  const names = parseList(
    run('az', [
      'keyvault',
      'secret',
      'list',
      '--vault-name',
      vault,
      '--query',
      '[].{name: name, enabled: attributes.enabled, managed: managed}',
      '-o',
      'json',
    ]),
  )
    .map((s) => s as { name?: unknown; enabled?: unknown; managed?: unknown })
    .filter((s) => typeof s.name === 'string' && s.enabled !== false && s.managed !== true)
    .map((s) => s.name as string);
  const ages: SecretAge[] = [];
  for (const name of names) {
    const created = parseList(
      run('az', [
        'keyvault',
        'secret',
        'list-versions',
        '--vault-name',
        vault,
        '--name',
        name,
        '--query',
        '[].{enabled: attributes.enabled, created: attributes.created}',
        '-o',
        'json',
      ]),
    )
      .map((v) => v as { enabled?: unknown; created?: unknown })
      .filter((v) => v.enabled !== false && typeof v.created === 'string')
      .map((v) => new Date(v.created as string))
      .filter((d) => !Number.isNaN(d.getTime()))
      .sort((a, b) => b.getTime() - a.getTime())[0];
    if (!created) continue;
    const secret = classify(map, name);
    const ageDays = Math.floor((now.getTime() - created.getTime()) / day);
    ages.push({ secret, created, ageDays, overdue: ageDays > secret.maxAgeDays });
  }
  return ages;
};

const howToRotate = (secret: ClassifiedSecret) => {
  switch (secret.rotation) {
    case 'new-version':
    case 'rewrap':
    case 'maskinporten':
      return `Run \`node scripts/key-rotate.ts ${secret.name}\` to see the plan, then again with \`--apply\` (docs/security/README.md, "Rotating credentials").`;
    default:
      return `genki cannot rotate it by itself: ${secret.reason ?? 'not in infra/key-classes.json; classify it there.'}`;
  }
};

export const issueBody = (age: SecretAge) =>
  [
    `The Key Vault secret \`${age.secret.name}\` is ${age.ageDays} days old; its class \`${age.secret.class}\` allows ${age.secret.maxAgeDays}.`,
    '',
    `- Newest enabled version created: ${age.created.toISOString().slice(0, 10)}`,
    `- Classified in infra/key-classes.json: ${age.secret.classified ? 'yes' : 'no'}`,
    '',
    howToRotate(age.secret),
    '',
    'The weekly key age workflow closes this issue once a newer version exists.',
  ].join('\n');

export interface KeyAgePlan {
  open: SecretAge[];
  update: { issue: number; age: SecretAge }[];
  close: { issue: number; title: string }[];
}

export const planIssues = (ages: SecretAge[], issues: Issue[]): KeyAgePlan => {
  const byTitle = new Map(issues.map((i) => [i.title, i.number]));
  const overdue = ages.filter((a) => a.overdue);
  const overdueTitles = new Set(overdue.map((a) => issueTitle(a.secret.name)));
  return {
    open: overdue.filter((a) => !byTitle.has(issueTitle(a.secret.name))),
    update: overdue
      .filter((a) => byTitle.has(issueTitle(a.secret.name)))
      .map((age) => ({ issue: byTitle.get(issueTitle(age.secret.name)) as number, age })),
    close: issues
      .filter((i) => i.title.startsWith(issueTitle('')) && !overdueTitles.has(i.title))
      .map((i) => ({ issue: i.number, title: i.title })),
  };
};

export const runKeyAge = (
  run: Run,
  map: KeyClassMap,
  now: Date,
  write: (line: string) => void,
): KeyAgePlan => {
  const ages = listSecretAges(run, map, now);
  for (const age of ages)
    write(
      `${age.secret.name}: class ${age.secret.class}${age.secret.classified ? '' : ' (unclassified)'}, ${age.ageDays} of ${age.secret.maxAgeDays} days${age.overdue ? ', past its age' : ''}`,
    );
  run('gh', [
    'label',
    'create',
    issueLabel,
    '--force',
    '--color',
    'B60205',
    '--description',
    'A Key Vault secret past its rotation age',
  ]);
  const issues = parseList(
    run('gh', [
      'issue',
      'list',
      '--label',
      issueLabel,
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,title',
    ]),
  ) as Issue[];
  const plan = planIssues(ages, issues);
  for (const age of plan.open) {
    run('gh', [
      'issue',
      'create',
      '--title',
      issueTitle(age.secret.name),
      '--label',
      issueLabel,
      '--body',
      issueBody(age),
    ]);
    write(`opened an issue for ${age.secret.name}`);
  }
  for (const { issue, age } of plan.update) {
    run('gh', ['issue', 'edit', String(issue), '--body', issueBody(age)]);
    write(`updated issue #${issue} for ${age.secret.name}`);
  }
  for (const { issue, title } of plan.close) {
    run('gh', [
      'issue',
      'close',
      String(issue),
      '--comment',
      'Rotated: the newest version is within its class age now, or the secret is gone or disabled.',
    ]);
    write(`closed issue #${issue} (${title})`);
  }
  return plan;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    runKeyAge(runCommand, loadKeyClassMap(), new Date(), (line) => console.log(line));
  } catch (error) {
    console.error(
      `key age check failed: ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}`,
    );
    process.exitCode = 1;
  }
}
