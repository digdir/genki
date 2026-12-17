import { FolderIcon } from '@navikt/aksel-icons';
import { useT } from './i18n.js';

export interface ProjectsProps {
  /** `page` on the projects page, one of its projects or the form, else left out. */
  current?: 'page' | undefined;
  /** A click on «Prosjekter», which opens the projects page. It has no address yet, so it is a button. */
  onOpen: () => void;
}

/**
 * «Prosjekter» in the side panel, under «Ny tråd»: one link to the projects page, where projects
 * are listed and made. The panel lists no projects and makes none.
 */
export const Projects = ({ current, onOpen }: ProjectsProps) => {
  const t = useT();
  return (
    // ds-ok: drawn as the thread rows under it in the side panel, not a Button.
    <button type="button" className="uib-projects-link" aria-current={current} onClick={onOpen}>
      <FolderIcon aria-hidden="true" />
      {t('projects.heading')}
    </button>
  );
};
