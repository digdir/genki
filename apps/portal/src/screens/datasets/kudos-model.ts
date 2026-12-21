import type { KudosSource } from '../../api/datasets';
import { ApiError } from '../../api/error';
import type { T } from '../../i18n';
import { lines } from './live-model';

export type KudosDate = 'since' | 'until';
export type KudosField = 'types' | KudosDate | 'orgs' | 'documents';
export const kudosFields: KudosField[] = ['types', 'since', 'until', 'orgs', 'documents'];

/** The slice as typed: a date is empty when not set, and a list has one entry per line. */
export interface KudosForm {
  types: string[];
  since: string;
  until: string;
  orgs: string;
  documents: string;
  /** Dates left half typed, which a date field reports as empty. */
  incomplete: KudosDate[];
  /** The owner set the start date, so the form neither clears it nor fills it in. */
  ownSince?: true;
}

export type KudosProblems = Partial<Record<KudosField, string>>;

const defaultSince = '2020-01-01';

export const blankKudos: KudosForm = {
  types: [],
  since: defaultSince,
  until: '',
  orgs: '',
  documents: '',
  incomplete: [],
};

export const kudosFormOf = (source: KudosSource | undefined): KudosForm => ({
  types: source?.types ?? [],
  since: source?.since ?? '',
  until: source?.until ?? '',
  orgs: (source?.orgs ?? []).join('\n'),
  documents: (source?.documents ?? []).join('\n'),
  incomplete: [],
});

export const kudosSourceOf = (form: KudosForm, stored?: KudosSource): KudosSource => {
  const rest = Object.fromEntries(
    Object.entries(stored ?? {}).filter(([key]) => !kudosFields.includes(key as KudosField)),
  );
  const orgs = lines(form.orgs);
  const documents = lines(form.documents);
  return {
    ...rest,
    kind: 'kudos',
    types: form.types,
    ...(form.since ? { since: form.since } : {}),
    ...(form.until ? { until: form.until } : {}),
    ...(orgs.length ? { orgs } : {}),
    ...(documents.length ? { documents } : {}),
  };
};

/** What the owner changed, on top of the slice as stored now, which another save may have widened. */
export const editedKudos = (
  form: KudosForm,
  saved: KudosForm,
  stored: KudosSource,
): KudosSource => {
  const same = kudosFields.filter(
    (field) => JSON.stringify(form[field]) === JSON.stringify(saved[field]),
  );
  if (same.length === kudosFields.length) return stored;
  const now = kudosFormOf(stored);
  const kept = Object.fromEntries(same.map((field) => [field, now[field]]));
  return kudosSourceOf({ ...form, ...kept }, stored);
};

/** The form's own start date would leave older named documents out, so it goes while any are named. */
export const withDocuments = (form: KudosForm, documents: string): KudosForm => ({
  ...form,
  documents,
  ...(form.ownSince ? {} : { since: documents.trim() ? '' : defaultSince }),
});

export const kudosFieldId = (prefix: string, field: KudosField) => `${prefix}-${field}`;

/** The form with its half-typed dates read from the page: Enter sends a form no field has left. */
export const withHalfTyped = (form: KudosForm, prefix: string): KudosForm => ({
  ...form,
  incomplete: (['since', 'until'] as const).filter((field) => {
    const input = document.getElementById(kudosFieldId(prefix, field));
    return input instanceof HTMLInputElement && input.validity.badInput;
  }),
});

export const isLimited = (form: KudosForm, field: KudosField) => form[field].length > 0;

export const withoutProblem = (problems: KudosProblems, field: KudosField): KudosProblems =>
  Object.fromEntries(Object.entries(problems).filter(([key]) => key !== field));

/** The line a list's entry stands on in the text field, where blank lines count too. */
const lineOf = (text: string, index: number) =>
  text.split('\n').flatMap((line, i) => (line.trim() ? [i + 1] : []))[index];

const slicePath = /^(?:spec\.)?source\.(types|since|until|orgs|documents)(?:\.(\d+))?$/;

/** The API's refusal of a slice, in its own words, by field and by line in a list. */
export const kudosRefusal = (t: T, error: unknown, form: KudosForm): KudosProblems => {
  const problems: KudosProblems = {};
  for (const { path, message } of (error instanceof ApiError && error.problem?.errors) || []) {
    const [, name, index] = slicePath.exec(path) ?? [];
    if (!name) continue;
    const field = name as KudosField;
    const line =
      index !== undefined && (field === 'orgs' || field === 'documents')
        ? lineOf(form[field], Number(index))
        : undefined;
    const text = line ? t('datasets.lineProblem', { line, problem: message }) : message;
    problems[field] = problems[field] ? `${problems[field]} ${text}` : text;
  }
  return problems;
};

export const refusalWords = (problems: KudosProblems) => Object.values(problems).join(' ');
