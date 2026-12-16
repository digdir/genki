import { fileURLToPath } from 'node:url';

export interface WorkflowRun {
  workflow_id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
}

export interface Pull {
  number: number;
  title: string;
  html_url: string;
  created_at: string;
  labels: { name: string }[];
  head: { ref: string };
}

export interface Stuck {
  number: number;
  title: string;
  url: string;
  redSince?: string;
  securityOpenSince?: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface Alert {
  number: number;
  html_url: string;
  created_at: string;
  security_advisory: { severity: Severity };
  dependency: { package: { name: string }; scope: string | null };
}

export interface Overdue {
  number: number;
  url: string;
  packageName: string;
  severity: Severity;
  scope: string | null;
  createdAt: string;
  dueAt: string;
}

export type IssueAction = 'open' | 'update' | 'close' | 'none';

export type Api = (
  path: string,
  init?: { method?: string; body?: unknown; allow?: number[]; allPages?: boolean },
) => Promise<unknown>;

export const issueLabel = 'renovate-stuck';
export const issueTitle = 'Dependency updates are stuck or alerts are past their target';
const hour = 3_600_000;
export const redLimitMs = 48 * hour;
export const securityLimitMs = 24 * hour;
export const alertLimitMs: Record<Severity, number> = {
  critical: 6 * hour,
  high: 48 * hour,
  medium: 14 * 24 * hour,
  low: 28 * 24 * hour,
};
const redConclusions = new Set(['failure', 'timed_out', 'startup_failure']);

export const isRenovate = (pull: Pull) => pull.head.ref.startsWith('renovate/');

export const isSecurity = (pull: Pull) =>
  pull.labels.some((label) => label.name === 'security') || /\[SECURITY\]\s*$/.test(pull.title);

export const redSince = (runs: WorkflowRun[]): string | undefined => {
  const byWorkflow = new Map<number, WorkflowRun[]>();
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    if (run.conclusion !== 'success' && !redConclusions.has(run.conclusion ?? '')) continue;
    byWorkflow.set(run.workflow_id, [...(byWorkflow.get(run.workflow_id) ?? []), run]);
  }
  let earliest: string | undefined;
  for (const finished of byWorkflow.values()) {
    const newestFirst = finished.toSorted((a, b) => b.created_at.localeCompare(a.created_at));
    const streak = newestFirst.findIndex((run) => run.conclusion === 'success');
    const red = streak === -1 ? newestFirst : newestFirst.slice(0, streak);
    const first = red.at(-1)?.created_at;
    if (first && (!earliest || first < earliest)) earliest = first;
  }
  return earliest;
};

export const stuckPulls = (pulls: { pull: Pull; runs: WorkflowRun[] }[], now: Date): Stuck[] =>
  pulls
    .filter(({ pull }) => isRenovate(pull))
    .flatMap(({ pull, runs }) => {
      const red = redSince(runs.filter((run) => run.created_at >= pull.created_at));
      const redTooLong = red !== undefined && now.getTime() - Date.parse(red) > redLimitMs;
      const securityTooLong =
        isSecurity(pull) && now.getTime() - Date.parse(pull.created_at) > securityLimitMs;
      if (!redTooLong && !securityTooLong) return [];
      return [
        {
          number: pull.number,
          title: pull.title,
          url: pull.html_url,
          ...(redTooLong ? { redSince: red } : {}),
          ...(securityTooLong ? { securityOpenSince: pull.created_at } : {}),
        },
      ];
    })
    .toSorted((a, b) => a.number - b.number);

export const overdueAlerts = (alerts: Alert[], now: Date): Overdue[] =>
  alerts
    .flatMap((alert) => {
      const severity = alert.security_advisory.severity;
      const dueAt =
        Date.parse(alert.created_at) + (alertLimitMs[severity] ?? alertLimitMs.critical);
      if (now.getTime() <= dueAt) return [];
      return [
        {
          number: alert.number,
          url: alert.html_url,
          packageName: alert.dependency.package.name,
          severity,
          scope: alert.dependency.scope,
          createdAt: alert.created_at,
          dueAt: new Date(dueAt).toISOString(),
        },
      ];
    })
    .toSorted((a, b) => a.dueAt.localeCompare(b.dueAt) || a.number - b.number);

const day = (iso: string) => iso.slice(0, 10);

const codeSpan = (text: string) => `\`${text.replace(/`/g, "'").replace(/\s+/g, ' ').trim()}\``;

export const issueBody = (stuck: Stuck[], overdue: Overdue[] = []) =>
  [
    'These Renovate pull requests have not landed, or these Dependabot alerts are past their target. A red pull request has failed CI for more than 48 hours; a security one has been open for more than 24 hours. An alert is due 6 hours after it opened if critical, 48 hours if high, 2 weeks if medium and 4 weeks if low. Fix or close them; this issue closes itself once none is left.',
    '',
    ...stuck.map((s) => {
      const reasons = [
        ...(s.redSince ? [`red since ${day(s.redSince)}`] : []),
        ...(s.securityOpenSince ? [`security, open since ${day(s.securityOpenSince)}`] : []),
      ];
      return `- #${s.number} ${codeSpan(s.title)}: ${reasons.join('; ')}`;
    }),
    ...overdue.map(
      (a) =>
        `- [Dependabot alert ${a.number}](${a.url}) ${codeSpan(a.packageName)}: ${a.severity}, ${a.scope ?? 'unknown'} scope, open since ${day(a.createdAt)}, due ${day(a.dueAt)}`,
    ),
    '',
  ].join('\n');

