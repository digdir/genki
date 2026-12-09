import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

describe('the runner when the hook refuses', () => {
  it('kills every process of the runner user, so no later always() step of the job runs', () => {
    const script = readFileSync(
      join(import.meta.dirname, '../docker/ci-runner/job-started.sh'),
      'utf8',
    );
    expect(script.trim().split('\n')).toEqual([
      '#!/bin/sh',
      '/opt/genki-runner/node /opt/genki-runner/ci-runner-hook.ts /opt/genki-runner/maintainers.json && exit 0',
      'kill -KILL -1',
      'exit 1',
    ]);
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
