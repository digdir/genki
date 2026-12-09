import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}

const text = readFileSync(join(import.meta.dirname, '../.github/workflows/pqc-check.yml'), 'utf8');
const workflow = parse(text) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { permissions?: unknown; 'continue-on-error'?: unknown; steps: Step[] }>;
};
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
const check = steps.find((step) => step.run?.includes('scripts/pqc-check.ts'));

describe('the weekly post-quantum check workflow', () => {
  it('runs weekly and by hand', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule).toEqual([{ cron: '17 5 * * 3' }]);
  });

  it('reads the repository only, uses no secrets and posts nothing', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(workflow.jobs)) expect(job.permissions).toBeUndefined();
    expect(text).not.toMatch(/secrets\.|GITHUB_TOKEN|github-script|gh (?:issue|pr|api)/);
  });

  it('pins every action to a full commit SHA', () => {
    for (const step of steps.filter((s) => s.uses))
      expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it('fails only when the script does, and compares with the previous report', () => {
    expect(check?.run).toBe(
      'node scripts/pqc-check.ts --previous pqc/report.json --out pqc/report.json >> "$GITHUB_STEP_SUMMARY"',
    );
    for (const job of Object.values(workflow.jobs))
      expect(job['continue-on-error']).toBeUndefined();
    const cache = steps.find((s) => s.uses?.startsWith('actions/cache@'));
    expect(cache?.with).toMatchObject({ path: 'pqc', 'restore-keys': 'pqc-check-' });
  });

  it('uploads the JSON report even when the run fails', () => {
    const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.if).toBe('${{ !cancelled() }}');
    expect(upload?.with?.path).toBe('pqc/report.json');
  });
});