export const issueAction = (
  stuck: Stuck[],
  openIssue: { number: number; body: string } | undefined,
  overdue: Overdue[] = [],
): IssueAction => {
  if (stuck.length === 0 && overdue.length === 0) return openIssue ? 'close' : 'none';
  if (!openIssue) return 'open';
  return openIssue.body === issueBody(stuck, overdue) ? 'none' : 'update';
};

export const watch = async (api: Api, repo: string, now: Date) => {
  const pulls = ((await api(`/repos/${repo}/pulls?state=open&per_page=100`)) as Pull[]).filter(
    isRenovate,
  );
  const withRuns = await Promise.all(
    pulls.map(async (pull) => {
      const { workflow_runs } = (await api(
        `/repos/${repo}/actions/runs?branch=${encodeURIComponent(pull.head.ref)}&event=pull_request&per_page=100`,
      )) as { workflow_runs: WorkflowRun[] };
      return { pull, runs: workflow_runs };
    }),
  );
  const stuck = stuckPulls(withRuns, now);
  const alerts = await api(
    `/repos/${repo}/dependabot/alerts?state=open&sort=created&direction=asc&per_page=100`,
    { allPages: true, allow: [403] },
  );
  const alertsRead = Array.isArray(alerts);
  const overdue = alertsRead ? overdueAlerts(alerts as Alert[], now) : [];
  const issues = (await api(
    `/repos/${repo}/issues?labels=${issueLabel}&state=open&per_page=10`,
  )) as { number: number; body: string | null; pull_request?: unknown }[];
  const found = issues.find((issue) => !issue.pull_request);
  const openIssue = found ? { number: found.number, body: found.body ?? '' } : undefined;
  const action = issueAction(stuck, openIssue, overdue);
  if (action === 'open') {
    await api(`/repos/${repo}/labels`, {
      method: 'POST',
      body: {
        name: issueLabel,
        color: 'D93F0B',
        description:
          'A Renovate pull request is red, a security update waits or an alert is overdue',
      },
      allow: [422],
    });
    await api(`/repos/${repo}/issues`, {
      method: 'POST',
      body: { title: issueTitle, body: issueBody(stuck, overdue), labels: [issueLabel] },
    });
  } else if (action === 'update' && openIssue) {
    await api(`/repos/${repo}/issues/${openIssue.number}`, {
      method: 'PATCH',
      body: { body: issueBody(stuck, overdue) },
    });
  } else if (action === 'close' && openIssue) {
    await api(`/repos/${repo}/issues/${openIssue.number}/comments`, {
      method: 'POST',
      body: {
        body: 'Every Renovate pull request is green or merged, no security update waits and no Dependabot alert is past its target.',
      },
    });
    await api(`/repos/${repo}/issues/${openIssue.number}`, {
      method: 'PATCH',
      body: { state: 'closed', state_reason: 'completed' },
    });
  }
  return { action, stuck, overdue, alertsRead };
};

const nextPage = (link: string | null) => link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];

export const github =
  (token: string, send: typeof fetch = fetch): Api =>
  async (path, init = {}) => {
    const request = async (url: string) => {
      const response = await send(url, {
        method: init.method ?? 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'content-type': 'application/json',
          'x-github-api-version': '2022-11-28',
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      if (response.status >= 400 && !init.allow?.includes(response.status))
        throw new Error(`GitHub answered ${response.status} to ${init.method ?? 'GET'} ${path}`);
      return {
        body: text ? (JSON.parse(text) as unknown) : undefined,
        next: nextPage(response.headers.get('link')),
      };
    };
    let page = await request(`https://api.github.com${path}`);
    if (!init.allPages || !Array.isArray(page.body)) return page.body;
    const items = [...(page.body as unknown[])];
    while (page.next?.startsWith('https://api.github.com/')) {
      page = await request(page.next);
      if (!Array.isArray(page.body)) return page.body;
      items.push(...(page.body as unknown[]));
    }
    return items;
  };

const main = async () => {
  const { GITHUB_TOKEN, GITHUB_REPOSITORY } = process.env;
  if (!GITHUB_TOKEN || !GITHUB_REPOSITORY)
    throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required');
  const { action, stuck, overdue, alertsRead } = await watch(
    github(GITHUB_TOKEN),
    GITHUB_REPOSITORY,
    new Date(),
  );
  if (!alertsRead)
    console.log(
      'GitHub answered 403 to the Dependabot alerts: the token needs vulnerability-alerts: read; alerts skipped',
    );
  console.log(
    `${stuck.length} stuck Renovate pull request(s), ${overdue.length} overdue Dependabot alert(s); issue: ${action}`,
  );
};

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
