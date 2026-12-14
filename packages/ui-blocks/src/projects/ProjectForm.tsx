import {
  Alert,
  Button,
  Checkbox,
  Fieldset,
  Heading,
  Input,
  Paragraph,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import type { OwnDocument } from '../documents/Documents.js';
import { fileType } from '../documents/uploadText.js';
import type { ThreadItem } from '../threads/types.js';
import { useT } from './i18n.js';
import { ProjectDocuments } from './ProjectDocuments.js';
import { projectLimits, type ProjectDraft } from './types.js';
import { useWhen } from './when.js';

export interface ProjectFormProps {
  /** The project to change with «Endre»; without it, the form makes a new one. */
  project?: { name: string; goal: string } | undefined;
  /** «Tråder du har fra før»: threads in no project, newest first. Only for a new project. */
  threads?: readonly ThreadItem[] | undefined;
  /** How many of `threads` to offer: the newest. */
  latest?: number | undefined;
  /** «Egne dokumenter», with the largest file taken. Only for a new project; left out, not shown. */
  documents?: { maxBytes: number } | undefined;
  /** Saves; a rejection keeps the form with «Klarte ikke å lagre». */
  onSubmit: (draft: ProjectDraft) => Promise<unknown>;
  onCancel: () => void;
  /** The heading's level: 1 on a page of its own, 2 under a host's title or in its preview. */
  headingLevel?: 1 | 2 | undefined;
  /** «I dag» and «I går» are reckoned from it; the clock by default. */
  now?: number | undefined;
}

/** «Tegn igjen» shows only when this few are left: far from the limit it is noise. */
const goalCounterFrom = 500;

interface Errors {
  name?: string | undefined;
  goal?: string | undefined;
}

/** P1: «Nytt prosjekt» with a name, «Hva er målet med prosjektet?» and threads to move in. */
export const ProjectForm = ({
  project,
  threads = [],
  latest = 5,
  documents,
  onSubmit,
  onCancel,
  headingLevel = 1,
  now = Date.now(),
}: ProjectFormProps) => {
  const t = useT();
  const when = useWhen(now);
  const [search, setSearch] = useState('');
  const headingId = useId();
  const [name, setName] = useState(project?.name ?? '');
  const [goal, setGoal] = useState(project?.goal ?? '');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  // Kept here until the project is made; one over the limit is a row that says so, never sent.
  const [files, setFiles] = useState<readonly { row: OwnDocument; file: File }[]>([]);
  const nextFile = useRef(0);
  const pick = (file: File) => {
    const tooLarge = documents !== undefined && file.size > documents.maxBytes;
    nextFile.current += 1;
    const row: OwnDocument = {
      id: `picked-${nextFile.current}`,
      name: file.name,
      type: fileType(file.type, file.name),
      size: file.size,
      ...(tooLarge ? { status: 'failed', error: 'too-large' } : { status: 'picked' }),
    };
    setFiles((all) => [...all, { row, file }]);
  };
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const words = search.trim().toLocaleLowerCase();
  const matches = words
    ? threads.filter((thread) => thread.title.toLocaleLowerCase().includes(words))
    : threads;
  const offered = project ? [] : matches.slice(0, latest);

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
      await onSubmit({
        name: name.trim(),
        goal: goal.trim(),
        threads: [...picked],
        files: project
          ? []
          : files.filter(({ row }) => row.status === 'picked').map(({ file }) => file),
      });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="uib-project-form" aria-labelledby={headingId} onSubmit={submit} noValidate>
      <Heading level={headingLevel} data-size="sm" id={headingId}>
        {project ? t('projects.editHeading') : t('projects.formHeading')}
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
        placeholder={t('projects.goalPlaceholder')}
        description={t('projects.goalHint')}
        value={goal}
        onChange={(event) => setGoal(event.target.value)}
        error={errors.goal}
        {...(goal.length >= projectLimits.goal - goalCounterFrom
          ? {
              counter: {
                limit: projectLimits.goal,
                under: t('projects.goalLeft'),
                over: t('projects.goalOver'),
              },
            }
          : {})}
      />
      {!project && threads.length > 0 ? (
        <Fieldset className="uib-project-form-threads">
          <Fieldset.Legend>
            {t('projects.existing')}{' '}
            <Tag data-size="sm" data-color="info">
              {t('projects.optional')}
            </Tag>
          </Fieldset.Legend>
          <Fieldset.Description>{t('projects.existingHint')}</Fieldset.Description>
          <Input
            type="search"
            aria-label={t('projects.searchThreads')}
            placeholder={t('projects.searchThreads')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {offered.map((thread) => (
            <Checkbox
              key={thread.id}
              className="uib-project-form-thread"
              label={thread.title}
              description={when(thread.updatedAt)}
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
          <Paragraph data-size="sm" className="uib-project-form-count">
            {offered.length === 0
              ? t('projects.noMatches')
              : picked.size > 0
                ? t('projects.picked', { count: picked.size })
                : matches.length > offered.length
                  ? t('projects.showingLatest', { shown: offered.length, count: matches.length })
                  : null}
          </Paragraph>
        </Fieldset>
      ) : null}
      {!project && documents ? (
        <ProjectDocuments
          items={files.map(({ row }) => row)}
          maxBytes={documents.maxBytes}
          onUpload={pick}
          onRemove={(id) => setFiles((all) => all.filter(({ row }) => row.id !== id))}
          headingLevel={headingLevel === 1 ? 2 : 3}
        />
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
