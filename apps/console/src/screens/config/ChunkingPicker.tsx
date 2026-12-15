import { Alert, Field, Label, Paragraph, Select } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import {
  helpOf,
  resolveText,
  SchemaForm,
  useSchema,
  variantsOf,
  withoutProperty,
  validate,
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

/** Puts `value` at `key`, where the key stands, or last; undefined leaves the key out. */
const setKey = (record: Record<string, unknown>, key: string, value: unknown) => {
  const entries = Object.entries(record).filter(([k]) => k !== key || value !== undefined);
  const at = entries.findIndex(([k]) => k === key);
  if (at >= 0) entries[at] = [key, value];
  else if (value !== undefined) entries.push([key, value]);
  return Object.fromEntries(entries);
};

/** The spec with this strategy, or with none: a chunking left empty is left out. */
export const withStrategy = (spec: Spec, strategy: Strategy | undefined): Spec => {
  const chunking = setKey(isRecord(spec.chunking) ? spec.chunking : {}, 'strategy', strategy);
  return setKey(spec, 'chunking', Object.keys(chunking).length > 0 ? chunking : undefined);
};

/** Whether the spec's strategy leaves a setting its kind requires empty, so the API would refuse it. */
export const strategyIncomplete = (schema: UiSchema, spec: Spec) => {
  const strategy = strategyOf(spec);
  const variants = variantsOf(schema);
  const chosen = strategy && variants?.options.find((o) => o.value === strategy.kind);
  return Boolean(chosen && Object.keys(validate(chosen.schema, strategy)).length > 0);
};

/** Picks a pipeline's chunking.strategy from ChunkStrategy@v1, with the API's facts on the dataset (issue 1276). */
export const ChunkingPicker = ({
  api,
  facts,
  spec,
  pipeline,
  newId,
  readOnly,
  attempt,
  onChange,
}: {
  api: ApiClient;
  facts: PipelineChunking | undefined;
  /** The spec in the JSON field; undefined while the field holds no JSON object. */
  spec: Spec | undefined;
  /** The saved pipeline's id; undefined for a new one. */
  pipeline: string | undefined;
  /** The id typed for a new pipeline: a deleted pipeline's id keeps its chunking. */
  newId: string;
  readOnly: boolean;
  /** Save attempts so far: after one, an empty required setting is marked. */
  attempt: number;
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
  const locked = facts?.locked[pipeline ?? newId];
  const partsRefused = facts && !facts.parts.available ? facts.parts.reason : undefined;
  // "Standard" leaves the strategy out, so the API picks the dataset's: only before a first save.
  const standard = !pipeline || !strategy;
  const chosen = strategy && variants.options.find((o) => o.value === strategy.kind);
  const partsKinds = facts?.parts.kinds ?? [];
  const pick = (kind: string) => {
    if (!kind) return onChange(withStrategy(spec, undefined));
    if (facts?.default.kind === kind) return onChange(withStrategy(spec, { ...facts.default }));
    // A setting the kind requires starts from the dataset's default, such as its limit.
    const required = variants.options.find((o) => o.value === kind)?.schema.required ?? [];
    const start = Object.fromEntries(
      required
        .filter((name) => name !== 'kind' && facts?.default[name] !== undefined)
        .map((name) => [name, facts?.default[name]]),
    );
    onChange(withStrategy(spec, { kind, ...start }));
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
              disabled={
                Boolean(partsRefused) && partsKinds.includes(o.value) && strategy?.kind !== o.value
              }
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
          showErrors={attempt > 0}
          attempt={attempt}
          onChange={(next) => onChange(withStrategy(spec, { ...next, kind: strategy.kind }))}
        />
      ) : null}
    </div>
  );
};
