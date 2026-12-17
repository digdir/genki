import { Button, Divider, Heading, Link, List, Paragraph } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { DownloadIcon, FilesIcon } from '@navikt/aksel-icons';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
} from 'react';
import { referenceParts } from '../answer/referenceList.js';
import { classes } from '../dom.js';
import { citedSources, cleanHtml, pastedHtml, plainText } from './clean.js';
import { useLeaveWarning } from '../sources/LeaveDialog.js';
import { useT } from './i18n.js';
import type { Note, NoteSource } from './model.js';

export interface NotesProps {
  note: Note;
  /** The reader wrote in the note: the note as it now stands. */
  onChange: (note: Note) => void;
  /** A source in the list opens in Dokumentvisning; copied or saved, it links to the original. */
  onOpenSource?: ((source: NoteSource) => void) | undefined;
  headingLevel?: 2 | 3 | 4 | undefined;
  className?: string | undefined;
}

const reference = (source: NoteSource) => ({
  key: source.key,
  footnotes: [],
  title: source.title,
  year: source.year,
  publisher: source.publisher,
  pages: source.pages,
  url: source.url,
});

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The source list as the note writes it out: APA, as the answer's own list. */
const sourceLines = (sources: readonly NoteSource[], locale: 'nb' | 'en') =>
  sources.map((source) => {
    const { author, year, title, titleEnd, pages } = referenceParts(reference(source), locale);
    return { source, author, year, title: `${title}${titleEnd}`, pages };
  });

const listHtml = (heading: string, lines: ReturnType<typeof sourceLines>) =>
  lines.length === 0
    ? ''
    : `<h2>${escapeHtml(heading)}</h2><ul>${lines
        .map(({ source, author, year, title, pages }) => {
          const named = source.url
            ? `<a href="${escapeHtml(source.url)}"><em>${escapeHtml(title)}</em></a>`
            : `<em>${escapeHtml(title)}</em>`;
          return `<li>${[
            author && escapeHtml(author),
            year,
            named,
            pages && `${escapeHtml(pages)}.`,
          ]
            .filter(Boolean)
            .join(' ')}</li>`;
        })
        .join('')}</ul>`;

const listText = (heading: string, lines: ReturnType<typeof sourceLines>) =>
  lines.length === 0
    ? ''
    : `\n\n${heading}\n${lines
        .map(
          ({ source, author, year, title, pages }) =>
            `- ${[author, year, title, pages && `${pages}.`, source.url]
              .filter(Boolean)
              .join(' ')}`,
        )
        .join('\n')}`;

