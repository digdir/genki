import { Alert, Field, Label, Paragraph, Select } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import {
  helpOf,
  resolveText,
  SchemaForm,
  useSchema,
  variantsOf,
  withoutProperty,
  type UiSchema,
  type Value,
} from '@genai/schema-forms';
import { useId } from 'react';
import type { ApiClient } from '../../api';
import { useT } from '../../i18n';
import type { PipelineChunking } from '../../types';

type Spec = Record<string, unknown>;
type Strategy = { kind: string } & Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const strategyOf = (spec: Spec): Strategy | undefined => {
  const strategy = isRecord(spec.chunking) ? spec.chunking.strategy : undefined;
  return isRecord(strategy) && typeof strategy.kind === 'string'
    ? (strategy as Strategy)
    : undefined;
};

/** The spec with this strategy, or with none: a chunking left empty is left out. */
export const withStrategy = (spec: Spec, strategy: Strategy | undefined): Spec => {
  const chunking: Record<string, unknown> = { ...(isRecord(spec.chunking) ? spec.chunking : {}) };
  delete chunking.strategy;
  const rest = { ...spec };
  delete rest.chunking;
  const next = strategy ? { ...chunking, strategy } : chunking;
  return Object.keys(next).length > 0 ? { ...rest, chunking: next } : rest;
};

const isParts = (kind: string) => kind.startsWith('parts-');

/**
 * The chunking of a pipeline, picked from the kinds the API serves as ChunkStrategy@v1, with what
 * the API says of this dataset: its standard, whether parts can be used, and whether a saved
 * pipeline's chunking is locked (issue 1276). It edits the strategy in the spec only; the JSON
 * field holds the rest, and a strategy the picker never touches is sent as it was stored.
 */
export const ChunkingPicker = ({
  api,
  facts,
  spec,
  pipeline,
  readOnly,
  onChange,
}: {
  api: ApiClient;
  facts: PipelineChunking | undefined;
  /** The spec in the JSON field; undefined while the field holds no JSON object. */
  spec: Spec | undefined;
  /** The saved pipeline's id; undefined for a new one. */
  pipeline: string | undefined;
  readOnly: boolean;
  onChange: (spec: Spec) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const id = useId();
  const loaded = useSchema(api.getJson, 'ChunkStrategy');
  if (loaded.status === 'loading') return null;
  if (loaded.status === 'failed')
    return <Paragraph data-size="sm">{t('config.chunkingLoadFailed')}</Paragraph>;
  const schema: UiSchema = loaded.data;
  const variants = variantsOf(schema);
  if (!variants) return <Paragraph data-size="sm">{t('config.chunkingLoadFailed')}</Paragraph>;
  const label = resolveText(schema['x-label'], locale) ?? t('config.chunkingLoadFailed');
  if (!spec)
    return (
      <Field>
        <Label htmlFor={id}>{label}</Label>
        <Paragraph data-size="sm">{t('config.chunkingNeedsJson')}</Paragraph>
      </Field>
    );
  const strategy = strategyOf(spec);
  const nameOf = (kind: string) => {
    const variant = variants.options.find((o) => o.value === kind);
    return (variant && resolveText(variant.schema['x-label'], locale)) ?? kind;
  };
  const helpFor = (kind: string) => {
    const variant = variants.options.find((o) => o.value === kind);
    return variant ? helpOf(variant.schema, locale) : undefined;
  };
  const locked = pipeline ? facts?.locked[pipeline] : undefined;
  const partsRefused = facts && !facts.parts.available ? facts.parts.reason : undefined;
  // "Standard" leaves the strategy out, so the API picks the dataset's: only before a first save.
  const standard = !pipeline || !strategy;
  const chosen = strategy && variants.options.find((o) => o.value === strategy.kind);
  const pick = (kind: string) => {
    if (!kind) return onChange(withStrategy(spec, undefined));
    onChange(withStrategy(spec, facts?.default.kind === kind ? { ...facts.default } : { kind }));
  };
  const help = strategy
    ? helpFor(strategy.kind)
    : facts
      ? t('config.chunkingStandardHelp', { help: helpFor(facts.default.kind) ?? '' })
      : undefined;
  const disabled = readOnly || Boolean(locked);
  return (
    <div className="stack-sm">
      <Field>
        <Label htmlFor={id}>{label}</Label>
        {help ? <Field.Description>{help.trim()}</Field.Description> : null}
        <Select
          id={id}
          value={strategy?.kind ?? ''}
          disabled={disabled}
          onChange={(e) => pick(e.target.value)}
        >
          {standard ? (
            <Select.Option value="">
              {t('config.chunkingStandard', {
                label: facts ? nameOf(facts.default.kind) : '',
              })}
            </Select.Option>
          ) : null}
          {variants.options.map((o) => (
            <Select.Option
              key={o.value}
              value={o.value}
              disabled={Boolean(partsRefused) && isParts(o.value) && strategy?.kind !== o.value}
            >
              {nameOf(o.value)}
            </Select.Option>
          ))}
        </Select>
      </Field>
      {partsRefused ? (
        <Paragraph data-size="sm">
          {t('config.chunkingPartsUnavailable', { reason: partsRefused })}
        </Paragraph>
      ) : null}
      {locked ? (
        <Alert data-color="info" data-size="sm">
          {t('config.chunkingLocked', { reason: locked })}
        </Alert>
      ) : null}
      {chosen && strategy ? (
        <SchemaForm
          schema={withoutProperty(chosen.schema, variants.discriminator)}
          value={strategy as Value}
          disabled={disabled}
          onChange={(next) => onChange(withStrategy(spec, { ...next, kind: strategy.kind }))}
        />
      ) : null}
    </div>
  );
};
