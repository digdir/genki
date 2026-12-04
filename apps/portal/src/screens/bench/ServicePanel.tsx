import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  Field,
  Fieldset,
  Heading,
  Label,
  Paragraph,
  Select,
  Tag,
  Textarea,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { ArrowUndoIcon } from '@navikt/aksel-icons';
import { useId, useState, type ReactNode } from 'react';
import type { ApiClient } from '../../api';
import { ApiError } from '../../api/error';
import type { PlaygroundOptions, PlaygroundServiceOption } from '../../api/playground';
import { saveInDraft } from '../../components/playground/startDraft';
import { Icon } from '../../components/Icon';
import type { Tx } from '../techniques/text';
import { runnableModels } from './entries';
import {
  changesOf,
  overridesOf,
  saveSetupOf,
  withBase,
  type Override,
  type ServiceBase,
} from './real';
import type { Edition, Setup } from './run';

const nameIn = (list: { id: string; name: string }[], id: string) =>
  list.find((x) => x.id === id)?.name ?? id;

export const changeLines = (s: Setup, base: ServiceBase, options: PlaygroundOptions, x: Tx) =>
  changesOf(s, base).map((c) =>
    c.kind === 'model'
      ? x.t('bench.changeModel', { name: nameIn(options.models, c.to) })
      : c.kind === 'instructions'
        ? x.t('bench.changeInstructions')
        : x.t(c.on ? 'bench.changeDatasetOn' : 'bench.changeDatasetOff', {
            name: nameIn(options.datasets, c.id),
          }),
  );

const Marked = ({
  field,
  changed,
  onReset,
  label,
  htmlFor,
  x,
}: {
  field: Override;
  changed: Override[];
  onReset: (f: Override) => void;
  label: string;
  htmlFor?: string;
  x: Tx;
}) => (
  <span className="wb-field-head">
    {htmlFor ? <Label htmlFor={htmlFor}>{label}</Label> : <span className="wb-label">{label}</span>}
    {changed.includes(field) ? (
      <>
        <Tag data-size="sm" data-color="warning">
          {x.t('bench.changed')}
        </Tag>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          className="wb-reset"
          aria-label={x.t('bench.resetField', { field: label })}
          title={x.t('bench.resetField', { field: label })}
          onClick={() => onReset(field)}
        >
          <Icon icon={ArrowUndoIcon} size={18} />
        </Button>
      </>
    ) : null}
  </span>
);

