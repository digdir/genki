import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}

interface Job {
  if?: string;
  permissions?: Record<string, string>;
  steps: Step[];
}

const text = readFileSync(
  join(import.meta.dirname, '../.github/workflows/renovate-watch.yml'),
  'utf8',
);
const workflow = parse(text) as {
  on: { schedule?: { cron: string }[]; workflow_dispatch?: unknown };
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
};
const job = workflow.jobs.watch;

describe('the hourly Renovate watch workflow', () => {
  it('runs every hour on main, and by hand', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule).toHaveLength(1);
    expect(workflow.on.schedule?.[0]?.cron).toMatch(/^\d+ \* \* \* \*$/);
    expect(job?.if).toBe("github.ref == 'refs/heads/main'");
  });

  it('gets only the token rights it needs: read runs, pull requests and alerts, write issues', () => {
    expect(workflow.permissions).toEqual({});
    expect(job?.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      'pull-requests': 'read',
      issues: 'write',
      'vulnerability-alerts': 'read',
    });
  });

  it('uses no secret but the workflow token', () => {
    expect(text).not.toMatch(/secrets\./);
    const watchStep = job?.steps.find((s) => s.run?.includes('renovate-watch.ts'));
    expect(watchStep?.run).toBe('node scripts/renovate-watch.ts');
    expect(watchStep?.env).toEqual({ GITHUB_TOKEN: '${{ github.token }}' });
  });

  it('pins every action to a full commit SHA and keeps no credentials in the checkout', () => {
    for (const step of job?.steps.filter((s) => s.uses) ?? [])
      expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    expect(text).toContain('persist-credentials: false');
  });
});
