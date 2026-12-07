/** A refusal safe to show the organisation; its own `sourceRefusal` field survives JSON (issue 1408). */
export class SourceRefused extends Error {
  override name = 'SourceRefused';
  readonly sourceRefusal = true;
}
