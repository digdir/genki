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
  jobs: Record<
    string,
    {
      if?: string;
      needs?: string;
      permissions?: Record<string, string>;
      'continue-on-error'?: unknown;
      steps: Step[];
    }
  >;
};
const steps = Object.values(workflow.jobs).flatMap((job) => job.steps);
const check = workflow.jobs.check?.steps.find((step) => step.run?.includes('scripts/pqc-check.ts'));
const issue = workflow.jobs.issue;

describe('the weekly post-quantum check workflow', () => {
  it('runs weekly, by hand, and when the expected state changes on main', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['push', 'schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule).toEqual([{ cron: '17 5 * * 3' }]);
    expect(workflow.on.push).toEqual({
      branches: ['main'],
      paths: ['scripts/pqc-check.expected.json'],
    });
  });

  it('only the issue job on main may write issues, and nothing uses secrets', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(workflow.jobs.check?.permissions).toBeUndefined();
    expect(issue?.permissions).toEqual({ contents: 'read', issues: 'write' });
    expect(issue?.needs).toBe('check');
    expect(issue?.if).toBe("${{ !cancelled() && github.ref == 'refs/heads/main' }}");
    expect(issue?.steps.at(-1)?.run).toBe(
      'node scripts/pqc-check.ts issue --report pqc/report.json',
    );
    expect(text).not.toMatch(/secrets\.|github-script|gh (?:issue|pr|api)/);
    expect(text.match(/GITHUB_TOKEN/g)).toHaveLength(1);
  });

  it('pins every action to a full commit SHA', () => {
    for (const step of steps.filter((s) => s.uses))
      expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it('fails only when the script does, and compares with the committed expected state, not a cache', () => {
    expect(check?.run).toBe(
      'node scripts/pqc-check.ts --out pqc/report.json >> "$GITHUB_STEP_SUMMARY"',
    );
    for (const job of Object.values(workflow.jobs))
      expect(job['continue-on-error']).toBeUndefined();
    expect(steps.some((s) => s.uses?.startsWith('actions/cache@'))).toBe(false);
  });

  it('uploads the JSON report even when the run fails', () => {
    const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.if).toBe('${{ !cancelled() }}');
    expect(upload?.with?.path).toBe('pqc/report.json');
  });
});
