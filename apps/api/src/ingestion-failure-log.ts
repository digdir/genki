import { codesAlong, codeShape, SourceCheckError } from '@genai/ingest';
import type { ApiLog } from './failure-log.js';
import type { IngestionService } from './ingestion.js';

/** An error's name, codes and fixed reason, never a message, which can name a connection (issue 1435). */
const errorFields = (error: unknown) => {
  const codes = codesAlong(error);
  const name = error instanceof Error ? error.name : typeof error;
  return {
    error: codeShape.test(name) ? name : 'Error',
    ...(codes.length > 0 ? { code: codes.join(' ← ') } : {}),
    ...(error instanceof SourceCheckError ? { reason: error.problem } : {}),
  };
};

export const logFailedIngestion = (ingestion: Pick<IngestionService, 'onFinished'>, log: ApiLog) =>
  ingestion.onFinished((run, error) => {
    if (run.status === 'failed')
      log('ingestion run failed', {
        execution: run.id,
        dataset: run.dataset,
        pipeline: run.pipeline,
        backend: run.backend,
        ...errorFields(error),
      });
  });
