import { FailureBudgetExceeded, listingFailedMessage, SourceRefused } from '@genai/ingest';
import { describe, expect, it } from 'vitest';
import { InMemoryConfigEntryStore } from './config-store.js';
import { InMemoryExecutionStore, IngestionService } from './ingestion.js';

const tenant = '991825827';
const dataset = `${tenant}/sider`;
const target = { dataset, endpoint: `${tenant}/sok`, collections: {} };

const runFailingWith = async (error: unknown) => {
  const executions = new InMemoryExecutionStore();
  const service = new IngestionService({
    store: new InMemoryConfigEntryStore(),
    executions,
    backend: { name: 'test', available: true, run: () => Promise.reject(error) },
  });
  const saved = await service.save({
    scope: tenant,
    dataset,
    id: 'nettsider',
    spec: {
      name: 'Nettsidene',
      source: { kind: 'website', sitemap: 'https://www.digdir.no/sitemap.xml' },
      chunking: { minimumLength: 1 },
      schedule: 'none',
    },
    by: 'kari',
    reason: 'Test',
  });
  if (!saved.ok) throw new Error(JSON.stringify(saved.errors));
  const started = await service.execute({ pipeline: saved.value, target, by: 'kari' });
  if (!started.ok) throw new Error(JSON.stringify(started.errors));
  await started.done;
  return executions.get(started.value.id);
};

describe('the error of a run inside the API (issue 1435)', () => {
  it('keeps only the general message on an in-API run whose source error is not a source refusal', async () => {
    for (const error of [
      new Error('password authentication failed for user "kunde_ro" at db.kunde.no'),
      new Error('listing stopped', { cause: new SourceRefused('line 2 is not JSON') }),
      'db.kunde.no is down',
      undefined,
    ])
      expect(await runFailingWith(error), String(error)).toMatchObject({
        status: 'failed',
        error: listingFailedMessage,
      });
  });

  it("stores a source refusal's message on an in-API run after its own lead-in, cut at 500 characters", async () => {
    const quoted = `line 2 is not JSON: ${'x'.repeat(600)}`;
    expect(await runFailingWith(new SourceRefused(quoted))).toMatchObject({
      status: 'failed',
      error: `the source refused the listing, and sending the run back gets the same answer: ${quoted.slice(0, 500)}`,
    });
  });

  it('says an in-API run spent its failure budget with the count alone, never the last cause', async () => {
    const cause = new Error('no route to db.kunde.no');
    expect(await runFailingWith(new FailureBudgetExceeded(['a', 'b'], cause))).toMatchObject({
      status: 'failed',
      error: '2 documents failed to import; stopping the run',
    });
  });
});
