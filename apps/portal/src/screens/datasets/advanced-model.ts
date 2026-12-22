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

const shortName = (name: string, scope: string | undefined) =>
  scope && name.startsWith(`${scope}/`) ? name.slice(scope.length + 1) : name;

const shortNames = ({ aliases = [], scope }: Named) => aliases.map((a) => shortName(a, scope));

/** The names typed, one per line, each once and without the organisation's prefix. */
const namesIn = (text: string, scope: string | undefined) => [
  ...new Set(
    text
      .split('\n')
      .map((line) => shortName(line.trim(), scope))
      .filter(Boolean),
  ),
];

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
  scope: string,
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
    // The API checks the whole name, with the organisation's number in front.
    const line = form.aliases
      .split('\n')
      .findIndex((l) => l.trim() && !valid.test(`${scope}/${shortName(l.trim(), scope)}`));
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

export const aliasesChanged = (
  form: AdvancedForm,
  saved: AdvancedForm,
  scope: string | undefined,
): boolean => {
  const [now, before] = [form, saved].map((f) => namesIn(f.aliases, scope).sort().join('\n'));
  return now !== before;
};

/** The names stored now, less the ones taken away in the form and with the ones added there. */
export const aliasChange = (stored: Named, form: AdvancedForm, saved: AdvancedForm): string[] => {
  const before = namesIn(saved.aliases, stored.scope);
  const after = namesIn(form.aliases, stored.scope);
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
