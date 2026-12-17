import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  uses?: string;
  with?: Record<string, unknown>;
}

const dir = join(import.meta.dirname, '../.github/workflows');
const jobs = readdirSync(dir)
  .filter((f) => /\.ya?ml$/.test(f))
  .flatMap((file) => {
    const workflow = parse(readFileSync(join(dir, file), 'utf8')) as {
      jobs?: Record<string, { steps?: Step[] }>;
    };
    return Object.entries(workflow.jobs ?? {}).map(([name, job]) => ({
      name: `${file} ${name}`,
      steps: job.steps ?? [],
    }));
  });
const isModelStep = (s: Step) => s.uses?.startsWith('anthropics/claude-code-action@') ?? false;
const modelJobs = jobs.filter((j) => j.steps.some(isModelStep));

const deniedReads = [
  'Read(~/.azure/**)',
  'Read(~/.config/**)',
  'Read(~/.claude/**)',
  'Read(//proc/**)',
  'Read(//etc/**)',
  'Read(//tmp/**)',
  'Read(//home/runner/work/_temp/**)',
];

describe('model steps in the workflows', () => {
  it('are found in the review, sweep and smoke workflows', () => {
    const files = new Set(modelJobs.map((j) => j.name.split(' ')[0]));
    expect([...files].sort()).toEqual(['review.yml', 'security-sweep.yml', 'smoke.yml']);
  });

  it("every model step in the workflows denies reads of the runner's credentials and temporary files", () => {
    for (const job of modelJobs)
      for (const step of job.steps.filter(isModelStep)) {
        const args = String(step.with?.claude_args ?? '');
        const denied = /--disallowedTools "([^"]+)"/.exec(args)?.[1]?.split(',') ?? [];
        expect(denied, job.name).toEqual(expect.arrayContaining(deniedReads));
      }
  });

  it('every checkout in a job that runs a model step leaves no token behind', () => {
    for (const job of modelJobs)
      for (const step of job.steps.filter((s) => s.uses?.startsWith('actions/checkout@')))
        expect(step.with?.['persist-credentials'], job.name).toBe(false);
  });
});
