import {
  Button,
  Card,
  Field,
  Label,
  Link,
  Paragraph,
  Radio,
  Select,
  Tag,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { CpuIcon } from '@navikt/aksel-icons';
import { useFormat } from '@genai/i18n/react';
import { useState } from 'react';
import type { CatalogModel } from '../../api/models';
import type { EvalRun } from '../../api/quality';
import { modelBlockHref, useModelText } from '../../components/model-text';
import type { ServiceSpec } from '../../data/service-definition';
import { withFallback, withModel } from '../../data/service-form';
import { useAsync, type AsyncState } from '../../hooks';
import { useT } from '../../i18n';
import { useServiceV3 } from './context';
import {
  SettingButton,
  SettingCard,
  SetupRow,
  SetupSection,
  TypeTile,
  undoOf,
  useNotice,
  useOpenRow,
  useOtherEdition,
  type SectionMarker,
} from './setup-parts';
import { v3Href } from './tabs';
import {
  catalogModelName,
  listEstimates,
  measuredByModel,
  modelKey,
  modelRows,
  useModelName,
  visibleRows,
  type Measured,
  type MeasuredEdition,
  type ModelRow,
} from './setup-models';
import { useKr } from './money';
import { techniqueHref } from '../techniques/logic';
import { techniqueById, useTechniqueState } from '../techniques/store';
import {
  pinnedTechniques,
  rawPresetsOf,
  runModelsOf,
  type BoundTechnique,
  type PresetRole,
  type RunModels,
} from './setup-run-models';
import type { PlainKey } from '../../i18n';

const roleKeys: Record<Exclude<PresetRole, 'primary'>, PlainKey> = {
  planner: 'v3Setup.runPlanner',
  synthesis: 'v3Setup.runWrites',
  judge: 'v3Setup.runJudge',
  verifier: 'v3Setup.runVerifier',
};

const useRunModels = (): RunModels[] => {
  const t = useT();
  const { api, tenant, definition } = useServiceV3();
  const store = useTechniqueState({ api, tenant, locale: t.locale === 'en' ? 'en' : 'nb' });
  const refs = pinnedTechniques(definition.spec);
  const owners = refs.map((ref): 'digdir' | 'own' =>
    techniqueById(store, ref.split('@')[0] ?? '')?.owner === 'digdir' ? 'digdir' : 'own',
  );
  const [pinned] = useAsync(
    async (signal) =>
      Object.fromEntries(
        await Promise.all(
          refs.map(async (ref, at) => {
            const [id = '', version] = ref.split('@');
            const owner = owners[at] ?? 'own';
            const detail = await api.techniques
              .get(tenant, id, { owner, version: Number(version) }, signal)
              .catch(() => undefined);
            return [ref, detail?.definition] as const;
          }),
        ),
      ),
    [api, tenant, refs.join(','), owners.join(',')],
  );
  const techniqueOf = (id: string, version?: number): BoundTechnique | undefined => {
    const found = techniqueById(store, id);
    if (!found) return undefined;
    const latest = version === undefined || found.version === version;
    const source = latest
      ? found.api?.definition
      : pinned.status === 'ready'
        ? pinned.data[`${id}@${version}`]
        : undefined;
    const raw = rawPresetsOf(source);
    if (!latest && raw.length === 0) return undefined;
    return {
      id: found.id,
      name: found.name,
      presets: raw.length ? raw : found.presets.map((p) => ({ id: p.id })),
    };
  };
  return runModelsOf(definition.spec, techniqueOf);
};

const FallbackRow = ({ models, current }: { models: CatalogModel[]; current: string }) => {
  const t = useT();
  const text = useModelText();
  const { definition, inUse, patch, isNew, readOnly } = useServiceV3();
  const s = definition.spec;
  const fallbackText = (spec: ServiceSpec) =>
    spec.model.fallback
      ? (catalogModelName(spec.model.fallback, models) ?? spec.model.fallback)
      : t('setup.noFallback');
  const select = (
    <Select
      aria-label={t('v3Setup.fallbackRow')}
      value={s.model.fallback ?? ''}
      onChange={(e) => {
        const next = e.target.value;
        patch((cur) => withFallback(cur.spec, next));
      }}
    >
      <Select.Option value="">{t('setup.noFallback')}</Select.Option>
      {models
        .filter((m) => m.id !== current && (m.available !== false || m.id === s.model.fallback))
        .map((m) => (
          <Select.Option key={m.id} value={m.id}>
            {`${m.name ?? m.id} (${text.where(m.residency)})`}
          </Select.Option>
        ))}
    </Select>
  );
  if (isNew && !readOnly)
    return (
      <Field>
        <Label>{t('v3Setup.fallbackRow')}</Label>
        {select}
      </Field>
    );
  return (
    <div className="v3-setup-rows">
      <SetupRow
        rowKey="fallback"
        label={t('v3Setup.fallbackRow')}
        value={fallbackText(s)}
        inUseValue={inUse ? fallbackText(inUse.spec) : undefined}
        editor={select}
      />
    </div>
  );
};

const useEditionWord = () => {
  const t = useT();
  return (edition: MeasuredEdition) =>
    edition === 'draft'
      ? t('v3Setup.measuredDraft')
      : edition === 'inUse'
        ? t('v3Setup.measuredInUse')
        : t('v3Setup.measuredVersion', { version: edition });
};

const useTestSetSize = (testSet: string | undefined) => {
  const { api, tenant, id, live, isNew } = useServiceV3();
  const [sets] = useAsync(
    async (signal) =>
      live && !isNew && testSet ? api.quality.testSets(tenant, id, signal) : undefined,
    [api, tenant, id, live, isNew, testSet],
  );
  return sets.status === 'ready' ? sets.data?.find((s) => s.id === testSet)?.cases : undefined;
};

const Picker = ({
  rows,
  current,
  inUseKey,
  measured,
  estimate,
  onPick,
  onClose,
}: {
  rows: AsyncState<ModelRow[]>;
  current: string;
  inUseKey: string | undefined;
  measured: Map<string, Measured>;
  estimate: (row: ModelRow | undefined) => number | undefined;
  onPick: (row: ModelRow) => void;
  onClose: () => void;
}) => {
  const t = useT();
  const f = useFormat();
  const text = useModelText();
  const kroner = useKr();
  const editionWord = useEditionWord();
  const [all, setAll] = useState(false);
  const list = rows.status === 'ready' ? visibleRows(rows.data, all, current) : [];
  const basis =
    measured.get(modelKey(current)) ??
    [...measured.values()].sort((a, b) => b.at.localeCompare(a.at))[0];
  const setSize = useTestSetSize(basis?.testSet);
  return (
    <div className="v3-setup-picker">
      <div className="v3-setup-picker-head">
        <span className="v3-setup-picker-title">{t('v3Setup.pickModel')}</span>
        <ToggleGroup
          data-size="sm"
          data-color="accent"
          aria-label={t('v3Setup.filterLabel')}
          value={all ? 'all' : 'usable'}
          onChange={(v) => setAll(v === 'all')}
        >
          <ToggleGroup.Item value="usable">{t('v3Setup.filterUsable')}</ToggleGroup.Item>
          <ToggleGroup.Item value="all">{t('v3Setup.filterAll')}</ToggleGroup.Item>
        </ToggleGroup>
      </div>
      {rows.status === 'loading' ? null : rows.status === 'error' ? (
        <Paragraph data-size="sm">{t('v3Setup.modelsFailed')}</Paragraph>
      ) : list.length === 0 ? (
        <Paragraph data-size="sm">{t('v3Setup.noModels')}</Paragraph>
      ) : (
        <table className="v3-setup-models">
          <thead>
            <tr>
              <th scope="col">
                <span className="visually-hidden">{t('v3Setup.chosenColumn')}</span>
              </th>
              <th scope="col">{t('v3Setup.colModel')}</th>
              <th scope="col">{t('v3Setup.colData')}</th>
              <th scope="col">{t('v3Setup.colCost')}</th>
              <th scope="col">{t('v3Setup.colScore')}</th>
              <th scope="col">{t('v3Setup.colStatus')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((row) => {
              const chosen = row.key === modelKey(current);
              const m = measured.get(row.key);
              const refused = !row.available && row.reason === 'not_allowed';
              const guess = m?.costPerAnswer == null ? estimate(row) : undefined;
              return (
                <tr key={row.key} data-chosen={chosen || undefined}>
                  <td>
                    <Radio
                      name="v3-model"
                      aria-label={t('v3Setup.pickRow', { name: row.name })}
                      checked={chosen}
                      disabled={refused && !chosen}
                      onChange={() => !chosen && onPick(row)}
                    />
                  </td>
                  <td>
                    <span className="v3-setup-model-name">
                      <TypeTile icon={CpuIcon} />
                      {row.name}
                    </span>
                  </td>
                  <td>{text.where(row.residency)}</td>
                  <td className="v3-num">
                    {m?.costPerAnswer != null ? (
                      <>
                        {kroner(m.costPerAnswer)}
                        <span className="v3-setup-edition">{t('v3Setup.measuredShort')}</span>
                      </>
                    ) : guess !== undefined ? (
                      <>
                        {kroner(guess)}
                        <span className="v3-setup-edition">{t('v3Setup.fromListPrice')}</span>
                      </>
                    ) : (
                      t('v3Setup.notMeasured')
                    )}
                  </td>
                  <td className="v3-num">
                    {m?.score != null
                      ? [
                          `${editionWord(m.edition)} ${f.percent(m.score, 0)}`,
                          ...(m.inUseScore !== undefined
                            ? [`${editionWord('inUse')} ${f.percent(m.inUseScore, 0)}`]
                            : []),
                        ].map((line) => (
                          <span key={line} className="v3-setup-score-line">
                            {line}
                          </span>
                        ))
                      : t('v3Setup.notMeasured')}
                  </td>
                  <td className="v3-setup-model-reason">
                    {!row.available ? (
                      <>
                        <span>
                          {row.reason === 'requires_approval'
                            ? t('modelWords.reasonRequiresApproval')
                            : t('modelWords.reasonNotAllowed')}
                        </span>
                        <Link
                          href={modelBlockHref(row.id)}
                          aria-label={t('modelWords.requestAccess', { name: row.name })}
                        >
                          {t('modelWords.requestAccessShort')}
                        </Link>
                      </>
                    ) : row.key === inUseKey ? (
                      <Tag data-size="sm" data-color="neutral">
                        {t('v3Setup.inUseTag')}
                      </Tag>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="v3-setup-picker-foot">
        <Paragraph data-size="sm" className="v3-setup-meta">
          {basis
            ? `${
                setSize && setSize !== basis.cases
                  ? t('v3Setup.measuredBasisOf', {
                      count: basis.cases,
                      of: setSize,
                      date: f.date(basis.at, 'medium'),
                    })
                  : t('v3Setup.measuredBasis', {
                      count: basis.cases,
                      date: f.date(basis.at, 'medium'),
                    })
              } `
            : null}
          {`${t('v3Setup.estimateBasis')} `}
          <Link href={modelBlockHref(current)}>{t('v3Setup.aboutModel')}</Link>
        </Paragraph>
        <Button variant="tertiary" data-size="sm" onClick={onClose}>
          {t('v3Setup.close')}
        </Button>
      </div>
    </div>
  );
};

export const ModelSection = ({
  catalog,
  runs,
  marker,
}: {
  catalog: AsyncState<CatalogModel[]>;
  runs: EvalRun[];
  marker?: SectionMarker | undefined;
}) => {
  const t = useT();
  const f = useFormat();
  const text = useModelText();
  const kroner = useKr();
  const {
    api,
    tenant,
    id,
    live,
    definition,
    inUse,
    inUseVersion,
    draftRevision,
    patch,
    readOnly,
    edition,
    routeId,
  } = useServiceV3();
  const { isOpen, openIt, close } = useOpenRow('model');
  const nameOf = useModelName();
  const runGroups = useRunModels();
  const runsOwn = runGroups[0];
  const fromTechnique = runsOwn?.primaryFromTechnique ? runsOwn.technique : undefined;
  const lang = t.locale === 'en' ? 'en' : 'nb';
  const roleRows =
    runGroups.length === 1 && runsOwn && (runsOwn.roles.length > 1 || fromTechnique)
      ? runsOwn.roles.map(({ role, model }) => ({
          label:
            role === 'primary'
              ? t(
                  runsOwn.roles.some((r) => r.role === 'synthesis')
                    ? 'v3Setup.runOtherSteps'
                    : 'v3Setup.runWrites',
                )
              : t(roleKeys[role]),
          value: nameOf(model),
        }))
      : [];
  const runPrimary = runsOwn?.roles.find((r) => r.role === 'primary')?.model;
  const { notify } = useNotice();
  const current = (fromTechnique ? runPrimary : undefined) ?? definition.spec.model.primary;
  const [options] = useAsync(
    async (signal) =>
      live ? await api.playground.options(tenant, signal).catch(() => undefined) : undefined,
    [api, tenant, live],
  );
  const gate =
    options.status === 'ready' && options.data
      ? new Map(options.data.models.map((m) => [modelKey(m.id), m.status]))
      : undefined;
  const listPrices =
    options.status === 'ready' && options.data
      ? new Map(
          options.data.models.flatMap((m) => (m.price ? [[modelKey(m.id), m.price] as const] : [])),
        )
      : undefined;
  const rows: AsyncState<ModelRow[]> =
    catalog.status === 'ready'
      ? options.status === 'loading'
        ? { status: 'loading' }
        : { status: 'ready', data: modelRows(catalog.data, current, gate, listPrices) }
      : catalog;
  const all = rows.status === 'ready' ? rows.data : [];
  const row = all.find((r) => r.key === modelKey(current));
  const residency =
    row?.residency ??
    (catalog.status === 'ready'
      ? catalog.data.find((m) => m.id === current)?.residency
      : undefined);
  const showsInUse = edition === 'inUse';
  const measured = measuredByModel(
    showsInUse
      ? runs.filter(
          (r) =>
            r.version !== 'draft' && (inUseVersion === undefined || r.version === inUseVersion),
        )
      : runs,
    inUseVersion,
    draftRevision,
  );
  const own = measured.get(modelKey(current));
  const estimate = listEstimates(definition);
  const guess = own?.costPerAnswer == null && !showsInUse ? estimate(row) : undefined;
  const setSize = useTestSetSize(own?.testSet);
  const inUseModel = inUse?.spec.model.primary;
  const other = useOtherEdition();
  const changed = other.shown && inUseModel && modelKey(inUseModel) !== modelKey(current);
  const price =
    own?.costPerAnswer != null
      ? setSize && setSize !== own.cases
        ? t('v3Setup.costMeasuredOf', {
            cost: kroner(own.costPerAnswer),
            date: f.date(own.at, 'medium'),
            count: own.cases,
            of: setSize,
          })
        : t('v3Setup.costMeasured', {
            cost: kroner(own.costPerAnswer),
            date: f.date(own.at, 'medium'),
            count: own.cases,
          })
      : guess !== undefined
        ? t('v3Setup.costFromList', { cost: kroner(guess) })
        : t('v3Setup.notMeasured');
  const model = catalog.status === 'ready' ? catalog.data.find((m) => m.id === current) : undefined;
  const facts = [
    residency ? t('v3Setup.modelWhere', { where: text.where(residency) }) : '',
    price,
    changed ? other.text(nameOf(inUseModel)) : '',
  ].filter(Boolean);
  return (
    <SetupSection
      id="omrade-model"
      title={t('v3Setup.modelTitle')}
      question={t('v3Setup.modelAsk')}
      marker={fromTechnique ? undefined : marker}
    >
      {isOpen && !readOnly && !fromTechnique ? (
        <Card data-color="neutral" className="v3-setup-card">
          <Picker
            rows={rows}
            current={current}
            inUseKey={inUseModel ? modelKey(inUseModel) : undefined}
            measured={measured}
            estimate={estimate}
            onPick={(next) => {
              const change = withModel(definition.spec, next.id);
              notify({
                section: 'omrade-model',
                text: t('v3Setup.savedInTest'),
                undo: undoOf(definition, change),
                after: change,
              });
              patch(change);
            }}
            onClose={close}
          />
        </Card>
      ) : (
        <SettingCard
          icon={CpuIcon}
          title={nameOf(current)}
          explain={t('v3Setup.modelExplain')}
          facts={facts}
          details={[
            ...roleRows,
            { label: t('v3Setup.detailModelId'), value: <code>{current}</code> },
            ...(model?.maker ? [{ label: t('v3Setup.detailMaker'), value: model.maker }] : []),
            ...(model?.operator
              ? [
                  {
                    label: t('v3Setup.detailOperator'),
                    value: [model.operator.name, model.operator.region].filter(Boolean).join(', '),
                  },
                ]
              : []),
            ...(residency
              ? [{ label: t('v3Setup.detailResidency'), value: <code>{residency}</code> }]
              : []),
          ]}
          detailsLink={
            <>
              {runsOwn?.technique && runGroups.length === 1 ? (
                <Paragraph data-size="sm" className="v3-setup-meta">
                  {t('v3Setup.runFromTechnique', {
                    name: runsOwn.technique.name,
                    preset: runsOwn.technique.preset.title?.[lang] ?? runsOwn.technique.preset.id,
                  })}
                </Paragraph>
              ) : null}
              <FallbackRow
                models={catalog.status === 'ready' ? catalog.data : []}
                current={current}
              />
              <Link href={modelBlockHref(current)}>{t('v3Setup.aboutModel')}</Link>
            </>
          }
          action={
            fromTechnique ? (
              <Button asChild variant="secondary" data-size="sm">
                <a href={techniqueHref(fromTechnique.id, id)}>{t('v3Setup.runEditInTechnique')}</a>
              </Button>
            ) : (
              <SettingButton label={t('v3Setup.switchModel')} onClick={openIt} open={false} />
            )
          }
        />
      )}
      {runGroups.length > 1 && !isOpen ? (
        <Paragraph data-size="sm" className="v3-setup-meta">
          {t('v3Setup.runVariantsLine', { count: runGroups.length })}{' '}
          <Link href={v3Href(routeId, 'advanced', edition, '/variants')}>
            {t('v3Setup.runVariantsLink')}
          </Link>
        </Paragraph>
      ) : null}
    </SetupSection>
  );
};
