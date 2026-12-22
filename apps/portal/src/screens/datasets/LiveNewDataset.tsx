import {
  Alert,
  Button,
  ErrorSummary,
  Field,
  Fieldset,
  Heading,
  Label,
  Paragraph,
  Radio,
  Select,
  Tag,
  Textarea,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useRef, useState, type ComponentRef } from 'react';
import type { ApiClient } from '../../api';
import type {
  EndpointAuth,
  PipelineSource,
  Schedule,
  SearchScope,
  SourcePreview,
  TableSource,
} from '../../api/datasets';
import { BusyButton } from '../../components/BusyButton';
import { BackLink } from '../../components/BackLink';
import { reasonProblem, ReasonField } from '../../components/ReasonField';
import { useAsync } from '../../hooks';
import { ErrorState, Loading } from '../../states';
import { ApiError } from '../../api/error';
import { useT, type PlainKey, type T } from '../../i18n';
import type { Residency } from '../../types';
import { FilePicker } from './FilePicker';
import { KudosSlice, useKudosSchema } from './KudosSlice';
import {
  blankKudos,
  kudosRefusal,
  kudosSourceOf,
  refusalWords,
  withHalfTyped,
  withoutProblem,
  type KudosForm,
  type KudosProblems,
} from './kudos-model';
import { PageFields } from './PageFields';
import {
  besidesPageFields,
  blankPageFields,
  pageFieldRefusal,
  pageFieldWords,
  unsendable,
  withPageFields,
  type PageFieldProblems,
  type PageFieldsForm,
} from './page-fields-model';
import {
  fileFormatOf,
  ParquetColumns,
  ParquetPlaceFields,
  tableWords,
  useColumnLimits,
} from './ParquetSource';
import {
  blankPlace,
  columnProblems,
  guessedFields,
  hasProblems,
  locationOf,
  missingOf,
  placeForFormat,
  placeProblem,
  refusesMissing,
  savingProblems,
  shownFields,
  withShownFields,
  type ColumnLimits,
  type ParquetPlace,
  type ShownFields,
  type TableFormat,
} from './parquet-model';
import type { NewSource } from './model';
import {
  fileProblem,
  platformEngine,
  residencyWords,
  usableBy,
  sizeText,
  toGlobs,
  uniqueId,
  widest,
  failureText,
  readFailureText,
  reasonText,
} from './live-model';

type Source = NewSource;
type AuthKind = EndpointAuth['kind'];

const urlPattern = /^https:\/\/[^\s.]+\.[^\s]+/;
const headerPattern = /^[A-Za-z0-9-]{1,64}$/;

const choices: [Source, PlainKey, PlainKey][] = [
  ['web', 'datasets.sourceWeb', 'datasets.liveChoiceWebDesc'],
  ['upload', 'datasets.uploadFiles', 'datasets.liveChoiceUploadDesc'],
  ['endpoint', 'datasets.sourceEndpoint', 'datasets.choiceEndpointDesc'],
  ['kudos', 'datasets.sourceKudos', 'datasets.choiceKudosDesc'],
  ['parquet', 'datasets.sourceParquet', 'datasets.choiceParquetDesc'],
  ['jsonl', 'datasets.sourceJsonl', 'datasets.choiceJsonlDesc'],
];

/** The file kind a source reads by the column form, or none for the other sources. */
const formatOf = (source: Source): TableFormat | undefined =>
  source === 'parquet' || source === 'jsonl' ? source : undefined;

const authKinds: [AuthKind, PlainKey][] = [
  ['api-key', 'datasets.authApiKey'],
  ['none', 'datasets.authNone'],
];

const scopeChoices: SearchScope[] = ['tenant', 'all'];

const endpointLocations: [Residency, PlainKey][] = [
  ['norway', 'datasets.residencyNorwayLabel'],
  ['eu', 'datasets.residencyEuLabel'],
  ['global', 'datasets.residencyGlobalLabel'],
];

const frequencies: [Schedule, PlainKey][] = [
  ['daily', 'datasets.scheduleNightly'],
  ['weekly', 'datasets.scheduleWeeklyOption'],
  ['none', 'datasets.scheduleManual'],
];

const pipelineIds: Record<Exclude<Source, 'endpoint'>, string> = {
  web: 'website',
  upload: 'upload',
  kudos: 'kudos',
  parquet: 'parquet',
  jsonl: 'jsonl',
};

interface Picked {
  file: File;
  problem?: string;
}

