/** A refusal safe to show; its own `sourceRefusal` field survives JSON, but is not read from a `cause` (issue 1408). */
export class SourceRefused extends Error {
  override name = 'SourceRefused';
  readonly sourceRefusal = true;
}
