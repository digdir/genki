import {
  Alert,
  Button,
  Field,
  Heading,
  Label,
  Paragraph,
  Textarea,
} from '@digdir/designsystemet-react';
import {
  AttachmentList,
  useAttachmentText,
  type ComposerAttachment,
  type ComposerAttachmentError,
} from '@genai/ui-blocks';
import '@genai/ui-blocks/styles.css';
import { useRef, useState } from 'react';
import type { ApiClient, PublishedRunResult } from '../../api';
import { ApiError } from '../../api/error';
import { Attachments } from '../../components/Attachments';
import { useAsync } from '../../hooks';
import { useT, type PlainKey } from '../../i18n';
import { mediaTypeOf, typeName } from '../shared/upload';
import {
  acceptedTypes,
  filesPerQuestion,
  kindOf,
  questionFiles,
  refusalOf,
  sharedMaxBytes,
  type FileKind,
  type Refusal,
} from './published-files';

interface Props {
  api: ApiClient;
  model: string;
  version: number | undefined;
}

// The API's file refusals, in words (#1311); any other failure shows the API's own message.
const refusalWords: Record<string, PlainKey> = {
  document_too_large: 'serviceTest.fileTooLarge',
  unsupported_document_type: 'serviceTest.fileWrongType',
  document_encrypted: 'serviceTest.fileEncrypted',
  document_no_text: 'serviceTest.fileNoText',
  document_too_long: 'serviceTest.fileTooLong',
  document_conversion_timeout: 'serviceTest.fileTimeout',
  invalid_documents: 'serviceTest.filesInvalid',
  documents_not_accepted: 'serviceTest.filesNotTaken',
  request_too_large: 'serviceTest.filesTooBig',
};

// The chips' own refusals; a file over the count is shown as failed, as the hosted assistant does.
const chipError: Record<Refusal, ComposerAttachmentError> = {
  'wrong-type': 'wrong-type',
  'too-large': 'too-large',
  'too-many': 'failed',
};

interface Picked {
  item: ComposerAttachment;
  file?: File;
  kind?: FileKind;
}

export const PublishedTest = ({ api, model, version }: Props) => {
  const t = useT();
  const [row] = useAsync(
    async (signal) =>
      (await api.blocks.serviceInputs(signal).catch(() => [])).find((m) => m.id === model),
    [api, model],
  );
  const inputs = row.status === 'ready' ? row.data : undefined;
  const accepts = acceptedTypes(inputs);
  const chipText = useAttachmentText({
    items: [],
    onRemove: () => undefined,
    types: accepts.map(typeName),
    maxBytes: sharedMaxBytes(inputs),
  });
  const [picked, setPicked] = useState<readonly Picked[]>([]);
  const count = useRef(0);
  const picker = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [textErr, setTextErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PublishedRunResult>();
  const [failed, setFailed] = useState('');

  const addFiles = (files: File[]) => {
    if (!inputs) return;
    setPicked((before) => {
      const taken = before.flatMap((one) => (one.kind ? [one.kind] : []));
      const added = files.map((file): Picked => {
        count.current += 1;
        const id = `file-${count.current}`;
        const refusal = refusalOf(inputs, file, taken);
        const kind = kindOf(inputs, mediaTypeOf(file));
        if (refusal || !kind)
          return {
            item: {
              id,
              name: file.name,
              status: 'failed',
              error: chipError[refusal ?? 'wrong-type'],
            },
          };
        taken.push(kind);
        return { item: { id, name: file.name, status: 'ready' }, file, kind };
      });
      return [...before, ...added];
    });
    setTextErr('');
  };
  const chosen = picked.flatMap((one) => (one.file ? [one.file] : []));

  const run = async () => {
    if (busy) return;
    if (!text.trim() && chosen.length === 0) {
      setTextErr(t(accepts.length ? 'serviceTest.queryOrFile' : 'serviceTest.queryRequired'));
      return;
    }
    setBusy(true);
    setResult(undefined);
    setFailed('');
    try {
      const files = inputs && chosen.length ? await questionFiles(inputs, chosen) : undefined;
      setResult(await api.runPublished(model, text.trim(), files));
    } catch (error) {
      const code = error instanceof ApiError ? error.problem?.error : undefined;
      const words = code ? refusalWords[code] : undefined;
      setFailed(words ? t(words) : error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="stack-sm published-test" aria-labelledby="published-test-h">
      <Heading level={2} data-size="xs" id="published-test-h">
        {t('serviceTest.publishedTitle')}
      </Heading>
      {version === undefined ? (
        <Alert data-color="warning" data-size="sm">
          {t('serviceTest.publishedMissing')}
        </Alert>
      ) : (
        <>
          <Alert data-color="info" data-size="sm">
            {t('serviceTest.publishedNote', { version })}
          </Alert>
          <Field>
            <Label htmlFor="published-test-text">{t('serviceTest.question')}</Label>
            <Textarea
              id="published-test-text"
              rows={3}
              value={text}
              aria-invalid={textErr ? true : undefined}
              onChange={(e) => {
                setText(e.target.value);
                setTextErr('');
              }}
            />
            {textErr ? <Field.Description role="alert">{textErr}</Field.Description> : null}
          </Field>
          {accepts.length ? (
            <div className="stack-xs">
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                accept={accepts.join(',')}
                aria-label={chipText.attach}
                onChange={(e) => {
                  addFiles([...(e.target.files ?? [])]);
                  e.target.value = '';
                }}
              />
              <Button
                variant="secondary"
                data-size="sm"
                className="align-start"
                onClick={() => picker.current?.click()}
              >
                {chipText.attach}
              </Button>
              <AttachmentList
                items={picked.map((one) => one.item)}
                error={(code) =>
                  code === 'failed'
                    ? t('serviceTest.fileTooMany', { max: filesPerQuestion })
                    : chipText.error(code)
                }
                onRemove={(id) => setPicked((before) => before.filter((one) => one.item.id !== id))}
                onRetry={undefined}
              />
            </div>
          ) : null}
          <Button
            variant="primary"
            data-size="sm"
            className="align-start"
            loading={busy}
            onClick={() => void run()}
          >
            {t('serviceTest.publishedRun', { version })}
          </Button>
        </>
      )}
      <div aria-live="polite" className="stack-sm">
        {result ? (
          <div className="test-run-result stack-xs">
            <span className="strong">{t('serviceTest.answer')}</span>
            {result.answer.trim() ? <p className="pre-wrap">{result.answer}</p> : null}
            <Attachments items={result.attachments} load={api.media} />
            {result.task ? (
              <a href={`#/log/${encodeURIComponent(result.task)}`} className="meta">
                {t('serviceTest.seeRun')}
              </a>
            ) : null}
          </div>
        ) : null}
        {failed ? (
          <Alert data-color="danger" data-size="sm">
            <Paragraph data-size="sm">
              {t('serviceTest.publishedFailed', { detail: failed })}
            </Paragraph>
          </Alert>
        ) : null}
      </div>
      {version === undefined ? null : <p className="meta">{t('serviceTest.draftNoOperations')}</p>}
    </section>
  );
};
