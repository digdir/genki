/**
 * A refusal a source knows is safe to show the organisation, such as CELLAR refusing a query (issue
 * 1408): asking again gets the same answer, and its message names only the query and the source's
 * public text. The own field `sourceRefusal` survives storing the error as JSON, as pg-boss does on
 * a dead letter, where `instanceof` does not; the reconciler reads only that field.
 */
export class SourceRefused extends Error {
  override name = 'SourceRefused';
  readonly sourceRefusal = true;
}
