import {
  Alert,
  Button,
  Checkbox,
  Fieldset,
  Heading,
  Paragraph,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useId, useState, type FormEvent } from 'react';
import type { ThreadItem } from '../threads/types.js';
import { useT } from './i18n.js';
import { projectLimits, type ProjectDraft } from './types.js';

export interface ProjectFormProps {
  /** The project to change with «Endre»; without it, the form makes a new one. */
  project?: { name: string; goal: string } | undefined;
  /** «Tråder du har fra før»: threads in no project, newest first. Only for a new project. */
  threads?: readonly ThreadItem[] | undefined;
  /** How many of `threads` to offer: the newest. */
  latest?: number | undefined;
  /** Saves; a rejection keeps the form with «Klarte ikke å lagre». */
  onSubmit: (draft: ProjectDraft) => Promise<unknown>;
  onCancel: () => void;
  /** The heading's level: 1 on a page of its own, 2 in a host's preview. */
  headingLevel?: 1 | 2 | undefined;
}

interface Errors {
  name?: string | undefined;
  goal?: string | undefined;
}

/** P1: «Nytt prosjekt» with a name, «Hva er målet med prosjektet?» and threads to move in. */
export const ProjectForm = ({
  project,
  threads = [],
  latest = 5,
  onSubmit,
  onCancel,
  headingLevel = 1,
}: ProjectFormProps) => {
  const t = useT();
  const headingId = useId();
  const [name, setName] = useState(project?.name ?? '');
  const [goal, setGoal] = useState(project?.goal ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const offered = project ? [] : threads.slice(0, latest);

  const check = (): Errors => ({
    name:
      name.trim() === ''
        ? t('projects.nameRequired')
        : name.trim().length > projectLimits.name
          ? t('projects.nameTooLong', { count: projectLimits.name })
          : undefined,
    goal:
      goal.trim() === ''
        ? t('projects.goalRequired')
        : goal.trim().length > projectLimits.goal
          ? t('projects.goalTooLong', { count: projectLimits.goal })
          : undefined,
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found = check();
    setErrors(found);
    if (found.name || found.goal) return;
    setSaving(true);
    setFailed(false);
    try {
      await onSubmit({ name: name.trim(), goal: goal.trim(), threads: [...picked] });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="uib-project-form" aria-labelledby={headingId} onSubmit={submit} noValidate>
      <Heading level={headingLevel} data-size="sm" id={headingId}>
        {project ? t('projects.editHeading') : t('projects.newProject')}
      </Heading>
      {project ? null : <Paragraph>{t('projects.formLead')}</Paragraph>}
      <Textfield
        label={t('projects.name')}
        value={name}
        onChange={(event) => setName(event.target.value)}
        error={errors.name}
        autoComplete="off"
      />
      <Textfield
        multiline
        rows={5}
        label={t('projects.goal')}
        description={t('projects.goalHint')}
        value={goal}
        onChange={(event) => setGoal(event.target.value)}
        error={errors.goal}
        counter={projectLimits.goal}
      />
      {offered.length > 0 ? (
        <Fieldset className="uib-project-form-threads">
          <Fieldset.Legend>
            {t('projects.existing')}{' '}
            <Tag data-size="sm" data-color="neutral">
              {t('projects.optional')}
            </Tag>
          </Fieldset.Legend>
          <Fieldset.Description>{t('projects.existingHint')}</Fieldset.Description>
          {offered.map((thread) => (
            <Checkbox
              key={thread.id}
              label={thread.title}
              value={thread.id}
              checked={picked.has(thread.id)}
              onChange={(event) => {
                const next = new Set(picked);
                if (event.target.checked) next.add(thread.id);
                else next.delete(thread.id);
                setPicked(next);
              }}
            />
          ))}
          {threads.length > offered.length ? (
            <Paragraph data-size="sm" className="uib-project-form-count">
              {t('projects.showingLatest', { shown: offered.length, count: threads.length })}
            </Paragraph>
          ) : null}
        </Fieldset>
      ) : null}
      {failed ? (
        <Alert data-color="danger" role="alert">
          {t('projects.saveFailed')}
        </Alert>
      ) : null}
      <div className="uib-project-actions">
        <Button type="submit" aria-busy={saving || undefined} disabled={saving}>
          {project ? t('projects.save') : t('projects.create')}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          {t('projects.cancel')}
        </Button>
      </div>
    </form>
  );
};
