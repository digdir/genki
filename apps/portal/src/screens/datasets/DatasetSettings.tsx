import {
  Alert,
  Button,
  Details,
  DetailsContent,
  DetailsSummary,
  Dialog,
  Field,
  Fieldset,
  Heading,
  Label,
  Paragraph,
  Radio,
  Select,
  Switch,
  Textarea,
  Textfield,
} from '@digdir/designsystemet-react';
import { useFormat, useLocale } from '@genai/i18n/react';
import { resolveText, useSchema, variantsOf } from '@genai/schema-forms';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ApiClient } from '../../api';
import type { Residency } from '../../types';
import { useAsync } from '../../hooks';
import { datasetContentRights, useRights } from '../../Shell';
import type {
  DatasetDeleteResult,
  DatasetDetailView,
  DatasetView,
  PipelineSource,
  PipelineView,
  Schedule,
  SearchScope,
  SourcePreview,
  TableSource,
} from '../../api/datasets';
import { reasonProblem, ReasonField } from '../../components/ReasonField';
import { useT, type PlainKey } from '../../i18n';
import { facetLabel } from './Content';
import { KudosSlice, useKudosSchema } from './KudosSlice';
import {
  editedKudos,
  kudosFormOf,
  kudosRefusal,
  refusalWords,
  withHalfTyped,
  withoutProblem,
  type KudosForm,
  type KudosProblems,
} from './kudos-model';
import { AdvancedSettings } from './AdvancedSettings';
import {
  advancedOf,
  advancedProblems,
  advancedRefusal,
  aliasChange,
  aliasesChanged,
  besidesAdvanced,
  withFailures,
  type AdvancedForm,
  type AdvancedProblems,
} from './advanced-model';
import { PageFields } from './PageFields';
import {
  besidesPageFields,
  fieldNamesOf,
  pageFieldRefusal,
  pageFieldsOf,
  pageFieldWords,
  unsendable,
  withPageFields,
  type PageFieldProblems,
  type PageFieldsForm,
} from './page-fields-model';
import { ParquetColumns, tableWords, useColumnLimits } from './ParquetSource';
import {
  columnProblems,
  hasProblems,
  missingOf,
  refusesMissing,
  savingProblems,
  placeOf,
  shownFields,
  withShownFields,
  type ShownFields,
} from './parquet-model';
import {
  LicenceCard,
  licenceChange,
  licenceFormOf,
  licenceProblems,
  type LicenceForm,
} from './LicenceCard';
import {
  declaredFilters,
  filterChange,
  sortedFilters,
  seenFields,
  type FieldFilter,
  type FilterKind,
  type ValueType,
} from './filter-fields';
import {
  countText,
  failureText,
  fromGlobs,
  isOwnEndpoint,
  readFailureText,
  residencyText,
  sourceText,
  toGlobs,
} from './live-model';

interface SourceForm {
  name: string;
  description: string;
  sitemap: string;
  include: string;
  exclude: string;
  /** Seconds between requests to the site, as typed; empty is one a second (issue 1399). */
  pace: string;
  kudos: KudosForm;
  schedule: Schedule;
  /** Ingestion on: the pipeline's enabled (issue 1436). */
  enabled: boolean;
  searchScope: SearchScope;
  residency: Residency;
  filters: Record<string, FieldFilter>;
  licence: LicenceForm;
  /** A Parquet source's mapped columns (issue 1441). */
  parquet: ShownFields;
  /** The fields a website or upload source reads from each HTML page (issue 1438). */
  pageFields: PageFieldsForm;
  /** When a run stops, and the dataset's other names (issue 1439). */
  advanced: AdvancedForm;
}

const formOf = (view: DatasetDetailView, pipeline: PipelineView | undefined): SourceForm => {
  const source = pipeline?.spec.source;
  return {
    name: view.name,
    description: view.description ?? '',
    sitemap: source?.kind === 'website' ? source.sitemap : '',
    include: source?.kind === 'website' ? fromGlobs(source.include) : '',
    exclude: source?.kind === 'website' ? fromGlobs(source.exclude) : '',
    pace: source?.kind === 'website' && source.pace !== undefined ? String(source.pace) : '',
    kudos: kudosFormOf(source?.kind === 'kudos' ? source : undefined),
    parquet: shownFields(
      source?.kind === 'parquet' || source?.kind === 'jsonl' ? source.mapping : undefined,
    ),
    pageFields: pageFieldsOf(source),
    advanced: advancedOf(view, pipeline),
    schedule: pipeline?.spec.schedule ?? 'none',
    enabled: pipeline?.spec.enabled !== false,
    searchScope: view.searchScope ?? 'tenant',
    residency: view.residency ?? 'global',
    filters: declaredFilters(view),
    licence: licenceFormOf(view),
  };
};

