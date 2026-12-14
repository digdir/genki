import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { githubHosted, poolHours, poolIsUp, poolLabel, route } from './ci-runner-route.js';

interface Step {
  id?: string;
  env?: Record<string, string>;
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}
interface Job {
  'runs-on': string;
  needs?: string | string[];
  outputs?: Record<string, string>;
  steps?: Step[];
}
interface Workflow {
  jobs: Record<string, Job>;
}

const ci = parse(
  readFileSync(join(import.meta.dirname, '../.github/workflows/ci.yml'), 'utf8'),
) as Workflow;

type Value = string | boolean | null;
type Context = Record<string, unknown>;

const tokenize = (source: string) => {
  const tokens: string[] = [];
  const pattern = /\s*('(?:[^']|'')*'|==|!=|&&|\|\||[()!]|[A-Za-z_][\w.-]*)/y;
  let at = 0;
  while (at < source.length) {
    pattern.lastIndex = at;
    const match = pattern.exec(source);
    if (!match?.[1]) {
      if (source.slice(at).trim() === '') break;
      throw new Error(`cannot read the expression at ${source.slice(at)}`);
    }
    tokens.push(match[1]);
    at = pattern.lastIndex;
  }
  return tokens;
};

const evaluate = (source: string, context: Context): Value => {
  const tokens = tokenize(source);
  let i = 0;
  const truthy = (v: Value) => v !== null && v !== false && v !== '';
  const lookup = (path: string): Value => {
    let current: unknown = context;
    for (const key of path.split('.')) {
      if (typeof current !== 'object' || current === null) return null;
      current = (current as Context)[key];
    }
    return typeof current === 'string' || typeof current === 'boolean' ? current : null;
  };
  const primary = (): Value => {
    const token = tokens[i++];
    if (token === undefined) throw new Error('the expression ends early');
    if (token === '(') {
      const value = or();
      if (tokens[i++] !== ')') throw new Error('a parenthesis is not closed');
      return value;
    }
    if (token === '!') return !truthy(primary());
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (token === 'true' || token === 'false') return token === 'true';
    return lookup(token);
  };
  const equality = (): Value => {
    let left = primary();
    while (tokens[i] === '==' || tokens[i] === '!=') {
      const op = tokens[i++];
      const right = primary();
      const same = String(left ?? '').toLowerCase() === String(right ?? '').toLowerCase();
      left = op === '==' ? same : !same;
    }
    return left;
  };
  const and = (): Value => {
    let left = equality();
    while (tokens[i] === '&&') {
      i++;
      const right = equality();
      left = truthy(left) ? right : left;
    }
    return left;
  };
  const or = (): Value => {
    let left = and();
    while (tokens[i] === '||') {
      i++;
      const right = and();
      left = truthy(left) ? left : right;
    }
    return left;
  };
  const value = or();
  if (i !== tokens.length) throw new Error(`unread tokens: ${tokens.slice(i).join(' ')}`);
  return value;
};

const expression = (spec: string) => {
  const match = /^\$\{\{(.*)\}\}$/s.exec(spec.trim());
  if (!match?.[1]) throw new Error(`not an expression: ${spec}`);
  return match[1];
};

const routeStep = () => {
  const step = ci.jobs.scope?.steps?.find((s) => s.id === 'route');
  if (!step?.env) throw new Error('the scope job has no route step');
  return step;
};

const runnerFor = (context: Context, now: Date) => {
  const env = routeStep().env ?? {};
  const trusted = evaluate(expression(env.TRUSTED ?? ''), context);
  const switchValue = evaluate(expression(env.CI_AZURE_RUNNERS ?? ''), context);
  return route({
    switchValue: typeof switchValue === 'string' ? switchValue : undefined,
    trusted: String(trusted),
    now,
  });
};

const runsOn = (job: string, scopeRunner: string) => {
  const spec = ci.jobs[job]?.['runs-on'];
  if (!spec) throw new Error(`no job ${job}`);
  if (!spec.includes('${{')) return spec;
  return evaluate(expression(spec), { needs: { scope: { outputs: { runner: scopeRunner } } } });
};

const on = { CI_AZURE_RUNNERS: 'on' };
const user = { login: 'kari', type: 'User' };
const pullRequest = (
  head: string,
  sender = user,
  vars: Context = on,
  action = 'synchronize',
): Context => ({
  vars,
  github: {
    repository: 'digdir/genki',
    event_name: 'pull_request',
    ref: 'refs/pull/7/merge',
    event: { action, sender, pull_request: { head: { repo: { full_name: head } } } },
  },
});
const mergeQueue = (vars: Context = on): Context => ({
  vars,
  github: {
    repository: 'digdir/genki',
    event_name: 'merge_group',
    ref: 'refs/heads/gh-readonly-queue/main/pr-7',
    event: { sender: user },
  },
});
const push = (ref: string, vars: Context = on): Context => ({
  vars,
  github: { repository: 'digdir/genki', event_name: 'push', ref, event: { sender: user } },
});