interface Form {
  source: Source;
  name: string;
  sitemap: string;
  include: string;
  exclude: string;
  /** The fields a website source reads from each HTML page (issue 1438). */
  pageFields: PageFieldsForm;
  kudos: KudosForm;
  files: Picked[];
  schedule: Schedule;
  endpointUrl: string;
  auth: AuthKind;
  apiKey: string;
  apiKeyHeader: string;
  endpointResidency: Residency;
  searchScope: SearchScope;
  parquetPlace: ParquetPlace;
  parquetFile?: File | undefined;
  /** The columns and first rows read from the file, for the place it was read from. */
  preview?: SourcePreview | undefined;
  shown: ShownFields;
  /** The documents were read with the shown choices. */
  asked: boolean;
  reason: string;
  tried: boolean;
  /** Save was pressed: only then does the column form count as a problem. */
  submitted: boolean;
}

const blank: Form = {
  source: 'web',
  name: '',
  sitemap: '',
  include: '',
  exclude: '',
  pageFields: blankPageFields,
  kudos: blankKudos,
  files: [],
  schedule: 'daily',
  endpointUrl: '',
  auth: 'api-key',
  apiKey: '',
  apiKeyHeader: '',
  endpointResidency: 'global',
  searchScope: 'tenant',
  parquetPlace: blankPlace,
  shown: shownFields(undefined),
  asked: false,
  reason: '',
  tried: false,
  submitted: false,
};

type FieldKey =
  | 'name'
  | 'sitemap'
  | 'files'
  | 'endpointUrl'
  | 'auth'
  | 'header'
  | 'kudosSince'
  | 'kudosUntil'
  | 'parquetPlace'
  | 'parquetColumns'
  | 'reason';
const anchors: Record<FieldKey, string> = {
  name: '#felt-navn',
  sitemap: '#felt-sitemap',
  files: '#filvelger-sone',
  endpointUrl: '#felt-endepunkt',
  auth: '#felt-innlogging-verdi',
  header: '#felt-innlogging-header',
  kudosSince: '#felt-kudos-since',
  kudosUntil: '#felt-kudos-until',
  parquetPlace: '#felt-parquet-sted',
  parquetColumns: '#parquet-kolonner-h',
  reason: '#felt-begrunnelse',
};

const placeText = (t: T, place: ParquetPlace) => {
  const problem = placeProblem(place);
  const words = tableWords(t, place.format);
  return problem === 'hfDataset'
    ? t('datasets.parquetHfDatasetProblem')
    : problem === 'hfFile'
      ? t('datasets.parquetHfFileProblem')
      : problem === 'url'
        ? words.urlProblem
        : words.uploadProblem;
};

const errorsFor = (
  t: T,
  f: Form,
  taken: string[],
  limits: ColumnLimits = {},
): Partial<Record<FieldKey, string>> => {
  const e: Partial<Record<FieldKey, string>> = {};
  const name = f.name.trim();
  if (!name) e.name = t('datasets.nameProblem');
  else if (taken.includes(name.toLowerCase())) e.name = t('datasets.nameTaken', { name });
  if (f.source === 'web' && !urlPattern.test(f.sitemap.trim()))
    e.sitemap = t('datasets.sitemapProblem');
  if (f.source === 'upload' && !f.files.some((x) => !x.problem))
    e.files = t('datasets.filesProblem');
  if (f.source === 'endpoint' && !urlPattern.test(f.endpointUrl.trim()))
    e.endpointUrl = t('datasets.urlProblem');
  if (f.source === 'endpoint' && f.auth === 'api-key' && !f.apiKey.trim())
    e.auth = t('datasets.apiKeyProblem');
  if (
    f.source === 'endpoint' &&
    f.auth === 'api-key' &&
    f.apiKeyHeader.trim() &&
    !headerPattern.test(f.apiKeyHeader.trim())
  )
    e.header = t('datasets.headerProblem');
  if (f.source === 'kudos') {
    if (f.kudos.incomplete.includes('since')) e.kudosSince = t('datasets.dateIncomplete');
    if (f.kudos.incomplete.includes('until')) e.kudosUntil = t('datasets.dateIncomplete');
  }
  const table = formatOf(f.source);
  const words = tableWords(t, f.parquetPlace.format);
  if (table && placeProblem(f.parquetPlace)) e.parquetPlace = placeText(t, f.parquetPlace);
  if (table && f.submitted && !placeProblem(f.parquetPlace)) {
    if (!f.preview) e.parquetColumns = words.readFirst;
    else if (f.preview.refused?.length) e.parquetColumns = t('datasets.jsonlRefusedSave');
    else {
      const problems = savingProblems(
        columnProblems(
          f.shown,
          f.preview.columns.map((c) => c.name),
          limits,
        ),
        f.preview,
      );
      const missing = missingOf(problems);
      if (missing.length) e.parquetColumns = words.missingColumns(missing);
      else if (problems.tooManyText) e.parquetColumns = words.tooMany(limits.text ?? 0);
      else if (problems.tooManyMetadata) e.parquetColumns = words.tooMany(limits.metadata ?? 0);
      else if (hasProblems(problems)) e.parquetColumns = words.required;
    }
  }
  const reason = reasonProblem(f.reason, t);
  if (reason) e.reason = reason;
  return e;
};

