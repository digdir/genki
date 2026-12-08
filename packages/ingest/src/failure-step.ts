import type { DocumentConverter } from './converter.js';

/** The step of a knowledge job an error was thrown in, for the failed-job log (issue 1486). */
export const failureSteps = ['fetch', 'convert', 'chunk', 'embed', 'store', 'other'] as const;
export type FailureStep = (typeof failureSteps)[number];

/** Beside the error, not on it, so pg-boss stores the same job output. */
const steps = new WeakMap<object, FailureStep>();

/** The step an error was marked with, or nothing when no step marked it. */
export const failedStep = (error: unknown): FailureStep | undefined =>
  typeof error === 'object' && error !== null ? steps.get(error) : undefined;

/** Marks an error with its step and answers it; the innermost step's mark wins. */
export const markStep = <E>(error: E, step: FailureStep): E => {
  if (typeof error === 'object' && error !== null && !steps.has(error)) steps.set(error, step);
  return error;
};

/** Runs one step of a knowledge job, marking what it throws with that step. */
export const inStep = async <T>(step: FailureStep, run: () => Promise<T> | T): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    throw markStep(error, step);
  }
};

/** A converter whose errors are marked with the step convert. */
export const convertingStep = (converter: DocumentConverter): DocumentConverter => {
  const { stored, html } = converter;
  return {
    ...converter,
    convert: (file) => inStep('convert', () => converter.convert(file)),
    ...(stored ? { stored: (file) => inStep('convert', () => stored.call(converter, file)) } : {}),
    ...(html ? { html: (file) => inStep('convert', () => html.call(converter, file)) } : {}),
  };
};

/** Why an index job stopped on a fault genki itself found, as a fixed code (issue 1486). */
export type IndexFaultReason =
  | 'record_not_in_dataset'
  | 'no_stored_parts'
  | 'no_vector'
  | 'not_parquet_row'
  | 'outside_folder'
  | 'outside_dataset';

/** A fault on the index path; it keeps the name Error, so a record's stored reason is unchanged. */
export class IndexFault extends Error {
  constructor(
    readonly reason: IndexFaultReason,
    message: string,
  ) {
    super(message);
  }
}
