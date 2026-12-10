import { describe, expect, it } from 'vitest';
import {
  issueAction,
  issueBody,
  issueLabel,
  redSince,
  stuckPulls,
  watch,
  type Api,
  type Pull,
  type WorkflowRun,
} from './renovate-watch.ts';

const now = new Date('2026-12-09T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

const pull = (over: Partial<Pull> = {}): Pull => ({
  number: 1153,
  title: 'Update npm non-major',
  html_url: 'https://github.com/digdir/genki/pull/1153',
  created_at: hoursAgo(200),
  labels: [],
  head: { ref: 'renovate/npm-non-major' },
  ...over,
});

const run = (
  hours: number,
  conclusion: string | null,
  over: Partial<WorkflowRun> = {},
): WorkflowRun => ({
  workflow_id: 1,
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
  created_at: hoursAgo(hours),
  ...over,
});

describe('which Renovate pull requests are stuck', () => {
  it('opens the issue when a Renovate pull request has been red for more than 48 hours', () => {
    const stuck = stuckPulls(
      [{ pull: pull(), runs: [run(2, 'failure'), run(49, 'failure')] }],
      now,
    );
    expect(stuck).toEqual([expect.objectContaining({ number: 1153, redSince: hoursAgo(49) })]);
    expect(issueAction(stuck, undefined)).toBe('open');
  });

  it("a new pull request on a reused branch does not inherit the old one's red runs", () => {
    const reopened = pull({ number: 1600, created_at: hoursAgo(10) });
    const runs = [run(5, 'failure'), run(100, 'failure'), run(150, 'failure')];
    expect(stuckPulls([{ pull: reopened, runs }], now)).toEqual([]);
  });

  it('leaves a pull request alone that turned red less than 48 hours ago', () => {
    const runs = [run(1, 'failure'), run(47, 'failure'), run(60, 'success')];
    expect(stuckPulls([{ pull: pull(), runs }], now)).toEqual([]);
  });

  it('counts the red time from the first failure after the last green run, across rebases', () => {
    const runs = [run(1, 'failure'), run(30, 'failure'), run(70, 'failure'), run(90, 'success')];
    expect(redSince(runs)).toBe(hoursAgo(70));
  });

  it('a pull request whose latest run is green is not red, whatever failed before', () => {
    expect(redSince([run(1, 'success'), run(100, 'failure')])).toBeUndefined();
  });

  it('ignores runs still in progress, cancelled or skipped when deciding red or green', () => {
    const runs = [run(0, null), run(1, 'cancelled'), run(2, 'skipped'), run(50, 'failure')];
    expect(redSince(runs)).toBe(hoursAgo(50));
  });

  it('a red workflow makes the pull request red even when another workflow is green', () => {
    const runs = [run(1, 'success', { workflow_id: 2 }), run(60, 'failure', { workflow_id: 1 })];
    expect(redSince(runs)).toBe(hoursAgo(60));
  });

  it('flags a security pull request open for more than 24 hours, even while green', () => {
    const security = pull({
      number: 1200,
      labels: [{ name: 'security' }],
      created_at: hoursAgo(25),
    });
    const stuck = stuckPulls([{ pull: security, runs: [run(1, 'success')] }], now);
    expect(stuck).toEqual([
      expect.objectContaining({ number: 1200, securityOpenSince: hoursAgo(25) }),
    ]);
  });

  it('knows a security pull request by its [SECURITY] title too', () => {
    const security = pull({
      title: 'Update dependency jose to ^6.3.1 [SECURITY]',
      created_at: hoursAgo(30),
    });
    expect(stuckPulls([{ pull: security, runs: [] }], now)).toHaveLength(1);
  });

  it('gives a security pull request its first 24 hours', () => {
    const security = pull({ labels: [{ name: 'security' }], created_at: hoursAgo(23) });
    expect(stuckPulls([{ pull: security, runs: [] }], now)).toEqual([]);
  });

  it('only watches pull requests on Renovate branches', () => {
    const human = pull({ head: { ref: 'deps-freshness' }, labels: [{ name: 'security' }] });
    expect(stuckPulls([{ pull: human, runs: [run(100, 'failure')] }], now)).toEqual([]);
  });
});

describe('the one Renovate issue', () => {
  const stuck = stuckPulls([{ pull: pull(), runs: [run(60, 'failure')] }], now);

  it('closes the issue once every Renovate pull request is green', () => {
    const green = stuckPulls(
      [{ pull: pull(), runs: [run(1, 'success'), run(60, 'failure')] }],
      now,
    );
    expect(issueAction(green, { number: 7, body: issueBody(stuck) })).toBe('close');
  });

  it('does nothing when nothing is stuck and no issue is open', () => {
    expect(issueAction([], undefined)).toBe('none');
  });

  it('updates the open issue instead of opening a second one when the stuck list changes', () => {
    expect(issueAction(stuck, { number: 7, body: 'an older list' })).toBe('update');
  });

  it('leaves the open issue alone when the stuck list is the same', () => {
    expect(issueAction(stuck, { number: 7, body: issueBody(stuck) })).toBe('none');
  });

  it('puts pull request titles in a code span, so a scoped package never mentions anyone', () => {
    const scoped = stuckPulls(
      [{ pull: pull({ title: 'Update @digdir/designsystemet `x`' }), runs: [run(60, 'failure')] }],
      now,
    );
    expect(issueBody(scoped)).toContain("- #1153 `Update @digdir/designsystemet 'x'`: red since");
  });
});

describe('watching through the GitHub API', () => {
  const fakeApi = (openIssues: { number: number; body: string }[], runs: WorkflowRun[]) => {
    const calls: { path: string; method: string; body?: unknown }[] = [];
    const api: Api = async (path, init = {}) => {
      calls.push({ path, method: init.method ?? 'GET', body: init.body });
      if (path.includes('/pulls?')) return [pull(), pull({ number: 9, head: { ref: 'feature' } })];
      if (path.includes('/actions/runs?')) return { workflow_runs: runs };
      if (path.includes('/issues?')) return openIssues;
      return {};
    };
    return { api, calls };
  };

  it('opens one labelled issue when a Renovate pull request is stuck', async () => {
    const { api, calls } = fakeApi([], [run(60, 'failure')]);
    expect((await watch(api, 'digdir/genki', now)).action).toBe('open');
    const created = calls.find(
      (c) => c.method === 'POST' && c.path === '/repos/digdir/genki/issues',
    );
    expect(created?.body).toMatchObject({ labels: [issueLabel] });
    expect(calls.filter((c) => c.path.includes('/actions/runs?'))).toHaveLength(1);
  });

  it('comments and closes the open issue once nothing is stuck', async () => {
    const { api, calls } = fakeApi([{ number: 7, body: 'old' }], [run(1, 'success')]);
    expect((await watch(api, 'digdir/genki', now)).action).toBe('close');
    expect(calls.at(-1)).toEqual({
      path: '/repos/digdir/genki/issues/7',
      method: 'PATCH',
      body: { state: 'closed', state_reason: 'completed' },
    });
  });
});
