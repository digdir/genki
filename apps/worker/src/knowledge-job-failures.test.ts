import {
  InMemoryJobQueue,
  knowledgeBuildQueue,
  knowledgeIndexQueue,
  knowledgeIngestQueue,
  knowledgeKeys,
  knowledgeSeedQueue,
  queueWork,
  type JobQueue,
  type QueueDefinition,
  type RunJobs,
} from '@genai/jobs';
import {
  CellarListingIncomplete,
  CellarQueryRefused,
  CellarRecordRefused,
  CellarUnavailable,
  ConversionRefused,
  DocumentTooLargeError,
  FileChanged,
  FileGone,
  HttpStatusError,
  IndexFault,
  kudosClient,
  kudosProd,
  verifyKudosFile,
  type KudosFile,
  type KudosRateLimiter,
  markStep,
  PageGone,
  ResponseTooLarge,
  SourceRefused,
  StaleRecord,
} from '@genai/ingest';
import { GateError } from '@genai/kernel';
import { EmbeddingError } from '@genai/port-embedding';
import { GenerationBusy } from '@genai/port-knowledge';
import { describe, expect, it, vi } from 'vitest';
import {
  failureFields,
  failureLineFields,
  KnowledgeJobFailed,
  openWorkerJobs,
  safeFailureFields,
  storedError,
} from './knowledge-jobs.js';

const platformQueue = {
  ...knowledgeSeedQueue,
  name: 'evaluation.run',
} as unknown as QueueDefinition;

const runJobs = () => ({}) as RunJobs;

/** PostgreSQL's error for U+0000 in text, as node-postgres throws it. */
const nulError = () =>
  Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), {
    name: 'error',
    code: '22021',
  });

/** The worker's job queues in memory, with a clock the test moves past each retry delay. */
const workerJobs = async (error: () => Error) => {
  let now = new Date('2026-11-13T10:00:00Z');
  const opened: InMemoryJobQueue[] = [];
  const logged: { msg: string; fields: Record<string, unknown> }[] = [];
  const ran: string[] = [];
  const failing = (queue: string) => async () => {
    ran.push(queue);
    throw error();
  };
  const jobs = await openWorkerJobs<object>({
    platform: { owner: {}, worker: {} },
    knowledge: { owner: {}, writer: {} },
    markerTimeoutMs: 60_000,
    work: [
      queueWork(platformQueue, failing(platformQueue.name)),
      queueWork(knowledgeIngestQueue, failing(knowledgeIngestQueue.name)),
    ],
    knowledgeWork: [
      queueWork(knowledgeSeedQueue, failing(knowledgeSeedQueue.name)),
      queueWork(knowledgeBuildQueue, failing(knowledgeBuildQueue.name)),
      queueWork(knowledgeIndexQueue, failing(knowledgeIndexQueue.name)),
    ],
    open: async () => {
      const queue = new InMemoryJobQueue({ now: () => now, pollMs: 10 });
      opened.push(queue);
      return queue;
    },
    runJobs,
    log: (msg, fields) => logged.push({ msg, fields }),
  });
  return {
    jobs,
    logged,
    ran,
    later: () => {
      now = new Date(now.getTime() + 3_600_000);
    },
    stop: () => Promise.all(opened.map((q) => q.stop())),
  };
};

const seedBatch = {
  tenant: 'platform',
  prefix: '01',
  converter: 'docling',
  version: '2.123.1',
  settings: 'b48834151e40e32998687534cdd32f6cfce37fe3672d96f76c235f50fdff3f6f',
};

const listingJob = { run: 'r-1', tenant: '991825827' };

/** Waits for each attempt's log line, moving the clock past the retry delay after each. */
const attempts = async (w: Awaited<ReturnType<typeof workerJobs>>, count: number) => {
  for (let attempt = 1; attempt <= count; attempt += 1) {
    await vi.waitFor(() => expect(w.logged.length).toBeGreaterThanOrEqual(attempt));
    w.later();
  }
};

