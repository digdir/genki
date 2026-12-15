import {
  Details,
  Field,
  Label,
  Select,
  Switch,
  Textarea,
  Textfield,
} from '@digdir/designsystemet-react';
import { useState } from 'react';
import { useModelName } from '../service-v3/setup-models';
import { useServiceV3 } from '../service-v3/context';
import type { Technique } from './model';
import { useTx } from './text';

export const overrideRoles = ['planner', 'synthesis', 'judge', 'verifier'] as const;
const budgetKeys = ['searches', 'reads', 'readChars', 'seconds'] as const;
type BudgetKey = (typeof budgetKeys)[number];

export interface TechniqueLimits {
  maxTokens?: number;
  citeBy?: string[];
  sayWhenCut?: boolean;
  budget?: Partial<Record<BudgetKey, number>>;
}

interface Answer {
  maxTokens?: number | undefined;
  citeBy?: string | undefined;
  sayWhenCut?: boolean | undefined;
  budget?: Partial<Record<BudgetKey, number>> | undefined;
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const limitsOf = (technique: Technique): TechniqueLimits =>
  record(record(record(technique.api?.definition).spec).technique).limits as TechniqueLimits;

export const serviceModels = (spec: unknown): string[] => {
  const s = record(spec);
  const model = record(s.model);
  const named = [
    model.primary,
    model.fallback,
    ...Object.values(record(model.roles)),
    ...(Array.isArray(s.variants) ? s.variants.map((v) => record(v).model) : []),
  ];
  return [...new Set(named.filter((m): m is string => typeof m === 'string' && m !== ''))];
};

const withoutEmpty = (value: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(value).filter(
      ([, v]) =>
        v !== undefined &&
        v !== '' &&
        !(typeof v === 'object' && v !== null && Object.keys(v).length === 0),
    ),
  );

export const withOverride = (
  config: Record<string, unknown>,
  key: 'serviceInstructions' | 'answer' | 'models',
  value: unknown,
): Record<string, unknown> => withoutEmpty({ ...config, [key]: value });

const numberOf = (text: string) => {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n > 0 ? n : undefined;
};

export const BindingOverrides = ({ technique }: { technique: Technique }) => {
  const { t } = useTx();
  const { definition, patch, readOnly } = useServiceV3();
  const nameOf = useModelName();
  const strategy = record(definition.spec.strategy);
  const config = record(strategy.config);
  const limits = limitsOf(technique) ?? {};
  const answer = record(config.answer) as Answer;
  const models = record(config.models) as Record<string, string>;
  const [instructions, setInstructions] = useState(
    typeof config.serviceInstructions === 'string' ? config.serviceInstructions : '',
  );
  const save = (key: 'serviceInstructions' | 'answer' | 'models', value: unknown) =>
    patch({
      strategy: {
        ...definition.spec.strategy,
        config: withOverride(config, key, value),
      },
    });
  const setAnswer = (next: Answer) => save('answer', withoutEmpty({ ...next }));
  const setBudget = (key: BudgetKey, value: number | undefined) =>
    setAnswer({ ...answer, budget: withoutEmpty({ ...answer.budget, [key]: value }) });
  const choices = serviceModels(definition.spec);
  const roleLabel = {
    planner: t('v3Setup.runPlanner'),
    synthesis: t('v3Setup.runWrites'),
    judge: t('v3Setup.runJudge'),
    verifier: t('v3Setup.runVerifier'),
  };
  const open = budgetKeys.filter((key) => limits.budget?.[key] !== undefined);
  const budgetLabel = {
    searches: t('tech.bindSearches'),
    reads: t('tech.bindReads'),
    readChars: t('tech.bindReadChars'),
    seconds: t('tech.bindSeconds'),
  };
  return (
    <Details data-size="sm">
      <Details.Summary>{t('tech.bindTitle')}</Details.Summary>
      <Details.Content>
        <div className="stack-sm">
          <Field>
            <Label htmlFor="tq-bind-instructions">{t('tech.bindInstructions')}</Label>
            <Textarea
              id="tq-bind-instructions"
              rows={4}
              value={instructions}
              readOnly={readOnly}
              onChange={(e) => setInstructions(e.target.value)}
              onBlur={() => {
                if (instructions.trim() !== (config.serviceInstructions ?? ''))
                  save('serviceInstructions', instructions.trim());
              }}
            />
          </Field>
          {limits.maxTokens !== undefined ? (
            <Textfield
              label={t('tech.bindMaxTokens')}
              description={t('tech.bindAtMost', { max: limits.maxTokens })}
              type="number"
              min={1}
              max={limits.maxTokens}
              readOnly={readOnly}
              defaultValue={answer.maxTokens ?? ''}
              onBlur={(e) => setAnswer({ ...answer, maxTokens: numberOf(e.target.value) })}
            />
          ) : null}
          {(limits.citeBy?.length ?? 0) > 1 ? (
            <Field>
              <Label htmlFor="tq-bind-cite">{t('tech.bindCiteBy')}</Label>
              <Select
                id="tq-bind-cite"
                value={answer.citeBy ?? ''}
                disabled={readOnly}
                onChange={(e) => setAnswer({ ...answer, citeBy: e.target.value || undefined })}
              >
                <Select.Option value="">{t('tech.bindAsTechnique')}</Select.Option>
                {limits.citeBy?.map((by) => (
                  <Select.Option key={by} value={by}>
                    {t(by === 'document' ? 'tech.bindCiteDocument' : 'tech.bindCiteExcerpt')}
                  </Select.Option>
                ))}
              </Select>
            </Field>
          ) : null}
          {limits.sayWhenCut ? (
            <Switch
              label={t('tech.bindSayWhenCut')}
              checked={answer.sayWhenCut === true}
              disabled={readOnly}
              onChange={(e) =>
                setAnswer({ ...answer, sayWhenCut: e.target.checked ? true : undefined })
              }
            />
          ) : null}
          {open.map((key) => (
            <Textfield
              key={key}
              label={budgetLabel[key]}
              description={t('tech.bindAtMost', { max: limits.budget?.[key] ?? 0 })}
              type="number"
              min={1}
              max={limits.budget?.[key]}
              readOnly={readOnly}
              defaultValue={answer.budget?.[key] ?? ''}
              onBlur={(e) => setBudget(key, numberOf(e.target.value))}
            />
          ))}
          {choices.length > 0
            ? overrideRoles.map((role) => (
                <Field key={role}>
                  <Label htmlFor={`tq-bind-model-${role}`}>{roleLabel[role]}</Label>
                  <Select
                    id={`tq-bind-model-${role}`}
                    value={models[role] ?? ''}
                    disabled={readOnly}
                    onChange={(e) =>
                      save('models', withoutEmpty({ ...models, [role]: e.target.value }))
                    }
                  >
                    <Select.Option value="">{t('tech.bindAsTechnique')}</Select.Option>
                    {choices.map((model) => (
                      <Select.Option key={model} value={model}>
                        {nameOf(model)}
                      </Select.Option>
                    ))}
                  </Select>
                </Field>
              ))
            : null}
        </div>
      </Details.Content>
    </Details>
  );
};
