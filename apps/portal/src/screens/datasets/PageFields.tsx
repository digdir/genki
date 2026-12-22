import {
  Alert,
  Button,
  Field,
  Fieldset,
  Heading,
  Label,
  Link,
  Paragraph,
  Select,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useEffect, useRef, useState } from 'react';
import type { SourcePreview } from '../../api/datasets';
import type { AsyncState } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import { readFailureText } from './live-model';
import {
  besidesPageFields,
  fieldNamesOf,
  pageFieldKinds,
  pageFieldRefusal,
  rowProblemKey,
  unsendable,
  type PageFieldKind,
  type PageFieldProblems,
  type PageFieldRow,
  type PageFieldsForm,
} from './page-fields-model';

const words: Record<
  PageFieldKind,
  { legend: PlainKey; help: PlainKey; name: PlainKey; from?: PlainKey; add: PlainKey }
> = {
  meta: {
    legend: 'datasets.pageMeta',
    help: 'datasets.pageMetaHelp',
    name: 'datasets.pageMetaName',
    add: 'datasets.pageMetaAdd',
  },
  labels: {
    legend: 'datasets.pageLabels',
    help: 'datasets.pageLabelsHelp',
    name: 'datasets.pageFieldName',
    from: 'datasets.pageLabel',
    add: 'datasets.pageLabelsAdd',
  },
  select: {
    legend: 'datasets.pageSelect',
    help: 'datasets.pageSelectHelp',
    name: 'datasets.pageFieldName',
    from: 'datasets.pageSelector',
    add: 'datasets.pageSelectAdd',
  },
};

