import { Alert, Button, Dialog, Heading, Paragraph } from '@digdir/designsystemet-react';
import { PencilIcon, TrashIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState } from 'react';
import { Composer } from '../composer/Composer.js';
import type { OwnDocument } from '../documents/Documents.js';
import { plainClick } from '../dom.js';
import type { ThreadItem } from '../threads/types.js';
import { useT } from './i18n.js';
import { ProjectDocuments } from './ProjectDocuments.js';
import type { ProjectItem } from './types.js';
import { useWhen } from './when.js';

export interface ProjectPageProps {
  project: ProjectItem;
  /** «Tråder i prosjektet», newest first. */
  threads: readonly ThreadItem[];
  /**
   * «Egne dokumenter» between the goal and the threads: the project's documents, the largest file
   * taken, and what «Last opp» and a row's «Fjern» do. Left out, not shown.
   */
  documents?:
    | {
        items: readonly OwnDocument[];
        /** The heading's count: the documents genki keeps, as the card counts them. All rows by default. */
        count?: number | undefined;
        maxBytes: number;
        onUpload: (file: File) => unknown;
        onRemove: (id: string) => void;
      }
    | undefined;
  /** Just made: says so, over the goal. */
  created?: boolean | undefined;
  threadHref: (thread: ThreadItem) => string;
  onOpenThread: (thread: ThreadItem) => void;
  /** A question from «Start en tråd i prosjektet …», asked in a new thread in the project. */
  onAsk: (question: string) => void;
  /** «Endre», which opens the form with the name and the goal. */
  onEdit: () => void;
  /** A confirmed delete; a rejection keeps the project with «Klarte ikke å slette». */
  onDelete: () => Promise<unknown>;
  /** What the assistant is called, in the line under the field. */
  assistantName?: string | undefined;
  /** False when the host shows the project's name as the page's title, as the top bar does. */
  showTitle?: boolean | undefined;
  /** The heading's level: 1 on a page of its own, 2 in a host's preview. */
  headingLevel?: 1 | 2 | undefined;
  /** False where the goal does not reach the answers, as in a design preview: the page says so. */
  goalInAnswers?: boolean | undefined;
  /** «I dag» and «I går» are reckoned from it; the clock by default. */
  now?: number | undefined;
}

