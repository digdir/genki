import { Dropdown } from '@digdir/designsystemet-react';
import { FolderIcon, FolderMinusIcon, FolderPlusIcon } from '@navikt/aksel-icons';
import { useState } from 'react';
import { useT } from './i18n.js';
import type { ProjectItem } from './types.js';

export interface MoveThreadProps {
  projects: readonly ProjectItem[];
  /** The project the thread is in, if any: it is left out, and «Ingen prosjekt» is offered. */
  currentProjectId?: string | undefined;
  /** Moves the thread into a project, or out of it with `null`. */
  onMove: (projectId: string | null) => void;
  /** «Nytt prosjekt», which opens the form and moves the thread into what it makes. */
  onNewProject: () => void;
  /** Projects have documents here: the note says the thread gets them too. */
  documents?: boolean | undefined;
}

/** P3: «Legg i prosjekt» › «Flytt tråden til», on the line of the thread's title. */
export const MoveThread = ({
  projects,
  currentProjectId,
  onMove,
  onNewProject,
  documents = false,
}: MoveThreadProps) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const choose = (action: () => void) => {
    setOpen(false);
    action();
  };
  const current = projects.find((p) => p.id === currentProjectId);

  return (
    <div className="uib-move-thread">
      <Dropdown.TriggerContext>
        <Dropdown.Trigger variant="tertiary" data-color="neutral" data-size="sm">
          <FolderIcon aria-hidden="true" />
          {current ? t('projects.inProject', { name: current.name }) : t('projects.moveTrigger')}
        </Dropdown.Trigger>
        <Dropdown
          data-color="neutral"
          open={open}
          onOpen={() => setOpen(true)}
          onClose={() => setOpen(false)}
          placement="bottom-end"
          data-size="sm"
        >
          <Dropdown.Heading>{t('projects.moveHeading')}</Dropdown.Heading>
          <Dropdown.List>
            {projects
              .filter((p) => p.id !== currentProjectId)
              .map((project) => (
                <Dropdown.Item key={project.id}>
                  <Dropdown.Button onClick={() => choose(() => onMove(project.id))}>
                    <FolderIcon aria-hidden="true" />
                    {project.name}
                  </Dropdown.Button>
                </Dropdown.Item>
              ))}
            <Dropdown.Item className="uib-move-thread-new">
              <Dropdown.Button onClick={() => choose(onNewProject)}>
                <FolderPlusIcon aria-hidden="true" />
                {t('projects.newProject')}
              </Dropdown.Button>
            </Dropdown.Item>
            {current ? (
              <Dropdown.Item>
                <Dropdown.Button onClick={() => choose(() => onMove(null))}>
                  <FolderMinusIcon aria-hidden="true" />
                  {t('projects.moveNone')}
                </Dropdown.Button>
              </Dropdown.Item>
            ) : null}
          </Dropdown.List>
          <p className="uib-move-thread-note">
            {t(documents ? 'projects.moveNoteWithDocuments' : 'projects.moveNote')}
          </p>
        </Dropdown>
      </Dropdown.TriggerContext>
    </div>
  );
};
