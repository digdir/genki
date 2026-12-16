import { describe, expect, it } from 'vitest';
import {
  github,
  issueAction,
  issueBody,
  issueLabel,
  overdueAlerts,
  redSince,
  stuckPulls,
  watch,
  type Alert,
  type Api,
  type Pull,
  type Severity,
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

const alert = (hours: number, severity: Severity, over: Partial<Alert> = {}): Alert => ({
  number: 42,
  html_url: 'https://github.com/digdir/genki/security/dependabot/42',
  created_at: hoursAgo(hours),
  security_advisory: { severity },
  dependency: { package: { name: 'hono' }, scope: 'runtime' },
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

describe('which Dependabot alerts are past their target', () => {
  it.each([
    ['critical', 6],
    ['high', 48],
    ['medium', 14 * 24],
    ['low', 28 * 24],
  ] as const)('a %s alert is due %i hours after it opened', (severity, hours) => {
    expect(overdueAlerts([alert(hours - 1, severity)], now)).toEqual([]);
    expect(overdueAlerts([alert(hours + 1, severity)], now)).toEqual([
      expect.objectContaining({ number: 42, severity, dueAt: hoursAgo(1) }),
    ]);
  });

  it('treats an alert of unknown severity as critical', () => {
    const unknown = alert(7, 'moderate' as Severity);
    expect(overdueAlerts([unknown], now)).toHaveLength(1);
  });

  it('opens the issue for an overdue alert even when no pull request is stuck', () => {
    const overdue = overdueAlerts([alert(7, 'critical')], now);
    expect(issueAction([], undefined, overdue)).toBe('open');
    expect(issueBody([], overdue)).toContain('`hono`: critical, runtime scope');
  });

  it('closes the issue once no alert is past its target', () => {
    const overdue = overdueAlerts([alert(7, 'critical')], now);
    const body = issueBody([], overdue);
    expect(issueAction([], { number: 7, body }, overdueAlerts([alert(5, 'critical')], now))).toBe(
      'close',
    );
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
  const fakeApi = (
    openIssues: { number: number; body: string }[],
    runs: WorkflowRun[],
    alerts: Alert[] | { message: string } = [],
  ) => {
    const calls: { path: string; method: string; body?: unknown; allPages?: boolean }[] = [];
    const api: Api = async (path, init = {}) => {
      calls.push({
        path,
        method: init.method ?? 'GET',
        body: init.body,
        ...(init.allPages ? { allPages: true } : {}),
      });
      if (path.includes('/pulls?')) return [pull(), pull({ number: 9, head: { ref: 'feature' } })];
      if (path.includes('/actions/runs?')) return { workflow_runs: runs };
      if (path.includes('/dependabot/alerts?')) return alerts;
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

  it('reads the open Dependabot alerts and opens the issue for an overdue one', async () => {
    const { api, calls } = fakeApi([], [run(1, 'success')], [alert(7, 'critical')]);
    const result = await watch(api, 'digdir/genki', now);
    expect(result.action).toBe('open');
    expect(result.overdue).toHaveLength(1);
    expect(calls.map((c) => c.path)).toContain(
      '/repos/digdir/genki/dependabot/alerts?state=open&sort=created&direction=asc&per_page=100',
    );
    expect(calls.find((c) => c.path.includes('/dependabot/alerts?'))?.allPages).toBe(true);
  });

  it('still watches the pull requests when the token cannot read alerts', async () => {
    const { api } = fakeApi([], [run(60, 'failure')], { message: 'Resource not accessible' });
    const result = await watch(api, 'digdir/genki', now);
    expect(result).toMatchObject({ action: 'open', alertsRead: false, overdue: [] });
    expect(result.stuck).toHaveLength(1);
  });

  it('reads every page of alerts, oldest first, so an overdue one past the first 100 is not lost', async () => {
    const first = 'https://api.github.com/repos/digdir/genki/dependabot/alerts?state=open';
    const second = `${first}&after=abc`;
    const urls: string[] = [];
    const send = (async (url: string) => {
      urls.push(url);
      const last = url === second;
      return new Response(
        JSON.stringify([alert(last ? 1 : 900, 'low', { number: last ? 2 : 1 })]),
        {
          headers: last ? {} : { link: `<${second}>; rel="next", <${first}>; rel="first"` },
        },
      );
    }) as typeof fetch;
    const alerts = (await github('t', send)('/repos/digdir/genki/dependabot/alerts?state=open', {
      allPages: true,
    })) as Alert[];
    expect(urls).toEqual([first, second]);
    expect(alerts.map((a) => a.number)).toEqual([1, 2]);
  });

  it('hands back a 403 on the alerts instead of failing, when the caller allows it', async () => {
    const send = (async () =>
      new Response('{"message":"Resource not accessible"}', { status: 403 })) as typeof fetch;
    expect(
      await github('t', send)('/repos/digdir/genki/dependabot/alerts', {
        allPages: true,
        allow: [403],
      }),
    ).toEqual({ message: 'Resource not accessible' });
  });

  it('never follows a next link off the GitHub API', async () => {
    const urls: string[] = [];
    const send = (async (url: string) => {
      urls.push(url);
      return new Response('[]', { headers: { link: '<https://example.com/x>; rel="next"' } });
    }) as typeof fetch;
    expect(
      await github('t', send)('/repos/digdir/genki/dependabot/alerts', { allPages: true }),
    ).toEqual([]);
    expect(urls).toHaveLength(1);
  });
});