const tuesdayNoon = new Date('2026-12-08T11:00:00Z');
const tuesdayEvening = new Date('2026-12-08T17:00:00Z');
const tuesdayEarly = new Date('2026-12-08T06:10:00Z');
const saturdayNoon = new Date('2026-12-12T11:00:00Z');

const routed = Object.entries(ci.jobs)
  .filter(([, job]) => job['runs-on'].includes('needs.scope.outputs.runner'))
  .map(([name]) => name);

describe('which runners ci.yml sends its jobs to', () => {
  it('sends the light jobs and all test shards to the pool, and keeps scope and the image build on GitHub', () => {
    expect(routed.sort()).toEqual(
      ['check', 'docling', 'reviewed', 'secrets', 'size', 'static', 'test', 'typecheck'].sort(),
    );
    expect(ci.jobs.scope?.['runs-on']).toBe('ubuntu-latest');
    expect(ci.jobs.image?.['runs-on']).toBe('ubuntu-latest');
    for (const job of routed) {
      expect(runsOn(job, poolLabel)).toBe(poolLabel);
      expect(runsOn(job, '')).toBe(githubHosted);
      const needs = ci.jobs[job]?.needs;
      expect([needs].flat()).toContain('scope');
    }
    expect(ci.jobs.scope?.outputs?.runner).toBe('${{ steps.route.outputs.runner }}');
  });

  it('sends trusted runs to the pool only in its hours: weekdays 07:15 to 17:30 Oslo time', () => {
    expect(runnerFor(mergeQueue(), tuesdayNoon)).toBe(poolLabel);
    expect(runnerFor(push('refs/heads/main'), tuesdayNoon)).toBe(poolLabel);
    expect(runnerFor(pullRequest('digdir/genki'), tuesdayNoon)).toBe(poolLabel);
    expect(runnerFor(mergeQueue(), tuesdayEvening)).toBe(githubHosted);
    expect(runnerFor(mergeQueue(), tuesdayEarly)).toBe(githubHosted);
    expect(runnerFor(mergeQueue(), saturdayNoon)).toBe(githubHosted);
  });

  it('follows Oslo time across daylight saving', () => {
    expect(poolIsUp(new Date('2026-07-07T05:20:00Z'))).toBe(true);
    expect(poolIsUp(new Date('2026-07-07T15:40:00Z'))).toBe(false);
    expect(poolIsUp(new Date('2026-12-08T06:20:00Z'))).toBe(true);
    expect(poolIsUp(new Date('2026-12-08T16:20:00Z'))).toBe(true);
    expect(poolIsUp(new Date('2026-12-08T16:30:00Z'))).toBe(false);
    expect(poolHours).toEqual({ from: { hour: 7, minute: 15 }, until: { hour: 17, minute: 30 } });
  });

  it('sends a pull request from a fork to ubuntu-latest', () => {
    expect(runnerFor(pullRequest('someone/genki'), tuesdayNoon)).toBe(githubHosted);
  });

  it('sends only opened and synchronize pull request runs to the pool, so a reopen by a non-maintainer runs on GitHub', () => {
    expect(runnerFor(pullRequest('digdir/genki', user, on, 'opened'), tuesdayNoon)).toBe(poolLabel);
    for (const action of ['reopened', 'ready_for_review', 'edited'])
      expect(runnerFor(pullRequest('digdir/genki', user, on, action), tuesdayNoon)).toBe(
        githubHosted,
      );
  });

  it('sends a pull request whose sender is a bot to ubuntu-latest', () => {
    const bot = { login: 'dependabot[bot]', type: 'Bot' };
    expect(runnerFor(pullRequest('digdir/genki', bot), tuesdayNoon)).toBe(githubHosted);
  });

  it('sends everything to ubuntu-latest while the kill switch CI_AZURE_RUNNERS is not on', () => {
    for (const vars of [{}, { CI_AZURE_RUNNERS: 'off' }, { CI_AZURE_RUNNERS: '' }]) {
      expect(runnerFor(mergeQueue(vars), tuesdayNoon)).toBe(githubHosted);
      expect(runnerFor(push('refs/heads/main', vars), tuesdayNoon)).toBe(githubHosted);
      expect(runnerFor(pullRequest('digdir/genki', user, vars), tuesdayNoon)).toBe(githubHosted);
    }
  });

  it('sends a push to another branch and another repository to ubuntu-latest', () => {
    expect(runnerFor(push('refs/heads/feature'), tuesdayNoon)).toBe(githubHosted);
    const other = pullRequest('digdir/genki');
    (other.github as Context).repository = 'someone/genki';
    expect(runnerFor(other, tuesdayNoon)).toBe(githubHosted);
  });

  it('skips the GitHub cache restore and the Docker steps on the genki runners', () => {
    for (const name of routed) {
      for (const step of ci.jobs[name]?.steps ?? []) {
        if (step.uses?.startsWith('actions/cache@') || step.run?.includes('docker run')) {
          expect(step.if, `${name}: ${step.uses ?? step.run}`).toBe(
            "runner.environment == 'github-hosted'",
          );
        }
        if (step.uses?.startsWith('jdx/mise-action@')) {
          expect(step.with?.cache).toBe("${{ runner.environment == 'github-hosted' }}");
        }
      }
    }
  });
});