export const ServiceSettings = ({
  service,
  base,
  setup,
  options,
  edition,
  onEdition,
  onChange,
  techniques,
  x,
}: {
  service: PlaygroundServiceOption;
  base: ServiceBase | undefined;
  setup: Setup;
  options: PlaygroundOptions;
  edition: Edition;
  onEdition: (e: Edition) => void;
  onChange: (s: Setup) => void;
  techniques: boolean;
  x: Tx;
}) => {
  const { t } = x;
  const changed = overridesOf(setup, base);
  const reset = (f?: Override) => base && onChange(withBase(setup, base, f));
  const models = runnableModels(options);
  const hasLive = service.versions.some((v) => !v.draft);
  return (
    <div className="wb-svc">
      <div className="wb-panel-group">
        <span className="wb-label" id="wb-edition-label">
          {t('bench.startFrom')}
        </span>
        <ToggleGroup
          data-size="sm"
          value={edition}
          onChange={(v) => onEdition(v as Edition)}
          aria-labelledby="wb-edition-label"
        >
          <ToggleGroup.Item value="test">{t('bench.editionTest')}</ToggleGroup.Item>
          <ToggleGroup.Item value="live" disabled={!hasLive}>
            {t('bench.editionLive')}
          </ToggleGroup.Item>
        </ToggleGroup>
        {base && edition === 'test' && !base.fromDraft ? (
          <p className="wb-muted">{t('bench.noDraft')}</p>
        ) : null}
      </div>
      {base ? (
        <>
          <p className="wb-muted wb-svc-note">{t('bench.overrideNote')}</p>
          {techniques && base.strategy ? (
            <div className="wb-panel-group">
              <span className="wb-label">{t('bench.technique')}</span>
              <span>{x.en ? base.strategy.title.en : base.strategy.title.nb}</span>
            </div>
          ) : null}
          <Field data-size="sm" data-changed={changed.includes('model') || undefined}>
            <Marked
              field="model"
              changed={changed}
              onReset={reset}
              label={t('bench.model')}
              htmlFor="wb-svc-model"
              x={x}
            />
            <Select
              id="wb-svc-model"
              value={setup.model}
              onChange={(e) => onChange({ ...setup, model: e.target.value })}
            >
              {[
                ...models,
                ...options.models.filter(
                  (m) => m.id === base.model && !models.some((o) => o.id === m.id),
                ),
              ].map((m) => (
                <Select.Option key={m.id} value={m.id}>
                  {m.name}
                </Select.Option>
              ))}
            </Select>
          </Field>
          <Field data-size="sm" data-changed={changed.includes('instructions') || undefined}>
            <Marked
              field="instructions"
              changed={changed}
              onReset={reset}
              label={t('bench.instructions')}
              htmlFor="wb-svc-instr"
              x={x}
            />
            {base.takesInstructions ? null : (
              <Field.Description>{t('bench.noInstructions')}</Field.Description>
            )}
            <Textarea
              id="wb-svc-instr"
              rows={6}
              readOnly={!base.takesInstructions}
              value={setup.instructions}
              onChange={(e) => onChange({ ...setup, instructions: e.target.value })}
            />
          </Field>
          <div data-changed={changed.includes('datasets') || undefined}>
            <Fieldset data-size="sm">
              <Fieldset.Legend>
                <Marked
                  field="datasets"
                  changed={changed}
                  onReset={reset}
                  label={t('bench.knowledge')}
                  x={x}
                />
              </Fieldset.Legend>
              {options.datasets.map((ds) => (
                <Checkbox
                  key={ds.id}
                  label={ds.name}
                  value={ds.id}
                  checked={setup.datasets.includes(ds.id)}
                  onChange={(e) =>
                    onChange({
                      ...setup,
                      datasets: e.target.checked
                        ? [...setup.datasets, ds.id]
                        : setup.datasets.filter((d) => d !== ds.id),
                    })
                  }
                />
              ))}
            </Fieldset>
          </div>
          {base.blocks.length ? (
            <div className="wb-panel-group">
              <span className="wb-label">{t('bench.tools')}</span>
              <ul className="wb-chips" aria-label={t('bench.tools')}>
                {base.blocks.map((b) => (
                  <li key={b}>
                    <Tag data-size="sm" data-color="neutral">
                      {nameIn(options.blocks, b)}
                    </Tag>
                  </li>
                ))}
              </ul>
              <p className="wb-muted">{t('bench.toolsFixed')}</p>
            </div>
          ) : null}
          {changed.length ? (
            <Button variant="tertiary" data-size="sm" onClick={() => reset()}>
              <Icon icon={ArrowUndoIcon} size={16} />
              {t('bench.resetAll')}
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  );
};

export const SaveToTest = ({
  api,
  tenant,
  base,
  setup,
  options,
  canSave,
  needsRight,
  onSaved,
  x,
}: {
  api: ApiClient;
  tenant: string;
  base: ServiceBase;
  setup: Setup;
  options: PlaygroundOptions;
  canSave: boolean;
  needsRight: string;
  onSaved: () => void;
  x: Tx;
}): ReactNode => {
  const { t } = x;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState('');
  const [done, setDone] = useState(false);
  const lines = changeLines(setup, base, options, x);
  if (!lines.length && !done) return null;
  const save = async () => {
    if (saving || !reason.trim()) return;
    setSaving(true);
    setFailed('');
    try {
      await saveInDraft(
        api,
        tenant,
        saveSetupOf(setup, base),
        changesOf(setup, base),
        reason.trim(),
      );
      setOpen(false);
      setDone(true);
      onSaved();
    } catch (error) {
      setFailed(
        error instanceof ApiError && error.status === 409
          ? t('bench.saveConflict')
          : t('bench.saveFailed'),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      {lines.length ? (
        <Button
          variant="secondary"
          data-size="sm"
          aria-haspopup="dialog"
          aria-disabled={canSave ? undefined : true}
          onClick={() => {
            if (!canSave) return;
            setReason(t('bench.saveReasonDefault', { list: lines.join(', ') }));
            setDone(false);
            setOpen(true);
          }}
        >
          {t('bench.saveToTest')}
        </Button>
      ) : null}
      {lines.length && !canSave ? <span className="wb-muted">{needsRight}</span> : null}
      {done ? (
        <span role="status" className="wb-muted">
          {t('bench.savedToTest', { name: base.name })}{' '}
          <a href={`#/services/${encodeURIComponent(base.id)}/setup`}>{t('bench.openService')}</a>
        </span>
      ) : null}
      {open ? (
        <Dialog
          open
          modal
          closeButton={t('bench.close')}
          onClose={() => setOpen(false)}
          aria-labelledby={`${id}-h`}
        >
          <div className="wb-save">
            <Heading level={2} data-size="xs" id={`${id}-h`}>
              {t('bench.saveTitle', { name: base.name })}
            </Heading>
            <ul>
              {lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
            <Paragraph data-size="sm">{t('bench.saveNoPublish')}</Paragraph>
            <Field data-size="sm">
              <Label htmlFor={`${id}-reason`}>{t('bench.reason')}</Label>
              <Textarea
                id={`${id}-reason`}
                rows={2}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            {failed ? (
              <Alert data-color="danger" data-size="sm">
                {failed}
              </Alert>
            ) : null}
            <div className="wb-save-actions">
              <Button
                data-size="sm"
                aria-disabled={saving || !reason.trim() || undefined}
                onClick={() => void save()}
              >
                {t('bench.saveConfirm')}
              </Button>
              <Button variant="secondary" data-size="sm" onClick={() => setOpen(false)}>
                {t('bench.cancel')}
              </Button>
            </div>
          </div>
        </Dialog>
      ) : null}
    </>
  );
};
