import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  FAILED,
  MISSING,
  check,
  gate,
  inExperiment,
  loadRuns,
  reviewState,
  runsOfPullRequest,
  type GithubRun,
  type Job,
  type Run,
} from './review-gate.ts';
import { shadowArm } from './review-run.ts';

const REPO = 'digdir/genki';
const OPENED = '2026-11-20T15:10:00Z';
const scope = { repo: REPO, pr: 890, branch: 'b', openedAt: OPENED };

const job = (name: string, status: string, conclusion: string | null = null): Job => ({
  name,
  status,
  conclusion,
});
const run = (id: number, status: string, ...jobs: Job[]): Run => ({ id, status, jobs });
const listed = (id: number, extra: Partial<GithubRun> = {}): GithubRun => ({
  id,
  status: 'completed',
  head_branch: 'b',
  head_repository: { full_name: REPO },
  created_at: OPENED,
  ...extra,
});

const github = (runs: Run[], extra: Partial<GithubRun> = {}) => {
  const calls: string[] = [];
  const get = async (path: string) => {
    calls.push(path);
    if (path.includes('/workflows/review.yml/runs'))
      return {
        workflow_runs: path.endsWith('&page=1')
          ? runs.map((r) => listed(r.id, { status: r.status, ...extra }))
          : [],
      };
    const id = Number(/runs\/(\d+)\/jobs/.exec(path)?.[1]);
    return { jobs: runs.find((r) => r.id === id)?.jobs ?? [] };
  };
  return { get, calls };
};

const reviewed = (id: number) => run(id, 'completed', job('review', 'completed', 'success'));
const skipped = (id: number) => run(id, 'completed', job('review', 'completed', 'skipped'));
const running = (id: number) => run(id, 'in_progress', job('review', 'in_progress'));

describe('who is in the review experiment', () => {
  const pr = { draft: false, headRepo: REPO, repo: REPO, author: 'someone' };

  it('takes every ready pull request from this repository', () => {
    expect(inExperiment(pr)).toBe(true);
  });

  it('leaves out drafts, forks and Renovate', () => {
    expect(inExperiment({ ...pr, draft: true })).toBe(false);
    expect(inExperiment({ ...pr, headRepo: 'someone/genki' })).toBe(false);
    expect(inExperiment({ ...pr, author: 'renovate[bot]' })).toBe(false);
  });

  it('puts a pull request in the same arm whichever event first reviews it', () => {
    for (const n of [688, 721, 790, 890, 1016, 1105])
      expect(shadowArm(n, 25, 'synchronize')).toBe(shadowArm(n, 25, 'opened'));
  });
});

describe('the review record of a pull request', () => {
  it('is recorded once a review job succeeded, whatever else in the run failed', () => {
    expect(
      reviewState([
        skipped(1),
        run(
          2,
          'completed',
          job('review', 'completed', 'success'),
          job('cross-model', 'completed', 'failure'),
        ),
      ]),
    ).toBe('recorded');
  });

  it('is failed when a review job failed and none succeeded', () => {
    expect(
      reviewState([skipped(1), run(2, 'completed', job('review', 'completed', 'failure'))]),
    ).toBe('failed');
  });

  it('is missing when every review job was skipped or cancelled', () => {
    expect(
      reviewState([skipped(1), run(2, 'completed', job('review', 'completed', 'cancelled'))]),
    ).toBe('missing');
    expect(reviewState([])).toBe('missing');
  });

  it('is pending while a review job or the gate before it has not finished', () => {
    expect(reviewState([running(1)])).toBe('pending');
    expect(reviewState([run(1, 'queued')])).toBe('pending');
    expect(reviewState([run(1, 'in_progress', job('gate', 'in_progress'))])).toBe('pending');
  });

  it('is not pending on a run that skipped its review and only checks fixes', () => {
    expect(
      reviewState([
        run(
          1,
          'in_progress',
          job('review', 'completed', 'skipped'),
          job('follow-up', 'in_progress'),
        ),
      ]),
    ).toBe('missing');
  });

  it('counts only runs of this pull request from this repository, opened at or after it, oldest first', () => {
    const runs = [
      listed(9, { created_at: '2026-11-20T15:32:43Z' }),
      listed(3, { pull_requests: [{ number: 890 }] }),
      listed(4, { pull_requests: [{ number: 12 }] }),
      listed(5, { head_branch: 'other' }),
      listed(6, { head_repository: { full_name: 'someone/genki' } }),
      listed(7, { head_repository: null }),
      listed(1, { created_at: '2026-11-01T00:00:00Z' }),
    ];
    expect(runsOfPullRequest(runs, scope).map((r) => r.id)).toEqual([3, 9]);
  });

  it('never takes a fork run on a branch of the same name as a review or a running one', async () => {
    const fork = { head_repository: { full_name: 'someone/genki' } };
    expect(reviewState(await loadRuns(github([reviewed(1)], fork).get, scope))).toBe('missing');
    expect(reviewState(await loadRuns(github([running(1)], fork).get, scope))).toBe('missing');
  });

  it('reads every page of runs, so the first review of a busy pull request is not lost', async () => {
    const pages: string[] = [];
    const get = async (path: string) => {
      if (path.includes('/jobs'))
        return { jobs: path.includes('/runs/1/') ? reviewed(1).jobs : skipped(0).jobs };
      pages.push(path);
      const page = Number(/[?&]page=(\d+)/.exec(path)?.[1]);
      const ids = page === 1 ? range(1000, 100) : page === 2 ? [1] : [];
      return { workflow_runs: ids.map((id) => listed(id)) };
    };
    expect(reviewState(await loadRuns(get, scope))).toBe('recorded');
    expect(pages).toHaveLength(2);
  });
});

