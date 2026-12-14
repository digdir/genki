import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const text = readFileSync(join(root, '.github/workflows/key-age.yml'), 'utf8');

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  if?: string;
  with?: Record<string, string | boolean>;
}
const workflow = parse(text) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: { age: { if: string; permissions: Record<string, string>; steps: Step[] } };
};
const job = workflow.jobs.age;

describe('the key age workflow', () => {
  it('runs weekly or by hand, never on pull requests', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow.on.schedule).toEqual([{ cron: '41 5 * * 1' }]);
  });

  it('runs only in the repository itself, never in a fork', () => {
    expect(job.if).toBe("github.repository == 'digdir/genki'");
  });

  it('can read code, sign in to Azure and write issues, and nothing else', () => {
    expect(workflow.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: 'read', 'id-token': 'write', issues: 'write' });
  });

  it('pins every action to a full commit SHA and keeps no git credentials', () => {
    for (const step of job.steps.filter((s) => s.uses)) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    expect(
      job.steps.find((s) => s.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials'],
    ).toBe(false);
  });

  it('signs in to Azure with its own federated identity, never the review identity or a stored secret', () => {
    const login = job.steps.find((s) => s.uses?.startsWith('azure/login@'));
    expect(login?.with).toEqual({
      'client-id': '${{ vars.AZURE_KEY_AGE_CLIENT_ID }}',
      'tenant-id': '${{ vars.AZURE_REVIEW_TENANT_ID }}',
      'allow-no-subscriptions': true,
    });
    expect(text).not.toContain('AZURE_REVIEW_CLIENT_ID');
    expect(text).not.toMatch(/\$\{\{[^}]*\bsecrets\./);
  });

  it('runs only from main, the one ref its federated credential trusts', () => {
    expect(job.steps[0]).toEqual({
      name: 'Refuse to run anywhere but main',
      if: "github.ref != 'refs/heads/main'",
      run: 'exit 1',
    });
  });

  it('runs the key age script and nothing that could read a secret value', () => {
    const runs = job.steps.filter((s) => s.run).map((s) => s.run?.trim());
    expect(runs).toEqual(['exit 1', 'node scripts/key-age.ts']);
    expect(text).not.toMatch(/secret (show|download)/);
  });
});
