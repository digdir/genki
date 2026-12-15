import { Alert, Button, Input, Select } from '@digdir/designsystemet-react';
import { XMarkIcon } from '@navikt/aksel-icons';
import { useId } from 'react';
import { Icon } from '../../components/Icon';
import type { OutputField, OutputFieldType } from '../../data/service-definition';
import { useT, type PlainKey } from '../../i18n';

const fieldTypeKeys: Record<OutputFieldType, PlainKey> = {
  string: 'setup.typeText',
  number: 'setup.typeNumber',
  date: 'setup.typeDate',
  boolean: 'setup.typeYesNo',
  list: 'setup.typeList',
};

const required = ({ required: _optional, ...field }: OutputField): OutputField => field;

export const OutputFieldsEditor = ({
  fields,
  onChange,
  narrow,
  conflict,
}: {
  fields: OutputField[];
  onChange: (fn: (fields: OutputField[]) => OutputField[]) => void;
  narrow: boolean;
  conflict?: string | undefined;
}) => {
  const t = useT();
  const headingId = useId();
  return (
    <div className="stack-xs">
      <span className="ds-label" id={headingId}>
        {t('setup.resultFields')}
      </span>
      <div role="group" aria-labelledby={headingId} className="field-editor">
        {narrow ? null : (
          <div aria-hidden="true" className="field-row field-row-head">
            <span>{t('setup.fieldName')}</span>
            <span>{t('setup.fieldType')}</span>
            <span>{t('setup.fieldDescription')}</span>
            <span>{t('setup.fieldRequired')}</span>
            <span />
          </div>
        )}
        {fields.map((f, i) => (
          <div key={i} className={narrow ? 'field-row narrow' : 'field-row'}>
            <Input
              data-size="sm"
              value={f.name}
              aria-label={t('setup.fieldNameLabel', { n: i + 1 })}
              onChange={(e) => {
                const v = e.target.value;
                onChange((fs) => fs.map((x, j) => (j === i ? { ...x, name: v } : x)));
              }}
            />
            <Select
              data-size="sm"
              value={f.type}
              aria-label={t('setup.fieldTypeLabel', { n: i + 1, name: f.name })}
              onChange={(e) => {
                const v = e.target.value as OutputFieldType;
                onChange((fs) => fs.map((x, j) => (j === i ? { ...x, type: v } : x)));
              }}
            >
              {(Object.keys(fieldTypeKeys) as OutputFieldType[]).map((ft) => (
                <Select.Option key={ft} value={ft}>
                  {t(fieldTypeKeys[ft])}
                </Select.Option>
              ))}
            </Select>
            <Input
              data-size="sm"
              value={f.description}
              aria-label={t('setup.fieldDescriptionLabel', { n: i + 1, name: f.name })}
              onChange={(e) => {
                const v = e.target.value;
                onChange((fs) => fs.map((x, j) => (j === i ? { ...x, description: v } : x)));
              }}
            />
            <label className="field-required">
              <input
                className="ds-input"
                type="checkbox"
                checked={f.required !== false}
                aria-label={t('setup.fieldRequiredLabel', { n: i + 1, name: f.name })}
                onChange={() =>
                  onChange((fs) =>
                    fs.map((x, j) =>
                      j !== i ? x : x.required === false ? required(x) : { ...x, required: false },
                    ),
                  )
                }
              />
              <span aria-hidden="true">
                {f.required !== false ? t('setup.yes') : t('setup.no')}
              </span>
            </label>
            <Button
              variant="tertiary"
              data-size="sm"
              icon
              aria-label={t('setup.removeFieldLabel', { name: f.name })}
              onClick={() => onChange((fs) => fs.filter((_x, j) => j !== i))}
            >
              <Icon icon={XMarkIcon} size={18} />
            </Button>
          </div>
        ))}
        {fields.length === 0 ? <p className="meta field-empty">{t('setup.noFields')}</p> : null}
      </div>
      <Button
        variant="secondary"
        data-size="sm"
        className="align-start"
        onClick={() =>
          onChange((fs) => [
            ...fs,
            { name: t('setup.newFieldName'), type: 'string', description: '' },
          ])
        }
      >
        {t('setup.addField')}
      </Button>
      {conflict ? (
        <Alert data-color="warning" data-size="sm">
          {conflict}
        </Alert>
      ) : null}
    </div>
  );
};
