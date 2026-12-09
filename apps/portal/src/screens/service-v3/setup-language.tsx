import { Checkbox, Fieldset, Radio } from '@digdir/designsystemet-react';
import { useRef } from 'react';
import {
  fixedAnswerLanguageOf,
  languageGuardOf,
  languageModeOf,
  withLanguageMode,
  withoutLanguageGuard,
} from '../../data/service-form';
import type { ServiceSpec } from '../../data/service-definition';
import { answerLanguages, languagesOf, type AnswerLanguage } from '../../data/service-languages';
import { useT } from '../../i18n';
import { languageName } from '../services/LanguageInstructionTabs';
import { useServiceV3 } from './context';
import { SetupRow } from './setup-parts';

export const withMainLanguage = (
  languages: AnswerLanguage[],
  language: AnswerLanguage,
): AnswerLanguage[] => [language, ...languages.filter((l) => l !== language)];

type AnswerMode = 'standard' | 'same' | 'fixed';

const answerModeOf = (spec: ServiceSpec): AnswerMode =>
  !languageGuardOf(spec) ? 'standard' : languageModeOf(spec) === 'same' ? 'same' : 'fixed';

export const shownLanguageOf = (spec: ServiceSpec): AnswerLanguage =>
  fixedAnswerLanguageOf(spec) ?? languagesOf(spec)[0] ?? 'nb';

export const LanguageSetting = ({ mainLanguage = true }: { mainLanguage?: boolean }) => {
  const t = useT();
  const { definition, inUse, patch, isNew } = useServiceV3();
  const start = useRef((inUse ?? definition).spec);
  const mode = answerModeOf(definition.spec);
  const shown = shownLanguageOf(definition.spec);
  const choose = (language: AnswerLanguage) =>
    patch((cur) => ({
      languages: withMainLanguage(languagesOf(cur.spec), language),
      ...(answerModeOf(cur.spec) === 'fixed' ? withLanguageMode(cur.spec, language) : {}),
    }));
  const follow = (on: boolean) =>
    patch((cur) => {
      if (on) return withLanguageMode(cur.spec, 'same');
      if (!languageGuardOf(start.current))
        return withoutLanguageGuard(cur.spec, start.current.guardrails !== undefined);
      const main = languagesOf(cur.spec)[0] ?? 'nb';
      const unchangedMain = main === (languagesOf(start.current)[0] ?? 'nb');
      return withLanguageMode(
        cur.spec,
        (unchangedMain ? fixedAnswerLanguageOf(start.current) : undefined) ?? main,
      );
    });
  const valueOf = (spec: ServiceSpec) => {
    const name = t(languageName(shownLanguageOf(spec)));
    const of = answerModeOf(spec);
    return of === 'same'
      ? t('v3Setup.languageValueFollow', { language: name })
      : of === 'standard'
        ? t('v3Setup.languageValueStandard', { language: name })
        : name;
  };
  const editor = (
    <div className={mainLanguage ? 'stack-sm v3-setup-language-editor' : 'stack-sm'}>
      {mainLanguage ? (
        <Fieldset data-size="sm">
          <Fieldset.Legend>{t('v3Setup.languageTitle')}</Fieldset.Legend>
          <Fieldset.Description>{t('v3Setup.languageLead')}</Fieldset.Description>
          {answerLanguages.map((l) => (
            <Radio
              key={l}
              name="v3-setup-language"
              value={l}
              label={t(languageName(l))}
              checked={shown === l}
              onChange={() => choose(l)}
            />
          ))}
        </Fieldset>
      ) : null}
      <Checkbox
        data-size="sm"
        label={t('v3Setup.languageFollow')}
        description={
          mode === 'standard'
            ? t('v3Setup.languageFollowStandard')
            : t('v3Setup.languageFollowDesc')
        }
        checked={mode === 'same'}
        onChange={(e) => follow(e.target.checked)}
      />
    </div>
  );
  if (isNew) return <div id="omrade-language">{editor}</div>;
  return (
    <SetupRow
      rowKey="language"
      id="omrade-language"
      label={t('v3Setup.languageTitle')}
      value={valueOf(definition.spec)}
      inUseValue={inUse ? valueOf(inUse.spec) : undefined}
      editor={editor}
    />
  );
};
