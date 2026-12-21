import {
  Chip,
  Fieldset,
  Paragraph,
  Textfield,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { resolveText, useSchema, type UiSchema } from '@genai/schema-forms';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import {
  isLimited,
  kudosFields,
  withDocuments,
  type KudosDate,
  type KudosField,
  type KudosForm,
  type KudosProblems,
} from './kudos-model';

const optionsOf = (schema: UiSchema): string[] => {
  const options = schema['x-options'];
  return typeof options === 'object' && 'enum' in options ? options.enum.map(String) : [];
};

/** The slice of Kudos a pipeline reads, drawn from KudosSource@v1 (ADR 0030, issue 1437). */
export const KudosSlice = ({
  api,
  id,
  value,
  saved,
  problems,
  tried,
  onChange,
}: {
  api: ApiClient;
  /** Prefix of the fields' ids. */
  id: string;
  value: KudosForm;
  /** The slice of a saved pipeline, which can only be widened. */
  saved?: KudosForm;
  problems: KudosProblems;
  tried: boolean;
  onChange: (value: KudosForm, field: KudosField) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const loaded = useSchema(api.getJson, 'KudosSource');
  if (loaded.status === 'failed') return <ErrorState error={loaded.error} headingLevel={3} />;
  if (loaded.status !== 'ready')
    return (
      <Loading label={t('datasets.parquetColumnsLoading')} shape="list" rows={3} headingLevel={3} />
    );
  const schemaOf = (field: KudosField) => loaded.data.properties?.[field] ?? {};
  const label = (field: KudosField) => resolveText(schemaOf(field)['x-label'], locale) ?? field;
  const help = (field: KudosField) => resolveText(schemaOf(field)['x-help'], locale);
  // A field a saved slice does not limit reads everything, so setting it would narrow the slice.
  const offered = (field: KudosField) => !saved || isLimited(saved, field);
  const open = kudosFields.filter((field) => !offered(field));

  const kept = saved?.types ?? [];
  const allTypes = saved !== undefined && value.types.length === 0;
  const names = optionsOf(schemaOf('types'));
  const types = [...names, ...value.types.filter((type) => !names.includes(type))];
  const toggle = (type: string) => {
    if (kept.includes(type)) return;
    onChange(
      {
        ...value,
        types: value.types.includes(type)
          ? value.types.filter((x) => x !== type)
          : [...value.types, type],
      },
      'types',
    );
  };

  const date = (field: KudosDate) =>
    offered(field) ? (
      <Textfield
        id={`${id}-${field}`}
        className="narrow-field"
        type="date"
        label={label(field)}
        description={help(field)}
        value={value[field]}
        min={field === 'until' ? saved?.until || undefined : undefined}
        max={field === 'since' ? saved?.since || undefined : undefined}
        error={
          problems[field] ??
          (tried && value.incomplete.includes(field) ? t('datasets.dateIncomplete') : undefined)
        }
        onChange={(e) => onChange({ ...value, [field]: e.target.value }, field)}
        onBlur={(e) => {
          const half = e.target.validity.badInput;
          if (half === value.incomplete.includes(field)) return;
          const others = value.incomplete.filter((x) => x !== field);
          onChange({ ...value, incomplete: half ? [...others, field] : others }, field);
        }}
      />
    ) : null;

  const list = (field: 'orgs' | 'documents') =>
    offered(field) ? (
      <Textfield
        id={`${id}-${field}`}
        multiline
        rows={4}
        label={label(field)}
        description={help(field)}
        value={value[field]}
        error={problems[field]}
        onChange={(e) =>
          onChange(
            field === 'documents' && !saved
              ? withDocuments(value, e.target.value)
              : { ...value, [field]: e.target.value },
            field,
          )
        }
      />
    ) : null;

  return (
    <div className="stack">
      {saved ? <Paragraph data-size="sm">{t('datasets.kudosOnlyWidens')}</Paragraph> : null}
      {offered('types') ? (
        <Fieldset>
          <Fieldset.Legend>{label('types')}</Fieldset.Legend>
          <Fieldset.Description>
            {saved ? t('datasets.keptTypes') : help('types')}
          </Fieldset.Description>
          <div className="tag-row" id={`${id}-types`}>
            {saved ? (
              <Chip.Checkbox
                checked={allTypes}
                onChange={() => onChange({ ...value, types: allTypes ? kept : [] }, 'types')}
              >
                {t('datasets.allTypes')}
              </Chip.Checkbox>
            ) : null}
            {allTypes
              ? null
              : types.map((type) => (
                  <Chip.Checkbox
                    key={type}
                    checked={value.types.includes(type)}
                    aria-disabled={kept.includes(type) || undefined}
                    onChange={() => toggle(type)}
                  >
                    {type}
                  </Chip.Checkbox>
                ))}
          </div>
          {problems.types ? <ValidationMessage>{problems.types}</ValidationMessage> : null}
        </Fieldset>
      ) : null}
      {date('since')}
      {date('until')}
      {list('orgs')}
      {list('documents')}
      {!saved && value.documents.trim() && !value.since ? (
        <Paragraph data-size="sm">{t('datasets.documentsNoStart')}</Paragraph>
      ) : null}
      {open.length > 0 ? (
        <Paragraph data-size="sm">
          {t('datasets.kudosUnlimited', { fields: open.map(label).join(', ') })}
        </Paragraph>
      ) : null}
    </div>
  );
};
