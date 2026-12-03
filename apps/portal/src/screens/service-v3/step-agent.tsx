import { Fieldset, Radio } from '@digdir/designsystemet-react';
import { SchemaForm, type UiSchema, type Value } from '@genai/schema-forms';
import { useMemo } from 'react';
import { useT } from '../../i18n';
import { useStrategySchema } from '../service/strategy-schema';
import { useServiceV3 } from './context';
import { shownElsewhere } from './step-flow';

type Raw = Record<string, unknown>;

export const setOnSetup = new Set(['noAnswerText', 'noToolCallRetry']);

const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

export const useSettingsSchema = (strategy: string) => {
  const { api } = useServiceV3();
  const { schema, loading } = useStrategySchema(api, strategy);
  const shown = useMemo<UiSchema | undefined>(
    () =>
      schema?.properties
        ? {
            ...schema,
            properties: Object.fromEntries(
              Object.entries(schema.properties).filter(
                ([key]) => !shownElsewhere.has(key) && !setOnSetup.has(key),
              ),
            ),
          }
        : schema,
    [schema],
  );
  const uncoveredOnSetup = Object.keys(schema?.properties ?? {}).some((key) => setOnSetup.has(key));
  return { schema: shown, loading, uncoveredOnSetup };
};

export const hasSettings = (schema: UiSchema | undefined) =>
  Object.keys(schema?.properties ?? {}).length > 0;

export const SettingsForm = ({
  schema,
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  schema: UiSchema;
  value: Raw;
  onChange: (next: Raw) => void;
  disabled: boolean;
  idPrefix: string;
}) => {
  const { api, tenant } = useServiceV3();
  return (
    <SchemaForm
      schema={schema}
      value={value as Value}
      onChange={(next) => onChange(next as Raw)}
      fetchJson={api.getJson}
      routeParams={{ tenant }}
      showErrors
      hints
      summary={false}
      disabled={disabled}
      idPrefix={idPrefix}
    />
  );
};

const variants = [
  ['bundled', 'v3Advanced.variantBundled'],
  ['faithful', 'v3Advanced.variantFaithful'],
] as const;

export const AgentParams = ({
  stepId,
  params,
  onChange,
  disabled,
}: {
  stepId: string;
  params: Raw;
  onChange: (next: Raw) => void;
  disabled: boolean;
}) => {
  const t = useT();
  const { schema } = useSettingsSchema('agent-loop');
  const variant = params.variant === 'faithful' ? 'faithful' : 'bundled';
  const agent = isRaw(params.agent) ? params.agent : {};
  return (
    <div className="v3-adv-fields">
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('v3Advanced.variant')}</Fieldset.Legend>
        <Fieldset.Description>{t('v3Advanced.variantHelp')}</Fieldset.Description>
        {variants.map(([value, label]) => (
          <Radio
            key={value}
            name={`${stepId}-variant`}
            value={value}
            label={t(label)}
            checked={variant === value}
            disabled={disabled}
            onChange={() => onChange({ ...params, variant: value })}
          />
        ))}
      </Fieldset>
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('v3Advanced.agentSettings')}</Fieldset.Legend>
        {schema ? (
          <SettingsForm
            schema={schema}
            value={agent}
            disabled={disabled}
            idPrefix={`${stepId}-agent`}
            onChange={(next) => onChange({ ...params, agent: next })}
          />
        ) : (
          <p className="v3-adv-meta">{t('v3Advanced.loading')}</p>
        )}
      </Fieldset>
    </div>
  );
};