/** The fields a website or upload source reads from each HTML page, and a page to try them on (issue 1438). */
export const PageFields = ({
  id,
  source,
  value,
  problems,
  saved = false,
  uploads,
  onRetryUploads,
  tryNote,
  className,
  onChange,
  onProblems,
  onTry,
}: {
  /** Prefix of the fields' ids. */
  id: string;
  /** Where the pages come from, as typed: what was read elsewhere is not shown for it. */
  source: string;
  value: PageFieldsForm;
  problems: PageFieldProblems;
  /** The source has pages already read, so a change says when it reaches them. */
  saved?: boolean;
  /** An upload source's HTML files; left out, the page is a web address. */
  uploads?: AsyncState<string[]>;
  onRetryUploads?: () => void;
  tryNote?: string;
  className?: string;
  onChange: (value: PageFieldsForm) => void;
  onProblems: (problems: PageFieldProblems) => void;
  /** Reads a page through the API, or undefined when the rest of the form must be filled in first. */
  onTry: (page: string) => Promise<SourcePreview | undefined>;
}) => {
  const t = useT();
  const [page, setPage] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const [result, setResult] = useState<SourcePreview>();
  const [failure, setFailure] = useState('');
  const [reading, setReading] = useState(false);
  // A result read before the last change says nothing about the fields now shown.
  const change = useRef(0);
  const clear = () => {
    change.current += 1;
    setResult(undefined);
    setFailure('');
  };
  const shown = JSON.stringify(value);
  useEffect(clear, [source, shown]);
  useEffect(() => {
    setPages([]);
    setPage((p) => (pages.includes(p) ? '' : p));
  }, [source]);

  const setRows = (kind: PageFieldKind, rows: PageFieldRow[]) => {
    onProblems({});
    onChange({ ...value, [kind]: rows });
  };
  const focus = (target: string) => setTimeout(() => document.getElementById(target)?.focus(), 0);
  const rowId = (kind: PageFieldKind, row: number, part: keyof PageFieldRow) =>
    `${id}-${rowProblemKey(kind, row, part).replaceAll('.', '-')}`;

  const focusRefused = (refused: PageFieldProblems) => {
    for (const kind of pageFieldKinds) {
      for (const [i] of value[kind].entries())
        for (const part of ['name', 'from'] as const)
          if (refused[rowProblemKey(kind, i, part)]) return focus(rowId(kind, i, part));
      if (refused[kind]) return focus(`${id}-${kind}-add`);
    }
  };

  const files = uploads?.status === 'ready' ? uploads.data : [];
  const chosen = !uploads ? page.trim() : files.includes(page) ? page : (files[0] ?? '');
  const tryPage = async () => {
    if (reading) return;
    clear();
    const own = unsendable(t, value);
    onProblems(own);
    if (Object.keys(own).length > 0) {
      focusRefused(own);
      return;
    }
    if (fieldNamesOf(value).length === 0) {
      setFailure(t('datasets.pageTryNoFields'));
      return;
    }
    const started = change.current;
    setReading(true);
    try {
      const read = await onTry(chosen);
      if (!read || started !== change.current) return;
      setResult(read);
      if (read.pages && read.pages.length > 1) setPages(read.pages);
    } catch (error) {
      if (started !== change.current) return;
      const refused = pageFieldRefusal(error, value);
      onProblems(refused);
      focusRefused(refused);
      const rest = besidesPageFields(error);
      if (rest !== undefined) setFailure(readFailureText(t, rest));
    } finally {
      setReading(false);
    }
  };

  const list = (kind: PageFieldKind) => {
    const text = words[kind];
    const addId = `${id}-${kind}-add`;
    return (
      <Fieldset key={kind}>
        <Fieldset.Legend>{t(text.legend)}</Fieldset.Legend>
        <Fieldset.Description>{t(text.help)}</Fieldset.Description>
        {value[kind].map((row, i) => {
          const set = (patch: Partial<PageFieldRow>) =>
            setRows(
              kind,
              value[kind].map((r, j) => (j === i ? { ...r, ...patch } : r)),
            );
          return (
            <div
              key={i}
              // ds-ok: a legend on every row would repeat the list's; the name is for screen readers
              role="group"
              aria-label={t('datasets.pageFieldRow', { n: i + 1 })}
              className="page-field-row"
            >
              <Textfield
                id={rowId(kind, i, 'name')}
                label={t(text.name)}
                value={row.name}
                autoComplete="off"
                spellCheck={false}
                error={problems[rowProblemKey(kind, i, 'name')]}
                onChange={(e) => set({ name: e.target.value })}
              />
              {text.from ? (
                <Textfield
                  id={rowId(kind, i, 'from')}
                  label={t(text.from)}
                  value={row.from}
                  autoComplete="off"
                  spellCheck={false}
                  error={problems[rowProblemKey(kind, i, 'from')]}
                  onChange={(e) => set({ from: e.target.value })}
                />
              ) : null}
              <Button
                type="button"
                variant="tertiary"
                data-size="sm"
                aria-label={t('datasets.pageFieldRemove', { name: row.name.trim() || i + 1 })}
                onClick={() => {
                  setRows(
                    kind,
                    value[kind].filter((_, j) => j !== i),
                  );
                  focus(addId);
                }}
              >
                {t('common.remove')}
              </Button>
            </div>
          );
        })}
        <div>
          <Button
            id={addId}
            type="button"
            variant="secondary"
            data-size="sm"
            aria-describedby={problems[kind] ? `${id}-${kind}-problem` : undefined}
            onClick={() => {
              setRows(kind, [...value[kind], { name: '', from: '' }]);
              focus(rowId(kind, value[kind].length, 'name'));
            }}
          >
            {t(text.add)}
          </Button>
        </div>
        {problems[kind] ? (
          <ValidationMessage id={`${id}-${kind}-problem`}>{problems[kind]}</ValidationMessage>
        ) : null}
      </Fieldset>
    );
  };

  const tried = result?.documents[0];
  return (
    <section aria-labelledby={`${id}-h`} className={`page-fields ${className ?? 'stack'}`}>
      <Heading level={2} data-size="2xs" id={`${id}-h`} className="card-title">
        {t('datasets.pageFieldsHeading')}
      </Heading>
      <Paragraph data-size="sm">{t('datasets.pageFieldsHelp')}</Paragraph>
      {saved ? <Paragraph data-size="sm">{t('datasets.pageFieldsReach')}</Paragraph> : null}
      {pageFieldKinds.map(list)}
      <div
        // ds-ok: a part of the section under its own heading, not one question with a legend
        role="group"
        aria-labelledby={`${id}-try-h`}
        className="stack-sm"
      >
        <Heading level={3} data-size="2xs" id={`${id}-try-h`} className="card-title">
          {t('datasets.pageTryHeading')}
        </Heading>
        {uploads ? (
          uploads.status === 'loading' ? (
            <Loading
              label={t('datasets.loadingFiles')}
              shape="list"
              rows={1}
              headingLevel={4}
              {...(onRetryUploads ? { onRetry: onRetryUploads } : {})}
            />
          ) : uploads.status === 'error' ? (
            <ErrorState
              error={uploads.error}
              headingLevel={4}
              {...(onRetryUploads ? { onRetry: onRetryUploads } : {})}
            />
          ) : files.length === 0 ? (
            <Paragraph data-size="sm">{t('datasets.pageTryNoUploads')}</Paragraph>
          ) : (
            <Field className="narrow-field">
              <Label htmlFor={`${id}-page`}>{t('datasets.pageTryFile')}</Label>
              <Select
                id={`${id}-page`}
                value={chosen}
                onChange={(e) => {
                  clear();
                  setPage(e.target.value);
                }}
              >
                {files.map((name) => (
                  <Select.Option key={name} value={name}>
                    {name}
                  </Select.Option>
                ))}
              </Select>
            </Field>
          )
        ) : (
          <Textfield
            id={`${id}-page`}
            type="url"
            placeholder="https://"
            label={t('datasets.pageTryUrl')}
            description={t('datasets.pageTryUrlHelp')}
            value={page}
            onChange={(e) => {
              clear();
              setPage(e.target.value);
            }}
          />
        )}
        {pages.length > 1 ? (
          <Field>
            <Label htmlFor={`${id}-pages`}>{t('datasets.pageTryOther')}</Label>
            <Select
              id={`${id}-pages`}
              value={pages.includes(page) ? page : ''}
              onChange={(e) => {
                clear();
                setPage(e.target.value);
              }}
            >
              <Select.Option value="">{t('datasets.pageTryFirst')}</Select.Option>
              {pages.map((url) => (
                <Select.Option key={url} value={url}>
                  {url}
                </Select.Option>
              ))}
            </Select>
          </Field>
        ) : null}
        {tryNote ? <Paragraph data-size="sm">{tryNote}</Paragraph> : null}
        {uploads && files.length === 0 ? null : (
          <div>
            <Button
              type="button"
              variant="secondary"
              aria-disabled={reading || undefined}
              onClick={() => void tryPage()}
            >
              {reading ? t('datasets.pageTrying') : t('datasets.pageTry')}
            </Button>
          </div>
        )}
        <div aria-live="polite">
          {result && tried ? (
            <div className="stack-xs">
              <Paragraph data-size="sm">
                {t('datasets.pageTryRead')}{' '}
                {tried.url ? <Link href={tried.url}>{tried.title}</Link> : tried.title}
              </Paragraph>
              <dl className="source-dl">
                {fieldNamesOf(value).map((name) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>
                      {result.missing.includes(name)
                        ? t('datasets.pageTryMissing')
                        : String(tried.fields[name] ?? '')}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}
          {failure ? (
            <Alert data-color="danger" data-size="sm">
              <Heading level={4} data-size="2xs">
                {t('datasets.pageTryFailed')}
              </Heading>
              <Paragraph data-size="sm">{failure}</Paragraph>
            </Alert>
          ) : null}
        </div>
      </div>
    </section>
  );
};
