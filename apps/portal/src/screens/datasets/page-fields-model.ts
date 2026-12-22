import { ApiError } from '../../api/error';
import type { PageFieldSource, PipelineSource } from '../../api/datasets';
import type { T } from '../../i18n';

/** The three ways a page gives a field: a meta tag, a printed label and a CSS selector (issue 1438). */
export const pageFieldKinds = ['meta', 'labels', 'select'] as const;
export type PageFieldKind = (typeof pageFieldKinds)[number];

/** One row as typed; a meta tag is its own field name, so its `from` stays empty. */
export interface PageFieldRow {
  name: string;
  from: string;
}
export type PageFieldsForm = Record<PageFieldKind, PageFieldRow[]>;

/** Why a row or a whole list was refused, by `rowProblemKey` or by list. */
export type PageFieldProblems = Record<string, string>;
export const rowProblemKey = (kind: PageFieldKind, row: number, part: keyof PageFieldRow) =>
  `${kind}.${row}.${part}`;

export const blankPageFields: PageFieldsForm = { meta: [], labels: [], select: [] };

const rowsOf = (map: Record<string, string> | undefined): PageFieldRow[] =>
  Object.entries(map ?? {}).map(([name, from]) => ({ name, from }));

const rowsIn = (source: PageFieldSource): PageFieldsForm => ({
  meta: (source.meta ?? []).map((name) => ({ name, from: '' })),
  labels: rowsOf(source.labels),
  select: rowsOf(source.select),
});

export const pageFieldsOf = (source: PipelineSource | undefined): PageFieldsForm =>
  source?.kind === 'website' || source?.kind === 'upload' ? rowsIn(source) : blankPageFields;

/** The rows sent, trimmed, each with its place in the form; a row left empty is not sent. */
const sentRows = (form: PageFieldsForm, kind: PageFieldKind) =>
  form[kind].flatMap(({ name, from }, row) => {
    const sent = { row, name: name.trim(), from: from.trim() };
    return sent.name || sent.from ? [sent] : [];
  });

export const fieldNamesOf = (form: PageFieldsForm): string[] => [
  ...new Set(pageFieldKinds.flatMap((kind) => sentRows(form, kind).map(({ name }) => name))),
];

/** The owner's rows over the stored ones: a row the owner left alone is as stored now, and another save's stays. */
const mergedRows = (stored: PageFieldRow[], saved: PageFieldRow[], form: PageFieldRow[]) => {
  const named = (rows: PageFieldRow[], name: string) => rows.find((r) => r.name.trim() === name);
  const own = form.flatMap(({ name, from }) => {
    if (named(saved, name)?.from !== from) return [{ name, from }];
    const now = named(stored, name);
    return now ? [now] : [];
  });
  const theirs = stored.filter(
    ({ name }) => !named(saved, name.trim()) && !named(form, name.trim()),
  );
  return [...own, ...theirs];
};

/** The source with the owner's changes to its lists; a list left alone goes back as `source` has it. */
export const withPageFields = <S extends PageFieldSource>(
  source: S,
  form: PageFieldsForm,
  saved: PageFieldsForm = blankPageFields,
): S => {
  const next: S = { ...source };
  const stored = rowsIn(source);
  const emptied = new Set<string>();
  for (const kind of pageFieldKinds) {
    const before = sentRows(saved, kind);
    const typed = sentRows(form, kind);
    if (JSON.stringify(typed) === JSON.stringify(before)) continue;
    const rows = mergedRows(stored[kind], before, typed);
    if (rows.length === 0) emptied.add(kind);
    else if (kind === 'meta') next.meta = rows.map(({ name }) => name);
    else next[kind] = Object.fromEntries(rows.map(({ name, from }) => [name, from]));
  }
  return Object.fromEntries(Object.entries(next).filter(([key]) => !emptied.has(key))) as S;
};

/** What JSON cannot carry to the API: a field without a name, or one named twice in the same list. */
export const unsendable = (t: T, form: PageFieldsForm): PageFieldProblems => {
  const problems: PageFieldProblems = {};
  for (const kind of ['labels', 'select'] as const) {
    const names = new Set<string>();
    for (const { row, name } of sentRows(form, kind)) {
      if (!name) problems[rowProblemKey(kind, row, 'name')] = t('datasets.pageFieldNameless');
      else if (names.has(name))
        problems[rowProblemKey(kind, row, 'name')] = t('datasets.pageFieldTwice', { name });
      names.add(name);
    }
  }
  return problems;
};

const fieldPath = /^(?:spec\.)?source\.(meta|labels|select)(?:\.([\s\S]*))?$/;

/** The API's refusal of the page fields, in its own words, on the rows it is about; it counts meta tags as sent. */
export const pageFieldRefusal = (
  error: unknown,
  form: PageFieldsForm,
  sentMeta: PageFieldRow[] = sentRows(form, 'meta'),
): PageFieldProblems => {
  const problems: PageFieldProblems = {};
  const add = (key: string, text: string) => {
    problems[key] = problems[key] ? `${problems[key]} ${text}` : text;
  };
  for (const { path, message } of (error instanceof ApiError && error.problem?.errors) || []) {
    const [, list, place] = fieldPath.exec(path) ?? [];
    if (!list) continue;
    const kind = list as PageFieldKind;
    const rows = sentRows(form, kind);
    const named = kind === 'meta' ? sentMeta[Number(place)]?.name : place;
    const at = kind === 'meta' ? rows[Number(place)] : undefined;
    const hit = at && at.name === named ? at : rows.find(({ name }) => name === named);
    // The API starts a refusal of the name itself with the name; any other is about the value.
    const part = kind === 'meta' || message.startsWith(`${place}: `) ? 'name' : 'from';
    add(hit ? rowProblemKey(kind, hit.row, part) : kind, message);
  }
  return problems;
};

/** The error without what the rows show, with paths from the source; undefined when nothing is left. */
export const besidesPageFields = (error: unknown): unknown => {
  const errors = (error instanceof ApiError && error.problem?.errors) || [];
  if (!(error instanceof ApiError) || !error.problem || errors.length === 0) return error;
  const rest = errors
    .filter(({ path }) => !fieldPath.test(path))
    .map((e) => ({ ...e, path: e.path.replace(/^spec\./, '') }));
  return rest.length > 0
    ? new ApiError(error.status, { ...error.problem, errors: rest }, error.retryAfter)
    : undefined;
};

export const pageFieldWords = (problems: PageFieldProblems) => Object.values(problems).join(' ');
