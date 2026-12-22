import type { UiSchema } from '@genai/schema-forms';
import type { DatasetView, PipelineView } from '../../api/datasets';
import { ApiError } from '../../api/error';
import type { T } from '../../i18n';

/** The settings under Avansert, as typed (issue 1439). */
export interface AdvancedForm {
  /** Failed documents before a run stops; empty is the API's default. */
  failures: string;
  /** One name per line, without the organisation's prefix. */
  aliases: string;
}

export type AdvancedProblems = Partial<Record<keyof AdvancedForm, string>>;

type Named = Pick<DatasetView, 'aliases' | 'scope'>;

const linesOf = (text: string) => [
  ...new Set(
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  ),
];

const shortNames = ({ aliases = [], scope }: Named) =>
  aliases.map((a) => (scope && a.startsWith(`${scope}/`) ? a.slice(scope.length + 1) : a));

export const advancedOf = (view: Named, pipeline: PipelineView | undefined): AdvancedForm => {
  const failures = pipeline?.spec.maxDocumentFailures;
  return {
    failures: typeof failures === 'number' ? String(failures) : '',
    aliases: shortNames(view).join('\n'),
  };
};

export const failuresMax = (schema: UiSchema | undefined) =>
  schema?.properties?.maxDocumentFailures?.maximum ?? 100_000;

export const advancedProblems = (
  t: T,
  form: AdvancedForm,
  saved: AdvancedForm,
  schema: UiSchema | undefined,
): AdvancedProblems => {
  const problems: AdvancedProblems = {};
  const typed = form.failures.trim();
  const max = failuresMax(schema);
  if (typed && !(/^\d+$/.test(typed) && Number(typed) >= 1 && Number(typed) <= max))
    problems.failures = t('datasets.failuresProblem', { max });
  const items = schema?.properties?.aliases?.items;
  const pattern = items && !Array.isArray(items) ? items.pattern : undefined;
  if (form.aliases !== saved.aliases && pattern) {
    const valid = new RegExp(pattern);
    const line = form.aliases.split('\n').findIndex((l) => l.trim() && !valid.test(l.trim()));
    if (line >= 0) problems.aliases = t('datasets.aliasProblem', { line: line + 1 });
  }
  return problems;
};

/** The stored spec with the typed limit; an emptied one is left out, so the API sets its default. */
export const withFailures = (
  spec: PipelineView['spec'],
  form: AdvancedForm,
  saved: AdvancedForm,
): PipelineView['spec'] => {
  const typed = form.failures.trim();
  if (typed === saved.failures) return spec;
  const next = { ...spec };
  delete next.maxDocumentFailures;
  return { ...next, ...(typed ? { maxDocumentFailures: Number(typed) } : {}) };
};

/** The names stored now, less the ones taken away in the form and with the ones added there. */
export const aliasChange = (stored: Named, form: AdvancedForm, saved: AdvancedForm): string[] => {
  const before = linesOf(saved.aliases);
  const after = linesOf(form.aliases);
  const kept = shortNames(stored).filter((a) => !before.includes(a) || after.includes(a));
  return [...new Set([...kept, ...after.filter((a) => !before.includes(a))])];
};

const aliasPath = /(?:^|\.)aliases(?:\.\d+)?$/;

/** The API's refusal of a name, in its own words; it names both datasets that hold a taken one. */
export const advancedRefusal = (error: unknown): AdvancedProblems => {
  const messages = ((error instanceof ApiError && error.problem?.errors) || [])
    .filter(({ path }) => aliasPath.test(path))
    .map(({ message }) => message);
  return messages.length > 0 ? { aliases: [...new Set(messages)].join(' ') } : {};
};

/** The error without the refusals shown at a field here, or undefined when none is left. */
export const besidesAdvanced = (error: unknown): unknown => {
  if (!(error instanceof ApiError) || !error.problem?.errors?.length) return error;
  const rest = error.problem.errors.filter(({ path }) => !aliasPath.test(path));
  return rest.length > 0
    ? new ApiError(error.status, { ...error.problem, errors: rest }, error.retryAfter)
    : undefined;
};
