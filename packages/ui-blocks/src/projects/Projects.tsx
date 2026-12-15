import { FolderIcon, FolderPlusIcon } from '@navikt/aksel-icons';
import { useT } from './i18n.js';
import type { ProjectItem } from './types.js';

export interface ProjectsProps {
  /** `page` on the projects page, else left out. */
  current?: 'page' | undefined;
  /** A click on «Prosjekter», which opens the projects page. It has no address yet, so it is a button. */
  onOpen: () => void;
  /** The reader's projects, listed under «Prosjekter». Left out, the panel has only the link. */
  projects?: readonly ProjectItem[] | undefined;
  /** The project on screen, marked in the list. */
  currentProjectId?: string | undefined;
  /** «Nytt prosjekt» is on screen, marked in the list. */
  newCurrent?: boolean | undefined;
  onOpenProject?: ((project: ProjectItem) => void) | undefined;
  /** «Nytt prosjekt», last in the list. */
  onNewProject?: (() => void) | undefined;
}

/** «Prosjekter» in the side panel, under «Ny tråd» (P1 to P3): the reader's projects and «Nytt prosjekt». */
export const Projects = ({
  current,
  onOpen,
  projects,
  currentProjectId,
  newCurrent,
  onOpenProject,
  onNewProject,
}: ProjectsProps) => {
  const t = useT();
  const listed = projects !== undefined && onOpenProject !== undefined;
  return (
    // No name of its own: the link and the list already say «Prosjekter».
    <div className="uib-projects">
      <button
        type="button"
        className={listed ? 'uib-projects-heading' : 'uib-projects-link'}
        aria-current={current}
        onClick={onOpen}
      >
        {listed ? null : <FolderIcon aria-hidden="true" />}
        {t('projects.heading')}
      </button>
      {listed ? (
        <ul className="uib-projects-list" aria-label={t('projects.heading')}>
          {projects.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                className="uib-projects-item"
                aria-current={project.id === currentProjectId ? 'page' : undefined}
                onClick={() => onOpenProject(project)}
              >
                <FolderIcon aria-hidden="true" />
                <span>{project.name}</span>
              </button>
            </li>
          ))}
          {onNewProject ? (
            <li>
              <button
                type="button"
                className="uib-projects-item"
                aria-current={newCurrent ? 'page' : undefined}
                onClick={onNewProject}
              >
                <FolderPlusIcon aria-hidden="true" />
                <span>{t('projects.newProject')}</span>
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
};
