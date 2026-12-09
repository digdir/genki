import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface Step {
  uses?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}
interface Job {
  'runs-on': string;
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

const runsOn = (job: string, context: Context) => {
  const spec = ci.jobs[job]?.['runs-on'];
  if (!spec) throw new Error(`no job ${job}`);
  const match = /^\$\{\{(.*)\}\}$/s.exec(spec.trim());
  return match?.[1] ? evaluate(match[1], context) : spec;
};

const on = { CI_AZURE_RUNNERS: 'on' };
const user = { login: 'kari', type: 'User' };
const pullRequest = (head: string, sender = user, vars: Context = on): Context => ({
  vars,
  github: {
    repository: 'digdir/genki',
    event_name: 'pull_request',
    ref: 'refs/pull/7/merge',
    event: { sender, pull_request: { head: { repo: { full_name: head } } } },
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

const routed = Object.entries(ci.jobs)
  .filter(([, job]) => job['runs-on'].includes('CI_AZURE_RUNNERS'))
  .map(([name]) => name);

describe('which runners ci.yml sends its jobs to', () => {
  it('routes the light and the heavy jobs, but never the test shards or the image build, which need Docker', () => {
    expect(routed.sort()).toEqual(
      ['check', 'docling', 'reviewed', 'scope', 'secrets', 'size', 'static', 'typecheck'].sort(),
    );
    expect(ci.jobs.test?.['runs-on']).toBe('ubuntu-latest');
    expect(ci.jobs.image?.['runs-on']).toBe('ubuntu-latest');
  });

  it('uses one trust condition for every routed job', () => {
    const conditions = new Set(
      routed.map((name) =>
        ci.jobs[name]?.['runs-on'].replace(/'genki-(small|large)'/, "'genki-size'"),
      ),
    );
    expect(conditions.size).toBe(1);
  });

  it('sends a pull request from a fork to ubuntu-latest', () => {
    for (const job of routed) {
      expect(runsOn(job, pullRequest('someone/genki'))).toBe('ubuntu-latest');
    }
  });

  it('sends a pull request whose sender is a bot to ubuntu-latest', () => {
    const bot = { login: 'dependabot[bot]', type: 'Bot' };
    for (const job of routed) {
      expect(runsOn(job, pullRequest('digdir/genki', bot))).toBe('ubuntu-latest');
    }
  });

  it('sends everything to ubuntu-latest while the kill switch CI_AZURE_RUNNERS is not on', () => {
    for (const vars of [{}, { CI_AZURE_RUNNERS: 'off' }, { CI_AZURE_RUNNERS: '' }]) {
      for (const job of Object.keys(ci.jobs)) {
        expect(runsOn(job, mergeQueue(vars))).toBe('ubuntu-latest');
        expect(runsOn(job, push('refs/heads/main', vars))).toBe('ubuntu-latest');
        expect(runsOn(job, pullRequest('digdir/genki', user, vars))).toBe('ubuntu-latest');
      }
    }
  });

  it('sends trusted runs to the genki runners: the merge queue, a push to main and a user’s same-repository pull request', () => {
    expect(runsOn('scope', mergeQueue())).toBe('genki-small');
    expect(runsOn('typecheck', mergeQueue())).toBe('genki-large');
    expect(runsOn('static', push('refs/heads/main'))).toBe('genki-large');
    expect(runsOn('secrets', pullRequest('digdir/genki'))).toBe('genki-small');
    expect(runsOn('static', push('refs/heads/feature'))).toBe('ubuntu-latest');
  });

  it('sends a fork of another repository to ubuntu-latest', () => {
    const other = pullRequest('digdir/genki');
    (other.github as Context).repository = 'someone/genki';
    expect(runsOn('typecheck', other)).toBe('ubuntu-latest');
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
