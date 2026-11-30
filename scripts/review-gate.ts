// Decides whether a pull request gets its one model review, and checks in CI that it got one.
import { fileURLToPath } from 'node:url';

export interface PullRequest {
  draft: boolean;
  headRepo: string;
  repo: string;
  author: string;
}

export const inExperiment = (pr: PullRequest) =>
  !pr.draft && pr.headRepo === pr.repo && pr.author !== 'renovate[bot]';

export interface Job {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface Run {
  id: number;
  status: string;
  jobs: Job[];
}

export type ReviewState = 'recorded' | 'pending' | 'failed' | 'missing';

export function reviewState(runs: Run[]): ReviewState {
  const review = (run: Run) => run.jobs.find((j) => j.name === 'review');
  if (runs.some((run) => review(run)?.conclusion === 'success')) return 'recorded';
  if (runs.some((run) => run.status !== 'completed' && review(run)?.status !== 'completed'))
    return 'pending';
  if (runs.some((run) => review(run)?.conclusion === 'failure')) return 'failed';
  return 'missing';
}

export const MISSING =
  'No model review has run on this pull request. GitHub runs no pull request workflow while a pull request has a merge conflict, so the review can miss the opening. ' +
  'Add the label `review again`, then re-run this check.';

export const FAILED =
  'The model review of this pull request failed, and a failed review is not retried by itself. ' +
  'Add the label `review again`, then re-run this check.';

export interface GithubRun {
  id: number;
  status: string;
  head_branch: string;
  head_repository?: { full_name: string } | null;
  created_at: string;
  pull_requests?: { number: number }[];
}

export interface Scope {
  repo: string;
  pr: number;
  branch: string;
  openedAt: string;
}

export function runsOfPullRequest(runs: GithubRun[], scope: Scope): GithubRun[] {
  return runs
    .filter(
      (r) =>
        r.head_repository?.full_name === scope.repo &&
        r.head_branch === scope.branch &&
        r.created_at >= scope.openedAt &&
        (!r.pull_requests?.length || r.pull_requests.some((p) => p.number === scope.pr)),
    )
    .sort((a, b) => a.id - b.id);
}

export type Get = (path: string) => Promise<unknown>;

const MAX_PAGES = 10;

export async function loadRuns(get: Get, scope: Scope, before?: number): Promise<Run[]> {
  const listed: GithubRun[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { workflow_runs } = (await get(
      `/repos/${scope.repo}/actions/workflows/review.yml/runs?event=pull_request&branch=${encodeURIComponent(scope.branch)}&per_page=100&page=${page}`,
    )) as { workflow_runs: GithubRun[] };
    listed.push(...workflow_runs);
    if (workflow_runs.length < 100) break;
  }
  const out: Run[] = [];
  for (const run of runsOfPullRequest(listed, scope)) {
    if (before !== undefined && run.id >= before) continue;
    const { jobs } = (await get(
      `/repos/${scope.repo}/actions/runs/${run.id}/jobs?per_page=100`,
    )) as {
      jobs: Job[];
    };
    out.push({ id: run.id, status: run.status, jobs });
    if (reviewState(out) === 'recorded') break;
  }
  return out;
}

type Env = Record<string, string | undefined>;

const scopeOf = (env: Env): Scope => ({
  repo: env.REPO ?? '',
  pr: Number(env.PR),
  branch: env.HEAD_REF ?? '',
  openedAt: env.OPENED_AT ?? '',
});

export async function gate(env: Env, get: Get): Promise<string> {
  if (env.ACTION === 'labeled') return `run=${env.LABEL === 'review again'}`;
  const state = reviewState(await loadRuns(get, scopeOf(env), Number(env.GITHUB_RUN_ID)));
  return `state=${state}\nrun=${state === 'missing'}`;
}

export interface CheckOptions {
  wait: (ms: number) => Promise<void>;
  pollMs: number;
  maxPolls: number;
}

export async function check(
  env: Env,
  get: Get,
  { wait, pollMs, maxPolls }: CheckOptions,
): Promise<{ ok: boolean; message: string }> {
  const pr: PullRequest = {
    draft: env.DRAFT === 'true',
    headRepo: env.HEAD_REPO ?? '',
    repo: env.REPO ?? '',
    author: env.AUTHOR ?? '',
  };
  if (!inExperiment(pr))
    return { ok: true, message: 'Not in the review experiment: a draft, a fork or Renovate.' };
  const look = async () => reviewState(await loadRuns(get, scopeOf(env)));
  let state = await look();
  if (state === 'missing') {
    await wait(pollMs);
    state = await look();
  }
  for (let poll = 0; state === 'pending' && poll < maxPolls; poll++) {
    await wait(pollMs);
    state = await look();
  }
  if (state === 'recorded') return { ok: true, message: 'The model review has run.' };
  if (state === 'failed') return { ok: false, message: FAILED };
  if (state === 'pending')
    return {
      ok: false,
      message: 'The model review is still running. Re-run this check when it has finished.',
    };
  return { ok: false, message: MISSING };
}

const github: Get = async (path) => {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
    },
  });
  if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
  return res.json();
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'gate') console.log(await gate(process.env, github));
  else if (process.argv[2] === 'check') {
    const result = await check(process.env, github, {
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      pollMs: 20_000,
      maxPolls: 75,
    });
    if (result.ok) console.log(result.message);
    else {
      console.log(`::error title=No model review::${result.message}`);
      process.exit(1);
    }
  }
}