const authOf = (f: Form): EndpointAuth =>
  f.auth === 'api-key'
    ? {
        kind: 'api-key',
        apiKey: f.apiKey.trim(),
        ...(f.apiKeyHeader.trim() ? { header: f.apiKeyHeader.trim() } : {}),
      }
    : { kind: 'none' };

const endpointProblems: Record<number, PlainKey> = {
  403: 'datasets.endpointKeyRights',
  409: 'datasets.endpointExists',
};

const endpointFailure = (t: T, error: unknown) => {
  if (error instanceof ApiError) {
    if (error.problem?.type === 'urn:genai:problem:endpoint-not-allowed')
      return t('datasets.endpointNotAllowed');
    const known = endpointProblems[error.status];
    if (known) return t(known);
  }
  return failureText(t, error);
};

const websiteOf = (f: Form) =>
  withPageFields<Extract<PipelineSource, { kind: 'website' }>>(
    {
      kind: 'website',
      sitemap: f.sitemap.trim(),
      include: toGlobs(f.include),
      exclude: toGlobs(f.exclude),
    },
    f.pageFields,
  );

const sourceOf = (f: Form): PipelineSource =>
  formatOf(f.source)
    ? { ...locationOf(f.parquetPlace), mapping: withShownFields(undefined, f.shown) }
    : f.source === 'web'
      ? websiteOf(f)
      : f.source === 'upload'
        ? { kind: 'upload' }
        : kudosSourceOf(f.kudos);