describe('failed knowledge jobs', () => {
  it('a knowledge job that fails is logged with its queue and error', async () => {
    const w = await workerJobs(nulError);
    const knowledge = w.jobs.knowledge as JobQueue;
    const id = await knowledge.send(knowledgeSeedQueue, seedBatch);

    await attempts(w, knowledgeSeedQueue.retryLimit + 1);

    const line = (attempt: number, next: string) => ({
      msg: 'a knowledge job failed',
      fields: {
        queue: 'knowledge.seed',
        job: id,
        attempt,
        next,
        step: 'other',
        error: 'error',
        code: '22021',
        message: 'knowledge.seed failed: error (22021)',
      },
    });
    expect(w.logged).toEqual([line(1, 'retry'), line(2, 'retry'), line(3, 'dead letter')]);
    expect(await knowledge.deadLetters(knowledgeSeedQueue)).toHaveLength(1);
    await w.stop();
  });

  it('a source refusal goes to the dead letter without its retries', async () => {
    const w = await workerJobs(() => new SourceRefused('line 2 is not JSON'));
    await w.jobs.platform.send(knowledgeIngestQueue, listingJob);

    await vi.waitFor(async () =>
      expect(await w.jobs.platform.deadLetters(knowledgeIngestQueue)).toMatchObject([
        { error: 'line 2 is not JSON' },
      ]),
    );

    expect(w.ran).toEqual(['knowledge.ingest']);
    expect(w.logged.map((l) => [l.fields.attempt, l.fields.next, l.fields.message])).toEqual([
      [1, 'dead letter', 'line 2 is not JSON'],
    ]);
    await w.stop();
  });

  it('a network failure of a listing is retried', async () => {
    const w = await workerJobs(() =>
      Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }),
    );
    await w.jobs.platform.send(knowledgeIngestQueue, listingJob);

    await attempts(w, knowledgeIngestQueue.retryLimit + 1);

    expect(w.logged.map((l) => [l.fields.attempt, l.fields.next])).toEqual([
      [1, 'retry'],
      [2, 'retry'],
      [3, 'dead letter'],
    ]);
    await w.stop();
  });

  it('the last attempt of a knowledge job without dead letters is logged as followed by nothing', async () => {
    const w = await workerJobs(nulError);
    await w.jobs.knowledge?.send(knowledgeBuildQueue, {
      tenant: 'platform',
      generation: 'g20261113',
      kind: 'vacuum',
    });

    await attempts(w, knowledgeBuildQueue.retryLimit + 1);

    expect(w.logged.map((l) => [l.fields.queue, l.fields.attempt, l.fields.next])).toEqual([
      ['knowledge.build', 1, 'retry'],
      ['knowledge.build', 2, 'none'],
    ]);
    await w.stop();
  });

  it('a failed knowledge job logs no file path or URL', async () => {
    const w = await workerJobs(() =>
      Object.assign(
        new Error(
          "ENOENT: no such file or directory, open '/data/konv-2/permisjon-ola-nordmann.md'",
        ),
        { code: 'ENOENT' },
      ),
    );
    await w.jobs.knowledge?.send(knowledgeSeedQueue, seedBatch);

    await vi.waitFor(() => expect(w.logged).toHaveLength(1));

    expect(w.logged[0]?.fields).toMatchObject({ error: 'Error', code: 'ENOENT' });
    expect(JSON.stringify(w.logged)).not.toMatch(/permisjon|konv-2|\/data/);
    await w.stop();
  });

  it("logs a DoclingFailed's detail in the failed-job log", async () => {
    const w = await workerJobs(
      () =>
        new KnowledgeJobFailed(
          'converting a file of record 44217 failed: DoclingFailed (HTTP 200: status partial_success with errors backend_failure)',
          'DoclingFailed',
          'HTTP 200: status partial_success with errors backend_failure',
        ),
    );
    await w.jobs.knowledge?.send(knowledgeSeedQueue, seedBatch);

    await vi.waitFor(() => expect(w.logged).toHaveLength(1));

    expect(w.logged[0]?.fields).toMatchObject({
      code: 'DoclingFailed',
      detail: 'HTTP 200: status partial_success with errors backend_failure',
    });
    await w.stop();
  });

  it("logs a CELLAR query refusal's query part and CELLAR's message in the failed-job log", async () => {
    const w = await workerJobs(
      () =>
        new CellarQueryRefused(
          'cellar:subjects:REG',
          10_000,
          500,
          'Virtuoso 22023 Error SR353: Sorted TOP clause specifies more then 15000 rows to sort. Only 10000 are allowed.',
        ),
    );
    await w.jobs.knowledge?.send(knowledgeSeedQueue, seedBatch);

    await vi.waitFor(() => expect(w.logged).toHaveLength(1));

    expect(w.logged[0]?.fields).toMatchObject({
      error: 'CellarQueryRefused',
      code: 'SR353',
      detail:
        'cellar:subjects:REG at offset 10000, HTTP 500: Virtuoso 22023 Error SR353: Sorted TOP clause specifies more then 15000 rows to sort. Only 10000 are allowed.',
    });
    await w.stop();
  });

  it("logs no library error's own detail, which can quote a row", async () => {
    // node-postgres puts the failing row's values in `detail`.
    const w = await workerJobs(() =>
      Object.assign(new Error('duplicate key value violates unique constraint'), {
        name: 'error',
        code: '23505',
        detail: 'Key (title)=(Permisjon for Ola Nordmann) already exists.',
      }),
    );
    await w.jobs.knowledge?.send(knowledgeSeedQueue, seedBatch);

    await vi.waitFor(() => expect(w.logged).toHaveLength(1));

    expect(w.logged[0]?.fields).toMatchObject({ code: '23505' });
    expect(JSON.stringify(w.logged)).not.toMatch(/Ola Nordmann|detail/);
    await w.stop();
  });

  it('a failing job outside the knowledge queues is not logged as a knowledge job', async () => {
    const w = await workerJobs(() => new Error('the evaluation failed'));
    await w.jobs.platform.send(platformQueue, seedBatch);
    await w.jobs.knowledge?.send(knowledgeSeedQueue, seedBatch);

    await vi.waitFor(() => expect(w.ran).toContain(platformQueue.name));
    await vi.waitFor(() => expect(w.logged).toHaveLength(1));

    expect(w.logged.map((l) => l.fields.queue)).toEqual(['knowledge.seed']);
    await w.stop();
  });
});

