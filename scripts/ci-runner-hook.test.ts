import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decide, type JobContext, parseMaintainers, run } from './ci-runner-hook.js';
import { maintainersFrom } from './ci-runner-maintainers.js';

const maintainers = new Set(['kari-maintainer', 'ola-admin']);
const repo = { full_name: 'digdir/genki' };
const fork = { full_name: 'someone/genki' };

const pullRequest = (headRepo: { full_name: string } | null, sender: string): JobContext => ({
  repository: 'digdir/genki',
  eventName: 'pull_request',
  ref: 'refs/pull/7/merge',
  actor: sender,
  event: {
    repository: repo,
    sender: { login: sender, type: 'User' },
    pull_request: { head: { repo: headRepo }, base: { repo } },
  },
});

describe('the job-started hook on the self-hosted runners', () => {
  it('refuses a pull request from a fork, even when a maintainer sent it', () => {
    expect(decide(pullRequest(fork, 'kari-maintainer'), maintainers)).toMatchObject({
      allowed: false,
    });
    expect(decide(pullRequest(null, 'kari-maintainer'), maintainers)).toMatchObject({
      allowed: false,
    });
  });

  it('refuses a same-repository pull request whose sender is not a maintainer', () => {
    const decision = decide(pullRequest(repo, 'dependabot[bot]'), maintainers);
    expect(decision).toEqual({
      allowed: false,
      reason: 'dependabot[bot] is not a maintainer of digdir/genki',
    });
  });

  it('refuses any job from another repository than digdir/genki', () => {
    const other: JobContext = {
      repository: 'digdir/other',
      eventName: 'push',
      ref: 'refs/heads/main',
      actor: 'kari-maintainer',
      event: { repository: { full_name: 'digdir/other' }, ref: 'refs/heads/main' },
    };
    expect(decide(other, maintainers)).toMatchObject({ allowed: false });
    const spoofed = { ...other, repository: 'digdir/genki' };
    expect(decide(spoofed, maintainers)).toMatchObject({ allowed: false });
    expect(decide({ ...other, repository: undefined, event: {} }, maintainers)).toMatchObject({
      allowed: false,
    });
  });

  it('refuses workflow_dispatch and schedule by someone who is not a maintainer', () => {
    const dispatch = (eventName: string, actor: string): JobContext => ({
      repository: 'digdir/genki',
      eventName,
      ref: 'refs/heads/main',
      actor,
      event: { repository: repo, sender: { login: actor } },
    });
    expect(decide(dispatch('workflow_dispatch', 'outsider'), maintainers)).toMatchObject({
      allowed: false,
    });
    expect(decide(dispatch('schedule', 'outsider'), maintainers)).toMatchObject({ allowed: false });
    expect(decide(dispatch('workflow_dispatch', 'Ola-Admin'), maintainers)).toMatchObject({
      allowed: true,
    });
  });

  it('allows a merge queue run for main and refuses one for another branch', () => {
    const queue = (baseRef: string): JobContext => ({
      repository: 'digdir/genki',
      eventName: 'merge_group',
      ref: 'refs/heads/gh-readonly-queue/main/pr-7-abc',
      actor: 'kari-maintainer',
      event: { repository: repo, merge_group: { base_ref: baseRef } },
    });
    expect(decide(queue('refs/heads/main'), maintainers)).toMatchObject({ allowed: true });
    expect(decide(queue('refs/heads/release'), maintainers)).toMatchObject({ allowed: false });
  });

  it('allows a push to main and refuses a push to any other branch', () => {
    const push = (ref: string): JobContext => ({
      repository: 'digdir/genki',
      eventName: 'push',
      ref,
      actor: 'kari-maintainer',
      event: { repository: repo, ref },
    });
    expect(decide(push('refs/heads/main'), maintainers)).toMatchObject({ allowed: true });
    expect(decide(push('refs/heads/feature'), maintainers)).toMatchObject({ allowed: false });
  });

  it('allows a maintainer’s pull request from a branch in digdir/genki', () => {
    expect(decide(pullRequest(repo, 'Kari-Maintainer'), maintainers)).toMatchObject({
      allowed: true,
    });
  });

  it('refuses events that never run on the runners, such as pull_request_target', () => {
    const target = { ...pullRequest(repo, 'kari-maintainer'), eventName: 'pull_request_target' };
    expect(decide(target, maintainers)).toMatchObject({ allowed: false });
  });
});

describe('the hook as the runner calls it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-runner-hook-'));
  const file = (name: string, content: unknown) => {
    const path = join(dir, name);
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
    return path;
  };
  afterEach(() => vi.restoreAllMocks());

  it('exits non-zero with a clear message for a fork pull request', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const list = file('list.json', ['kari-maintainer']);
    const event = file('fork.json', pullRequest(fork, 'kari-maintainer').event);
    const code = run([list], {
      GITHUB_EVENT_PATH: event,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_REPOSITORY: 'digdir/genki',
      GITHUB_REF: 'refs/pull/7/merge',
      GITHUB_ACTOR: 'kari-maintainer',
    });
    expect(code).toBe(1);
    expect(errors.mock.calls.flat().join('\n')).toContain(
      'a pull request from a fork runs only on GitHub-hosted runners',
    );
  });

  it('refuses every job when the maintainer list is empty or unreadable', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const event = file('push.json', { repository: repo, ref: 'refs/heads/main' });
    const env = {
      GITHUB_EVENT_PATH: event,
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: 'digdir/genki',
      GITHUB_REF: 'refs/heads/main',
    };
    expect(run([file('empty.json', [])], env)).toBe(1);
    expect(run([file('broken.json', 'not json')], env)).toBe(1);
    expect(run([join(dir, 'missing.json')], env)).toBe(1);
  });

  it('refuses a job whose event payload cannot be read', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const code = run([file('list2.json', ['kari-maintainer'])], {
      GITHUB_EVENT_PATH: join(dir, 'no-event.json'),
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: 'digdir/genki',
      GITHUB_REF: 'refs/heads/main',
    });
    expect(code).toBe(1);
  });
});

