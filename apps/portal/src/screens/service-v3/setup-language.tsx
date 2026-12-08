import { Checkbox, Fieldset, Radio } from '@digdir/designsystemet-react';
import { languageModeOf, withLanguageMode } from '../../data/service-form';
import { answerLanguages, languagesOf, type AnswerLanguage } from '../../data/service-languages';
import { useT } from '../../i18n';
import { languageName } from '../services/LanguageInstructionTabs';
import { useServiceV3 } from './context';
import { SetupRow } from './setup-parts';

/** The chosen language takes the old main language's place, and a listed one swaps with it. */
export const withMainLanguage = (
  languages: AnswerLanguage[],
  language: AnswerLanguage,
): AnswerLanguage[] => {
  const oldMain = languages[0];
  if (!oldMain || !languages.includes(language)) return [language, ...languages.slice(1)];
  return languages.map((l) => (l === language ? oldMain : l === oldMain ? language : l));
};

/** The main language is first in spec.languages; answers follow the user only with mode `same`. */
export const LanguageSetting = () => {
  const t = useT();
  const { definition, patch, readOnly } = useServiceV3();
  const main = languagesOf(definition.spec)[0] ?? 'nb';
  const follows = languageModeOf(definition.spec) === 'same';
  const choose = (language: AnswerLanguage) =>
    patch((cur) => ({
      languages: withMainLanguage(languagesOf(cur.spec), language),
      ...(languageModeOf(cur.spec) === 'same' ? {} : withLanguageMode(cur.spec, language)),
    }));
  const follow = (on: boolean) =>
    patch((cur) => withLanguageMode(cur.spec, on ? 'same' : (languagesOf(cur.spec)[0] ?? 'nb')));
  if (readOnly) {
    const name = t(languageName(main));
    return (
      <div className="v3-setup-rows" id="omrade-language">
        <SetupRow
          rowKey="language"
          label={t('v3Setup.languageTitle')}
          value={follows ? t('v3Setup.languageValueFollow', { language: name }) : name}
        />
      </div>
    );
  }
  return (
    <div className="stack-sm" id="omrade-language">
      <Fieldset data-size="sm">
        <Fieldset.Legend>{t('v3Setup.languageTitle')}</Fieldset.Legend>
        <Fieldset.Description>{t('v3Setup.languageLead')}</Fieldset.Description>
        {answerLanguages.map((l) => (
          <Radio
            key={l}
            name="v3-setup-language"
            value={l}
            label={t(languageName(l))}
            checked={main === l}
            onChange={() => choose(l)}
          />
        ))}
      </Fieldset>
      <Checkbox
        data-size="sm"
        label={t('v3Setup.languageFollow')}
        description={t('v3Setup.languageFollowDesc')}
        checked={follows}
        onChange={(e) => follow(e.target.checked)}
      />
    </div>
  );
};