describe('the reason a knowledge job failed (issue 1486)', () => {
  const index = 'knowledge.index';
  const url = 'https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32024R1689';
  const sourceId = 'cellar:3e485e15-11bd-11ef-a251-01aa75ed71a1';

  it('a failed index job logs the step that failed and its reason code', async () => {
    const w = await workerJobs(() =>
      markStep(new HttpStatusError(503, `GET ${url} answered 503`), 'fetch'),
    );
    await w.jobs.knowledge?.send(knowledgeIndexQueue, {
      run: 'run-1',
      tenant: 'platform',
      generation: 'g20261208',
      record: '8',
    });

    await vi.waitFor(() => expect(w.logged).toHaveLength(1));

    expect(w.logged[0]?.fields).toMatchObject({
      queue: 'knowledge.index',
      step: 'fetch',
      error: 'HttpStatusError',
      reason: 'http_status',
      status: 503,
    });
    await w.stop();
  });

  it.each([
    [
      'fetch',
      new HttpStatusError(404, 'not found'),
      { code: 'http_404', reason: 'http_status', status: 404 },
    ],
    ['convert', new ConversionRefused('a.pdf', 'unsupported_type'), { reason: 'unsupported_type' }],
    [
      'chunk',
      new IndexFault('no_stored_parts', 'a parts chunking read a file with no stored parts'),
      { reason: 'no_stored_parts' },
    ],
    [
      'embed',
      new EmbeddingError('rate_limited', 'slow down'),
      { reason: 'embedding', code: 'rate_limited' },
    ],
    [
      'embed',
      new GateError('quota', 'the quota is spent'),
      { reason: 'gate_refused', code: 'quota' },
    ],
    [
      'store',
      Object.assign(new Error('deadlock'), { name: 'error', code: '40P01' }),
      { code: '40P01' },
    ],
    ['fetch', new PageGone('gone'), { reason: 'page_gone' }],
    ['fetch', new FileChanged('changed'), { reason: 'file_changed' }],
    ['fetch', new FileGone('gone'), { reason: 'file_gone' }],
    ['fetch', new CellarUnavailable('down'), { reason: 'cellar_unavailable' }],
    ['fetch', new CellarListingIncomplete('short'), { reason: 'cellar_listing_incomplete' }],
    ['fetch', Object.assign(new Error('x'), { name: 'AbortError' }), { reason: 'aborted' }],
    ['store', new GenerationBusy('g-1'), { reason: 'generation_busy' }],
    ['store', new StaleRecord('stale'), { reason: 'stale_record' }],
    ['store', new IndexFault('record_not_in_dataset', 'x'), { reason: 'record_not_in_dataset' }],
  ] as const)('a failure in %s logs that step and its reason', (step, error, reason) => {
    expect(failureFields(index, markStep(error, step))).toEqual({
      step,
      error: error.name,
      ...reason,
    });
  });

  it('a refusal caused by an HTTP answer still logs its status', () => {
    const cause = new HttpStatusError(403, 'refused');
    expect(failureFields(index, new SourceRefused('refused', { cause }))).toMatchObject({
      reason: 'http_status',
      status: 403,
    });
  });

  it('a CELLAR query refusal logs the reason cellar_query_refused', () => {
    const refused = new CellarQueryRefused('cellar:subjects:REG', 0, 400, 'Error SP030: bad');
    expect(failureFields(index, refused)).toMatchObject({ reason: 'cellar_query_refused' });
  });

  it('a refused cellar record logs the reason cellar_record_refused and the field that is wrong, never its value', () => {
    const refused = markStep(new CellarRecordRefused('its celex is not a CELEX number'), 'fetch');
    const line = failureFields(index, refused);
    expect(line).toEqual({
      step: 'fetch',
      error: 'CellarRecordRefused',
      reason: 'cellar_record_refused',
      detail: 'its celex is not a CELEX number',
    });
    expect(JSON.stringify(line)).not.toContain('record is not a cellar document');
  });

  it('an unknown error logs only its name and code, with the step other', () => {
    const error = Object.assign(new Error(`could not read ${url}`), { code: 'EWHATEVER' });
    expect(failureFields(index, error)).toEqual({
      step: 'other',
      error: 'Error',
      code: 'EWHATEVER',
    });
  });

  it('a failed convert job logs step convert, and a failed ingest job logs step fetch', () => {
    expect(failureFields('knowledge.convert', new Error('x')).step).toBe('convert');
    expect(failureFields('knowledge.ingest', new Error('x')).step).toBe('fetch');
    expect(failureFields('knowledge.ingest', markStep(new Error('x'), 'convert')).step).toBe(
      'convert',
    );
  });

  it('an error that is too large logs its limit and measured size', () => {
    expect(
      failureFields(
        index,
        markStep(new ResponseTooLarge(`${url} is too large`, { limit: 1000, size: 1001 }), 'fetch'),
      ),
    ).toMatchObject({ reason: 'too_large', limit: 1000, size: 1001 });
    expect(
      failureFields(
        index,
        markStep(new DocumentTooLargeError('permisjon.pdf', 5000, 7000), 'convert'),
      ),
    ).toMatchObject({ reason: 'too_large', limit: 5000, size: 7000 });
  });

  it('a message, URL, source id or document text put in an error never reaches the failure line', async () => {
    const text = 'Permisjon for Ola Nordmann';
    const errors = [
      new HttpStatusError(500, `${url} ${sourceId} ${text}`),
      new ResponseTooLarge(`${url} ${sourceId}`, { limit: 1, size: 2 }),
      new DocumentTooLargeError(`${sourceId}-${text}.pdf`, 1, 2),
      new ConversionRefused(`${sourceId}-${text}.pdf`, 'too_large'),
      new EmbeddingError('bad_request', text),
      new GateError('shape', `${sourceId} ${text}`),
      Object.assign(new Error(`${url} ${sourceId} ${text}`), { url, sourceId, text }),
    ];
    for (const error of errors) {
      const line = JSON.stringify(failureFields(index, markStep(error, 'fetch')));
      expect(line).not.toMatch(/eur-lex|cellar:|Ola Nordmann|Permisjon/);
    }
    const w = await workerJobs(() => errors[0] as Error);
    await w.jobs.knowledge?.send(knowledgeSeedQueue, seedBatch);
    await vi.waitFor(() => expect(w.logged).toHaveLength(1));
    expect(JSON.stringify(w.logged)).not.toMatch(/eur-lex|cellar:|Ola Nordmann/);
    await w.stop();
  });

  it('a field outside the allowlist never reaches the failure line', () => {
    expect(
      safeFailureFields({
        queue: index,
        step: 'fetch',
        status: 500,
        url,
        message: 'boom',
        sourceId,
        // A value that is not text or a number is dropped too.
        reason: { text: 'Ola Nordmann' },
      }),
    ).toEqual({ queue: index, step: 'fetch', status: 500 });
    expect(failureLineFields).toEqual([
      'queue',
      'job',
      'attempt',
      'next',
      'step',
      'error',
      'code',
      'reason',
      'status',
      'limit',
      'size',
      'detail',
    ]);
  });
});