/** P2: the project's goal with «Endre», its threads with when they changed, and a field to start one. */
export const ProjectPage = ({
  project,
  threads,
  documents,
  created,
  threadHref,
  onOpenThread,
  onAsk,
  onEdit,
  onDelete,
  assistantName,
  showTitle = true,
  headingLevel = 1,
  goalInAnswers = true,
  now = Date.now(),
}: ProjectPageProps) => {
  const t = useT();
  const when = useWhen(now);
  const threadsId = useId();
  const sub = (headingLevel + 1) as 2 | 3;
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [question, setQuestion] = useState('');

  return (
    <article className="uib-project-page">
      <div className="uib-project-page-body">
        {showTitle ? (
          <Heading level={headingLevel} data-size="sm">
            {project.name}
          </Heading>
        ) : null}
        {created ? (
          <Alert data-color="success" data-size="sm">
            {t(documents ? 'projects.createdWithDocuments' : 'projects.created')}
          </Alert>
        ) : null}
        <section className="uib-project-goal">
          <div className="uib-project-goal-head">
            <Heading level={sub} data-size="2xs">
              {t('projects.goalHeading')}
            </Heading>
            <Button variant="tertiary" data-color="neutral" data-size="sm" onClick={onEdit}>
              <PencilIcon aria-hidden="true" />
              {t('projects.edit')}
            </Button>
          </div>
          <Paragraph data-size="sm" className="uib-project-goal-text">
            {project.goal}
          </Paragraph>
          {goalInAnswers ? null : (
            <Paragraph data-size="xs" className="uib-project-goal-note">
              {t('projects.goalNotInPreview')}
            </Paragraph>
          )}
        </section>
        {documents ? (
          <ProjectDocuments
            items={documents.items}
            maxBytes={documents.maxBytes}
            onUpload={documents.onUpload}
            onRemove={documents.onRemove}
            count={documents.count ?? documents.items.length}
            headingLevel={sub}
          />
        ) : null}
        <section className="uib-project-threads">
          <Heading level={sub} data-size="2xs" id={threadsId}>
            {t('projects.threadsHeading', { count: threads.length })}
          </Heading>
          {threads.length > 0 ? (
            <ul aria-labelledby={threadsId}>
              {threads.map((thread) => (
                <li key={thread.id}>
                  <a
                    className="uib-project-thread"
                    href={threadHref(thread)}
                    onClick={(event) => {
                      if (!plainClick(event)) return;
                      event.preventDefault();
                      onOpenThread(thread);
                    }}
                  >
                    <span className="uib-project-thread-name">{thread.title}</span>{' '}
                    <span className="uib-project-thread-when">{when(thread.updatedAt)}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <Paragraph data-size="sm">{t('projects.noThreads')}</Paragraph>
          )}
        </section>
        {failed ? (
          <Alert data-color="danger" role="alert">
            {t('projects.deleteFailed', { name: project.name })}
          </Alert>
        ) : null}
        <div className="uib-project-actions">
          <Button
            variant="tertiary"
            data-color="danger"
            data-size="sm"
            onClick={() => setAsking(true)}
          >
            <TrashIcon aria-hidden="true" />
            {t('projects.deleteProject')}
          </Button>
        </div>
      </div>
      <Composer
        className="uib-project-ask"
        value={question}
        onChange={setQuestion}
        onSubmit={(text) => {
          setQuestion('');
          onAsk(text);
        }}
        label={t('projects.startThread')}
        placeholder={t('projects.askPlaceholder')}
        assistantName={assistantName}
        variant="inline"
        shortcut={false}
      />
      <DeleteProjectDialog
        name={asking ? project.name : undefined}
        threads={threads.length}
        documents={documents ? (documents.count ?? documents.items.length) : 0}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          setFailed(false);
          onDelete().catch(() => setFailed(true));
        }}
      />
    </article>
  );
};

export interface DeleteProjectDialogProps {
  /** The project to confirm, or undefined while nothing is asked. */
  name: string | undefined;
  /** How many threads go back to «Tråder». */
  threads: number;
  /** How many documents are deleted with the project. */
  documents?: number | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}

/** «Slette prosjektet?», as «Slette tråden?», saying how many threads go back. */
export const DeleteProjectDialog = ({
  name,
  threads,
  documents = 0,
  onConfirm,
  onCancel,
}: DeleteProjectDialogProps) => {
  const t = useT();
  const headingId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const asking = name !== undefined;

  // Not autoFocus, which Designsystemet honours only after the opening animation.
  useEffect(() => {
    if (asking) cancelRef.current?.focus();
  }, [asking]);

  return (
    <Dialog
      open={asking}
      onClose={onCancel}
      closedby="closerequest"
      closeButton={t('projects.close')}
      aria-labelledby={headingId}
      data-size="sm"
    >
      <Dialog.Block>
        <Heading level={2} data-size="xs" id={headingId}>
          {t('projects.deleteQuestion')}
        </Heading>
        <Paragraph>
          {threads === 0
            ? t('projects.deleteWarningEmpty', { name: name ?? '' })
            : t('projects.deleteWarning', { name: name ?? '', count: threads })}
          {documents > 0 ? ` ${t('projects.deleteDocumentsWarning', { count: documents })}` : null}
        </Paragraph>
      </Dialog.Block>
      <Dialog.Block className="uib-project-actions">
        <Button data-color="danger" onClick={onConfirm}>
          {t('projects.deleteConfirm')}
        </Button>
        <Button ref={cancelRef} variant="secondary" onClick={onCancel}>
          {t('projects.cancel')}
        </Button>
      </Dialog.Block>
    </Dialog>
  );
};
