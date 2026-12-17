import {
  Button,
  Dialog,
  EXPERIMENTAL_FileUpload as FileUpload,
  Field,
  Heading,
  Label,
  Link,
  List,
  Paragraph,
  Tag,
} from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { CloudUpIcon, TrashIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { corpusName, type CorpusOption } from '../corpus/Corpus.js';
import { hasFiles } from '../dom.js';
import { useT } from './i18n.js';
import { fileSize, limitText } from './uploadText.js';

export * from './InScope.js';
export { fileType, keptAccept, limitText } from './uploadText.js';

/** A document behind the answer on screen, from the answer's `sources[]`. */
export interface DocumentItem {
  id: string;
  title: string;
  /** Where it can be read. Without one the title is text, and the row says why. */
  url?: string | undefined;
  /** What the document is, for the line under the title: its type, organisation and year. */
  about?: readonly string[] | undefined;
  /** The reader's own upload, which «Dine dokumenter» lists instead. */
  own?: boolean | undefined;
}

export interface DocumentsProps {
  /** The documents behind the answer on screen; a new array restarts the list. */
  documents?: readonly DocumentItem[] | undefined;
  /** The collection they come from, which names the list. */
  corpus?: CorpusOption | undefined;
  /** Under «Dokumenter»: what the collection is, such as `CorpusLine`. */
  corpusLine?: ReactNode;
  /** Rows before «Vis flere dokumenter». */
  visible?: number | undefined;
  headingLevel?: 2 | 3 | 4 | 5 | undefined;
  className?: string | undefined;
}

/** The collection's documents behind the answer, apart from `OwnDocuments`. */
export const Documents = ({
  documents,
  corpus,
  corpusLine,
  visible = 5,
  headingLevel = 3,
  className,
}: DocumentsProps) => {
  const t = useT();
  const listHeadingId = useId();
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);

  // A new answer restarts the list, during render so the longer list is never painted.
  const [listed, setListed] = useState(documents);
  if (listed !== documents) {
    setListed(documents);
    setExpanded(false);
  }

  // Own uploads have their own section. The count and «Vis flere dokumenter» follow this array.
  const fromCorpus = (documents ?? []).filter((item) => !item.own);
  const hidden = expanded ? 0 : Math.max(fromCorpus.length - visible, 0);
  const shown = hidden === 0 ? fromCorpus : fromCorpus.slice(0, visible);

  // «Vis flere dokumenter» goes, so focus moves to the list (WCAG 2.4.3) once the rows are in.
  useEffect(() => {
    if (expanded) listRef.current?.focus();
  }, [expanded]);

  const about = (item: DocumentItem) => {
    const properties = (item.about ?? []).filter(Boolean).join(' · ');
    if (item.url !== undefined) return properties;
    // Says why a title is not a link, or it reads as broken.
    return properties === ''
      ? t('documents.noLinkAlone')
      : `${properties}, ${t('documents.noLink')}`;
  };

  return (
    <section className={['uib-documents', className].filter(Boolean).join(' ')}>
      <Heading level={headingLevel} data-size="xs">
        {t('documents.title')}
      </Heading>
      {corpusLine}
      {/* The corpus line's short name, which also names the list below. */}
      <Heading
        level={Math.min(headingLevel + 1, 6) as 3 | 4 | 5 | 6}
        data-size="2xs"
        id={listHeadingId}
      >
        {t('documents.from', { name: corpusName(corpus) ?? t('corpus.unnamed') })}
      </Heading>

      {fromCorpus.length === 0 ? (
        <Paragraph data-size="sm">{t('documents.empty')}</Paragraph>
      ) : (
        <>
          {/* The documents behind the answer, the one total known, while some are held back. */}
          {hidden > 0 && (
            <Paragraph data-size="xs" className="uib-documents-count">
              {t('documents.showing', { shown: shown.length, total: fromCorpus.length })}
            </Paragraph>
          )}

          {/* Focusable for «Vis flere dokumenter», not in the tab order. */}
          <List.Unordered
            data-size="sm"
            aria-labelledby={listHeadingId}
            className="uib-documents-list ds-focus"
            tabIndex={-1}
            ref={listRef}
          >
            {shown.map((item) => {
              const line = about(item);
              return (
                <List.Item key={item.id}>
                  {item.url === undefined ? (
                    <Paragraph data-size="sm">{item.title}</Paragraph>
                  ) : (
                    <Link href={item.url} target="_blank" rel="noreferrer">
                      {item.title}
                      {/* In words: Designsystemet advises against an icon alone. */}
                      <span className="ds-sr-only"> {t('documents.opensInNewTab')}</span>
                    </Link>
                  )}
                  {line !== '' && (
                    <Paragraph data-size="xs" className="uib-documents-about">
                      {line}
                    </Paragraph>
                  )}
                </List.Item>
              );
            })}
          </List.Unordered>

          {/* Loads more, not navigation: a Button, tertiary. */}
          {hidden > 0 && (
            <Button
              variant="tertiary"
              data-size="sm"
              // Pinned to neutral, as kunnskapsassistenten draws it: more of the list.
              data-color="neutral"
              onClick={() => setExpanded(true)}
            >
              {t('documents.showMore')}
            </Button>
          )}
        </>
      )}
    </section>
  );
};