const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);

describe('the gate', () => {
  const env = (action: string, extra: Record<string, string> = {}) => ({
    REPO,
    PR: '890',
    HEAD_REF: 'b',
    OPENED_AT: OPENED,
    GITHUB_RUN_ID: '20',
    ACTION: action,
    ...extra,
  });

  it('reviews the first event of a ready pull request with no review yet, a push too', async () => {
    for (const action of ['opened', 'reopened', 'ready_for_review', 'synchronize'])
      expect(await gate(env(action), github([skipped(10)]).get)).toContain('run=true');
  });

  it('ignores its own run and later ones, so its own gate does not hold it back', async () => {
    expect(await gate(env('synchronize'), github([running(20), running(21)]).get)).toContain(
      'run=true',
    );
  });

  it('does not review again after a review, beside an earlier running one, or after a failed one', async () => {
    expect(await gate(env('synchronize'), github([reviewed(10)]).get)).toContain('run=false');
    expect(await gate(env('synchronize'), github([running(10)]).get)).toContain('run=false');
    expect(
      await gate(
        env('synchronize'),
        github([run(10, 'completed', job('review', 'completed', 'failure'))]).get,
      ),
    ).toContain('run=false');
  });

  it('reviews again for the label review again only, without asking the API', async () => {
    const { get, calls } = github([reviewed(10)]);
    expect(await gate(env('labeled', { LABEL: 'review again' }), get)).toBe('run=true');
    expect(await gate(env('labeled', { LABEL: 'bug' }), get)).toBe('run=false');
    expect(calls).toEqual([]);
  });
});

describe('the check in CI', () => {
  const env = (extra: Record<string, string> = {}) => ({
    REPO,
    PR: '890',
    HEAD_REF: 'b',
    HEAD_REPO: REPO,
    OPENED_AT: OPENED,
    DRAFT: 'false',
    AUTHOR: 'someone',
    ...extra,
  });
  const options = { wait: async () => {}, pollMs: 1, maxPolls: 3 };

  it('passes once a review has run', async () => {
    expect(await check(env(), github([reviewed(1)]).get, options)).toEqual({
      ok: true,
      message: 'The model review has run.',
    });
  });

  it('fails with what to do when no review ran, after one more look for a run just starting', async () => {
    const { get, calls } = github([skipped(1)]);
    expect(await check(env(), get, options)).toEqual({ ok: false, message: MISSING });
    expect(calls.filter((c) => c.includes('/workflows/'))).toHaveLength(2);
    expect(MISSING).toContain('`review again`');
    expect(MISSING).toContain('re-run this check');
  });

  it('fails when the review failed', async () => {
    const failed = run(1, 'completed', job('review', 'completed', 'failure'));
    expect(await check(env(), github([failed]).get, options)).toEqual({
      ok: false,
      message: FAILED,
    });
  });

  it('waits for a running review and takes its result', async () => {
    const runs = [running(1)];
    let waits = 0;
    const wait = async () => {
      if (++waits === 2) runs[0] = reviewed(1);
    };
    expect(await check(env(), github(runs).get, { ...options, wait })).toMatchObject({ ok: true });
    expect(waits).toBe(2);
  });

  it('fails when the review is still running after the wait, never passes on it', async () => {
    expect(await check(env(), github([running(1)]).get, options)).toMatchObject({ ok: false });
  });

  it('passes drafts, forks and Renovate without asking the API', async () => {
    const { get, calls } = github([]);
    for (const extra of [
      { DRAFT: 'true' },
      { HEAD_REPO: 'someone/genki' },
      { AUTHOR: 'renovate[bot]' },
    ])
      expect(await check(env(extra), get, options)).toMatchObject({ ok: true });
    expect(calls).toEqual([]);
  });
});

interface Step {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
}
const workflow = (name: string) =>
  parse(readFileSync(join(import.meta.dirname, `../.github/workflows/${name}`), 'utf8')) as {
    on: Record<string, { types?: string[] } | null>;
    jobs: Record<
      string,
      {
        if?: string;
        needs?: string | string[];
        permissions?: Record<string, string>;
        uses?: string;
        env?: Record<string, string>;
        steps?: Step[];
      }
    >;
  };

