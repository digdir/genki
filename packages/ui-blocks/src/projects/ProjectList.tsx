import { Button, Card, Heading, Paragraph, Skeleton } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { FolderIcon, PlusIcon } from '@navikt/aksel-icons';
import { useT } from './i18n.js';
import type { ProjectItem } from './types.js';

/** One card on the projects page: the project, and what the host counts for it. */
export interface ProjectListEntry {
  project: ProjectItem;
  /** How many of the reader's threads are in it. */
  threads: number;
  /** When it was last used, in milliseconds; 0 or less leaves «Sist brukt» out. */
  changedAt: number;
}

export interface ProjectListProps {
  /** The reader's projects, in the order to show them. Undefined while they load. */
  projects: readonly ProjectListEntry[] | undefined;
  /** The projects could not be read. */
  failed?: boolean | undefined;
  /** Reads them again after a failure, behind «Prøv igjen». */
  onRetry?: (() => void) | undefined;
  /** A click on a card. A project has no address of its own yet, so a card is a button. */
  onOpenProject: (project: ProjectItem) => void;
  /** «Nytt prosjekt», which opens the form. */
  onNewProject: () => void;
  /** «Sist brukt i dag» is reckoned from it; the clock by default. */
  now?: number | undefined;
  /** The heading's level: 1 on a page of its own, 2 under a host's own title. */
  headingLevel?: 1 | 2 | undefined;
}

/** «Prosjektene dine»: what a project is, «Nytt prosjekt», and each project as a card. */
export const ProjectList = ({
  projects,
  failed,
  onRetry,
  onOpenProject,
  onNewProject,
  now = Date.now(),
  headingLevel = 1,
}: ProjectListProps) => {
  const t = useT();
  const f = useFormat();
  const sub = (headingLevel + 1) as 2 | 3;
  const used = (at: number) =>
    f.date(at, 'short') === f.date(now, 'short')
      ? t('projects.usedToday')
      : t('projects.usedOn', { date: f.date(at, 'short') });
  const threads = (count: number) =>
    count === 0 ? t('projects.noThreadsCount') : t('projects.threadCount', { count });
  const documents = (count: number | undefined) =>
    count ? ` · ${t('projects.documentCount', { count })}` : '';

  return (
    <article className="uib-project-list">
      <div className="uib-project-list-head">
        <div>
          <Heading level={headingLevel} data-size="md">
            {t('projects.listHeading')}
          </Heading>
          <Paragraph className="uib-project-list-lead">{t('projects.listLead')}</Paragraph>
        </div>
        <Button onClick={onNewProject}>{t('projects.newProject')}</Button>
      </div>
      {failed ? (
        <div className="uib-project-list-failed">
          <Paragraph data-size="sm">{t('projects.loadFailed')}</Paragraph>
          {onRetry ? (
            <Button variant="tertiary" data-size="sm" onClick={onRetry}>
              {t('projects.retry')}
            </Button>
          ) : null}
        </div>
      ) : projects === undefined ? (
        <div aria-busy="true" aria-label={t('projects.loading')}>
          <Skeleton variant="rectangle" height="6rem" />
        </div>
      ) : (
        <ul className="uib-project-cards">
          {projects.map(({ project, threads: count, changedAt }) => (
            <li key={project.id}>
              <Card data-color="neutral" data-variant="default" className="uib-project-card">
                <span className="uib-project-card-icon" aria-hidden="true">
                  <FolderIcon />
                </span>
                <Heading level={sub} data-size="2xs">
                  {/* The button covers the card, so the whole card opens the project. */}
                  <button
                    type="button"
                    className="uib-project-card-open"
                    onClick={() => onOpenProject(project)}
                  >
                    {project.name}
                  </button>
                </Heading>
                <Paragraph data-size="sm" className="uib-project-card-goal">
                  {project.goal}
                </Paragraph>
                <Paragraph data-size="xs" className="uib-project-card-meta">
                  {threads(count)}
                  {documents(project.documents)}
                  {changedAt > 0 ? (
                    <>
                      <br />
                      {used(changedAt)}
                    </>
                  ) : null}
                </Paragraph>
              </Card>
            </li>
          ))}
          <li>
            <button type="button" className="uib-project-card-new" onClick={onNewProject}>
              <span className="uib-project-card-new-name">
                <PlusIcon aria-hidden="true" />
                {t('projects.newProject')}
              </span>
              <span className="uib-project-card-new-hint">{t('projects.newCardHint')}</span>
            </button>
          </li>
        </ul>
      )}
      {projects?.length === 0 && !failed ? (
        <Paragraph data-size="sm">{t('projects.noProjects')}</Paragraph>
      ) : null}
    </article>
  );
};