/**
 * Why an upload failed: `unavailable` means there is no upload at all, not the reader's fault.
 * `encrypted`, `no-text` and `timeout` are the intake's refusals of a file it took in.
 */
export type UploadError =
  | 'too-large'
  | 'wrong-type'
  | 'failed'
  | 'unavailable'
  | 'encrypted'
  | 'no-text'
  | 'timeout'
  | 'full';

/** A document the reader uploaded. It belongs to the reader, not the thread. */
export interface OwnDocument {
  id: string;
  /** The file name, shown as its title. */
  name: string;
  /** The file type as a reader writes it, «PDF». */
  type: string;
  /** Bytes. */
  size: number;
  /** `picked` is chosen and not yet sent; `reading` is sent and being read, «Leses». */
  status: 'picked' | 'uploading' | 'reading' | 'ready' | 'failed';
  /** 0 to 100 while uploading; left out when the host cannot tell, and the row says «Laster opp …». */
  progress?: number | undefined;
  /** Set only when `status` is `failed`. */
  error?: UploadError | undefined;
}

export interface OwnDocumentsProps {
  documents: readonly OwnDocument[];
  /** Uploads one file at a time; a rejection is that file's row. Without it, «Kommer snart». */
  onUpload?: ((file: File) => unknown) | undefined;
  onRemove?: ((id: string) => void) | undefined;
  /** The file input's `accept`. */
  accept?: string | undefined;
  /** The file types taken, as a reader writes them: «PDF», «.docx». */
  types: readonly string[];
  /** The largest file taken, in bytes. */
  maxBytes: number;
  /** The heading's text; «Dine dokumenter» without it. */
  heading?: string | undefined;
  /** A paragraph under the heading. */
  lead?: string | undefined;
  /** The picker's label; «Last opp egne dokumenter» without it. */
  label?: string | undefined;
  /** The zone's description while upload works, in place of «Slipp filer her …». */
  hint?: string | undefined;
  /** False leaves out the «Ny» or «Kommer snart» tag. */
  tag?: boolean | undefined;
  /** A ready row says «Klar», beside rows still being read. */
  showReady?: boolean | undefined;
  /** «Slette <name>?» before a row genki keeps goes, as a thread's delete asks (#1171 Q8). */
  confirmRemove?: boolean | undefined;
  headingLevel?: 2 | 3 | 4 | 5 | 6 | undefined;
  className?: string | undefined;
}

