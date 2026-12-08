import type { DocumentConverter } from './converter.js';

/**
 * The step of a knowledge job an error was thrown in, for the failed-job log (issue 1486):
 * `other` when no step marked it.
 */
export const failureSteps = ['fetch', 'convert', 'chunk', 'embed', 'store', 'other'] as const;
export type FailureStep = (typeof failureSteps)[number];

/**
 * Kept beside the error, not on it: pg-boss stores a thrown error's own enumerable properties as
 * the job's output, and that output stays as it was.
 */
const steps = new WeakMap<object, FailureStep>();

/** The step an error was marked with, or nothing when no step marked it. */
export const failedStep = (error: unknown): FailureStep | undefined =>
  typeof error === 'object' && error !== null ? steps.get(error) : undefined;

/**
 * Marks an error with the step it was thrown in and answers it, its class unchanged. The innermost
 * step wins: an error a step already marked keeps its mark, so a converter's error inside a fetch
 * names convert.
 */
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
