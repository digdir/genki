import {
  Button,
  Field,
  Label,
  Paragraph,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
  Tag,
  Textarea,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useState, type ReactNode } from 'react';
import type { ApiClient } from '../../api';
import type { ServiceDefinition, SpecEdit } from '../../data/service-definition';
import {
  answerLanguages,
  houseStyleKey,
  houseStyleOf,
  instructionsByLanguageOf,
  languageInstructionsOf,
  languagesOf,
  perLanguageInstructions,
  sharedInstructionsOf,
  withHouseStyle,
  withInstructionsByLanguage,
  withLanguageInstruction,
  withSharedInstructions,
  type AnswerLanguage,
} from '../../data/service-languages';
import { useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';

type Tab = 'shared' | AnswerLanguage;

const tabKeys: Record<Tab, PlainKey> = {
  shared: 'languageTabs.tabShared',
  nb: 'languageTabs.tabNb',
  nn: 'languageTabs.tabNn',
  en: 'languageTabs.tabEn',
};

const sourceKeys: Record<string, PlainKey> = {
  tenant: 'languageTabs.fromTenant',
  service: 'languageTabs.fromService',
};

interface Inherited {
  text: string;
  source: string;
}

type InheritedState = ReturnType<typeof useInheritedHouseStyle>;

export const useInheritedHouseStyle = (api: ApiClient, tenant: string) =>
  useAsync(
    async (signal) => {
      const effective = await api.tenantEffectiveSettings(tenant, signal);
      return Object.fromEntries(
        answerLanguages.map((l) => {
          const found = effective[houseStyleKey(l)];
          return [
            l,
            {
              text: typeof found?.value === 'string' ? found.value : '',
              source: found?.source ?? 'default',
            },
          ];
        }),
      ) as Record<AnswerLanguage, Inherited>;
    },
    [api, tenant],
  )[0];

export const languageName = (l: AnswerLanguage): PlainKey => tabKeys[l];

export interface LanguageInstructionPanelProps {
  definition: ServiceDefinition;
  patch: (edit: SpecEdit) => void;
  language: AnswerLanguage;
  inherited: InheritedState;
  readOnly?: boolean;
  houseStyleReadOnly?: boolean;
  readOnlyAsText?: boolean;
  fullPrompt?: boolean;
  textLabel?: string;
  textHelp?: string;
  /** Keep the text's label for screen readers only, and drop its description. */
  textLabelHidden?: boolean;
  rows?: number;
  /** Draw only the service's own text, without the inherited house style it cannot change. */
  part?: 'all' | 'text';
}

export const LanguageInstructionPanel = ({
  definition: d,
  patch,
  language: l,
  inherited,
  readOnly = false,
  houseStyleReadOnly = false,
  readOnlyAsText = false,
  fullPrompt: offerFullPrompt = true,
  textLabel,
  textHelp,
  textLabelHidden = false,
  rows = 5,
  part = 'all',
}: LanguageInstructionPanelProps) => {
  const t = useT();
  const languages = languagesOf(d.spec);
  const byLanguage = instructionsByLanguageOf(d.spec);
  const houseStyle = houseStyleOf(d.spec);
  const serviceTexts = languageInstructionsOf(d.spec);
  const answered = languages.includes(l) || (l === 'nn' && languages.includes('nb'));
  const perLanguage = perLanguageInstructions(d.spec);
  const asText = readOnly && readOnlyAsText;
  const writeSeparately = () =>
    patch((cur) =>
      withInstructionsByLanguage(
        cur.spec,
        Object.fromEntries(
          languagesOf(cur.spec).map((language) => [language, sharedInstructionsOf(cur.spec)]),
        ),
      ),
    );

  const fullPrompt = !offerFullPrompt ? null : perLanguage && asText ? (
    <div className="stack-xs">
      <span className="ds-label">{t('languageTabs.fullPrompt')}</span>
      <p className="body-md">{byLanguage[l] ?? ''}</p>
    </div>
  ) : perLanguage ? (
    <Field>
      <Label htmlFor={`full-prompt-${l}`}>{t('languageTabs.fullPrompt')}</Label>
      <Field.Description>{t('languageTabs.fullPromptHelp')}</Field.Description>
      {answered && !byLanguage[l] ? (
        <ValidationMessage>{t('languageTabs.fullPromptMissing')}</ValidationMessage>
      ) : null}
      <Textarea
        id={`full-prompt-${l}`}
        className="instructions-editor"
        rows={10}
        value={byLanguage[l] ?? ''}
        readOnly={readOnly}
        onChange={(e) => {
          const text = e.target.value;
          patch((cur) =>
            withInstructionsByLanguage(cur.spec, {
              ...instructionsByLanguageOf(cur.spec),
              [l]: text,
            }),
          );
        }}
      />
      {readOnly ? null : (
        <Button
          variant="tertiary"
          data-size="sm"
          className="align-start"
          onClick={() =>
            patch((cur) =>
              withSharedInstructions(cur.spec, instructionsByLanguageOf(cur.spec)[l] ?? ''),
            )
          }
        >
          {t('languageTabs.useShared')}
        </Button>
      )}
    </Field>
  ) : readOnly ? null : (
    <div className="stack-xs">
      <span className="meta">{t('languageTabs.fullPromptOffer')}</span>
      <Button variant="secondary" data-size="sm" className="align-start" onClick={writeSeparately}>
        {t('languageTabs.writeSeparately')}
      </Button>
    </div>
  );

  const own = houseStyle[l];
  const from = inherited.status === 'ready' ? inherited.data[l] : undefined;
  const fixedStyle = readOnly || houseStyleReadOnly;
  return (
    <div className="stack-sm" data-testid={`language-panel-${l}`}>
      {answered || part === 'text' ? null : (
        <p className="meta">
          {t('languageTabs.notAnswered', { first: t(tabKeys[languages[0] ?? 'nb']) })}
        </p>
      )}
      {part === 'text' ? null : (
        <div className="stack-xs">
          <span className="ds-label">{t('languageTabs.houseStyle')}</span>
          <span className="meta">{t('languageTabs.houseStyleHelp')}</span>
          {own !== undefined && houseStyleReadOnly ? (
            <>
              <Tag data-size="sm" className="align-start">
                {t('languageTabs.fromService')}
              </Tag>
              <Paragraph data-testid={`house-style-${l}`}>{own}</Paragraph>
            </>
          ) : own === undefined ? (
            <>
              {inherited.status === 'loading' ? (
                <Paragraph className="meta">{t('languageTabs.loadingHouseStyle')}</Paragraph>
              ) : inherited.status === 'error' ? (
                <Paragraph className="meta">{t('languageTabs.houseStyleUnavailable')}</Paragraph>
              ) : from?.text ? (
                <>
                  <Tag data-size="sm" className="align-start">
                    {t(sourceKeys[from.source] ?? 'languageTabs.fromPlatform')}
                  </Tag>
                  <Paragraph data-testid={`house-style-${l}`}>{from.text}</Paragraph>
                </>
              ) : (
                <Paragraph className="meta">{t('languageTabs.noHouseStyle')}</Paragraph>
              )}
              {fixedStyle ? null : (
                <Button
                  variant="secondary"
                  data-size="sm"
                  className="align-start"
                  onClick={() => patch((cur) => withHouseStyle(cur.spec, l, from?.text ?? ''))}
                >
                  {t('languageTabs.override')}
                </Button>
              )}
            </>
          ) : (
            <Field>
              <Label htmlFor={`house-style-${l}-own`}>{t('languageTabs.overrideLabel')}</Label>
              <Textarea
                id={`house-style-${l}-own`}
                rows={4}
                value={own}
                readOnly={readOnly}
                onChange={(e) => {
                  const text = e.target.value;
                  patch((cur) => withHouseStyle(cur.spec, l, text));
                }}
              />
              {readOnly ? null : (
                <Button
                  variant="tertiary"
                  data-size="sm"
                  className="align-start"
                  onClick={() => patch((cur) => withHouseStyle(cur.spec, l, undefined))}
                >
                  {t('languageTabs.useInherited')}
                </Button>
              )}
            </Field>
          )}
        </div>
      )}
      {fullPrompt}
      {asText ? (
        <div className="stack-xs">
          <span className={textLabelHidden ? 'visually-hidden' : 'ds-label'}>
            {textLabel ?? t('languageTabs.serviceText')}
          </span>
          <p className="body-md">{serviceTexts[l] ?? ''}</p>
        </div>
      ) : (
        <Field>
          <Label
            htmlFor={`service-text-${l}`}
            className={textLabelHidden ? 'visually-hidden' : undefined}
          >
            {textLabel ?? t('languageTabs.serviceText')}
          </Label>
          {textLabelHidden ? null : (
            <Field.Description>{textHelp ?? t('languageTabs.serviceTextHelp')}</Field.Description>
          )}
          <Textarea
            id={`service-text-${l}`}
            rows={rows}
            value={serviceTexts[l] ?? ''}
            readOnly={readOnly}
            onChange={(e) => {
              const text = e.target.value;
              patch((cur) => withLanguageInstruction(cur.spec, l, text === '' ? undefined : text));
            }}
          />
        </Field>
      )}
    </div>
  );
};

export interface LanguageInstructionTabsProps {
  api: ApiClient;
  tenant: string;
  definition: ServiceDefinition;
  patch: (edit: SpecEdit) => void;
  shared: ReactNode;
  readOnly?: boolean;
}

export const LanguageInstructionTabs = ({
  api,
  tenant,
  definition: d,
  patch,
  shared,
  readOnly = false,
}: LanguageInstructionTabsProps) => {
  const t = useT();
  const [tab, setTab] = useState<Tab>('shared');
  const inherited = useInheritedHouseStyle(api, tenant);
  const languages = languagesOf(d.spec);
  const shown = answerLanguages.filter((l) => l !== 'nn' || languages.includes('nn'));
  const perLanguage = perLanguageInstructions(d.spec);

  return (
    <Tabs value={tab} onChange={(v) => setTab(v as Tab)}>
      <TabsList aria-label={t('languageTabs.tabsLabel')}>
        {(['shared', ...shown] as Tab[]).map((id) => (
          <TabsTab key={id} value={id}>
            {t(tabKeys[id])}
          </TabsTab>
        ))}
      </TabsList>
      <TabsPanel value="shared">
        {perLanguage ? <p className="meta">{t('languageTabs.sharedUnused')}</p> : null}
        {shared}
      </TabsPanel>
      {shown.map((l) => (
        <TabsPanel key={l} value={l}>
          <LanguageInstructionPanel
            definition={d}
            patch={patch}
            language={l}
            inherited={inherited}
            readOnly={readOnly}
          />
        </TabsPanel>
      ))}
    </Tabs>
  );
};
