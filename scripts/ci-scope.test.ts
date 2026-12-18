import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseNameStatus, scopeOf, type Change } from './ci-scope.ts';

const m = (path: string): Change => ({ status: 'M', path });

describe('the CI scope of a pull request', () => {
  it('runs only format and gitleaks when it changes Markdown in the root or under docs', () => {
    expect(scopeOf([m('docs/adr/0033-locked-test-environment.md'), m('README.md')])).toEqual({
      static: false,
      tests: 'none',
      size: false,
      image: false,
    });
  });

  it('treats ADR 0017 as code, because a parity test reads it', () => {
    expect(scopeOf([m('docs/adr/0017-parity-scope-and-intentional-divergences.md')]).tests).toBe(
      'all',
    );
  });

  it('runs every test when a doc is deleted or renamed, because the docs bundle test lists files', () => {
    expect(scopeOf([{ status: 'D', path: 'docs/development.md' }]).tests).toBe('all');
    expect(scopeOf(parseNameStatus('R100\tdocs/old.md\tdocs/new.md')).tests).toBe('all');
  });

  it('runs every test when only TypeScript source changes, so a green pull request means a green merge queue', () => {
    expect(
      scopeOf([
        m('apps/console/src/screens/SupportAccess.tsx'),
        m('packages/identity/src/claims.ts'),
      ]).tests,
    ).toBe('all');
  });

  it('runs every test when a file outside the module graph changes, such as config, prompts or test data', () => {
    for (const path of [
      'apps/api/config/local/services/klarsprak.yaml',
      'apps/api/config/local/prompts/svar.md',
      'apps/api/config/local/models.ts',
      'packages/eval/testsets/builder-assistant.yaml',
      'package-lock.json',
      'vitest.config.ts',
      'Dockerfile',
    ])
      expect(scopeOf([m(path)]).tests, path).toBe('all');
  });

  it('runs everything when the workflows change', () => {
    expect(scopeOf([m('.github/workflows/ci.yml')])).toEqual({
      static: true,
      tests: 'all',
      size: true,
      image: true,
    });
  });

  it('skips the size budget and the image when only tests change', () => {
    expect(scopeOf([m('apps/console/src/support.test.tsx')])).toEqual({
      static: true,
      tests: 'all',
      size: false,
      image: false,
    });
  });

  it('skips the size budget when only the API, worker, parity or infrastructure change', () => {
    expect(scopeOf([m('apps/api/src/lockdown.ts')]).size).toBe(false);
    expect(scopeOf([m('infra/env/test.bicepparam')]).size).toBe(false);
    expect(scopeOf([m('apps/portal/src/App.tsx')]).size).toBe(true);
    expect(scopeOf([m('packages/identity/src/claims.ts')]).size).toBe(true);
  });

  it('builds the image for anything that ships, but not for infrastructure alone', () => {
    expect(scopeOf([m('apps/api/src/lockdown.ts')]).image).toBe(true);
    expect(scopeOf([m('infra/env/test.bicepparam')]).image).toBe(false);
  });

  it('reads renames as both paths', () => {
    expect(parseNameStatus('M\ta.ts\nR090\tb.ts\tc.ts\n')).toEqual([
      { status: 'M', path: 'a.ts' },
      { status: 'R', path: 'b.ts' },
      { status: 'R', path: 'c.ts' },
    ]);
  });
});

interface Step {
  uses?: string;
  with?: Record<string, string | number>;
  env?: Record<string, string>;
  run?: string;
  if?: string;
}

interface Job {
  needs?: string | string[];
  if?: string;
  strategy?: { 'fail-fast'?: string | boolean; matrix: { shard: number[] } };
  steps: Step[];
}

const workflow = parse(
  readFileSync(join(import.meta.dirname, '../.github/workflows/ci.yml'), 'utf8'),
) as { on: Record<string, unknown>; jobs: Record<string, Job> };
const steps = (job: string) => workflow.jobs[job]?.steps ?? [];
const env = (job: string, name: string) =>
  steps(job)
    .map((s) => s.env?.[name])
    .find(Boolean) ?? '';

describe('the CI workflow in the merge queue', () => {
  it('runs for a merge group, so two pull requests that pass alone are checked together', () => {
    expect(workflow.on).toHaveProperty('merge_group');
  });

  it('runs every check in full for a merge group, since a deploy reuses its result for the commit', () => {
    expect(env('scope', 'BASE')).toBe("${{ github.event.pull_request.base.sha || '' }}");
    const scope = execFileSync(process.execPath, [join(import.meta.dirname, 'ci-scope.ts')], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: '' },
    });
    expect(JSON.parse(scope)).toEqual({ static: true, tests: 'all', size: true, image: true });
  });
});