/** The reader's note: one editable text, and the documents behind it listed under it. */
export const Notes = ({
  note,
  onChange,
  onOpenSource,
  headingLevel = 3,
  className,
}: NotesProps) => {
  const t = useT();
  const { locale } = useLocale();
  const editor = useRef<HTMLDivElement>(null);
  const drawn = useRef<string | undefined>(undefined);
  const latest = useRef(note);
  latest.current = note;
  const [order, setOrder] = useState<string[]>([]);
  const [empty, setEmpty] = useState(true);
  const [copied, setCopied] = useState(false);
  const helpId = useId();
  const leave = useLeaveWarning();

  const measure = () => {
    const root = editor.current;
    if (!root) return;
    setOrder(citedSources(root, latest.current.origins));
    setEmpty(!root.textContent?.trim());
  };

  // Redraw only a note changed from outside, so the caret stays while the reader writes.
  useLayoutEffect(() => {
    const root = editor.current;
    if (!root || note.html === drawn.current) return;
    root.innerHTML = cleanHtml(note.html);
    drawn.current = note.html;
    measure();
    // Brought in at the end: shown there.
    root.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
  }, [note.html]);

  const changed = () => {
    const root = editor.current;
    if (!root) return;
    measure();
    drawn.current = root.innerHTML;
    onChange({ ...latest.current, html: root.innerHTML });
  };

  // A paste keeps only what the note allows, and no footnote of a document the note does not know.
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    const html = pastedHtml(
      event.clipboardData.getData('text/html'),
      event.clipboardData.getData('text/plain'),
    );
    document.execCommand('insertHTML', false, html);
  };

  const sources = order.flatMap((key) => (note.sources[key] ? [note.sources[key]] : []));
  const lines = sourceLines(sources, locale);

  const written = () => {
    const root = editor.current;
    return root ? root.innerHTML : '';
  };

  const copy = async () => {
    const root = editor.current;
    if (!root) return;
    const html = `${written()}${listHtml(t('notes.sourcesHeading'), lines)}`;
    const text = `${plainText(root)}${listText(t('notes.sourcesHeading'), lines)}`;
    try {
      if (typeof ClipboardItem === 'function')
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([text], { type: 'text/plain' }),
          }),
        ]);
      else await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // A browser that refuses the clipboard: nothing is said to be copied.
    }
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  // A web page Word and the browser both open, with the note's formatting and its sources.
  const download = () => {
    const title = t('notes.editorLabel');
    const page = `<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8"><title>${escapeHtml(
      title,
    )}</title></head><body>${written()}${listHtml(t('notes.sourcesHeading'), lines)}</body></html>`;
    const url = URL.createObjectURL(new Blob([page], { type: 'text/html' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${t('notes.fileName')}.html`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const list: ReactNode =
    lines.length === 0 ? null : (
      <section className="uib-notes-sources" aria-labelledby={`${helpId}-sources`}>
        <Heading level={(headingLevel + 1) as 3 | 4 | 5} data-size="2xs" id={`${helpId}-sources`}>
          {t('notes.sourcesHeading')}
        </Heading>
        <List.Unordered data-size="sm" className="uib-notes-source-list">
          {lines.map(({ source, author, year, title, pages }) => (
            <li key={source.key}>
              {author ? `${author} ` : null}
              {year ? `${year} ` : null}
              {onOpenSource && source.documentId ? (
                <Link asChild>
                  <button
                    type="button"
                    className="uib-notes-source-open"
                    onClick={() => onOpenSource(source)}
                  >
                    <em>{title}</em>
                  </button>
                </Link>
              ) : source.url ? (
                <Link
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={leave.ask(source.url)}
                >
                  <em>{title}</em>
                </Link>
              ) : (
                <em>{title}</em>
              )}
              {pages ? ` ${pages}.` : null}
            </li>
          ))}
        </List.Unordered>
      </section>
    );

  return (
    <div className={classes('uib-notes', className)}>
      {empty ? (
        <Paragraph data-size="sm" data-color="neutral" className="uib-notes-empty">
          {t('notes.empty')}
        </Paragraph>
      ) : null}
      {/* ds-ok: Designsystemet has no rich text field, and Textarea is plain text only */}
      <div
        ref={editor}
        className="uib-notes-editor uib-markdown"
        role="textbox"
        aria-multiline="true"
        aria-label={t('notes.editorLabel')}
        contentEditable
        suppressContentEditableWarning
        onInput={changed}
        // A new line is a paragraph, as the note keeps it, not the browser's own `<div>`.
        onFocus={() => document.execCommand?.('defaultParagraphSeparator', false, 'p')}
        onPaste={paste}
        data-empty={empty || undefined}
      />
      {list}
      <Divider />
      <div className="uib-notes-actions">
        <Button variant="secondary" data-size="sm" onClick={copy} disabled={empty}>
          <FilesIcon aria-hidden />
          {copied ? t('notes.copied') : t('notes.copy')}
        </Button>
        <Button variant="secondary" data-size="sm" onClick={download} disabled={empty}>
          <DownloadIcon aria-hidden />
          {t('notes.download')}
        </Button>
      </div>
      {leave.dialog}
    </div>
  );
};
