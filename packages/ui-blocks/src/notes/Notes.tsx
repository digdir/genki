import { Button, Heading, Link, List, Paragraph } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { DownloadIcon, FilesIcon, ArrowUndoIcon } from '@navikt/aksel-icons';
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
import { cleanFragment, cleanHtml, numberSources, plainText, toHtml } from './clean.js';
import { useT } from './i18n.js';
import type { Note, NoteOrigin, NoteSource } from './model.js';

export interface NotesProps {
  note: Note;
  /** The reader wrote in the note: the note as it now stands. */
  onChange: (note: Note) => void;
  /**
   * «Vis i svaret», for text brought in from an answer: where it came from. Without it, the
   * button is not drawn.
   */
  onShowOrigin?: ((origin: NoteOrigin) => void) | undefined;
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
    : `<h2>${escapeHtml(heading)}</h2><ol>${lines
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
        .join('')}</ol>`;

const listText = (heading: string, lines: ReturnType<typeof sourceLines>) =>
  lines.length === 0
    ? ''
    : `\n\n${heading}\n${lines
        .map(
          ({ source, author, year, title, pages }, i) =>
            `${i + 1}. ${[author, year, title, pages && `${pages}.`, source.url]
              .filter(Boolean)
              .join(' ')}`,
        )
        .join('\n')}`;

/**
 * The reader's note: one text they write in, which text chosen in an answer is added to with its
 * footnotes, and under it the documents the text cites, numbered in the order it first cites them.
 * The text is the reader's: they may rewrite what they brought in, and the footnotes stay with the
 * words they were on. Copy and download take the note whole, with its sources.
 */
export const Notes = ({
  note,
  onChange,
  onShowOrigin,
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
  const [origin, setOrigin] = useState<NoteOrigin>();
  const [copied, setCopied] = useState(false);
  const helpId = useId();

  const measure = () => {
    const root = editor.current;
    if (!root) return;
    setOrder(numberSources(root));
    setEmpty(!root.textContent?.trim());
  };

  // The note from outside, as at the start or when text is brought in: drawn again, clean. What the
  // reader writes is read back from the editor and not drawn again, so the caret stays.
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
    const html = event.clipboardData.getData('text/html');
    const template = document.createElement('template');
    if (html) template.innerHTML = html;
    else template.content.append(event.clipboardData.getData('text/plain'));
    const clean = cleanFragment(template.content);
    for (const sup of clean.querySelectorAll<HTMLElement>('sup[data-source]'))
      if (!latest.current.sources[sup.dataset.source ?? '']) sup.remove();
    document.execCommand('insertHTML', false, toHtml(clean));
  };

  // «Vis i svaret» for the text the caret is in, when it was brought in.
  useEffect(() => {
    if (!onShowOrigin) return;
    const follow = () => {
      const root = editor.current;
      const at = document.getSelection()?.anchorNode;
      if (!root || !at || !root.contains(at)) return;
      const section = (at instanceof Element ? at : at.parentElement)?.closest('section');
      const index = section ? Number(section.getAttribute('data-origin')) : Number.NaN;
      setOrigin(latest.current.origins[index]);
    };
    document.addEventListener('selectionchange', follow);
    return () => document.removeEventListener('selectionchange', follow);
  }, [onShowOrigin]);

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
        <List.Ordered data-size="sm" className="uib-notes-source-list">
          {lines.map(({ source, author, year, title, pages }) => (
            <li key={source.key}>
              {author ? `${author} ` : null}
              {year ? `${year} ` : null}
              {source.url ? (
                <Link href={source.url} target="_blank" rel="noopener noreferrer">
                  <em>{title}</em>
                </Link>
              ) : (
                <em>{title}</em>
              )}
              {pages ? ` ${pages}.` : null}
            </li>
          ))}
        </List.Ordered>
      </section>
    );

  return (
    <div className={classes('uib-notes', className)}>
      <div className="uib-notes-actions">
        <Button variant="secondary" data-size="sm" onClick={copy} disabled={empty}>
          <FilesIcon aria-hidden />
          {copied ? t('notes.copied') : t('notes.copy')}
        </Button>
        <Button variant="secondary" data-size="sm" onClick={download} disabled={empty}>
          <DownloadIcon aria-hidden />
          {t('notes.download')}
        </Button>
        {onShowOrigin ? (
          <Button
            variant="tertiary"
            data-size="sm"
            disabled={!origin}
            aria-describedby={origin ? undefined : helpId}
            // Keeps the caret in the note.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => origin && onShowOrigin(origin)}
          >
            <ArrowUndoIcon aria-hidden />
            {t('notes.showInAnswer')}
          </Button>
        ) : null}
      </div>
      {onShowOrigin && !empty ? (
        <Paragraph id={helpId} data-size="xs" className="uib-notes-hint">
          {t('notes.showInAnswerHelp')}
        </Paragraph>
      ) : null}
      {empty ? (
        <Paragraph data-size="sm" className="uib-notes-empty">
          {t('notes.empty')}
        </Paragraph>
      ) : null}
      {/* ds-ok: Designsystemet has no rich text field; Textarea holds plain text only, and the
          note keeps headings, lists, links and footnotes. Its border and focus use the tokens. */}
      <div
        ref={editor}
        className="uib-notes-editor uib-markdown"
        role="textbox"
        aria-multiline="true"
        aria-label={t('notes.editorLabel')}
        contentEditable
        suppressContentEditableWarning
        onInput={changed}
        onPaste={paste}
        data-empty={empty || undefined}
      />
      {list}
    </div>
  );
};