/** The pace typed, in seconds; undefined when empty or outside the 1 to 60 the API takes. */
const paceOf = (typed: string) => {
  const seconds = Number(typed.trim().replace(',', '.'));
  return typed.trim() && Number.isFinite(seconds) && seconds >= 1 && seconds <= 60
    ? seconds
    : undefined;
};

const paceProblem = (typed: string) => typed.trim() !== '' && paceOf(typed) === undefined;

const websiteSourceFrom = (
  form: SourceForm,
  saved: SourceForm,
  current: Extract<PipelineSource, { kind: 'website' }>,
): Extract<PipelineSource, { kind: 'website' }> => {
  const rest = withPageFields({ ...current }, form.pageFields, saved.pageFields);
  delete rest.pace;
  const pace = paceOf(form.pace);
  return {
    ...rest,
    sitemap: form.sitemap.trim(),
    include: toGlobs(form.include),
    exclude: toGlobs(form.exclude),
    ...(pace !== undefined ? { pace } : {}),
  };
};

const sourceFrom = (
  form: SourceForm,
  saved: SourceForm,
  current: PipelineSource,
): PipelineSource =>
  current.kind === 'parquet' || current.kind === 'jsonl'
    ? // An unchanged mapping is sent as stored, so a save of other settings adds no pipeline version.
      JSON.stringify(form.parquet) === JSON.stringify(saved.parquet)
      ? current
      : { ...current, mapping: withShownFields(current.mapping, form.parquet) }
    : current.kind === 'website'
      ? websiteSourceFrom(form, saved, current)
      : current.kind === 'kudos'
        ? editedKudos(form.kudos, saved.kudos, current)
        : withPageFields(current, form.pageFields, saved.pageFields);

/** The settings the pipeline holds, saved before the dataset's own. */
const pipelineFields = [
  'sitemap',
  'include',
  'exclude',
  'pace',
  'kudos',
  'parquet',
  'pageFields',
  'schedule',
  'enabled',
] as const;
const pipelinePart = (form: SourceForm) => ({
  ...(Object.fromEntries(pipelineFields.map((key) => [key, form[key]])) as Pick<
    SourceForm,
    (typeof pipelineFields)[number]
  >),
  failures: form.advanced.failures,
});

const frequencies: [Schedule, PlainKey, PlainKey][] = [
  ['daily', 'datasets.scheduleNightly', 'datasets.scheduleNightlyHelp'],
  ['weekly', 'datasets.scheduleWeeklyOption', 'datasets.scheduleWeeklyHelp'],
  ['none', 'datasets.scheduleManual', 'datasets.scheduleManualHelp'],
];

const scopes: SearchScope[] = ['tenant', 'all'];

const residencies: [Residency, PlainKey][] = [
  ['norway', 'datasets.residencyNorwayLabel'],
  ['eu', 'datasets.residencyEuLabel'],
  ['global', 'datasets.residencyGlobalLabel'],
];

const filterChoices: [FilterKind | '', PlainKey][] = [
  ['', 'datasets.filterNone'],
  ['multiselect', 'datasets.filterMultiselect'],
  ['select', 'datasets.filterSelect'],
  ['range', 'datasets.filterRange'],
  ['text', 'datasets.filterText'],
  ['boolean', 'datasets.filterBoolean'],
];

const filterSample = 50;

/** Where a saved Parquet or JSONL source reads its file, as one line. */
const parquetPlaceText = (source: TableSource) => {
  const place = placeOf(source);
  if (place.way === 'upload') return place.upload;
  if (place.way === 'url') return place.url;
  return `${place.hfDataset}: ${place.hfFile}`;
};

/** The pipeline's stored chunking, read only, named from ChunkStrategy@v1 (issue 1276). */
const ChunkingFact = ({ api, spec }: { api: ApiClient; spec: Record<string, unknown> }) => {
  const { locale } = useLocale();
  const loaded = useSchema(api.getJson, 'ChunkStrategy');
  const chunking = spec.chunking as { strategy?: { kind?: unknown } } | undefined;
  const kind = chunking?.strategy?.kind;
  if (loaded.status !== 'ready' || typeof kind !== 'string') return null;
  const variant = variantsOf(loaded.data)?.options.find((o) => o.value === kind);
  const label = resolveText(loaded.data['x-label'], locale);
  const name = variant && resolveText(variant.schema['x-label'], locale);
  if (!label || !name) return null;
  return (
    <div>
      <dt>{label}</dt>
      <dd>{name}</dd>
    </div>
  );
};

