import { Heading, Switch } from '@digdir/designsystemet-react';
import type { UiSchema } from '@genai/schema-forms';
import { useState } from 'react';
import { useT } from '../../i18n';
import { SettingsForm } from './step-agent';

type Raw = Record<string, unknown>;

const tunes = (paths: readonly string[] | undefined, key: string) =>
  (paths ?? []).some((path) => path === key || path.startsWith(`${key}.`));

export const phaseGroups = (
  phases: readonly { settings?: readonly string[] }[] | undefined,
  count: number,
  keys: string[],
) => {
  const home = (key: string) => {
    const owners = (phases ?? []).flatMap((phase, i) => (tunes(phase.settings, key) ? [i] : []));
    const [only] = owners;
    return owners.length === 1 && only !== undefined && only < count ? only : undefined;
  };
  const homes = new Map(keys.map((key) => [key, home(key)]));
  const groups = Array.from({ length: count }, (_, i) =>
    keys.filter((key) => homes.get(key) === i),
  );
  return { groups, rest: keys.filter((key) => homes.get(key) === undefined) };
};

const isAdvanced = (schema: unknown) =>
  typeof schema === 'object' && schema !== null && (schema as Raw)['x-advanced'] === true;

const withoutAdvancedMark = (schema: unknown) => {
  if (!isAdvanced(schema)) return schema;
  return Object.fromEntries(Object.entries(schema as Raw).filter(([key]) => key !== 'x-advanced'));
};

export const PhaseSettings = ({
  phaseMap,
  schema,
  phases,
  value,
  disabled,
  onChange,
  title,
  lead,
  models,
}: {
  title: string;
  lead: string;
  models?: (string | undefined)[] | undefined;
  phaseMap: readonly { settings?: readonly string[] }[] | undefined;
  schema: UiSchema;
  phases: [title: string, description: string, repeats?: boolean][];
  value: Raw;
  disabled: boolean;
  onChange: (next: Raw) => void;
}) => {
  const t = useT();
  const [advanced, setAdvanced] = useState(false);
  const props = (schema.properties ?? {}) as Record<string, unknown>;
  const keys = Object.keys(props);
  const { groups, rest } = phaseGroups(phaseMap, phases.length, keys);
  const anyAdvanced = keys.some((key) => isAdvanced(props[key]));
  const subSchema = (picked: string[]): UiSchema | undefined => {
    const shown = picked.filter((key) => advanced || !isAdvanced(props[key]));
    return shown.length
      ? ({
          ...schema,
          required: (schema.required ?? []).filter((key) => shown.includes(key)),
          properties: Object.fromEntries(
            shown.map((key) => [key, withoutAdvancedMark(props[key])]),
          ),
        } as UiSchema)
      : undefined;
  };
  const form = (picked: string[], id: string) => {
    const sub = subSchema(picked);
    return sub ? (
      <div className="v3-phase-form">
        <SettingsForm
          schema={sub}
          value={value}
          disabled={disabled}
          idPrefix={`v3-adv-${id}`}
          onChange={onChange}
        />
      </div>
    ) : null;
  };
  const other = form(rest, 'other');
  return (
    <>
      <div className="v3-phases-head">
        <div>
          <Heading level={3} data-size="2xs">
            {title}
          </Heading>
          <p className="v3-note">{lead}</p>
        </div>
        {anyAdvanced ? (
          <Switch
            data-size="sm"
            label={t('v3Advanced.showAdvanced')}
            checked={advanced}
            onChange={(e) => setAdvanced(e.target.checked)}
          />
        ) : null}
      </div>
      <ol className="v3-phases">
        {phases.map(([name, description, repeats], i) => (
          <li key={name} className="v3-phase">
            <span className="v3-phase-n" aria-hidden="true">
              {i + 1}
            </span>
            <div className="v3-phase-body">
              <Heading level={4} data-size="2xs" className="v3-phase-title">
                {name}
                {repeats ? (
                  <span className="v3-phase-repeats">{t('v3Advanced.phaseRepeats')}</span>
                ) : null}
              </Heading>
              <p className="v3-note">{description}</p>
              {models?.[i] ? (
                <p className="v3-note">{t('v3Advanced.phaseModel', { models: models[i] })}</p>
              ) : null}
              {form(groups[i] ?? [], `phase-${i}`)}
            </div>
          </li>
        ))}
      </ol>
      {other ? (
        <section className="v3-phase-other" aria-label={t('v3Advanced.otherSettings')}>
          <Heading level={3} data-size="2xs">
            {t('v3Advanced.otherSettings')}
          </Heading>
          {other}
        </section>
      ) : null}
    </>
  );
};
