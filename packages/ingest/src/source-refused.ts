/** A refusal safe to show; its own `sourceRefusal` field survives JSON, but is not read from a `cause` (issue 1408). */
export class SourceRefused extends Error {
  override name = 'SourceRefused';
  readonly sourceRefusal = true;
}

export const listingFailedMessage =
  'listing the source failed after its retries; send the run back once the source answers';

/** The most of a source refusal's message a run's error keeps. */
const refusalChars = 500;

const sourceRefusedMessage = (message: string) =>
  `the source refused the listing, and sending the run back gets the same answer: ${Array.from(message).slice(0, refusalChars).join('')}`;

/** Whether a thrown error, or its stored JSON, is marked as a source refusal. */
export const isSourceRefusal = (error: unknown): error is { message: string } => {
  const { sourceRefusal, message } = (error ?? {}) as Record<string, unknown>;
  return sourceRefusal === true && typeof message === 'string';
};

/** A failed run's error: only a marked source refusal's own text is shown (issues 1408 and 1435). */
export const listingErrorMessage = (error: unknown): string =>
  isSourceRefusal(error) ? sourceRefusedMessage(error.message) : listingFailedMessage;
