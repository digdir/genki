import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface Job {
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  conclusion: string | null;
  labels: string[];
}

export interface Run {
  name: string;
  created_at: string;
  jobs: Job[];
}

export interface Stats {
  workflow: string;
  runner: 'github-hosted' | 'genki' | 'all';
  runs: number;
  jobs: number;
  queueMedian: number;
  queueP90: number;
  jobMedian: number;
  jobP90: number;
  runMedian: number;
  runP90: number;
  jobMinutes: number;
}

const seconds = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;

export const percentile = (values: number[], p: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? 0;
};

export const runnerOf = (job: Job): 'github-hosted' | 'genki' =>
  job.labels.some((label) => label.startsWith('genki-')) ? 'genki' : 'github-hosted';

const ran = (job: Job): job is Job & { started_at: string; completed_at: string } =>
  job.started_at !== null && job.completed_at !== null && job.conclusion !== 'skipped';

export const summarize = (runs: Run[]): Stats[] => {
  const rows: Stats[] = [];
  const workflows = [...new Set(runs.map((r) => r.name))].sort();
  for (const workflow of workflows) {
    const own = runs.filter((r) => r.name === workflow);
    for (const runner of ['all', 'github-hosted', 'genki'] as const) {
      const jobs = own
        .flatMap((r) => r.jobs.filter(ran))
        .filter((j) => runner === 'all' || runnerOf(j) === runner);
      if (jobs.length === 0) continue;
      const durations = jobs.map((j) => seconds(j.started_at, j.completed_at));
      const queues = jobs.map((j) => seconds(j.created_at, j.started_at));
      const runDurations =
        runner === 'all'
          ? own.flatMap((r) => {
              const ends = r.jobs.filter(ran).map((j) => Date.parse(j.completed_at));
              return ends.length === 0
                ? []
                : [(Math.max(...ends) - Date.parse(r.created_at)) / 1000];
            })
          : [];
      rows.push({
        workflow,
        runner,
        runs: runner === 'all' ? own.length : 0,
        jobs: jobs.length,
        queueMedian: percentile(queues, 50),
        queueP90: percentile(queues, 90),
        jobMedian: percentile(durations, 50),
        jobP90: percentile(durations, 90),
        runMedian: percentile(runDurations, 50),
        runP90: percentile(runDurations, 90),
        jobMinutes: durations.reduce((a, b) => a + b, 0) / 60,
      });
    }
  }
  return rows;
};

const minutes = (s: number) => (s === 0 ? '' : `${(s / 60).toFixed(1)}`);

export const table = (title: string, rows: Stats[]) =>
  [
    `### ${title}`,
    '',
    '| Workflow | Runner | Runs | Jobs | Queue median (min) | Queue p90 | Job median (min) | Job p90 | Run median (min) | Run p90 | Job-minutes |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(
      (r) =>
        `| ${[
          r.workflow,
          r.runner,
          r.runs === 0 ? '' : String(r.runs),
          String(r.jobs),
          minutes(r.queueMedian),
          minutes(r.queueP90),
          minutes(r.jobMedian),
          minutes(r.jobP90),
          minutes(r.runMedian),
          minutes(r.runP90),
          r.jobMinutes.toFixed(0),
        ].join(' | ')} |`,
    ),
    '',
  ].join('\n');

export const days = (range: string): string[] => {
  const match = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(range);
  if (!match?.[1] || !match[2]) throw new Error(`a range is YYYY-MM-DD..YYYY-MM-DD, not ${range}`);
  const out: string[] = [];
  for (let d = Date.parse(match[1]); d <= Date.parse(match[2]); d += 86_400_000) {
    out.push(new Date(d).toISOString().slice(0, 10));
  }
  return out;
};

const gh = <T>(path: string): T =>
  JSON.parse(
    execFileSync('gh', ['api', '--paginate', '--slurp', path], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    }),
  ) as T;

const fetchRuns = (repository: string, range: string): Run[] => {
  const runs: Run[] = [];
  for (const day of days(range)) {
    const pages = gh<{ workflow_runs: { id: number; path: string; created_at: string }[] }[]>(
      `repos/${repository}/actions/runs?created=${day}&per_page=100`,
    );
    for (const run of pages.flatMap((p) => p.workflow_runs)) {
      const jobs = gh<{ jobs: Job[] }[]>(
        `repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
      );
      runs.push({
        name: run.path.replace(/^\.github\/workflows\//, ''),
        created_at: run.created_at,
        jobs: jobs.flatMap((p) => p.jobs),
      });
    }
  }
  return runs;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args[i + 1];
  };
  const repository = option('--repo') ?? 'digdir/genki';
  const before = option('--before');
  const after = option('--after');
  if (!before) {
    console.error(
      'usage: node scripts/ci-timing.ts --before YYYY-MM-DD..YYYY-MM-DD [--after YYYY-MM-DD..YYYY-MM-DD] [--repo owner/repo]',
    );
    process.exit(2);
  }
  console.log(table(`Before: ${before}`, summarize(fetchRuns(repository, before))));
  if (after) console.log(table(`After: ${after}`, summarize(fetchRuns(repository, after))));
}