export const SourceSettings = ({
  api,
  tenant,
  tenantName,
  view,
  pipeline,
  onlyPipeline = false,
  focusSwitch = false,
  onSaved,
  onDirty,
  active = true,
  children,
}: {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  view: DatasetDetailView;
  pipeline: PipelineView | undefined;
  /** The dataset has this one pipeline: only then can ingestion be turned off here (issue 1436). */
  onlyPipeline?: boolean;
  /** Put focus on the ingestion switch when the tab opens, for the link from a refused run. */
  focusSwitch?: boolean;
  onSaved: (text: string) => void;
  onDirty: (dirty: boolean) => void;
  active?: boolean;
  children?: ReactNode;
}) => {
  const t = useT();
  const fmt = useFormat();
  const tRef = useRef(t);
  tRef.current = t;
  const ownScope = view.editable;
  const [saved, setSaved] = useState(() => formOf(view, pipeline));
  const [form, setForm] = useState(saved);
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  /** The pipeline was saved before the dataset was refused. */
  const [partly, setPartly] = useState(false);
  const [kudosProblems, setKudosProblems] = useState<KudosProblems>({});
  const [fieldProblems, setFieldProblems] = useState<PageFieldProblems>({});
  const [advanced, setAdvanced] = useState<AdvancedProblems>({});
  const runSettings = useSchema(api.getJson, 'DatasetRunSettings');
  const set = (patch: Partial<SourceForm>) => setForm((f) => ({ ...f, ...patch }));
  const source = pipeline?.spec.source;
  const [kudosSchema, retryKudosSchema] = useKudosSchema(api, source?.kind === 'kudos');
  const parquet = source?.kind === 'parquet' || source?.kind === 'jsonl' ? source : undefined;
  const words = tableWords(t, parquet?.kind === 'jsonl' ? 'jsonl' : 'parquet');
  const limits = useColumnLimits(api);
  const [preview, setPreview] = useState<SourcePreview>();
  const [asked, setAsked] = useState(false);
  const [reading, setReading] = useState(false);
  const [readFailure, setReadFailure] = useState('');
  // The file's columns and first rows, read through the API as a run reads them (issue 1441).
  const readColumns = async (withMapping: boolean) => {
    if (!parquet || reading) return;
    setReading(true);
    setReadFailure('');
    try {
      const read = await api.datasets.previewSource(
        tenant,
        view.id,
        withMapping
          ? { ...parquet, mapping: withShownFields(parquet.mapping, form.parquet) }
          : { ...parquet, mapping: parquet.mapping },
      );
      setPreview(read);
      setAsked(withMapping);
    } catch (error) {
      setReadFailure(readFailureText(tRef.current, error));
    } finally {
      setReading(false);
    }
  };
  const pausable = onlyPipeline && source !== undefined && source.kind !== 'upload';
  const switchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (active && focusSwitch && pausable) switchRef.current?.focus();
  }, [active, focusSwitch, pausable]);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const nameMissing = !form.name.trim();
  const descriptionCleared = !form.description.trim() && !!view.description;
  const ownEndpoint = isOwnEndpoint(view);
  const [shown, setShown] = useState(active);
  useEffect(() => {
    if (active) setShown(true);
  }, [active]);
  const readsContent = useRights().hasAny(datasetContentRights);
  const [sample] = useAsync(
    (signal) =>
      ownEndpoint || !shown || !readsContent
        ? Promise.resolve([])
        : api.datasets
            .documents(tenant, view.id, { limit: filterSample, offset: 0 }, signal)
            .then((page) => page.documents),
    [api, tenant, view.id, ownEndpoint, shown, readsContent],
  );
  const [htmlUploads, retryHtmlUploads] = useAsync(
    (signal) =>
      source?.kind === 'upload' && shown && readsContent
        ? api.datasets
            .uploads(tenant, view.id, signal)
            .then((files) => files.map((f) => f.name).filter((n) => /\.x?html?$/i.test(n)))
        : Promise.resolve([]),
    [api, tenant, view.id, source?.kind, shown, readsContent],
  );
  // A field the saved pipeline names is offered before any document has it; a page gives text.
  const seen: Record<string, ValueType> = {
    ...Object.fromEntries(fieldNamesOf(saved.pageFields).map((name) => [name, 'string' as const])),
    ...(sample.status === 'ready' ? seenFields(sample.data) : {}),
  };
  const filterFields = [...new Set([...Object.keys(form.filters), ...Object.keys(seen)])].sort();

  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const discard = () => {
    setForm(saved);
    setReason('');
    setTried(false);
    setFailure('');
    setKudosProblems({});
    setFieldProblems({});
    setAdvanced({});
  };

  const save = async () => {
    if (busy) return;
    setTried(true);
    setFailure('');
    setPartly(false);
    const kudos = withHalfTyped(form.kudos, 'kilde-kudos');
    if (kudos.incomplete.join() !== form.kudos.incomplete.join()) set({ kudos });
    if (
      reasonProblem(reason, t) ||
      nameMissing ||
      descriptionCleared ||
      paceProblem(form.pace) ||
      kudos.incomplete.length > 0 ||
      Object.keys(licenceProblems(form.licence)).length > 0
    )
      return;
    const unsent = unsendable(t, form.pageFields);
    setFieldProblems(unsent);
    if (Object.keys(unsent).length > 0) {
      setFailure(pageFieldWords(unsent));
      return;
    }
    const refusedHere = advancedProblems(
      t,
      form.advanced,
      saved.advanced,
      view.scope ?? tenant,
      runSettings.status === 'ready' ? runSettings.data : undefined,
    );
    setAdvanced(refusedHere);
    if (Object.keys(refusedHere).length > 0) {
      setFailure(Object.values(refusedHere).join(' '));
      return;
    }
    const mappingChanged = JSON.stringify(form.parquet) !== JSON.stringify(saved.parquet);
    if (parquet && preview && mappingChanged) {
      const problems = savingProblems(
        columnProblems(
          form.parquet,
          preview.columns.map((c) => c.name),
          limits,
        ),
        preview,
      );
      const missing = missingOf(problems);
      if (preview.refused?.length) {
        setFailure(t('datasets.jsonlRefusedSave'));
        return;
      }
      if (hasProblems(problems)) {
        setFailure(
          missing.length
            ? words.missingColumns(missing)
            : problems.tooManyText || problems.tooManyMetadata
              ? words.tooMany((problems.tooManyText ? limits.text : limits.metadata) ?? 0)
              : words.required,
        );
        return;
      }
    }
    setBusy(true);
    setFailure('');
    const why = reason.trim();
    let pipelineSaved = false;
    let sent: PipelineSource | undefined;
    try {
      if (parquet && mappingChanged) {
        // The API reads the file again, so a column or key it lacks is named before saving.
        const checked = await api.datasets.previewSource(tenant, view.id, {
          ...parquet,
          mapping: withShownFields(parquet.mapping, form.parquet),
        });
        setPreview(checked);
        if (checked.refused?.length) {
          setFailure(tRef.current('datasets.jsonlRefusedSave'));
          return;
        }
        if (checked.missing.length && refusesMissing(checked)) {
          setFailure(words.missingColumns(checked.missing));
          return;
        }
      }
      // The pipeline first: a refused source then leaves the dataset's own settings unsaved too.
      if (pipeline && source) {
        // Read again, so a pause or another change made since the form opened is kept.
        const stored =
          (await api.datasets.pipelines(tenant, view.id)).find((p) => p.id === pipeline.id) ??
          pipeline;
        // Kudos fields and a column mapping left alone go back as stored now.
        sent = sourceFrom(
          form,
          saved,
          stored.spec.source.kind === source.kind ? stored.spec.source : source,
        );
        const spec = {
          ...withFailures(stored.spec, form.advanced, saved.advanced),
          name: form.name.trim(),
          source: sent,
          ...(form.schedule !== saved.schedule ? { schedule: form.schedule } : {}),
          ...(pausable && form.enabled !== saved.enabled ? { enabled: form.enabled } : {}),
        };
        if (JSON.stringify(spec) !== JSON.stringify(stored.spec))
          await api.datasets.savePipeline(tenant, view.id, pipeline.id, spec, why);
        pipelineSaved = JSON.stringify(pipelinePart(form)) !== JSON.stringify(pipelinePart(saved));
      }
      const scopeChanged = form.searchScope !== saved.searchScope;
      const residencyChanged = form.residency !== saved.residency;
      const filtersChanged = JSON.stringify(form.filters) !== JSON.stringify(saved.filters);
      const namesChanged = aliasesChanged(form.advanced, saved.advanced, view.scope ?? tenant);
      let stored: DatasetView | undefined;
      const licence = licenceChange(form.licence, saved.licence);
      if (
        form.name.trim() !== view.name ||
        form.description.trim() !== (view.description ?? '') ||
        scopeChanged ||
        residencyChanged ||
        filtersChanged ||
        namesChanged ||
        Object.keys(licence).length > 0
      )
        stored = await api.datasets.rename(
          tenant,
          view.id,
          {
            name: form.name.trim(),
            ...(form.description.trim() ? { description: form.description.trim() } : {}),
            ...(scopeChanged ? { searchScope: form.searchScope } : {}),
            ...(residencyChanged ? { residency: form.residency } : {}),
            ...(filtersChanged ? filterChange(view, form.filters, seen) : {}),
            // Applied to the names stored now, so one added since the form opened is kept.
            ...(namesChanged
              ? {
                  aliases: aliasChange(
                    await api.datasets.get(tenant, view.id),
                    form.advanced,
                    saved.advanced,
                  ),
                }
              : {}),
            ...licence,
          },
          why,
        );
      // The names as stored, so one added elsewhere is shown and can be taken away.
      const after = {
        ...form,
        advanced: {
          ...form.advanced,
          aliases: advancedOf(stored ?? view, undefined).aliases,
        },
      };
      setForm((f) => (f === form ? after : f));
      setSaved(after);
      setReason('');
      setTried(false);
      onSaved(tRef.current('datasets.savedAt', { time: fmt.time(new Date()) }));
    } catch (error) {
      const refused = source?.kind === 'kudos' ? kudosRefusal(tRef.current, error, form.kudos) : {};
      setKudosProblems(refused);
      const fields = pageFieldRefusal(error, form.pageFields, pageFieldsOf(sent).meta);
      setFieldProblems(fields);
      const names = advancedRefusal(error);
      setAdvanced(names);
      const rest = besidesAdvanced(besidesPageFields(error));
      setFailure(
        refusalWords(refused) ||
          [
            pageFieldWords(fields),
            names.aliases,
            rest === undefined ? '' : failureText(tRef.current, rest),
          ]
            .filter(Boolean)
            .join(' '),
      );
      if (pipelineSaved) {
        const { failures, ...part } = pipelinePart(form);
        setSaved((s) => ({ ...s, ...part, advanced: { ...s.advanced, failures } }));
        setPartly(true);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack dataset-settings">
      <section aria-labelledby="om-h" className="source-card">
        <h2 id="om-h" className="card-title">
          {t('datasets.aboutDataset')}
        </h2>
        <Textfield
          label={t('datasets.name')}
          description={t('datasets.nameHelp')}
          value={form.name}
          error={nameMissing ? t('datasets.nameProblem') : undefined}
          onChange={(e) => set({ name: e.target.value })}
        />
        <Textfield
          label={t('datasets.description')}
          multiline
          rows={2}
          value={form.description}
          error={descriptionCleared ? t('datasets.descriptionCleared') : undefined}
          onChange={(e) => set({ description: e.target.value })}
        />
        <dl className="source-dl">
          <div>
            <dt>{t('datasets.factSource')}</dt>
            <dd>{t(sourceText[view.source])}</dd>
          </div>
          {pipeline ? <ChunkingFact api={api} spec={pipeline.spec} /> : null}
        </dl>
        {ownEndpoint ? (
          <Field className="year-field">
            <Label htmlFor="kilde-sted">{t('datasets.endpointLocation')}</Label>
            <Field.Description>{t('datasets.endpointLocationHelp')}</Field.Description>
            <Select
              id="kilde-sted"
              value={form.residency}
              onChange={(e) =>
                set({
                  residency: residencies.find(([r]) => r === e.target.value)?.[0] ?? 'global',
                })
              }
            >
              {residencies.map(([value, label]) => (
                <Select.Option key={value} value={value}>
                  {t(label)}
                </Select.Option>
              ))}
            </Select>
          </Field>
        ) : null}
        {source?.kind === 'website' ? (
          <>
            <Textfield
              type="url"
              label={t('datasets.sitemapLabel')}
              value={form.sitemap}
              onChange={(e) => set({ sitemap: e.target.value })}
            />
            <Field>
              <Label htmlFor="kilde-med">{t('datasets.includeOnly')}</Label>
              <Field.Description>{t('datasets.includeHelp')}</Field.Description>
              <Textarea
                id="kilde-med"
                rows={3}
                value={form.include}
                onChange={(e) => set({ include: e.target.value })}
              />
            </Field>
            <Field>
              <Label htmlFor="kilde-utelat">{t('datasets.exclude')}</Label>
              <Textarea
                id="kilde-utelat"
                rows={3}
                value={form.exclude}
                onChange={(e) => set({ exclude: e.target.value })}
              />
            </Field>
            <Textfield
              label={t('datasets.paceLabel')}
              description={t('datasets.paceHelp')}
              inputMode="decimal"
              value={form.pace}
              error={tried && paceProblem(form.pace) ? t('datasets.paceProblem') : undefined}
              onChange={(e) => set({ pace: e.target.value })}
            />
          </>
        ) : null}
        {source?.kind === 'kudos' ? (
          <KudosSlice
            schema={kudosSchema}
            onRetry={retryKudosSchema}
            id="kilde-kudos"
            value={form.kudos}
            saved={saved.kudos}
            problems={kudosProblems}
            tried={tried}
            onChange={(kudos, field) => {
              set({ kudos });
              setFailure('');
              setKudosProblems((x) => withoutProblem(x, field));
            }}
          />
        ) : null}
        {parquet ? (
          <div className="stack">
            <dl className="source-dl">
              <div>
                <dt>{t('datasets.parquetLocation')}</dt>
                <dd className="wrap">{parquetPlaceText(parquet)}</dd>
              </div>
            </dl>
            {preview ? (
              <ParquetColumns
                api={api}
                preview={preview}
                shown={form.parquet}
                onChange={(shown) => {
                  set({ parquet: shown });
                  setAsked(false);
                }}
                problems={columnProblems(
                  form.parquet,
                  preview.columns.map((c) => c.name),
                  limits,
                )}
                onShowDocuments={() => void readColumns(true)}
                busy={reading}
                asked={asked}
                format={parquet.kind}
              />
            ) : ownScope ? (
              <div className="stack-xs">
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void readColumns(false)}
                    aria-disabled={reading || undefined}
                  >
                    {reading ? words.readingColumns : words.readColumns}
                  </Button>
                </div>
              </div>
            ) : null}
            {readFailure ? (
              <Alert data-color="danger" data-size="sm" role="alert">
                <Heading level={3} data-size="2xs">
                  {t('datasets.parquetCouldNotRead')}
                </Heading>
                <Paragraph data-size="sm">{readFailure}</Paragraph>
              </Alert>
            ) : null}
          </div>
        ) : null}
      </section>
      {source?.kind === 'website' || source?.kind === 'upload' ? (
        <PageFields
          id="sidefelt"
          className="source-card"
          source={JSON.stringify([form.sitemap, form.include, form.exclude])}
          saved
          value={form.pageFields}
          problems={fieldProblems}
          {...(source.kind === 'upload'
            ? { uploads: htmlUploads, onRetryUploads: retryHtmlUploads }
            : {})}
          onChange={(pageFields) => {
            set({ pageFields });
            setFailure('');
          }}
          onProblems={setFieldProblems}
          onTry={(page) =>
            api.datasets.previewSource(tenant, view.id, {
              ...(source.kind === 'website'
                ? websiteSourceFrom(form, saved, source)
                : withPageFields(source, form.pageFields, saved.pageFields)),
              ...(page ? { page } : {}),
            })
          }
        />
      ) : null}
      <LicenceCard
        form={form.licence}
        set={(patch) => setForm((f) => ({ ...f, licence: { ...f.licence, ...patch } }))}
        tried={tried}
        {...(view.licence ? { known: view.licence } : {})}
      />
      {source ? (
        <section aria-labelledby="innlesing-h" className="source-card">
          <h2 id="innlesing-h" className="card-title">
            {t('datasets.ingestionHeading')}
          </h2>
          {pausable ? (
            <Switch
              ref={switchRef}
              label={t('datasets.ingestionOn')}
              description={t('datasets.ingestionOnHelp')}
              checked={form.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
          ) : null}
          <Fieldset>
            <Fieldset.Legend>{t('datasets.howOften')}</Fieldset.Legend>
            {frequencies.map(([value, label, help]) => (
              <Radio
                key={value}
                name="frequency"
                value={value}
                label={t(label)}
                description={t(
                  value === 'none' && source.kind === 'upload'
                    ? 'datasets.scheduleManualUploadHelp'
                    : help,
                )}
                checked={form.schedule === value}
                onChange={() => set({ schedule: value })}
              />
            ))}
          </Fieldset>
        </section>
      ) : null}
      {ownEndpoint ? null : (
        <section aria-labelledby="filtre-h" className="source-card">
          <h2 id="filtre-h" className="card-title">
            {t('datasets.filtersHeading')}
          </h2>
          {filterFields.length === 0 ? (
            <p className="meta">
              {sample.status === 'loading' || !shown
                ? t('datasets.filtersLoading')
                : t('datasets.filtersNone')}
            </p>
          ) : (
            <div className="stack-sm">
              {filterFields.map((field) => {
                const current = form.filters[field];
                const type = view.valueTypes?.[field] ?? seen[field];
                return (
                  <Field key={field} className="year-field">
                    <Label htmlFor={`filter-${field}`}>{facetLabel(t, field)}</Label>
                    <Field.Description>
                      {[
                        field,
                        ...(type
                          ? [t(type === 'integer' ? 'datasets.valueNumber' : 'datasets.valueText')]
                          : []),
                      ].join(' · ')}
                    </Field.Description>
                    {Array.isArray(current) ? (
                      <p className="meta">{current.join(', ')}</p>
                    ) : (
                      <Select
                        id={`filter-${field}`}
                        value={current ?? ''}
                        onChange={(e) => {
                          const kind = filterChoices.find(([k]) => k === e.target.value)?.[0];
                          const rest = Object.fromEntries(
                            Object.entries(form.filters).filter(([f]) => f !== field),
                          );
                          set({ filters: sortedFilters(kind ? { ...rest, [field]: kind } : rest) });
                        }}
                      >
                        {filterChoices.map(([value, label]) => (
                          <Select.Option key={value} value={value}>
                            {t(label)}
                          </Select.Option>
                        ))}
                      </Select>
                    )}
                  </Field>
                );
              })}
            </div>
          )}
        </section>
      )}
      {ownScope ? (
        <section aria-labelledby="hvem-h" className="source-card">
          <h2 id="hvem-h" className="card-title">
            {t('datasets.whoSearches')}
          </h2>
          <Fieldset>
            <Fieldset.Legend className="visually-hidden">
              {t('datasets.whoSearches')}
            </Fieldset.Legend>
            {scopes.map((value) => (
              <Radio
                key={value}
                name="search-scope"
                value={value}
                label={
                  value === 'tenant'
                    ? t('datasets.scopeTenant', { tenant: tenantName })
                    : t('datasets.scopeAll')
                }
                description={
                  value === 'tenant'
                    ? t('datasets.scopeTenantHelp', { tenant: tenantName })
                    : t('datasets.scopeAllHelp')
                }
                checked={form.searchScope === value}
                onChange={() => set({ searchScope: value })}
              />
            ))}
          </Fieldset>
        </section>
      ) : null}
      {ownScope ? (
        <AdvancedSettings
          schema={runSettings}
          settings={pipeline?.settings}
          prefix={`${view.scope ?? tenant}/`}
          value={form.advanced}
          problems={advanced}
          onChange={(patch) => {
            set({ advanced: { ...form.advanced, ...patch } });
            setFailure('');
            setAdvanced({});
          }}
        />
      ) : null}
      {children}
      {dirty ? (
        <section className="dataset-save-bar stack-sm" aria-label={t('datasets.unsaved')}>
          <strong>{t('datasets.unsaved')}</strong>
          <ReasonField value={reason} onChange={setReason} showError={tried} rows={1} />
          <div aria-live="polite">
            {failure ? (
              <Alert data-color="danger" data-size="sm" role="alert">
                {t(partly ? 'datasets.onlySourceSaved' : 'datasets.changesNotSaved', {
                  problem: failure,
                })}
              </Alert>
            ) : null}
          </div>
          <div className="actions">
            <Button variant="secondary" onClick={discard}>
              {t('datasets.discard')}
            </Button>
            <Button variant="primary" aria-disabled={busy || undefined} onClick={() => void save()}>
              {busy ? t('datasets.saving') : t('datasets.saveChanges')}
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
};

export const Technical = ({
  view,
  children,
}: {
  view: DatasetDetailView;
  children: (open: boolean) => ReactNode;
}) => {
  const t = useT();
  const f = useFormat();
  const [open, setOpen] = useState(false);
  return (
    <Details onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <DetailsSummary>{t('datasets.technical')}</DetailsSummary>
      <DetailsContent>
        <div className="stack">
          <dl className="facts">
            {[
              [t('datasets.factEngine'), view.index?.endpoint ?? t('datasets.notAvailable')],
              [t('datasets.factProcessed'), residencyText(t, view.effectiveResidency)],
              [t('datasets.factDocuments'), countText(t, f, view.documents)],
              [t('datasets.factChunks'), countText(t, f, view.chunks)],
              [t('datasets.factDatasetId'), view.fullId],
            ].map(([l, v]) => (
              <div key={l}>
                <dt>{l}</dt>
                <dd className="fact-text">{v}</dd>
              </div>
            ))}
          </dl>
          {children(open)}
        </div>
      </DetailsContent>
    </Details>
  );
};

export const DeleteDatasetDialog = ({
  api,
  tenant,
  view,
  onClose,
  onDeleted,
}: {
  api: ApiClient;
  tenant: string;
  view: DatasetDetailView;
  onClose: () => void;
  onDeleted: (result: DatasetDeleteResult) => void;
}) => {
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  const blocked = (view.usedBy ?? []).length > 0;
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const matches = typed.trim() === view.name.trim();

  const confirm = async () => {
    setTried(true);
    if (blocked || busy || !matches || reasonProblem(reason, t)) return;
    setBusy(true);
    setFailure('');
    try {
      onDeleted(await api.datasets.remove(tenant, view.id, reason.trim()));
    } catch (error) {
      setFailure(failureText(tRef.current, error));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      modal
      onClose={onClose}
      aria-labelledby="slett-dialog-h"
      closeButton={t('common.close')}
    >
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="slett-dialog-h">
          {t('datasets.deleteQuestion', { name: view.name })}
        </Heading>
        <Paragraph>
          {view.source === 'endpoint'
            ? t('datasets.deleteEndpointToo')
            : t('datasets.deleteForGood')}
        </Paragraph>
        <Textfield
          label={t('datasets.typeNameToConfirm')}
          autoComplete="off"
          value={typed}
          error={tried && !matches ? t('datasets.typeNameProblem') : undefined}
          onChange={(e) => setTyped(e.target.value)}
        />
        <ReasonField value={reason} onChange={setReason} showError={tried} rows={1} />
        <div aria-live="polite">
          {failure ? (
            <Alert data-color="danger" data-size="sm" role="alert">
              {t('datasets.deleteFailed', { problem: failure })}
            </Alert>
          ) : null}
        </div>
        <div className="actions">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            data-color="danger"
            aria-disabled={!matches || busy || undefined}
            onClick={() => void confirm()}
          >
            {busy ? t('datasets.deleting') : t('datasets.deleteDataset')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

export const DeleteDataset = ({
  api,
  tenant,
  view,
  onDeleted,
}: {
  api: ApiClient;
  tenant: string;
  view: DatasetDetailView;
  onDeleted: (result: DatasetDeleteResult) => void;
}) => {
  const t = useT();
  const readers = view.usedBy ?? [];
  const blocked = readers.length > 0;
  const [confirming, setConfirming] = useState(false);

  return (
    <section aria-labelledby="slett-h" className="source-card">
      <h2 id="slett-h" className="card-title">
        {t('datasets.deleteTitle')}
      </h2>
      <p className="meta">
        {t(view.source === 'endpoint' ? 'datasets.deleteEndpointToo' : 'datasets.deleteIntro')}
      </p>
      {blocked ? (
        <Alert data-color="info" data-size="sm">
          {t('datasets.deleteBlockedBy', {
            names: readers
              .map((r) =>
                r.kind === 'service' ? r.name : t('datasets.readerAdoption', { tenant: r.tenant }),
              )
              .join(', '),
          })}
        </Alert>
      ) : null}
      <Button
        variant="secondary"
        data-color="danger"
        data-size="sm"
        className="align-start"
        aria-disabled={blocked || undefined}
        onClick={() => !blocked && setConfirming(true)}
      >
        {t('datasets.deleteDataset')}
      </Button>
      {confirming ? (
        <DeleteDatasetDialog
          api={api}
          tenant={tenant}
          view={view}
          onClose={() => setConfirming(false)}
          onDeleted={onDeleted}
        />
      ) : null}
    </section>
  );
};

export const LeaveDialog = ({ onLeave, onStay }: { onLeave: () => void; onStay: () => void }) => {
  const t = useT();
  return (
    <Dialog open modal onClose={onStay} aria-labelledby="leave-h" closeButton={t('common.close')}>
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="leave-h">
          {t('datasets.leaveQuestion')}
        </Heading>
        <Paragraph>{t('datasets.leaveText')}</Paragraph>
        <div className="actions">
          <Button variant="secondary" data-color="danger" onClick={onLeave}>
            {t('datasets.leaveWithoutSaving')}
          </Button>
          <Button variant="primary" autoFocus onClick={onStay}>
            {t('datasets.stay')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
