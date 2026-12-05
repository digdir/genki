import {
  Button,
  Chip,
  Details,
  Paragraph,
  Radio,
  Select,
  Switch,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import type { ComponentProps, ReactNode } from 'react';
import {
  keepsOwnDocuments,
  projectDocumentsOn,
  strategySearchesFiles,
  takesConversationFiles,
} from '@genai/definitions/uploads';
import type { CatalogModel } from '../../api/models';
import { useModelText } from '../../components/model-text';
import type { OutputKind, ServiceSpec } from '../../data/service-definition';
import {
  datasetsOf,
  examplesOf,
  inputChoiceOn,
  inputChoices,
  languageModeOf,
  withConversationFiles,
  withKeptDocuments,
  withExamples,
  withFallback,
  withInputChoice,
  withLanguageMode,
  withOutputKind,
  type InputChoice,
  type LanguageMode,
} from '../../data/service-form';
import { takesOf } from '../../data/strategies';
import { useNarrow, type AsyncState } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { useRights } from '../../Shell';
import { InputFieldsEditor } from '../services/InputFormEditor';
import { MemorySwitch } from '../services/MemorySwitch';
import { OutputFieldsEditor } from '../services/OutputFieldsEditor';
import { piiConflict } from '../services/SetupTab';
import { TableColumnsEditor } from '../services/TableOutputEditor';
import { useServiceAddress } from '../service/service-address';
import { readsConversationFiles } from '../services/blocks/BlocksPanel';
import { useServiceV3 } from './context';
import { SetupRow, SetupSection } from './setup-parts';
import { catalogModelName } from './setup-models';

const inputKeys: Record<InputChoice, PlainKey> = {
  text: 'setup.inputText',
  files: 'setup.inputFiles',
  audio: 'setup.inputAudio',
  system: 'setup.inputSystem',
};

const outputKeys: Record<OutputKind, [PlainKey, PlainKey]> = {
  answer: ['setup.outputAnswer', 'setup.outputAnswerDesc'],
  fields: ['setup.outputFields', 'setup.outputFieldsDesc'],
  document: ['setup.outputDocument', 'setup.outputDocumentDesc'],
  table: ['setup.outputTable', 'setup.outputTableDesc'],
};

const languageKeys: Record<LanguageMode, PlainKey> = {
  nb: 'setup.langNb',
  nn: 'setup.langNn',
  en: 'setup.langEn',
  same: 'setup.langSame',
};

const templateKeys: Record<string, PlainKey> = {
  Svarbrev: 'setup.templateReply',
  Vedtaksutkast: 'setup.templateDecision',
  Oppsummering: 'setup.templateSummary',
  Møtereferat: 'setup.templateMinutes',
  Notat: 'setup.templateNote',
};

const DraftRow = ({
  label,
  value,
  meta,
  editor,
}: {
  label: string;
  value?: ReactNode;
  meta?: ReactNode;
  editor?: ReactNode;
}) =>
  editor ? (
    <Details data-size="sm" className="v3-setup-draft-row">
      <Details.Summary>{`${label}: ${String(value ?? '')}`}</Details.Summary>
      <Details.Content>{editor}</Details.Content>
    </Details>
  ) : (
    <Paragraph data-size="sm" className="v3-setup-draft-row">
      {`${label}: ${String(value ?? '')}`}
      {meta ? <span className="v3-setup-row-meta">{meta}</span> : null}
    </Paragraph>
  );

const MoreRow = ({ draft, ...props }: ComponentProps<typeof SetupRow> & { draft: boolean }) =>
  draft ? <DraftRow {...props} /> : <SetupRow {...props} />;

/** «Brukernes egne dokumenter» and «Dokumenter i prosjekter», as in Utforming (#1374). */
const keptRows = [
  {
    key: 'keptOwn',
    label: 'builderBlocks.keptOwn',
    help: 'builderBlocks.keptOwnHelp',
    on: keepsOwnDocuments,
  },
  {
    key: 'keptProjects',
    label: 'builderBlocks.keptProjects',
    help: 'builderBlocks.keptProjectsHelp',
    on: projectDocumentsOn,
  },
] as const satisfies readonly {
  key: string;
  label: PlainKey;
  help: PlainKey;
  on: (spec: ServiceSpec) => boolean;
}[];

/** Both switches as the draft has them, with one turned over: either writes both fields. */
const flipped = (spec: ServiceSpec, key: (typeof keptRows)[number]['key']) => ({
  own: keepsOwnDocuments(spec) !== (key === 'keptOwn'),
  projects: projectDocumentsOn(spec) !== (key === 'keptProjects'),
});

const inputIds = Object.keys(inputChoices) as InputChoice[];
const outputIds = Object.keys(outputKeys) as OutputKind[];
const languageIds = Object.keys(languageKeys) as LanguageMode[];

export const MoreSection = ({ catalog }: { catalog: AsyncState<CatalogModel[]> }) => {
  const t = useT();
  const text = useModelText();
  const rights = useRights();
  const { api, tenant, id, live, isNew, definition, inUse, patch, readOnly } = useServiceV3();
  const s = definition.spec;
  const narrow = useNarrow();
  const { address } = useServiceAddress(
    api,
    tenant,
    id,
    live && !isNew && inUse?.spec.memory !== undefined,
  );
  const models = catalog.status === 'ready' ? catalog.data : [];
  const memoryText = (spec: ServiceSpec) =>
    spec.memory === undefined
      ? t('v3Setup.off')
      : t('v3Setup.memoryOnFor', { count: spec.memory.retentionDays ?? 180 });
  const onOff = (on: boolean) => t(on ? 'v3Setup.on' : 'v3Setup.off');
  const inputText = (spec: ServiceSpec) =>
    inputIds
      .filter((choice) => inputChoiceOn(spec, choice))
      .map((choice) => t(inputKeys[choice]))
      .join(', ') || t('v3Setup.inputQuestionOnly');
  const outputText = (spec: ServiceSpec) => t(outputKeys[spec.output.kind][0]);
  const fallbackText = (spec: ServiceSpec) =>
    spec.model.fallback
      ? (catalogModelName(spec.model.fallback, models) ?? spec.model.fallback)
      : t('setup.noFallback');
  const languageText = (spec: ServiceSpec) => t(languageKeys[languageModeOf(spec)]);
  const examplesText = (spec: ServiceSpec) =>
    t('v3Setup.examplesCount', { count: examplesOf(spec).length });
  const reads = readsConversationFiles(s.strategy.id);
  const searches = strategySearchesFiles(s.strategy.id);
  const tableAllowed = s.strategy.id === 'step-flow';
  const examples = examplesOf(s);
  const setExample = (at: number, part: 'input' | 'output', value: string) =>
    patch((cur) =>
      withExamples(
        cur.spec,
        examplesOf(cur.spec).map((e, j) => (j === at ? { ...e, [part]: value } : e)),
      ),
    );
  return (
    <SetupSection id="omrade-more" title={t('v3Setup.moreTitle')}>
      <div className="v3-setup-rows">
        <MoreRow
          draft={isNew}
          rowKey="memory"
          label={t('memorySetup.remember')}
          value={memoryText(s)}
          inUseValue={inUse ? memoryText(inUse.spec) : undefined}
          editor={
            <MemorySwitch
              spec={s}
              patch={patch}
              readOnly={readOnly}
              appAddress={inUse?.spec.memory !== undefined ? address : undefined}
              clear={
                live && !isNew && inUse && rights.has('manage-services')
                  ? { api, tenant, service: id }
                  : undefined
              }
            />
          }
        />
        <MoreRow
          draft={isNew}
          rowKey="files"
          label={t('v3Setup.filesRow')}
          value={reads ? onOff(takesConversationFiles(s)) : t('v3Setup.off')}
          meta={reads ? undefined : t('builderBlocks.filesRemote')}
          inUseValue={inUse ? onOff(takesConversationFiles(inUse.spec)) : undefined}
          {...(reads
            ? {
                editor: (
                  <Switch
                    label={t('v3Setup.filesRow')}
                    description={t(searches ? 'v3Setup.filesSearched' : 'builderBlocks.filesWhole')}
                    checked={takesConversationFiles(s)}
                    onChange={() =>
                      patch((cur) =>
                        withConversationFiles(cur.spec, !takesConversationFiles(cur.spec)),
                      )
                    }
                  />
                ),
              }
            : {})}
        />
        {keptRows.map(({ key, label, help, on }) => (
          <MoreRow
            key={key}
            draft={isNew}
            rowKey={key}
            label={t(label)}
            value={searches ? onOff(on(s)) : t('v3Setup.off')}
            meta={searches ? undefined : t('builderBlocks.keptNoSearch')}
            inUseValue={
              inUse
                ? strategySearchesFiles(inUse.spec.strategy.id)
                  ? onOff(on(inUse.spec))
                  : t('v3Setup.off')
                : undefined
            }
            {...(searches
              ? {
                  editor: (
                    <Switch
                      label={t(label)}
                      description={t(help)}
                      checked={on(s)}
                      onChange={() =>
                        patch((cur) => withKeptDocuments(cur.spec, flipped(cur.spec, key)))
                      }
                    />
                  ),
                }
              : {})}
          />
        ))}
        <MoreRow
          draft={isNew}
          rowKey="input"
          label={t('v3Setup.inputRow')}
          value={inputText(s)}
          inUseValue={inUse ? inputText(inUse.spec) : undefined}
          editor={
            <fieldset className="plain-fieldset">
              <legend className="visually-hidden">{t('v3Setup.inputRow')}</legend>
              <div className="tag-row">
                {inputIds.map((choice) => (
                  <Chip.Checkbox
                    key={choice}
                    checked={inputChoiceOn(s, choice)}
                    onChange={() => patch((cur) => withInputChoice(cur.spec, choice))}
                  >
                    {t(inputKeys[choice])}
                  </Chip.Checkbox>
                ))}
              </div>
              <InputFieldsEditor
                fields={s.input.fields ?? []}
                datasets={datasetsOf(s).map((x) => x.dataset)}
                onChange={(fields) =>
                  patch((cur) => ({
                    input: fields
                      ? { ...cur.spec.input, fields }
                      : (Object.fromEntries(
                          Object.entries(cur.spec.input).filter(([key]) => key !== 'fields'),
                        ) as typeof cur.spec.input),
                  }))
                }
                serviceId={id}
                tenant={tenant}
              />
            </fieldset>
          }
        />
        <MoreRow
          draft={isNew}
          rowKey="output"
          label={t('v3Setup.outputRow')}
          value={outputText(s)}
          inUseValue={inUse ? outputText(inUse.spec) : undefined}
          editor={
            <fieldset className="plain-fieldset">
              <legend className="visually-hidden">{t('v3Setup.outputRow')}</legend>
              {outputIds
                .filter((kind) => kind !== 'table' || tableAllowed || s.output.kind === 'table')
                .map((kind) => (
                  <Radio
                    key={kind}
                    name="v3-output"
                    label={t(outputKeys[kind][0])}
                    description={t(outputKeys[kind][1])}
                    checked={s.output.kind === kind}
                    onChange={() => patch((cur) => withOutputKind(cur.spec, kind))}
                  />
                ))}
              {s.output.kind === 'answer' ? (
                <Switch
                  label={t('setup.showSources')}
                  checked={s.output.withSources === true}
                  onChange={() =>
                    patch((cur) => ({
                      output: {
                        ...cur.spec.output,
                        withSources: cur.spec.output.withSources !== true,
                      },
                    }))
                  }
                />
              ) : s.output.kind === 'document' ? (
                <Select
                  aria-label={t('setup.docTemplate')}
                  value={s.output.template ?? ''}
                  onChange={(e) => {
                    const template = e.target.value;
                    patch((cur) => ({ output: { ...cur.spec.output, template } }));
                  }}
                >
                  {Object.entries(templateKeys).map(([name, key]) => (
                    <Select.Option key={name} value={name}>
                      {t(key)}
                    </Select.Option>
                  ))}
                </Select>
              ) : s.output.kind === 'fields' ? (
                <OutputFieldsEditor
                  fields={s.output.fields ?? []}
                  onChange={(fn) =>
                    patch((cur) => ({
                      output: { ...cur.spec.output, fields: fn(cur.spec.output.fields ?? []) },
                    }))
                  }
                  narrow={narrow}
                  conflict={piiConflict(t, s)}
                />
              ) : tableAllowed ? (
                <TableColumnsEditor
                  serviceId={id}
                  table={s.output}
                  onChange={(table) =>
                    patch((cur) => ({
                      output: Object.fromEntries(
                        Object.entries({ ...cur.spec.output, ...table }).filter(
                          ([, v]) => v !== undefined,
                        ),
                      ) as ServiceSpec['output'],
                    }))
                  }
                />
              ) : (
                <ValidationMessage>{t('setup.tableNeedsFlow')}</ValidationMessage>
              )}
            </fieldset>
          }
        />
        <MoreRow
          draft={isNew}
          rowKey="fallback"
          label={t('v3Setup.fallbackRow')}
          value={fallbackText(s)}
          inUseValue={inUse ? fallbackText(inUse.spec) : undefined}
          editor={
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
                .filter(
                  (m) =>
                    m.id !== s.model.primary &&
                    (m.available !== false || m.id === s.model.fallback),
                )
                .map((m) => (
                  <Select.Option key={m.id} value={m.id}>
                    {`${m.name ?? m.id} (${text.where(m.residency)})`}
                  </Select.Option>
                ))}
            </Select>
          }
        />
        <MoreRow
          draft={isNew}
          rowKey="language"
          label={t('v3Setup.languageRow')}
          value={languageText(s)}
          inUseValue={inUse ? languageText(inUse.spec) : undefined}
          editor={
            <Select
              aria-label={t('v3Setup.languageRow')}
              value={languageModeOf(s)}
              onChange={(e) => {
                const mode = e.target.value as LanguageMode;
                patch((cur) => withLanguageMode(cur.spec, mode));
              }}
            >
              {languageIds.map((mode) => (
                <Select.Option key={mode} value={mode}>
                  {t(languageKeys[mode])}
                </Select.Option>
              ))}
            </Select>
          }
        />
        {takesOf(s.strategy.id).examples === 'no' ? null : (
          <MoreRow
            draft={isNew}
            rowKey="examples"
            label={t('v3Setup.examplesRow')}
            value={examplesText(s)}
            inUseValue={inUse ? examplesText(inUse.spec) : undefined}
            editor={
              <div className="v3-setup-examples">
                {examples.map((e, i) => (
                  <div key={i} className="v3-setup-example">
                    <Textfield
                      label={t('v3Setup.exampleInLabel', { n: i + 1 })}
                      value={e.input}
                      onChange={(ev) => setExample(i, 'input', ev.target.value)}
                    />
                    <Textfield
                      label={t('v3Setup.exampleOutLabel', { n: i + 1 })}
                      value={e.output}
                      onChange={(ev) => setExample(i, 'output', ev.target.value)}
                    />
                    <Button
                      variant="tertiary"
                      data-size="sm"
                      aria-label={t('setup.removeExampleLabel', { n: i + 1 })}
                      onClick={() =>
                        patch((cur) =>
                          withExamples(
                            cur.spec,
                            examplesOf(cur.spec).filter((_x, j) => j !== i),
                          ),
                        )
                      }
                    >
                      {t('setup.remove')}
                    </Button>
                  </div>
                ))}
                <Button
                  variant="secondary"
                  data-size="sm"
                  onClick={() =>
                    patch((cur) =>
                      withExamples(cur.spec, [...examplesOf(cur.spec), { input: '', output: '' }]),
                    )
                  }
                >
                  {t('setup.addExample')}
                </Button>
              </div>
            }
          />
        )}
      </div>
    </SetupSection>
  );
};