export const LiveNewDataset = ({
  api,
  tenant,
  tenantName,
  source = 'web',
  back,
  onCreated,
  onCancel,
}: {
  api: ApiClient;
  tenant: string;
  tenantName: string;
  source?: Source;
  back?: string | undefined;
  onCreated: (fullId: string) => void;
  onCancel: () => void;
}) => {
  const t = useT();
  const fmt = useFormat();
  const tRef = useRef(t);
  tRef.current = t;
  const [f, setF] = useState<Form>(() => ({
    ...blank,
    source,
    schedule: source === 'upload' ? 'none' : 'daily',
    parquetPlace: placeForFormat(blankPlace, formatOf(source) ?? 'parquet'),
  }));
  const [busy, setBusy] = useState('');
  const [failure, setFailure] = useState('');
  const [readFailure, setReadFailure] = useState('');
  const [kudosProblems, setKudosProblems] = useState<KudosProblems>({});
  const [fieldProblems, setFieldProblems] = useState<PageFieldProblems>({});
  const summaryRef = useRef<ComponentRef<typeof ErrorSummary>>(null);
  const done = useRef<{
    id?: string;
    created?: boolean;
    pipeline?: boolean;
    uploaded?: boolean;
    /** The name and scope the dataset was made with; a try again may change them. */
    createdAs?: { name: string; searchScope: SearchScope };
  }>({});
  const [engines, retryEngines] = useAsync(
    (signal) => api.searchEngines.endpoints(tenant, signal),
    [api, tenant],
  );
  const [existing, retryExisting] = useAsync(
    (signal) => api.datasets.list(tenant, signal),
    [api, tenant],
  );
  const kudos = f.source === 'kudos';
  const [kudosSchema, retryKudosSchema] = useKudosSchema(api, kudos);
  const prerequisitesReady =
    engines.status === 'ready' &&
    existing.status === 'ready' &&
    (!kudos || (kudosSchema.status === 'ready' && kudosSchema.data !== undefined));
  const limits = useColumnLimits(api);
  const set = (patch: Partial<Form> | ((x: Form) => Partial<Form>)) =>
    setF((x) => ({ ...x, ...(typeof patch === 'function' ? patch(x) : patch) }));

  const engine =
    engines.status === 'ready'
      ? engines.data.engines.find((e) => e.id === platformEngine)
      : undefined;
  const embedding = engines.status === 'ready' ? engines.data.defaultEmbedding : null;
  const known =
    engine?.dataLocation && embedding?.residency
      ? widest(engine.dataLocation, embedding.residency)
      : undefined;
  const residency = known ?? 'global';
  const takenNames =
    existing.status === 'ready' ? existing.data.map((d) => d.name.trim().toLowerCase()) : [];
  const errors = f.tried ? errorsFor(t, f, takenNames, limits) : {};
  const errorList = Object.entries(errors) as [FieldKey, string][];
  const okFiles = f.files.filter((x) => !x.problem);

  const samePlace = (place: ParquetPlace) =>
    JSON.stringify(locationOf(place)) === JSON.stringify(locationOf(f.parquetPlace));

  const start = async () => {
    setFailure('');
    if (!prerequisitesReady) return;
    const taken = existing.status === 'ready' ? existing.data.map((d) => d.id) : [];
    const reason = f.reason.trim();
    if (f.source === 'endpoint') {
      try {
        setBusy(tRef.current('datasets.busyCreating'));
        const created = await api.datasets.createEndpoint(
          tenant,
          {
            name: f.name.trim(),
            residency: f.endpointResidency,
            searchScope: f.searchScope,
            endpointSource: { url: f.endpointUrl.trim(), auth: authOf(f) },
          },
          reason,
        );
        onCreated(created.fullId);
      } catch (error) {
        setFailure(endpointFailure(tRef.current, error));
        setBusy('');
      }
      return;
    }
    const id = done.current.id ?? uniqueId(f.name, taken);
    done.current.id = id;
    const pipelineId = pipelineIds[f.source];
    try {
      if (!done.current.created) {
        setBusy(tRef.current('datasets.busyCreating'));
        await api.datasets.create(
          tenant,
          id,
          {
            name: f.name.trim(),
            endpoint: platformEngine,
            residency,
            searchScope: f.searchScope,
            ...(embedding
              ? { embedding: { model: embedding.model, dimensions: embedding.dimensions } }
              : {}),
          },
          reason,
        );
        done.current.created = true;
        done.current.createdAs = { name: f.name.trim(), searchScope: f.searchScope };
      }
      const made = done.current.createdAs;
      if (made && (made.name !== f.name.trim() || made.searchScope !== f.searchScope)) {
        // The dataset was made at the column read or a refused try; the name or scope changed since.
        const change = { name: f.name.trim(), searchScope: f.searchScope };
        await api.datasets.rename(tenant, id, change, reason);
        done.current.createdAs = change;
      }
      if (formatOf(f.source) && !done.current.pipeline) {
        // The API reads the file again, so a column or key the file lost since is named before saving.
        const source = sourceOf(f) as TableSource;
        let checked: SourcePreview;
        try {
          checked = await api.datasets.previewSource(tenant, id, source);
        } catch (error) {
          setReadFailure(readFailureText(tRef.current, error));
          setBusy('');
          return;
        }
        if (checked.refused?.length) {
          set({ preview: checked });
          setFailure(tRef.current('datasets.jsonlRefusedSave'));
          setBusy('');
          return;
        }
        if (checked.missing.length && refusesMissing(checked)) {
          set({ preview: checked });
          setFailure(
            tableWords(tRef.current, f.parquetPlace.format).missingColumns(checked.missing),
          );
          setBusy('');
          return;
        }
      }
      if (!done.current.pipeline) {
        setBusy(tRef.current('datasets.busyPipeline'));
        await api.datasets.createPipeline(
          tenant,
          id,
          {
            id: pipelineId,
            name: f.name.trim(),
            source: sourceOf(f),
            schedule: f.schedule,
          },
          reason,
        );
        done.current.pipeline = true;
      }
      if (f.source === 'upload' && !done.current.uploaded) {
        setBusy(tRef.current('datasets.busyUploading'));
        await api.datasets.upload(
          tenant,
          id,
          okFiles.map((x) => x.file),
          reason,
        );
        done.current.uploaded = true;
      }
      setBusy(tRef.current('datasets.busyStarting'));
      await api.datasets.execute(tenant, id, pipelineId, reason);
      onCreated(`${tenant}/${id}`);
    } catch (error) {
      const refused = f.source === 'kudos' ? kudosRefusal(tRef.current, error, f.kudos) : {};
      setKudosProblems(refused);
      const fields = f.source === 'web' ? pageFieldRefusal(error, f.pageFields) : {};
      setFieldProblems(fields);
      const rest = besidesPageFields(error);
      setFailure(
        refusalWords(refused) ||
          [pageFieldWords(fields), rest === undefined ? '' : failureText(tRef.current, rest)]
            .filter(Boolean)
            .join(' '),
      );
      setBusy('');
    }
  };

  const datasetFirst = async (reason: string) => {
    const taken = existing.status === 'ready' ? existing.data.map((d) => d.id) : [];
    const id = done.current.id ?? uniqueId(f.name, taken);
    done.current.id = id;
    if (!done.current.created) {
      setBusy(tRef.current('datasets.busyCreating'));
      await api.datasets.create(
        tenant,
        id,
        {
          name: f.name.trim(),
          endpoint: platformEngine,
          residency,
          searchScope: f.searchScope,
          ...(embedding
            ? { embedding: { model: embedding.model, dimensions: embedding.dimensions } }
            : {}),
        },
        reason,
      );
      done.current.created = true;
      done.current.createdAs = { name: f.name.trim(), searchScope: f.searchScope };
    }
    return id;
  };

  // Reads the file's columns and first rows through the API, as a run would read them (issue 1441).
  const readColumns = async () => {
    if (busy || !prerequisitesReady) return;
    const e = errorsFor(t, f, takenNames, limits);
    if (e.name || e.reason || e.parquetPlace) {
      set({ tried: true });
      setTimeout(() => summaryRef.current?.focus(), 30);
      return;
    }
    setReadFailure('');
    const reason = f.reason.trim();
    try {
      const id = await datasetFirst(reason);
      let place = f.parquetPlace;
      if (place.way === 'upload' && f.parquetFile && !done.current.uploaded) {
        setBusy(tRef.current('datasets.busyUploading'));
        const result = await api.datasets.upload(tenant, id, [f.parquetFile], reason);
        // The dataset stores a file under a cleaned name, which is the name a source reads.
        const stored = result.uploaded[0];
        if (!stored) {
          const skipped = result.skipped[0];
          setReadFailure(
            skipped
              ? reasonText(tRef.current, skipped.reason)
              : tableWords(tRef.current, place.format).uploadProblem,
          );
          setBusy('');
          return;
        }
        done.current.uploaded = true;
        place = { ...place, upload: stored.name };
        set({ parquetPlace: place });
      }
      setBusy(tableWords(tRef.current, place.format).readingColumns);
      const preview = await api.datasets.previewSource(tenant, id, locationOf(place));
      set((x) => ({
        preview,
        asked: false,
        shown: x.shown.id ? x.shown : guessedFields(preview.columns.map((c) => c.name)),
      }));
    } catch (error) {
      setReadFailure(readFailureText(tRef.current, error));
    }
    setBusy('');
  };

  // The page is read for a dataset, as a file's columns are, so the dataset is made first.
  const tryPageFields = async (page: string) => {
    if (busy || !prerequisitesReady) return undefined;
    const e = errorsFor(t, f, takenNames, limits);
    if (e.name || e.reason || e.sitemap) {
      set({ tried: true });
      setTimeout(() => summaryRef.current?.focus(), 30);
      return undefined;
    }
    try {
      const id = await datasetFirst(f.reason.trim());
      setBusy(tRef.current('datasets.pageTrying'));
      return await api.datasets.previewSource(tenant, id, {
        ...websiteOf(f),
        ...(page ? { page } : {}),
      });
    } finally {
      setBusy('');
    }
  };

  const showDocuments = async () => {
    const id = done.current.id;
    if (busy || !id || !f.preview) return;
    setBusy(tableWords(tRef.current, f.parquetPlace.format).readingColumns);
    try {
      const preview = await api.datasets.previewSource(tenant, id, {
        ...locationOf(f.parquetPlace),
        mapping: withShownFields(undefined, f.shown),
      });
      set({ preview, asked: true });
    } catch (error) {
      setReadFailure(readFailureText(tRef.current, error));
    }
    setBusy('');
  };

  const submit = () => {
    if (busy) return;
    const typed = { ...f, submitted: true, kudos: withHalfTyped(f.kudos, 'felt-kudos') };
    set({ submitted: true, kudos: typed.kudos });
    if (Object.keys(errorsFor(t, typed, takenNames, limits)).length) {
      set({ tried: true });
      setTimeout(() => summaryRef.current?.focus(), 30);
      return;
    }
    const unsent = f.source === 'web' ? unsendable(t, f.pageFields) : {};
    setFieldProblems(unsent);
    if (Object.keys(unsent).length > 0) {
      setFailure(pageFieldWords(unsent));
      return;
    }
    void start();
  };

  const addFiles = (files: File[]) =>
    set((x) => ({
      files: [
        ...x.files,
        ...files.map((file) => {
          const problem = fileProblem(t, file);
          return problem ? { file, problem } : { file };
        }),
      ],
    }));

  return (
    <div className="stack dataset-page new-dataset">
      {back ? (
        <BackLink label={t('datasets.backToService')} href={back} />
      ) : (
        <BackLink label={t('datasets.title')} href="#/datasets" />
      )}
      <div className="stack-xs">
        <Heading level={1} data-size="md">
          {t('datasets.newTitle')}
        </Heading>
        <p className="lead">{t('datasets.newLead')}</p>
      </div>
      {existing.status === 'error' ? (
        <div className="stack-xs">
          <Paragraph data-size="sm">{t('datasets.existingUnknown')}</Paragraph>
          <ErrorState error={existing.error} onRetry={retryExisting} headingLevel={2} />
        </div>
      ) : null}
      {errorList.length > 0 ? (
        <ErrorSummary ref={summaryRef} tabIndex={-1}>
          <ErrorSummary.Heading>{t('datasets.fixFirst')}</ErrorSummary.Heading>
          <ErrorSummary.List>
            {errorList.map(([key, text]) => (
              <ErrorSummary.Item key={key}>
                <ErrorSummary.Link href={anchors[key]}>{text}</ErrorSummary.Link>
              </ErrorSummary.Item>
            ))}
          </ErrorSummary.List>
        </ErrorSummary>
      ) : null}
      <form
        className="stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Textfield
          id="felt-navn"
          className="narrow-field"
          label={t('datasets.name')}
          description={t('datasets.newNameHelp')}
          value={f.name}
          error={errors.name}
          onChange={(e) => set({ name: e.target.value })}
        />
        <Fieldset className="source-options">
          <Fieldset.Legend>{t('datasets.whereFrom')}</Fieldset.Legend>
          {choices.map(([id, label, desc]) => (
            <label key={id} className={f.source === id ? 'source-option checked' : 'source-option'}>
              <input
                className="ds-input"
                type="radio"
                name="kilde"
                checked={f.source === id}
                // A read that ends after a switch would fill in the other kind's file and fields.
                disabled={Boolean(busy)}
                onChange={() => {
                  const format = formatOf(id);
                  if (format && format !== f.parquetPlace.format) {
                    done.current.uploaded = false;
                    setReadFailure('');
                  }
                  set((x) => {
                    const next = {
                      source: id,
                      schedule: id === 'upload' ? ('none' as const) : ('daily' as const),
                    };
                    if (!format || format === x.parquetPlace.format) return next;
                    // Another file kind: the file, keys and fields of the last one are not this one's.
                    return {
                      ...next,
                      preview: undefined,
                      asked: false,
                      parquetFile: undefined,
                      shown: shownFields(undefined),
                      parquetPlace: placeForFormat(x.parquetPlace, format),
                    };
                  });
                }}
              />
              <span className="stack-xs">
                <span className="source-option-label">{t(label)}</span>
                <span className="source-option-desc">{t(desc)}</span>
              </span>
            </label>
          ))}
        </Fieldset>
        {f.source === 'web' ? (
          <div className="stack">
            <Textfield
              id="felt-sitemap"
              className="narrow-field"
              type="url"
              placeholder="https://"
              label={t('datasets.sitemapLabel')}
              description={t('datasets.sitemapHelp')}
              value={f.sitemap}
              error={errors.sitemap}
              onChange={(e) => set({ sitemap: e.target.value })}
            />
            <div className="two-col">
              <Field>
                <Label htmlFor="felt-med">{t('datasets.includeOnly')}</Label>
                <Field.Description>{t('datasets.includeHelp')}</Field.Description>
                <Textarea
                  id="felt-med"
                  rows={3}
                  value={f.include}
                  onChange={(e) => set({ include: e.target.value })}
                />
              </Field>
              <Field>
                <Label htmlFor="felt-utelat">{t('datasets.exclude')}</Label>
                <Field.Description>{t('datasets.excludeHelpLive')}</Field.Description>
                <Textarea
                  id="felt-utelat"
                  rows={3}
                  value={f.exclude}
                  onChange={(e) => set({ exclude: e.target.value })}
                />
              </Field>
            </div>
            <PageFields
              id="felt-sidefelt"
              source={JSON.stringify([f.sitemap, f.include, f.exclude])}
              value={f.pageFields}
              problems={fieldProblems}
              tryNote={t('datasets.pageTryCreates')}
              onChange={(pageFields) => {
                set({ pageFields });
                setFailure('');
              }}
              onProblems={setFieldProblems}
              onTry={tryPageFields}
            />
          </div>
        ) : null}
        {f.source === 'endpoint' ? (
          <div className="stack">
            <Textfield
              id="felt-endepunkt"
              className="narrow-field"
              type="url"
              placeholder="https://"
              label={t('datasets.endpointUrl')}
              description={t('datasets.endpointUrlHelp')}
              value={f.endpointUrl}
              error={errors.endpointUrl}
              onChange={(e) => set({ endpointUrl: e.target.value })}
            />
            <Field className="narrow-field">
              <Label htmlFor="felt-sted">{t('datasets.endpointLocation')}</Label>
              <Field.Description>{t('datasets.endpointLocationHelp')}</Field.Description>
              <Select
                id="felt-sted"
                value={f.endpointResidency}
                onChange={(e) =>
                  set({
                    endpointResidency:
                      endpointLocations.find(([r]) => r === e.target.value)?.[0] ?? 'global',
                  })
                }
              >
                {endpointLocations.map(([value, label]) => (
                  <Select.Option key={value} value={value}>
                    {t(label)}
                  </Select.Option>
                ))}
              </Select>
            </Field>
            <Field className="narrow-field">
              <Label htmlFor="felt-innlogging">{t('datasets.endpointAuth')}</Label>
              <Select
                id="felt-innlogging"
                value={f.auth}
                onChange={(e) => set({ auth: e.target.value as AuthKind })}
              >
                {authKinds.map(([value, label]) => (
                  <Select.Option key={value} value={value}>
                    {t(label)}
                  </Select.Option>
                ))}
              </Select>
            </Field>
            {f.auth === 'api-key' ? (
              <>
                <Textfield
                  id="felt-innlogging-verdi"
                  className="narrow-field"
                  type="password"
                  autoComplete="off"
                  label={t('datasets.apiKey')}
                  description={t('datasets.apiKeyHelp')}
                  value={f.apiKey}
                  error={errors.auth}
                  onChange={(e) => set({ apiKey: e.target.value })}
                />
                <Textfield
                  id="felt-innlogging-header"
                  className="narrow-field"
                  autoComplete="off"
                  label={t('datasets.apiKeyHeader')}
                  description={t('datasets.apiKeyHeaderHelp')}
                  placeholder="x-api-key"
                  value={f.apiKeyHeader}
                  error={errors.header}
                  onChange={(e) => set({ apiKeyHeader: e.target.value })}
                />
              </>
            ) : null}
          </div>
        ) : null}
        {f.source === 'kudos' ? (
          <KudosSlice
            schema={kudosSchema}
            onRetry={retryKudosSchema}
            id="felt-kudos"
            value={f.kudos}
            problems={kudosProblems}
            tried={f.tried}
            onChange={(kudos, field) => {
              set({ kudos });
              setFailure('');
              setKudosProblems((x) => withoutProblem(x, field));
            }}
          />
        ) : null}
        {formatOf(f.source) ? (
          <div className="stack" id="felt-parquet-sted">
            <ParquetPlaceFields
              place={f.parquetPlace}
              problem={errors.parquetPlace ? placeProblem(f.parquetPlace) : undefined}
              onChange={(parquetPlace) => {
                if (parquetPlace.upload !== f.parquetPlace.upload) done.current.uploaded = false;
                if (!samePlace(parquetPlace)) setReadFailure('');
                set({
                  parquetPlace,
                  asked: false,
                  ...(samePlace(parquetPlace) ? {} : { preview: undefined }),
                });
              }}
              upload={
                <>
                  <FilePicker
                    id="parquet-filvelger"
                    label={t('datasets.parquetChooseFile')}
                    accept={`.${f.parquetPlace.format}`}
                    multiple={false}
                    hint={tableWords(t, f.parquetPlace.format).dropHelp}
                    onFiles={(files) => {
                      const file = files.find(
                        (x) => fileFormatOf(x.name) === f.parquetPlace.format,
                      );
                      done.current.uploaded = false;
                      setReadFailure('');
                      setF((x) => {
                        const rest = { ...x, preview: undefined, asked: false };
                        delete rest.parquetFile;
                        return file
                          ? {
                              ...rest,
                              parquetFile: file,
                              parquetPlace: { ...x.parquetPlace, upload: file.name },
                            }
                          : { ...rest, parquetPlace: { ...x.parquetPlace, upload: '' } };
                      });
                    }}
                  />
                  {f.parquetFile ? (
                    <span className="meta">
                      <strong>{f.parquetFile.name}</strong> {sizeText(t, fmt, f.parquetFile.size)}
                    </span>
                  ) : null}
                </>
              }
            />
            <div className="stack-xs">
              <div>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void readColumns()}
                  aria-disabled={Boolean(busy) || !prerequisitesReady || undefined}
                >
                  {tableWords(t, f.parquetPlace.format).readColumns}
                </Button>
              </div>
              {!done.current.created ? (
                <span className="meta">{tableWords(t, f.parquetPlace.format).createsNow}</span>
              ) : null}
            </div>
            {readFailure ? (
              <Alert data-color="danger" data-size="sm" role="alert">
                <Heading level={2} data-size="2xs">
                  {t('datasets.parquetCouldNotRead')}
                </Heading>
                <Paragraph data-size="sm">{readFailure}</Paragraph>
              </Alert>
            ) : null}
            {f.preview ? (
              <ParquetColumns
                api={api}
                preview={f.preview}
                shown={f.shown}
                onChange={(shown) => set({ shown, asked: false })}
                problems={
                  f.tried
                    ? columnProblems(
                        f.shown,
                        f.preview.columns.map((c) => c.name),
                        limits,
                      )
                    : undefined
                }
                onShowDocuments={() => void showDocuments()}
                busy={Boolean(busy)}
                asked={f.asked}
                format={f.parquetPlace.format}
              />
            ) : null}
          </div>
        ) : null}
        {f.source === 'upload' ? (
          <div className="stack-sm">
            <FilePicker id="filvelger" onFiles={addFiles} />
            {errors.files ? <ValidationMessage>{errors.files}</ValidationMessage> : null}
            {f.files.length > 0 ? (
              <>
                <ul aria-label={t('datasets.chosenFiles')} className="file-list">
                  {f.files.map((x, i) => (
                    <li key={`${x.file.name}-${i}`}>
                      <span className="file-name">
                        <strong>{x.file.name}</strong>
                        <span className="meta">{sizeText(t, fmt, x.file.size)}</span>
                      </span>
                      <Tag data-size="sm" data-color={x.problem ? 'danger' : 'success'}>
                        {x.problem ? t('datasets.cannotRead') : t('datasets.canRead')}
                      </Tag>
                      {x.problem ? <span className="meta wrap">{x.problem}</span> : null}
                      <Button
                        variant="tertiary"
                        data-size="sm"
                        aria-label={t('datasets.removeFile', { name: x.file.name })}
                        onClick={() => set((s) => ({ files: s.files.filter((_, j) => j !== i) }))}
                      >
                        {t('common.remove')}
                      </Button>
                    </li>
                  ))}
                </ul>
                <span className="meta">
                  {t('datasets.readableOf', { ok: okFiles.length, total: f.files.length })}
                  {okFiles.length < f.files.length ? ` ${t('datasets.unreadableNotUploaded')}` : ''}
                </span>
              </>
            ) : null}
          </div>
        ) : null}
        {f.source !== 'endpoint' ? (
          <Fieldset>
            <Fieldset.Legend>{t('datasets.howOftenAgain')}</Fieldset.Legend>
            {frequencies.map(([value, label]) => (
              <Radio
                key={value}
                name="frequency"
                value={value}
                label={t(label)}
                checked={f.schedule === value}
                onChange={() => set({ schedule: value })}
              />
            ))}
          </Fieldset>
        ) : null}
        <Fieldset>
          <Fieldset.Legend>{t('datasets.whoSearchesQuestion')}</Fieldset.Legend>
          {scopeChoices.map((value) => (
            <Radio
              key={value}
              name="search-scope"
              value={value}
              label={
                value === 'tenant'
                  ? t('datasets.scopeTenant', { tenant: tenantName })
                  : t('datasets.scopeAll')
              }
              checked={f.searchScope === value}
              onChange={() => set({ searchScope: value })}
            />
          ))}
        </Fieldset>
        {f.source !== 'endpoint' ? (
          <section aria-labelledby="lagring-h" className="stack-xs">
            <Heading level={2} data-size="2xs" id="lagring-h">
              {t('datasets.whereStored')}
            </Heading>
            {engines.status === 'loading' ? (
              <Loading label={t('searchEngine.loading')} shape="list" rows={1} headingLevel={3} />
            ) : engines.status === 'error' ? (
              <ErrorState error={engines.error} onRetry={retryEngines} headingLevel={3} />
            ) : (
              <Paragraph data-size="sm">
                {t('datasets.storedIn', {
                  engine: engine?.title ?? t('datasets.builtinSearch'),
                })}
                {engine?.tech ? ` (${engine.tech})` : ''}
                {engine?.dataLocation
                  ? t('datasets.engineRunsAt', { place: t(residencyWords[engine.dataLocation]) })
                  : t('datasets.engineRunsUnknown')}{' '}
                {embedding
                  ? t('datasets.embeddingSent', {
                      model: embedding.model.split('/').pop() ?? '',
                      place: embedding.residency
                        ? t(residencyWords[embedding.residency])
                        : t('datasets.placeUnknown'),
                    })
                  : t('datasets.noEmbedding')}{' '}
                {usableBy(t, known)}
              </Paragraph>
            )}
          </section>
        ) : null}
        <div id="felt-begrunnelse">
          <ReasonField
            value={f.reason}
            onChange={(reason) => set({ reason })}
            showError={f.tried}
            description={t('datasets.reasonHelp')}
          />
        </div>
        <Alert data-color="info" data-size="sm">
          {t('datasets.backgroundNote')}
        </Alert>
        <div aria-live="polite">
          {busy ? (
            <span role="status" className="meta">
              {busy}
            </span>
          ) : null}
          {failure ? (
            <Alert data-color="danger" data-size="sm" role="alert">
              <Heading level={2} data-size="2xs">
                {t('datasets.couldNotStartTitle')}
              </Heading>
              <Paragraph data-size="sm">{failure}</Paragraph>
            </Alert>
          ) : null}
        </div>
        <div className="wizard-actions">
          <BusyButton
            type="submit"
            variant="primary"
            busy={Boolean(busy)}
            busyLabel={t('datasets.creating')}
            aria-disabled={!prerequisitesReady || undefined}
          >
            {t('datasets.createAndIngest')}
          </BusyButton>
          <Button type="button" variant="tertiary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        </div>
      </form>
    </div>
  );
};