describe('the test job', () => {
  const job = workflow.jobs.test as Job;
  const vitest = () => steps('test').find((s) => s.run?.includes('vitest'));

  it('runs every test file on every pull request, never only the affected ones', () => {
    expect(vitest()?.run).not.toContain('--changed');
    expect(steps('test').some((s) => s.env?.BASE || s.env?.CHANGED)).toBe(false);
  });

  it('stops the merge queue at the first failing test, while a pull request shows every failure', () => {
    expect(job.strategy?.['fail-fast']).toBe("${{ github.event_name == 'merge_group' }}");
    expect(vitest()?.run).toMatch(
      / \$\{\{ github\.event_name == 'merge_group' && '--bail=1' \|\| '' \}\}$/,
    );
    expect(vitest()?.run?.replace(/\$\{\{[^}]*\}\}/g, '')).not.toContain('--bail');
  });

  it('splits the tests over as many shards as the matrix has runners', () => {
    const shards = job.strategy?.matrix.shard ?? [];
    expect(shards).toEqual(Array.from({ length: shards.length }, (_, i) => i + 1));
    expect(vitest()?.run).toContain(`--shard=\${{ matrix.shard }}/${shards.length} `);
  });
});

describe('the static jobs', () => {
  const runs = (job: string) => steps(job).map((s) => s.run ?? '');

  it('typechecks in its own job, so format and lint do not wait for it', () => {
    expect(runs('typecheck')).toContain('npm run typecheck');
    expect(runs('static')).not.toContain('npm run typecheck');
    expect(workflow.jobs.typecheck?.if).toBe("needs.scope.outputs.static == 'true'");
  });

  it('checks the System Atlas and the workflows, and runs the quarantine check', () => {
    expect(runs('static')).toContain('npm run atlas:build -- --check');
    expect(runs('static')).toContain('npm run quarantine:check');
    expect(runs('static').find((r) => r.includes('rhysd/actionlint'))).toMatch(
      /rhysd\/actionlint:[\d.]+@sha256:[0-9a-f]{64}/,
    );
  });

  it('keys every cache it restores on the lockfile and falls back only to the same lockfile', () => {
    for (const job of ['static', 'typecheck'])
      for (const s of steps(job).filter((s) => s.with?.['restore-keys'])) {
        const key = String(s.with?.key);
        expect(key).toContain("hashFiles('package-lock.json'");
        expect(key.endsWith('-${{ github.sha }}')).toBe(true);
        expect(`${s.with?.['restore-keys']}\${{ github.sha }}`).toBe(key);
      }
  });

  it('lints without a cache, because a cached file passes a type-aware rule that a change elsewhere broke', () => {
    const lint = steps('static').find((s) => s.run?.startsWith('npm run lint'));
    expect(lint?.run).toBe('npm run lint');
  });

  it.skipIf(process.platform === 'win32')(
    'builds the typecheck cold when a source file is added, deleted or renamed, so a stale declaration in dist cannot pass it',
    () => {
      const cache = steps('typecheck').find((s) => s.with?.['restore-keys']);
      expect(cache?.with?.['restore-keys']).toContain('-${{ steps.sources.outputs.hash }}-');
      expect(cache?.with?.path).toContain('packages/*/dist');
      const list = steps('typecheck').find((s) => s.run?.includes('git ls-files'))?.run ?? '';
      const command = /\$\((git ls-files .*?) \| sha256sum/.exec(list)?.[1] ?? 'false';
      const files = execFileSync('bash', ['-c', command], {
        cwd: join(import.meta.dirname, '..'),
        encoding: 'utf8',
      })
        .trim()
        .split('\n');
      expect(files).toContain('packages/kernel/src/index.ts');
      expect(files.some((f) => f.includes('/src/screens/'))).toBe(true);
      expect(files.some((f) => /\.test\.tsx?$/.test(f))).toBe(false);
    },
  );
});

describe('the check every pull request needs', () => {
  const check = workflow.jobs.check as Job;
  const step = check.steps[0] as Step;
  const verdict = (results: Record<string, string>) => {
    try {
      execFileSync('bash', ['-c', step.run ?? ''], {
        env: {
          PATH: process.env.PATH,
          SCOPE: 'success',
          STATIC: 'success',
          TYPECHECK: 'success',
          TYPECHECK_IN_SCOPE: 'true',
          TEST: 'success',
          TESTS_IN_SCOPE: 'true',
          SIZE: 'success',
          SIZE_IN_SCOPE: 'true',
          DOCLING: 'success',
          DOCLING_IN_SCOPE: 'true',
          REVIEWED: 'success',
          REVIEWED_IN_SCOPE: 'true',
          DEPS: 'success',
          DEPS_IN_SCOPE: 'true',
          ...results,
        },
      });
      return 'pass';
    } catch {
      return 'fail';
    }
  };

  it('waits for every job but the secret scan and the image, which are required on their own', () => {
    const jobs = Object.keys(workflow.jobs).filter(
      (j) => !['check', 'secrets', 'image'].includes(j),
    );
    expect([check.needs].flat().sort()).toEqual(jobs.sort());
    for (const job of jobs)
      expect(Object.values(step.env ?? {})).toContain(`\${{ needs.${job}.result }}`);
  });

  it.skipIf(process.platform === 'win32')('passes only when every job in scope succeeded', () => {
    expect(verdict({})).toBe('pass');
    expect(verdict({ TYPECHECK: 'failure' })).toBe('fail');
    expect(verdict({ TYPECHECK: 'cancelled' })).toBe('fail');
    expect(verdict({ TYPECHECK: 'skipped' })).toBe('fail');
    expect(verdict({ TYPECHECK: 'skipped', TYPECHECK_IN_SCOPE: 'false' })).toBe('pass');
    expect(verdict({ STATIC: 'skipped' })).toBe('fail');
    expect(verdict({ TEST: 'failure' })).toBe('fail');
    expect(verdict({ TEST: 'cancelled' })).toBe('fail');
    expect(verdict({ TEST: 'skipped', TESTS_IN_SCOPE: 'false' })).toBe('pass');
    expect(verdict({ DOCLING: 'failure' })).toBe('fail');
    expect(verdict({ DOCLING: 'skipped' })).toBe('fail');
    expect(verdict({ DOCLING: 'skipped', DOCLING_IN_SCOPE: 'false' })).toBe('pass');
    expect(verdict({ REVIEWED: 'failure' })).toBe('fail');
    expect(verdict({ REVIEWED: 'skipped' })).toBe('fail');
    expect(verdict({ REVIEWED: 'skipped', REVIEWED_IN_SCOPE: 'false' })).toBe('pass');
    expect(verdict({ DEPS: 'failure' })).toBe('fail');
    expect(verdict({ DEPS: 'skipped' })).toBe('fail');
    expect(verdict({ DEPS: 'skipped', DEPS_IN_SCOPE: 'false' })).toBe('pass');
  });

  it('reviews the dependencies a pull request adds and fails on a moderate or worse advisory', () => {
    const deps = workflow.jobs.deps as Job & { permissions?: Record<string, string> };
    expect(deps.if).toBe("github.event_name == 'pull_request'");
    expect(deps.permissions).toEqual({ contents: 'read' });
    const review = deps.steps.find((s) => s.uses?.startsWith('actions/dependency-review-action@'));
    expect(review?.uses).toMatch(/@[0-9a-f]{40}$/);
    expect(review?.with).toEqual({ 'fail-on-severity': 'moderate' });
    expect(step.env?.DEPS_IN_SCOPE).toBe("${{ github.event_name == 'pull_request' }}");
  });

  it('skips the typecheck exactly when the scope leaves out the static checks', () => {
    expect(step.env?.TYPECHECK_IN_SCOPE).toBe('${{ needs.scope.outputs.static }}');
    expect(workflow.jobs.typecheck?.if).toBe("needs.scope.outputs.static == 'true'");
  });
});

const posix =
  process.platform !== 'win32' &&
  (() => {
    try {
      execFileSync('jq', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return Boolean(process.env.CI);
    }
  })();

describe('the CI run on a push to main', () => {
  const queue = steps('scope').find((s) => s.run?.includes('tested_in_queue')) as Step;
  const sha = 'c'.repeat(40);
  const queueRun = {
    id: 7,
    event: 'merge_group',
    head_branch: `gh-readonly-queue/main/pr-1-${'b'.repeat(40)}`,
    head_sha: sha,
    path: '.github/workflows/ci.yml',
  };
  const checkJob = (conclusion: string | null) => ({ jobs: [{ name: 'check', conclusion }] });
  const testedInQueue = (runs: object[] | 'down', jobs: Record<number, object> = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-queue-'));
    if (runs !== 'down') writeFileSync(join(dir, 'runs'), JSON.stringify({ workflow_runs: runs }));
    for (const [id, body] of Object.entries(jobs))
      writeFileSync(join(dir, `jobs-${id}`), JSON.stringify(body));
    writeFileSync(
      join(dir, 'gh'),
      [
        '#!/usr/bin/env bash',
        'case "$2" in',
        '  */actions/workflows/ci.yml/runs?*) file=runs ;;',
        '  */actions/runs/*/jobs?*) id=${2#*/actions/runs/}; file=jobs-${id%%/*} ;;',
        '  *) exit 1 ;;',
        'esac',
        '[ "$3" = --jq ] && [ -f "$GH_FIXTURES/$file" ] || exit 1',
        'jq -r "$4" "$GH_FIXTURES/$file"',
      ].join('\n'),
    );
    chmodSync(join(dir, 'gh'), 0o755);
    writeFileSync(join(dir, 'output'), '');
    execFileSync('bash', ['-e', '-c', queue.run ?? ''], {
      env: {
        PATH: `${dir}:${process.env.PATH}`,
        GH_FIXTURES: dir,
        GITHUB_OUTPUT: join(dir, 'output'),
        REPO: 'digdir/genki',
        SHA: sha,
      },
    });
    return readFileSync(join(dir, 'output'), 'utf8').trim();
  };

  it('asks only on a push, so pull requests, the merge queue and a deploy run every test', () => {
    expect(queue.if).toBe("github.event_name == 'push'");
    expect(queue.env).toMatchObject({ SHA: '${{ github.sha }}', GH_TOKEN: '${{ github.token }}' });
  });

  it.skipIf(!posix)(
    'skips the tests on main only when the merge queue passed the check on this exact commit',
    () => {
      expect(testedInQueue([queueRun], { 7: checkJob('success') })).toBe('tested_in_queue=true');
      expect(testedInQueue([queueRun], { 7: checkJob('failure') })).toBe('tested_in_queue=false');
      expect(testedInQueue([queueRun], { 7: checkJob('cancelled') })).toBe('tested_in_queue=false');
      expect(testedInQueue([queueRun], { 7: checkJob(null) })).toBe('tested_in_queue=false');
      expect(
        testedInQueue([queueRun], { 7: { jobs: [{ name: 'test (1)', conclusion: 'success' }] } }),
      ).toBe('tested_in_queue=false');
    },
  );

  it.skipIf(!posix)(
    'runs every test when the commit came another way than through the queue',
    () => {
      const green = { 7: checkJob('success') };
      expect(testedInQueue([], green)).toBe('tested_in_queue=false');
      expect(testedInQueue([{ ...queueRun, head_sha: 'd'.repeat(40) }], green)).toBe(
        'tested_in_queue=false',
      );
      expect(testedInQueue([{ ...queueRun, event: 'pull_request' }], green)).toBe(
        'tested_in_queue=false',
      );
      expect(testedInQueue([{ ...queueRun, head_branch: 'feature' }], green)).toBe(
        'tested_in_queue=false',
      );
      expect(testedInQueue([{ ...queueRun, path: '.github/workflows/other.yml' }], green)).toBe(
        'tested_in_queue=false',
      );
    },
  );

  it.skipIf(!posix)('runs every test when GitHub does not answer', () => {
    expect(testedInQueue('down')).toBe('tested_in_queue=false');
    expect(testedInQueue([queueRun])).toBe('tested_in_queue=false');
  });

  it('skips only the tests, the size check and docling, and counts them as passed only then', () => {
    const skip = "needs.scope.outputs.tested_in_queue != 'true'";
    for (const job of ['test', 'size', 'docling']) expect(workflow.jobs[job]?.if).toContain(skip);
    for (const job of ['static', 'typecheck', 'image'])
      expect(workflow.jobs[job]?.if ?? '').not.toContain('tested_in_queue');
    const env = workflow.jobs.check?.steps[0]?.env ?? {};
    for (const name of ['TESTS_IN_SCOPE', 'SIZE_IN_SCOPE', 'DOCLING_IN_SCOPE'])
      expect(env[name]).toContain(skip);
  });
});

describe('the secret scan', () => {
  const gitleaks = () => steps('secrets').find((s) => s.run?.includes('gitleaks'));

  it('scans only the pull request’s own commits on a pull request, and the whole history of HEAD otherwise', () => {
    expect(gitleaks()?.env?.RANGE).toBe(
      "${{ github.event_name == 'pull_request' && format('{0}..HEAD', github.event.pull_request.base.sha) || 'HEAD' }}",
    );
    expect(gitleaks()?.run).toMatch(/ git \/repo --log-opts="\$RANGE" /);
  });

  it('names the file, line and rule of a leak, with the secret redacted', () => {
    expect(gitleaks()?.run).toContain(' --verbose ');
    expect(gitleaks()?.run).toContain(' --redact ');
  });

  it('still reads the whole history of that commit', () => {
    expect(
      steps('secrets').find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.['fetch-depth'],
    ).toBe(0);
  });
});
