import {
  Details,
  DetailsContent,
  DetailsSummary,
  Paragraph,
  Textfield,
} from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { resolveText, type Loaded, type UiSchema } from '@genai/schema-forms';
import { useEffect, useState } from 'react';
import type { PipelineView } from '../../api/datasets';
import { useT } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import type { AdvancedForm, AdvancedProblems } from './advanced-model';

/** A dataset's advanced settings, drawn from DatasetRunSettings@v1, each only where it takes effect (issue 1439). */
export const AdvancedSettings = ({
  schema,
  settings,
  prefix,
  value,
  problems,
  onChange,
}: {
  schema: Loaded<UiSchema>;
  /** What the API says a run on this dataset's engine reads; left out without a pipeline. */
  settings: PipelineView['settings'];
  /** What the API puts before a name, so a service must write it. */
  prefix: string;
  value: AdvancedForm;
  problems: AdvancedProblems;
  onChange: (patch: Partial<AdvancedForm>) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const [open, setOpen] = useState(false);
  const refused = Object.keys(problems).length > 0;
  useEffect(() => {
    if (refused) setOpen(true);
  }, [refused]);
  const of = (field: string) =>
    schema.status === 'ready' ? (schema.data.properties?.[field] ?? {}) : {};
  const label = (field: string) => resolveText(of(field)['x-label'], locale) ?? field;
  const help = (field: string) => resolveText(of(field)['x-help'], locale) ?? '';
  const failuresDefault = of('maxDocumentFailures').default;
  return (
    <Details open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <DetailsSummary>{t('datasets.advancedHeading')}</DetailsSummary>
      <DetailsContent>
        {schema.status === 'failed' ? (
          <ErrorState error={schema.error} headingLevel={3} />
        ) : schema.status === 'loading' ? (
          <Loading label={t('datasets.loadingOne')} shape="list" rows={2} headingLevel={3} />
        ) : (
          <div className="stack">
            {settings?.maxDocumentFailures.available ? (
              <Textfield
                label={label('maxDocumentFailures')}
                description={[
                  help('maxDocumentFailures'),
                  ...(typeof failuresDefault === 'number'
                    ? [t('datasets.failuresDefault', { count: failuresDefault })]
                    : []),
                ].join(' ')}
                inputMode="numeric"
                value={value.failures}
                error={problems.failures}
                onChange={(e) => onChange({ failures: e.target.value })}
              />
            ) : null}
            <Textfield
              label={label('aliases')}
              description={`${help('aliases')} ${t('datasets.aliasesFull', { prefix })}`}
              multiline
              rows={3}
              value={value.aliases}
              error={problems.aliases}
              onChange={(e) => onChange({ aliases: e.target.value })}
            />
            {settings?.phrases.reason ? (
              <div>
                <strong>{label('phrases')}</strong>
                <Paragraph data-size="sm">{settings.phrases.reason}</Paragraph>
              </div>
            ) : null}
          </div>
        )}
      </DetailsContent>
    </Details>
  );
};
