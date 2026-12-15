import {
  Chip,
  Heading,
  Paragraph,
  Radio,
  Select,
  Switch,
  Tag,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useId } from 'react';
import type { OutputKind, ServiceSpec } from '../../data/service-definition';
import {
  datasetsOf,
  inputChoiceOn,
  inputChoices,
  withInputChoice,
  withOutputKind,
  type InputChoice,
} from '../../data/service-form';
import { useNarrow } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { InputFieldsEditor } from '../services/InputFormEditor';
import { OutputFieldsEditor } from '../services/OutputFieldsEditor';
import { piiConflict } from '../services/SetupTab';
import { TableColumnsEditor } from '../services/TableOutputEditor';
import { useServiceV3 } from './context';
import { useOpenRow, useOtherEdition } from './setup-parts';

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

const templateKeys: Record<string, PlainKey> = {
  Svarbrev: 'setup.templateReply',
  Vedtaksutkast: 'setup.templateDecision',
  Oppsummering: 'setup.templateSummary',
  Møtereferat: 'setup.templateMinutes',
  Notat: 'setup.templateNote',
};

const inputIds = Object.keys(inputChoices) as InputChoice[];
const outputIds = Object.keys(outputKeys) as OutputKind[];

export const useInputText = () => {
  const t = useT();
  return (spec: ServiceSpec) =>
    inputIds
      .filter((choice) => inputChoiceOn(spec, choice))
      .map((choice) => t(inputKeys[choice]))
      .join(', ') || t('v3Setup.inputQuestionOnly');
};

export const useOutputText = () => {
  const t = useT();
  return (spec: ServiceSpec) => t(outputKeys[spec.output.kind][0]);
};

const InputEditor = () => {
  const t = useT();
  const { definition, patch, id, tenant } = useServiceV3();
  const s = definition.spec;
  return (
    <fieldset className="plain-fieldset stack-sm">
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
  );
};

const OutputEditor = () => {
  const t = useT();
  const narrow = useNarrow();
  const { definition, patch, id } = useServiceV3();
  const s = definition.spec;
  const tableAllowed = s.strategy.id === 'step-flow';
  return (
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
              output: { ...cur.spec.output, withSources: cur.spec.output.withSources !== true },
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
                Object.entries({ ...cur.spec.output, ...table }).filter(([, v]) => v !== undefined),
              ) as ServiceSpec['output'],
            }))
          }
        />
      ) : (
        <ValidationMessage>{t('setup.tableNeedsFlow')}</ValidationMessage>
      )}
    </fieldset>
  );
};

const IoChip = ({
  part,
  label,
  color,
  controls,
}: {
  part: 'input' | 'output';
  label: string;
  color: 'info' | 'accent';
  controls: string;
}) => {
  const { readOnly } = useServiceV3();
  const { isOpen, toggle } = useOpenRow(part);
  if (readOnly)
    return (
      <Tag data-size="sm" data-color={color}>
        {label}
      </Tag>
    );
  return (
    <Chip.Button
      data-size="sm"
      data-color={color}
      aria-expanded={isOpen}
      aria-controls={isOpen ? controls : undefined}
      onClick={toggle}
    >
      {label}
    </Chip.Button>
  );
};

const IoPanel = ({ part, id }: { part: 'input' | 'output'; id: string }) => {
  const t = useT();
  const { definition, inUse } = useServiceV3();
  const other = useOtherEdition();
  const inputText = useInputText();
  const outputText = useOutputText();
  const textOf = part === 'input' ? inputText : outputText;
  const value = textOf(definition.spec);
  const inUseValue = inUse ? textOf(inUse.spec) : undefined;
  return (
    <div className="v3-setup-io-panel" id={id}>
      <Heading level={3} data-size="2xs">
        {t(part === 'input' ? 'v3Setup.inputRow' : 'v3Setup.outputRow')}
      </Heading>
      {other.shown && inUseValue !== undefined && inUseValue !== value ? (
        <Paragraph data-size="sm" className="v3-setup-meta">
          {other.text(inUseValue)}
        </Paragraph>
      ) : null}
      {part === 'input' ? <InputEditor /> : <OutputEditor />}
    </div>
  );
};

export const IoChips = ({ input, output }: { input: string; output: string }) => {
  const { readOnly } = useServiceV3();
  const inputOpen = useOpenRow('input').isOpen && !readOnly;
  const outputOpen = useOpenRow('output').isOpen && !readOnly;
  const inputId = useId();
  const outputId = useId();
  return (
    <>
      <span className="tq-io">
        <IoChip part="input" label={input} color="info" controls={inputId} />
        <span aria-hidden="true">→</span>
        <IoChip part="output" label={output} color="accent" controls={outputId} />
      </span>
      {inputOpen ? <IoPanel part="input" id={inputId} /> : null}
      {outputOpen ? <IoPanel part="output" id={outputId} /> : null}
    </>
  );
};

const outputWords: Record<OutputKind, PlainKey> = {
  answer: 'tech.output_answer',
  fields: 'tech.output_fields',
  document: 'tech.output_file',
  table: 'tech.output_table',
};

export const useOutputWord = () => {
  const t = useT();
  return (spec: ServiceSpec) => t(outputWords[spec.output.kind]);
};