describe('the job-started wrapper the runner runs before every job', () => {
  const wrapperSource = readFileSync(
    join(import.meta.dirname, '../docker/ci-runner/job-started.sh'),
    'utf8',
  );
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'genki-job-started-')));
  symlinkSync(process.execPath, join(root, 'node'));
  copyFileSync(join(import.meta.dirname, 'ci-runner-hook.ts'), join(root, 'ci-runner-hook.ts'));
  writeFileSync(join(root, 'maintainers.json'), JSON.stringify(['kari-maintainer']));
  writeFileSync(join(root, 'exits-zero.ts'), 'process.exit(0);\n');

  const wrapper = (hook = 'ci-runner-hook.ts') => {
    const path = join(root, `job-started-${hook}.sh`);
    writeFileSync(
      path,
      wrapperSource
        .replaceAll('/opt/genki-runner/ci-runner-hook.ts', join(root, hook))
        .replaceAll('/opt/genki-runner', root)
        .replace('kill -KILL -1', 'echo killed-runner'),
    );
    return path;
  };

  const runWrapper = (
    event: { name: string; ref: string; payload: Record<string, unknown> },
    extra: Record<string, string> = {},
    hook?: string,
  ) => {
    const eventPath = join(root, `${event.name}-${Object.keys(extra).join('-')}.json`);
    writeFileSync(eventPath, JSON.stringify(event.payload));
    return spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', wrapper(hook)], {
      encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_EVENT_NAME: event.name,
        GITHUB_REPOSITORY: 'digdir/genki',
        GITHUB_REF: event.ref,
        GITHUB_ACTOR: 'kari-maintainer',
        ...extra,
      },
    });
  };

  const forkPullRequest = {
    name: 'pull_request',
    ref: 'refs/pull/7/merge',
    payload: pullRequest(fork, 'kari-maintainer').event,
  };
  const pushToMain = {
    name: 'push',
    ref: 'refs/heads/main',
    payload: { repository: repo, ref: 'refs/heads/main', sender: { login: 'kari-maintainer' } },
  };

  it('kills every process of the runner user, even under the runner’s bash -e, so no later always() step of the job runs', () => {
    expect(wrapperSource).toContain('\nkill -KILL -1\nexit 1\n');
    const refused = runWrapper(forkPullRequest);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain('killed-runner');
    expect(refused.stderr).toContain('genki runner refused this job');
  });

  it('allows a trusted job only on the hook’s marker with this run’s nonce', () => {
    const allowed = runWrapper(pushToMain);
    expect(allowed.status).toBe(0);
    expect(allowed.stdout).not.toContain('killed-runner');
  });

  it('a job cannot skip the trust check by setting NODE_OPTIONS', () => {
    const attack = {
      NODE_OPTIONS: '--import=data:text/javascript,process.exit(0)',
      NODE_PATH: '/tmp',
      NODE_EXTRA_CA_CERTS: '/tmp/ca.pem',
      LD_PRELOAD: '/tmp/evil.so',
    };
    const refused = runWrapper(forkPullRequest, attack);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain('killed-runner');
    expect(runWrapper(pushToMain, attack).status).toBe(0);
  });

  it('refuses a job when the hook exits 0 without printing its marker', () => {
    const refused = runWrapper(pushToMain, {}, 'exits-zero.ts');
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain('killed-runner');
  });

  it('passes the hook only the variables it reads, by absolute paths', () => {
    const passed = [...wrapperSource.matchAll(/^\s+([A-Z_]+)=/gm)].map((m) => m[1]);
    expect(passed).toEqual([
      'LANG',
      'GITHUB_EVENT_PATH',
      'GITHUB_EVENT_NAME',
      'GITHUB_REPOSITORY',
      'GITHUB_REF',
      'GITHUB_ACTOR',
    ]);
    expect(wrapperSource).toContain('verdict=$(/usr/bin/env -i \\');
    expect(wrapperSource).toContain('/opt/genki-runner/node /opt/genki-runner/ci-runner-hook.ts');
  });
});

describe('the maintainer list baked into the runner image', () => {
  it('fails the image build when no one has write, maintain or admin access', () => {
    expect(() => maintainersFrom([[]])).toThrow('no one with write');
    expect(() =>
      maintainersFrom([
        [{ login: 'reader', permissions: { push: false, maintain: false, admin: false } }],
      ]),
    ).toThrow('no one with write');
    expect(() => parseMaintainers('[]')).toThrow('empty');
  });

  it('holds everyone with write, maintain or admin access across pages, in lower case', () => {
    expect(
      maintainersFrom([
        [
          { login: 'Kari', permissions: { push: true } },
          { login: 'reader', permissions: { push: false } },
        ],
        [
          { login: 'ola', permissions: { maintain: true } },
          { login: 'owner', permissions: { admin: true } },
        ],
      ]),
    ).toEqual(['kari', 'ola', 'owner']);
  });
});
