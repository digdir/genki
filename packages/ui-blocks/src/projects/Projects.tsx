import { FolderIcon } from '@navikt/aksel-icons';
import { useT } from './i18n.js';

export interface ProjectsProps {
  /** `page` on the projects page, `true` on a project's page or form, else left out. */
  current?: 'page' | 'true' | undefined;
  /** A click, which opens the projects page. It has no address yet, so the link is a button. */
  onOpen: () => void;
}

/** «Prosjekter» in the side panel, under «Ny tråd»: one link to the projects page, no list. */
export const Projects = ({ current, onOpen }: ProjectsProps) => {
  const t = useT();
  return (
    <button type="button" className="uib-projects-link" aria-current={current} onClick={onOpen}>
      <FolderIcon aria-hidden="true" />
      {t('projects.heading')}
    </button>
  );
};
