import { Alert, Button, Dialog, Heading, Link, Paragraph } from '@digdir/designsystemet-react';
import { PencilIcon, PlusIcon, TrashIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState } from 'react';
import { plainClick } from '../dom.js';
import type { ThreadItem } from '../threads/types.js';
import { useT } from './i18n.js';
import type { ProjectItem } from './types.js';

export interface ProjectPageProps {
  project: ProjectItem;
  /** «Tråder i prosjektet», newest first. */
  threads: readonly ThreadItem[];
  /** Just made: says so, over the goal. */
  created?: boolean | undefined;
  threadHref: (thread: ThreadItem) => string;
  onOpenThread: (thread: ThreadItem) => void;
  /** «Start en tråd i prosjektet». */
  onNewThread: () => void;
  /** «Endre», which opens the form with the name and the goal. */
  onEdit: () => void;
  /** A confirmed delete; a rejection keeps the project with «Klarte ikke å slette». */
  onDelete: () => Promise<unknown>;
  /** The heading's level: 1 on a page of its own, 2 in a host's preview. */
  headingLevel?: 1 | 2 | undefined;
}

/** P2: the project's goal with «Endre», its threads, and a new thread in it. */
export const ProjectPage = ({
  project,
  threads,
  created,
  threadHref,
  onOpenThread,
  onNewThread,
  onEdit,
  onDelete,
  headingLevel = 1,
}: ProjectPageProps) => {
  const t = useT();
  const sub = (headingLevel + 1) as 2 | 3;
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);

  return (
    <article className="uib-project-page">
      <Heading level={headingLevel} data-size="sm">
        {project.name}
      </Heading>
      {created ? (
        <Alert data-color="success" data-size="sm">
          {t('projects.created')}
        </Alert>
      ) : null}
      <section className="uib-project-goal">
        <div className="uib-project-goal-head">
          <Heading level={sub} data-size="2xs">
            {t('projects.goalHeading')}
          </Heading>
          <Button variant="tertiary" data-size="sm" onClick={onEdit}>
            <PencilIcon aria-hidden="true" />
            {t('projects.edit')}
          </Button>
        </div>
        <Paragraph className="uib-project-goal-text">{project.goal}</Paragraph>
      </section>
      <section className="uib-project-threads">
        <Heading level={sub} data-size="2xs">
          {t('projects.threadsHeading', { count: threads.length })}
        </Heading>
        {threads.length > 0 ? (
          <ul>
            {threads.map((thread) => (
              <li key={thread.id}>
                <Link
                  href={threadHref(thread)}
                  onClick={(event) => {
                    if (!plainClick(event)) return;
                    event.preventDefault();
                    onOpenThread(thread);
                  }}
                >
                  {thread.title}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Paragraph data-size="sm">{t('projects.noThreads')}</Paragraph>
        )}
        <Button variant="secondary" data-size="sm" onClick={onNewThread}>
          <PlusIcon aria-hidden="true" />
          {t('projects.startThread')}
        </Button>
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
      <DeleteProjectDialog
        name={asking ? project.name : undefined}
        threads={threads.length}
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
  onConfirm: () => void;
  onCancel: () => void;
}

/** «Slette prosjektet?», as «Slette tråden?», saying how many threads go back. */
export const DeleteProjectDialog = ({
  name,
  threads,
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