/** The reader's own documents: a place to drop files, and what they dropped. */
export const OwnDocuments = ({
  documents,
  onUpload,
  onRemove,
  accept,
  types,
  maxBytes,
  heading,
  lead,
  label,
  hint,
  tag = true,
  showReady = false,
  confirmRemove = false,
  headingLevel = 4,
  className,
}: OwnDocumentsProps) => {
  const t = useT();
  const f = useFormat();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const removeRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const focusAfterRemove = useRef<string | undefined>(undefined);
  const [refusal, setRefusal] = useState('');
  const typeList = f.list(types);
  const max = limitText(maxBytes);
  const errorText = (code: UploadError) =>
    code === 'too-large'
      ? t('documents.tooLarge', { max })
      : code === 'wrong-type'
        ? t('documents.wrongType', { types: typeList })
        : t(
            code === 'unavailable'
              ? 'documents.unavailable'
              : code === 'encrypted'
                ? 'documents.encrypted'
                : code === 'no-text'
                  ? 'documents.noText'
                  : code === 'timeout'
                    ? 'documents.timeout'
                    : code === 'full'
                      ? 'documents.full'
                      : 'documents.failed',
          );
  const said = (item: OwnDocument) => {
    switch (item.status) {
      case 'picked':
        return t('documents.picked', { name: item.name });
      case 'uploading':
        return t('documents.uploading', { name: item.name });
      case 'reading':
        return t('documents.readingName', { name: item.name });
      case 'ready':
        return t(showReady ? 'documents.readyName' : 'documents.uploaded', { name: item.name });
      default:
        return t('documents.notUploaded', {
          name: item.name,
          reason: errorText(item.error ?? 'failed'),
        });
    }
  };
  const state = (item: OwnDocument) =>
    item.status === 'uploading'
      ? ` · ${
          item.progress === undefined
            ? t('documents.sending')
            : t('documents.progress', { percent: Math.round(item.progress) })
        }`
      : item.status === 'reading'
        ? ` · ${t('documents.reading')}`
        : item.status === 'ready' && showReady
          ? ` · ${t('documents.ready')}`
          : '';

  // What the live region says: taken in, there or refused, never the percentage (WCAG 4.1.3).
  const [seen, setSeen] = useState<ReadonlyMap<string, OwnDocument['status']>>();
  const [announcement, setAnnouncement] = useState('');
  const now = new Map(documents.map((item) => [item.id, item.status]));
  if (seen === undefined) setSeen(now);
  else {
    const changed = documents.find((item) => seen.get(item.id) !== item.status);
    if (changed) {
      setSeen(now);
      setAnnouncement(said(changed));
    }
  }

  // Focus to the next row, else the previous, else the picker, once the button is gone.
  useEffect(() => {
    const target = focusAfterRemove.current;
    if (target === undefined) return;
    focusAfterRemove.current = undefined;
    const button = target === '' ? undefined : removeRefs.current.get(target);
    if (button) button.focus();
    else inputRef.current?.focus();
  }, [documents]);

  // The row asked about; a row still on its way or refused is no document yet, and goes at once.
  const [asking, setAsking] = useState<OwnDocument>();
  // «Avbryt» gives focus back to the row's button once the dialog has closed: behind an open modal
  // dialog the page is inert, and a focus given then is lost.
  const focusAfterCancel = useRef<string>(undefined);
  useEffect(() => {
    const target = focusAfterCancel.current;
    if (asking || target === undefined) return;
    focusAfterCancel.current = undefined;
    removeRefs.current.get(target)?.focus();
  }, [asking]);
  const askRemove = (item: OwnDocument) => {
    if (confirmRemove && (item.status === 'reading' || item.status === 'ready')) setAsking(item);
    else remove(item.id);
  };

  const remove = (id: string) => {
    const index = documents.findIndex((item) => item.id === id);
    const next = documents[index + 1] ?? documents[index - 1];
    focusAfterRemove.current = next?.id ?? '';
    removeRefs.current.delete(id);
    onRemove?.(id);
  };

  const choose = async (files: FileList | null) => {
    if (!files || !onUpload) return;
    const picked = Array.from(files);
    // Emptied first, so the same file can be picked again after a failure or a removal.
    if (inputRef.current) inputRef.current.value = '';
    // One at a time, since every upload writes to the same list; a rejection is that file's.
    for (const file of picked) {
      try {
        await onUpload(file);
      } catch {
        // The host's list says the file failed, in its row.
      }
    }
  };

  // Switched off, the section takes a drop and says why, or the browser would open the file.
  const off = onUpload === undefined;
  const refuse = (event: DragEvent<HTMLElement>) => {
    if (!off || !hasFiles(event)) return;
    event.preventDefault();
    if (event.type === 'drop') setRefusal(errorText('unavailable'));
  };

  return (
    <section
      className={['uib-documents', 'uib-documents-own', className].filter(Boolean).join(' ')}
      onDragOver={refuse}
      onDrop={refuse}
    >
      <div className="uib-documents-own-heading">
        <Heading level={headingLevel} data-size="2xs">
          {heading ?? t('documents.own')}
        </Heading>
        {/* «Ny» only where upload works. */}
        {tag ? (
          <Tag data-color="info" data-size="sm">
            {off ? t('documents.ownSoon') : t('documents.ownNew')}
          </Tag>
        ) : null}
      </div>
      {lead ? <Paragraph data-size="sm">{lead}</Paragraph> : null}

      {/* «Velg filer» is a span over the real file input; neutral when off, as read-only looks. */}
      <Field>
        <Label>{label ?? t('documents.upload')}</Label>
        <FileUpload
          data-size="sm"
          data-color={off ? 'neutral' : undefined}
          className="uib-documents-own-zone"
        >
          <CloudUpIcon aria-hidden="true" className="uib-documents-own-icon" />
          {/* Off, it says what is coming, not what to do. */}
          <Field.Description>
            {off
              ? t('documents.uploadSoon', { types: typeList, max })
              : (hint ?? t('documents.uploadHint', { types: typeList, max }))}
          </Field.Description>
          {/* Off, `aria-disabled` marks it part of an inactive control, exempt from 1.4.3. */}
          <Button asChild variant="secondary" data-size="sm" aria-disabled={off || undefined}>
            <span>{t('documents.chooseFiles')}</span>
          </Button>
          <input
            ref={inputRef}
            type="file"
            multiple
            disabled={off}
            accept={accept}
            aria-describedby={listId}
            onChange={(event) => void choose(event.currentTarget.files)}
          />
        </FileUpload>
      </Field>

      {/* Muted, not red: nothing went wrong that the reader can fix. */}
      {refusal && (
        <Paragraph data-size="xs" className="uib-documents-own-refusal">
          {refusal}
        </Paragraph>
      )}

      {/* Mounted even when silent: a region that appears with its text is not announced. */}
      <output className="ds-sr-only">{refusal || announcement}</output>

      {documents.length > 0 && (
        <ul className="uib-documents-own-list" id={listId}>
          {documents.map((item) => (
            <li key={item.id} className="uib-documents-own-item">
              <div className="uib-documents-own-text">
                <Paragraph data-size="sm" className="uib-documents-own-name">
                  {item.name}
                </Paragraph>
                {/* Progress as a number, not a bar: a bar takes a row. */}
                <Paragraph data-size="xs" className="uib-documents-own-meta">
                  {item.type} · {fileSize(item.size, t.locale)}
                  {state(item)}
                </Paragraph>
                {item.status === 'failed' && (
                  <Paragraph data-size="xs" className="uib-documents-own-error">
                    {errorText(item.error ?? 'failed')}
                  </Paragraph>
                )}
              </div>
              {/* The name is in the label, or four «Fjern» cannot be told apart. */}
              {onRemove ? (
                <Button
                  ref={(button) => {
                    if (button) removeRefs.current.set(item.id, button);
                    else removeRefs.current.delete(item.id);
                  }}
                  variant="tertiary"
                  // Pinned to neutral, as kunnskapsassistenten draws it: beside a file.
                  data-color="neutral"
                  data-size="sm"
                  aria-label={t('documents.remove', { name: item.name })}
                  onClick={() => askRemove(item)}
                >
                  <TrashIcon aria-hidden="true" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {confirmRemove ? (
        <RemoveDialog
          name={asking?.name}
          onConfirm={() => {
            const item = asking;
            setAsking(undefined);
            if (item) remove(item.id);
          }}
          onCancel={() => {
            focusAfterCancel.current = asking?.id;
            setAsking(undefined);
          }}
        />
      ) : null}
    </section>
  );
};

/** «Slette notat.pdf?»: always rendered, as the thread's, so it can animate and take focus at once. */
const RemoveDialog = ({
  name,
  onConfirm,
  onCancel,
}: {
  name: string | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) => {
  const t = useT();
  const headingId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const open = name !== undefined;
  // Not autoFocus, which Designsystemet honours only after the opening animation.
  useEffect(() => {
    if (open) cancelRef.current?.focus();
  }, [open]);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      closedby="closerequest"
      closeButton={t('documents.removeClose')}
      aria-labelledby={headingId}
      data-size="sm"
    >
      <Dialog.Block>
        <Heading level={2} data-size="xs" id={headingId}>
          {t('documents.removeQuestion', { name: name ?? '' })}
        </Heading>
        <Paragraph>{t('documents.removeWarning')}</Paragraph>
      </Dialog.Block>
      <Dialog.Block className="uib-documents-own-actions">
        <Button data-color="danger" onClick={onConfirm}>
          {t('documents.removeConfirm')}
        </Button>
        <Button ref={cancelRef} variant="secondary" onClick={onCancel}>
          {t('documents.removeCancel')}
        </Button>
      </Dialog.Block>
    </Dialog>
  );
};
