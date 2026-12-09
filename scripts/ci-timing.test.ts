import { describe, expect, it } from 'vitest';
import { days, percentile, type Run, summarize, table } from './ci-timing.js';

const job = (created: string, started: string, completed: string, labels = ['ubuntu-latest']) => ({
  created_at: `2026-12-08T10:${created}Z`,
  started_at: `2026-12-08T10:${started}Z`,
  completed_at: `2026-12-08T10:${completed}Z`,
  conclusion: 'success',
  labels,
});

const runs: Run[] = [
  {
    name: 'ci',
    created_at: '2026-12-08T10:00:00Z',
    jobs: [job('00:00', '05:00', '07:00'), job('00:00', '00:30', '02:30', ['genki-large'])],
  },
  {
    name: 'ci',
    created_at: '2026-12-08T10:10:00Z',
    jobs: [
      job('10:00', '11:00', '14:00'),
      {
        ...job('10:00', '10:00', '10:00'),
        started_at: null,
        completed_at: null,
        conclusion: 'skipped',
      },
    ],
  },
];

describe('comparing CI before and after the genki runners', () => {
  it('measures queue wait from created to started, job time and run time per workflow and runner kind', () => {
    const rows = summarize(runs);
    const all = rows.find((r) => r.runner === 'all');
    expect(all).toMatchObject({
      workflow: 'ci',
      runs: 2,
      jobs: 3,
      queueMedian: 60,
      queueP90: 300,
      jobMedian: 120,
    });
    expect(all?.runMedian).toBe(240);
    expect(all?.runP90).toBe(420);
    expect(rows.find((r) => r.runner === 'genki')).toMatchObject({
      jobs: 1,
      queueMedian: 30,
      jobMinutes: 2,
    });
    expect(rows.find((r) => r.runner === 'github-hosted')).toMatchObject({
      jobs: 2,
      queueP90: 300,
    });
  });

  it('leaves skipped jobs out', () => {
    expect(summarize(runs).find((r) => r.runner === 'all')?.jobs).toBe(3);
  });

  it('reads a date range day by day and refuses another format', () => {
    expect(days('2026-12-30..2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(() => days('last week')).toThrow('YYYY-MM-DD');
  });

  it('prints a markdown table', () => {
    expect(table('Before', summarize(runs))).toContain('| ci | all | 2 | 3 | 1.0 | 5.0 | 2.0 |');
    expect(percentile([], 50)).toBe(0);
  });
});