/** Node's error for a folder source's file that is gone, as `readFile` throws it. */
const enoent = (path: string) =>
  Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), {
    errno: -2,
    code: 'ENOENT',
    syscall: 'open',
    path,
  });

/** A Kudos client whose every request is answered with HTTP 503, giving up at once. */
const kudosDown = () =>
  kudosClient({
    profile: { ...kudosProd, retryDelaysMs: [] },
    fetch: async () => new Response('down', { status: 503 }),
    limiter: { take: async () => {}, pause: () => {} } as unknown as KudosRateLimiter,
  });

/** The knowledge queues in memory, with an index handler that throws the error its record names. */
const indexFailing = async (errors: Record<string, () => Promise<unknown>>) => {
  const opened: InMemoryJobQueue[] = [];
  const logged: { msg: string; fields: Record<string, unknown> }[] = [];
  // Each reading of the clock is an hour on, so every retry is due at once.
  let at = Date.parse('2026-12-21T10:00:00Z');
  const jobs = await openWorkerJobs<object>({
    platform: { owner: {}, worker: {} },
    knowledge: { owner: {}, writer: {} },
    markerTimeoutMs: 60_000,
    work: [],
    knowledgeWork: [
      queueWork(knowledgeIndexQueue, async (job) => {
        throw await (errors[job.data.record] as () => Promise<unknown>)();
      }),
    ],
    open: async () => {
      const queue = new InMemoryJobQueue({ now: () => new Date((at += 3_600_000)), pollMs: 10 });
      opened.push(queue);
      return queue;
    },
    runJobs,
    log: (msg, fields) => logged.push({ msg, fields }),
  });
  const knowledge = jobs.knowledge as JobQueue;
  for (const record of Object.keys(errors))
    await knowledge.send(
      knowledgeIndexQueue,
      { run: 'run-1', tenant: '991825827', generation: 'g-1', record },
      { key: knowledgeKeys.index('g-1', record) },
    );
  return { knowledge, logged, stop: () => Promise.all(opened.map((q) => q.stop())) };
};

