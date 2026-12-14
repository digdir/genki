import { Button, Card, Details, Divider, Heading, Link } from '@digdir/designsystemet-react';
import type { Figure, FigureText } from '@genai/contracts/figures';
import { CheckmarkIcon, FilesIcon, NumberListIcon } from '@navikt/aksel-icons';
import { useEffect, useState } from 'react';
import { useT } from './i18n.js';
import {
  figuresMarkdown,
  referenceParts,
  referencesMarkdown,
  type Reference,
} from './referenceList.js';

export const REFERENCES_COPIED_MS = 2500;

export const References = ({
  list,
  figures = [],
  headingLevel = 4,
  onCopy,
}: {
  list: readonly Reference[];
  /** The answer's figures, listed as «Data i figurer» under the documents. */
  figures?: readonly Figure[] | undefined;
  headingLevel?: 3 | 4 | 5 | undefined;
  /** Puts the list on the clipboard. Without it, no button. */
  onCopy?: ((markdown: string) => Promise<void> | void) | undefined;
}) => {
  const t = useT();
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), REFERENCES_COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  if (list.length === 0 && figures.length === 0) return null;
  const own = (text: FigureText) => (t.locale === 'en' ? text.en || text.nb : text.nb || text.en);
  const group = (name: string) =>
    figures.length ? (
      <Heading level={headingLevel} data-size="2xs" className="uib-answer-references-group">
        {name}
      </Heading>
    ) : null;
  const copy = async () => {
    try {
      const figureRows = figuresMarkdown(figures, t.locale, (n) =>
        t('answer.referenceFigure', { n }),
      );
      await onCopy?.([referencesMarkdown(list, t.locale), figureRows].filter(Boolean).join('\n'));
      setCopied((n) => n + 1);
    } catch {
      // The clipboard refused; the button stays as it was.
    }
  };
  return (
    <Card className="uib-answer-references-card" variant="default">
      <Details className="uib-answer-references" data-size="sm">
        <Details.Summary>
          <span className="uib-answer-references-summary">
            <NumberListIcon aria-hidden />
            {t('answer.references')}
          </span>
        </Details.Summary>
        {/* The summary is small; the list keeps its own size, as dev-kildeliste. */}
        <Details.Content data-size="md">
          {list.length ? group(t('answer.referenceDocuments')) : null}
          {list.length ? (
            <ul className="uib-answer-references-list" aria-label={t('answer.references')}>
              {list.map((reference) => {
                const { author, year, title, titleEnd, pages } = referenceParts(
                  reference,
                  t.locale,
                );
                const named = (
                  <>
                    <em>{title}</em>
                    {titleEnd}
                  </>
                );
                return (
                  <li key={reference.key} className="uib-answer-references-row">
                    <span className="uib-answer-references-footnotes">
                      {reference.footnotes.length ? (
                        <span className="ds-sr-only">
                          {t('answer.referenceFootnotes', {
                            count: reference.footnotes.length,
                          })}{' '}
                        </span>
                      ) : null}
                      {reference.footnotes.join(', ')}
                    </span>
                    <span className="uib-answer-references-reference">
                      {author ? (
                        <>
                          {author} {year ? `${year} ` : ''}
                          {named}
                        </>
                      ) : (
                        <>
                          {named}
                          {year ? ` ${year}` : ''}
                        </>
                      )}
                      {pages ? ` ${pages}.` : ''}
                      {reference.credit ? ` ${reference.credit}` : ''}
                      {reference.url ? (
                        <>
                          {' '}
                          <Link
                            href={reference.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-color="accent"
                          >
                            {reference.url}
                          </Link>
                        </>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {group(t('answer.referenceFigures'))}
          {figures.length ? (
            <ul className="uib-answer-references-list" aria-label={t('answer.referenceFigures')}>
              {figures.map((figure, i) => {
                const credit = figure.source.credit ? ` ${own(figure.source.credit)}` : '';
                return (
                  <li key={i} className="uib-answer-references-row">
                    <span className="uib-answer-references-footnotes">
                      {t('answer.referenceFigure', { n: i + 1 })}
                    </span>
                    <span className="uib-answer-references-reference">
                      <em>{own(figure.title)}</em>. {own(figure.source.cite)}
                      {credit}
                      {figure.source.url ? (
                        <>
                          {' '}
                          <Link
                            href={figure.source.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-color="accent"
                          >
                            {figure.source.url}
                          </Link>
                        </>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {onCopy ? (
            <>
              <Divider className="uib-answer-references-divider" />
              <Button
                variant="secondary"
                data-size="sm"
                data-color="accent"
                className="uib-answer-references-copy"
                onClick={() => void copy()}
                aria-live="polite"
              >
                {copied ? <CheckmarkIcon aria-hidden /> : <FilesIcon aria-hidden />}
                {copied ? t('answer.referencesCopied') : t('answer.copyReferences')}
              </Button>
            </>
          ) : null}
        </Details.Content>
      </Details>
    </Card>
  );
};
