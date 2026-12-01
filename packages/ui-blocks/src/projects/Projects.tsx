import { Button, Heading, Link, Paragraph, Skeleton } from '@digdir/designsystemet-react';
import { FolderIcon, FolderPlusIcon } from '@navikt/aksel-icons';
import { useId } from 'react';
import { plainClick } from '../dom.js';
import { useT } from './i18n.js';
import type { ProjectItem } from './types.js';

export interface ProjectsProps {
  /** The reader's projects, newest first. Undefined while they load. */
  projects: readonly ProjectItem[] | undefined;
  /** The list could not be read. */
  failed?: boolean | undefined;
  /** Reads the list again after a failure, behind «Prøv igjen». */
  onRetry?: (() => void) | undefined;
  /** The project whose page is on screen. */
  currentId?: string | undefined;
  /** Each project's address, so a row can be opened in a new tab. */
  projectHref: (project: ProjectItem) => string;
  /** A plain click on a project. */
  onOpenProject: (project: ProjectItem) => void;
  /** «Nytt prosjekt», which opens the form. */
  onNewProject: () => void;
  /** The heading's level: 2 alone, 3 under a panel's own title. */
  headingLevel?: 2 | 3 | undefined;
}

/** «Prosjekter» in the side panel, over «Tråder»: each project by name, and «Nytt prosjekt». */
export const Projects = ({
  projects,
  failed,
  onRetry,
  currentId,
  projectHref,
  onOpenProject,
  onNewProject,
  headingLevel = 2,
}: ProjectsProps) => {
  const t = useT();
  const headingId = useId();
  return (
    <section className="uib-projects" aria-labelledby={headingId}>
      <Heading level={headingLevel} data-size="2xs" id={headingId}>
        {t('projects.heading')}
      </Heading>
      {failed ? (
        <div className="uib-projects-failed">
          <Paragraph data-size="sm">{t('projects.loadFailed')}</Paragraph>
          {onRetry ? (
            <Button variant="tertiary" data-size="sm" onClick={onRetry}>
              {t('projects.retry')}
            </Button>
          ) : null}
        </div>
      ) : projects === undefined ? (
        <div className="uib-projects-loading" aria-busy="true" aria-label={t('projects.loading')}>
          <Skeleton variant="text" width={12} />
        </div>
      ) : projects.length > 0 ? (
        <ul className="uib-projects-list">
          {projects.map((project) => (
            <li key={project.id}>
              <Link
                href={projectHref(project)}
                data-size="sm"
                className="uib-projects-project"
                aria-current={project.id === currentId ? 'page' : undefined}
                onClick={(event) => {
                  if (!plainClick(event)) return;
                  event.preventDefault();
                  onOpenProject(project);
                }}
              >
                <FolderIcon aria-hidden="true" />
                <span className="uib-projects-name">{project.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <Button
        variant="tertiary"
        data-size="sm"
        data-color="neutral"
        className="uib-projects-new"
        onClick={onNewProject}
      >
        <FolderPlusIcon aria-hidden="true" />
        {t('projects.newProject')}
      </Button>
    </section>
  );
};
