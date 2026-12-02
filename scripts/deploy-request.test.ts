import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const sha = 'a'.repeat(40);
const prior = {
  id: 10,
  path: '.github/workflows/deploy.yml',
  head_sha: sha,
  status: 'completed',
  conclusion: 'success',
  updated_at: '2026-11-20T12:10:00Z',
};

const request = (
  runs: object[],
  jobs = [{ name: 'deploy-test', conclusion: 'success' }],
  env: Record<string, string> = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-request-'));
  writeFileSync(join(dir, 'runs'), JSON.stringify({ workflow_runs: runs }));
  writeFileSync(join(dir, 'jobs'), JSON.stringify({ jobs }));
  writeFileSync(join(dir, 'current'), JSON.stringify({ created_at: '2026-11-20T12:05:00Z' }));
  writeFileSync(
    join(dir, 'gh'),
    `#!/usr/bin/env bash
case "$2" in
  */runs/20) file=current ;;
  */runs/10/jobs*) file=jobs ;;
  */actions/runs[?]*) file=runs ;;
  *) exit 1 ;;
esac
[ "\${FAKE_FAILURE:-}" != "$file" ] || exit 1
if [ "\${FAKE_FAILURE:-}" = "malformed-$file" ]; then echo unavailable; exit 0; fi
cat "$FAKE_DIR/$file"
`,
  );
  chmodSync(join(dir, 'gh'), 0o755);
  return execFileSync('bash', [join(root, 'scripts/deploy-request.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH ?? ''}`,
      FAKE_DIR: dir,
      REPO: 'digdir/genki',
      SHA: sha,
      RUN_ID: '20',
      RUN_ATTEMPT: '1',
      ENVIRONMENT: 'test',
      FORCE_INFRASTRUCTURE: 'false',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
};

describe.skipIf(process.platform === 'win32')('duplicate deploy requests', () => {
  it('skips an overlapping request once the same commit has deployed successfully', () => {
    expect(request([prior])).toBe('proceed=false');
  });

  it('deploys again when the request was made after the previous deploy finished', () => {
    expect(request([{ ...prior, updated_at: '2026-11-20T12:04:00Z' }])).toBe('proceed=true');
  });

  it('deploys another commit even if its request overlapped the previous deploy', () => {
    expect(request([{ ...prior, head_sha: 'b'.repeat(40) }])).toBe('proceed=true');
  });

  it.each(['failure', 'cancelled'])('deploys after a previous run ended in %s', (conclusion) => {
    expect(request([{ ...prior, conclusion }])).toBe('proceed=true');
  });

  it('does not treat a skipped promotion as a successful deployment', () => {
    expect(request([prior], [{ name: 'deploy-test', conclusion: 'skipped' }])).toBe('proceed=true');
  });

  it('does not treat a test deploy as a production deploy', () => {
    expect(request([prior], undefined, { ENVIRONMENT: 'prod' })).toBe('proceed=true');
  });

  it('skips a duplicate production request only after production deployed successfully', () => {
    expect(
      request([prior], [{ name: 'deploy-prod', conclusion: 'success' }], { ENVIRONMENT: 'prod' }),
    ).toBe('proceed=false');
  });

  it('honours a forced infrastructure apply and an explicit rerun', () => {
    expect(request([prior], undefined, { FORCE_INFRASTRUCTURE: 'true' })).toBe('proceed=true');
    expect(request([prior], undefined, { RUN_ATTEMPT: '2' })).toBe('proceed=true');
  });

  it.each(['infra', 'rollback'])('deploys after an intervening %s run', (name) => {
    expect(request([{ ...prior, path: `.github/workflows/${name}.yml` }])).toBe('proceed=true');
  });

  it('ignores unrelated workflows and the current run', () => {
    expect(
      request([
        { ...prior, id: 20 },
        { ...prior, id: 11, path: '.github/workflows/ci.yml', updated_at: '2026-11-20T12:11:00Z' },
        prior,
      ]),
    ).toBe('proceed=false');
  });

  it('deploys when no earlier deployment can be established', () => {
    expect(request([])).toBe('proceed=true');
  });

  it.each(['current', 'runs', 'jobs', 'malformed-current', 'malformed-runs', 'malformed-jobs'])(
    'deploys normally when the duplicate lookup cannot establish a result: %s',
    (failure) => {
      expect(request([prior], undefined, { FAKE_FAILURE: failure })).toBe('proceed=true');
    },
  );
});

it('checks for a duplicate before either CI or image building starts, with read permissions only', () => {
  const deploy = parse(readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8')) as {
    jobs: Record<string, { needs?: string; if?: string; permissions?: object }>;
  };
  expect(deploy.jobs.request?.permissions).toEqual({ contents: 'read', actions: 'read' });
  for (const name of ['ci', 'build']) {
    expect(deploy.jobs[name]?.needs).toBe('request');
    expect(deploy.jobs[name]?.if).toContain("needs.request.outputs.proceed == 'true'");
  }
});