describe('the error a failed knowledge job stores (issue 552)', () => {
  const folderPath = '/data/konv-2/report.md';
  const kudosPath = '/api/v1/dokument/2f6c?secret=x';

  it('a failed knowledge job stores no file path or URL in its error', async () => {
    const w = await indexFailing({
      '4711': async () => enoent(folderPath),
      '4712': async () => new Error(`Kudos answered HTTP 503 for https://kudos.dfo.no${kudosPath}`),
    });
    await vi.waitFor(
      async () => expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(2),
      { timeout: 5_000 },
    );
    const stored = Object.fromEntries(
      (await w.knowledge.deadLetters(knowledgeIndexQueue)).map((dead) => [
        (dead.data as { record: string }).record,
        dead.error ?? '',
      ]),
    );
    expect(stored['4711']).toMatch(/record 4711/);
    expect(stored['4711']).toMatch(/ENOENT/);
    expect(stored['4712']).toMatch(/record 4712/);
    for (const error of Object.values(stored)) {
      expect(error).not.toContain('/data/konv-2');
      expect(error).not.toContain('report.md');
      expect(error).not.toContain('/api/v1/dokument');
      expect(error).not.toContain('https://');
    }
    // The failed-job log names the stored message.
    const last = w.logged.filter((line) => line.fields.next === 'dead letter');
    expect(last.map((line) => line.fields.message).sort()).toEqual(Object.values(stored).sort());
    await w.stop();
  });

  it('a Kudos error is stored with its status and host, not as Error', async () => {
    const w = await indexFailing({
      '4713': () =>
        kudosDown()
          .page(3)
          .catch((error: unknown) => error),
    });
    await vi.waitFor(async () =>
      expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(1),
    );
    const [dead] = await w.knowledge.deadLetters(knowledgeIndexQueue);
    expect(dead?.error).toMatch(/record 4713/);
    expect(dead?.error).toMatch(/503/);
    expect(dead?.error).toContain('kudos.dfo.no');
    expect(dead?.error).not.toMatch(/: Error$/);
    expect(dead?.error).not.toContain('/api/');
    expect(dead?.error).not.toContain('page=');
    await w.stop();
  });

  it('a Kudos file that does not match its sha256 is stored with a code, not as Error', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.7 not the listed file');
    const w = await indexFailing({
      '4714': async () => {
        try {
          verifyKudosFile(
            { url: `https://kudos.dfo.no${kudosPath}`, sha256: '0'.repeat(64) } as KudosFile,
            bytes,
            'direct',
          );
        } catch (error) {
          return error;
        }
        throw new Error('the file was accepted');
      },
    });
    await vi.waitFor(async () =>
      expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(1),
    );
    const [dead] = await w.knowledge.deadLetters(knowledgeIndexQueue);
    expect(dead?.error).toMatch(/record 4714/);
    expect(dead?.error).toContain('sha256_mismatch');
    expect(dead?.error).not.toContain('/api/');
    await w.stop();
  });

  it('a refusal safe to show keeps its message, so the run can show it', async () => {
    const refusal = new CellarQueryRefused('cellar:subjects:REG', 10_000, 500, 'Virtuoso SR353');
    const w = await indexFailing({ '4715': async () => refusal });
    await vi.waitFor(async () =>
      expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(1),
    );
    const [dead] = await w.knowledge.deadLetters(knowledgeIndexQueue);
    expect(dead?.error).toBe(refusal.message);
    await w.stop();
  });

  it("a convert job's stored error keeps the code its convert error built", () => {
    const code = 'TypeError ← UND_ERR_CONNECT_TIMEOUT';
    const stored = storedError(
      'knowledge.convert',
      { record: '7' },
      new KnowledgeJobFailed(`converting a file of record 7 failed: ${code}`, code),
    );
    expect((stored as { code?: unknown }).code).toBe(code);
    expect(stored).toBeInstanceOf(KnowledgeJobFailed);
  });

  it('a knowledge job that times out is logged and stored as TimeoutError', async () => {
    const w = await indexFailing({
      '4716': async () => new DOMException(`fetch of ${folderPath} timed out`, 'TimeoutError'),
    });
    await vi.waitFor(async () =>
      expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(1),
    );
    const [dead] = await w.knowledge.deadLetters(knowledgeIndexQueue);
    expect(dead?.error).toMatch(/record 4716/);
    expect(dead?.error).toContain('TimeoutError');
    expect(dead?.error).not.toContain(folderPath);
    const last = w.logged.find((line) => line.fields.next === 'dead letter');
    expect(last?.fields.message).toBe(dead?.error);
    const stored = storedError(
      'knowledge.index',
      { record: '4716' },
      new DOMException('x', 'TimeoutError'),
    );
    expect((stored as { code?: unknown }).code).toBe('TimeoutError');
    await w.stop();
  });

  it('a fault on the index path is stored with its reason, not as just Error', async () => {
    const w = await indexFailing({
      '4717': async () => new IndexFault('outside_folder', `${folderPath} is outside the folder`),
    });
    await vi.waitFor(async () =>
      expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(1),
    );
    const [dead] = await w.knowledge.deadLetters(knowledgeIndexQueue);
    expect(dead?.error).toMatch(/record 4717/);
    expect(dead?.error).toContain('outside_folder');
    expect(dead?.error).not.toContain(folderPath);
    await w.stop();
  });

  it('a refusal safe to show is stored without its cause', () => {
    const refusal = new CellarQueryRefused('cellar:subjects:REG', 10_000, 500, 'Virtuoso SR353');
    Object.assign(refusal, { cause: enoent(folderPath) });
    const stored = storedError('knowledge.index', { record: '4718' }, refusal);
    expect(stored).toBeInstanceOf(CellarQueryRefused);
    expect((stored as Error).message).toBe(refusal.message);
    expect(stored).not.toHaveProperty('cause');
    expect(JSON.stringify(stored, Object.getOwnPropertyNames(stored))).not.toContain(folderPath);
  });

  it("an HTTP status error is stored with its code and the host it came from, never the URL's path", async () => {
    const refusal = new HttpStatusError(
      503,
      `Website answered HTTP 503 for https://www.example.no${kudosPath}`,
      undefined,
      undefined,
      `https://www.example.no${kudosPath}`,
    );
    const w = await indexFailing({ '4719': async () => refusal });
    await vi.waitFor(async () =>
      expect(await w.knowledge.deadLetters(knowledgeIndexQueue)).toHaveLength(1),
    );
    const [dead] = await w.knowledge.deadLetters(knowledgeIndexQueue);
    expect(dead?.error).toMatch(/record 4719/);
    expect(dead?.error).toContain('http_503');
    expect(dead?.error).toContain('HTTP 503 from www.example.no');
    expect(dead?.error).not.toContain('/api/');
    await w.stop();
  });
});