describe('the gate in the review workflow', () => {
  const review = workflow('review.yml');
  const gateJob = review.jobs.gate;

  it('starts on every event that can be the first one a ready pull request sends', () => {
    expect(review.on.pull_request?.types).toEqual(
      expect.arrayContaining(['opened', 'reopened', 'ready_for_review', 'synchronize', 'labeled']),
    );
  });

  it('skips drafts, forks, Renovate and labels other than review again', () => {
    expect(gateJob.if).toContain('!github.event.pull_request.draft');
    expect(gateJob.if).toContain(
      'github.event.pull_request.head.repo.full_name == github.repository',
    );
    expect(gateJob.if).toContain("github.event.pull_request.user.login != 'renovate[bot]'");
    expect(gateJob.if).toContain(
      "(github.event.action != 'labeled' || github.event.label.name == 'review again')",
    );
  });

  it('decides with the script from the base branch and a token that can only read', () => {
    expect(gateJob.steps?.[0]?.with?.ref).toBe('${{ github.event.pull_request.base.sha }}');
    expect(gateJob.steps?.[0]?.with?.['persist-credentials']).toBe(false);
    expect(gateJob.permissions).toEqual({ actions: 'read', contents: 'read' });
    expect(gateJob.steps?.find((s) => s.run?.includes('review-gate.mts" gate'))).toBeDefined();
  });

  it('hands the gate the event, the label, its own run and the pull request', () => {
    expect(gateJob.env).toMatchObject({
      REPO: '${{ github.repository }}',
      PR: '${{ github.event.pull_request.number }}',
      HEAD_REF: '${{ github.event.pull_request.head.ref }}',
      OPENED_AT: '${{ github.event.pull_request.created_at }}',
      ACTION: '${{ github.event.action }}',
      LABEL: '${{ github.event.label.name }}',
    });
  });

  it('keeps the earlier rule, no review on a push, when the base has no gate script yet', () => {
    const decide = gateJob.steps?.find((s) => s.name?.startsWith('Review once'))?.run ?? '';
    expect(decide).toContain('[ "$ACTION" != synchronize ] && echo true || echo false');
  });

  it('runs the review only when the gate says so', () => {
    expect(review.jobs.review.needs).toBe('gate');
    expect(review.jobs.review.if).toBe("needs.gate.outputs.run == 'true'");
  });

  it('pins every action of the gate to a full commit SHA', () => {
    for (const step of gateJob.steps?.filter((s) => s.uses) ?? [])
      expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
  });
});

describe('the review check in CI', () => {
  const ci = workflow('ci.yml');
  const job = ci.jobs.reviewed;
  const step = job.steps?.find((s) => s.run?.includes('review-gate.ts'));

  it('runs on pull requests only, so the merge queue and main are not held by it', () => {
    expect(job.if).toBe("github.event_name == 'pull_request'");
  });

  it('runs again when a draft is marked ready', () => {
    expect(ci.on.pull_request?.types).toEqual(
      expect.arrayContaining(['opened', 'synchronize', 'reopened', 'ready_for_review']),
    );
  });

  it('is part of the required check, which passes when it is skipped outside pull requests', () => {
    expect(ci.jobs.check.needs).toContain('reviewed');
    const aggregate = ci.jobs.check.steps?.[0];
    expect(aggregate?.env?.REVIEWED_IN_SCOPE).toBe("${{ github.event_name == 'pull_request' }}");
    expect(aggregate?.run).toContain('passed "$REVIEWED" "$REVIEWED_IN_SCOPE"');
  });

  it('checks with the pull request from the event, so it cannot pass every pull request as a fork', () => {
    expect(step?.run).toBe('node scripts/review-gate.ts check');
    expect(step?.env).toMatchObject({
      REPO: '${{ github.repository }}',
      PR: '${{ github.event.pull_request.number }}',
      HEAD_REF: '${{ github.event.pull_request.head.ref }}',
      HEAD_REPO: '${{ github.event.pull_request.head.repo.full_name }}',
      OPENED_AT: '${{ github.event.pull_request.created_at }}',
      DRAFT: '${{ github.event.pull_request.draft }}',
      AUTHOR: '${{ github.event.pull_request.user.login }}',
    });
  });

  it('reads runs with a token that can write nothing, from pinned actions', () => {
    expect(job.permissions).toEqual({ actions: 'read', contents: 'read' });
    expect(job.steps?.[0]?.with?.['persist-credentials']).toBe(false);
    for (const s of job.steps?.filter((s) => s.uses) ?? [])
      expect(s.uses).toMatch(/@[0-9a-f]{40}$/);
  });

  it('is granted the same rights when deploy calls ci', () => {
    const call = workflow('deploy.yml').jobs.check;
    expect(call.uses).toBe('./.github/workflows/ci.yml');
    expect(call.permissions).toEqual({ actions: 'read', contents: 'read' });
  });
});
