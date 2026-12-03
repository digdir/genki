import { Chip, Link, Paragraph, Tag } from '@digdir/designsystemet-react';
import { useState, type ReactNode } from 'react';
import { ApiError } from '../../api/error';
import { asServiceDefinition, keepSharing } from '../../data/service-definition';
import { usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import type { PlainKey } from '../../i18n';
import { ErrorState, Loading } from '../../states';
import { shortDay } from '../service/dev-format';
import { useServiceV3 } from './context';
import {
  changeFilters,
  diffLines,
  filesToRemove,
  publishesOf,
  tagLabels,
  type ChangeFilter,
  type Publish,
} from './log-changes';

const filterKeys: Record<ChangeFilter, PlainKey> = {
  all: 'v3Log.filterAll',
  model: 'v3Log.tagModel',
  instructions: 'v3Log.tagInstructions',
  interface: 'v3Log.tagInterface',
};

const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

const signs = { add: '+', remove: '-', note: '~' } as const;

const PublishRow = ({
  publish,
  open,
  onToggle,
  onRestore,
}: {
  publish: Publish;
  open: boolean;
  onToggle: () => void;
  onRestore: (() => void) | undefined;
}) => {
  const { t, f, actor } = usePortalFormat();
  const { changeNames } = useServiceV3();
  const { version, changes } = publish;
  const date = shortDay(version.publishedAt, f);
  const lines = changes ? diffLines(t, changes, changeNames) : [];
  return (
    <li className="v3-log-publish">
      <span className="v3-log-date">{date}</span>
      <div className="v3-log-what">
        <div className="v3-log-head">
          {version.reason ? (
            <p className="v3-log-reason">{version.reason}</p>
          ) : (
            <p className="v3-log-reason" data-empty>
              {t('v3Log.noReason')}
            </p>
          )}
          <div className="v3-log-actions">
            <Link asChild>
              <button type="button" className="v3-log-link" aria-expanded={open} onClick={onToggle}>
                {open ? t('v3Log.hideChange') : t('v3Log.showChange')}
              </button>
            </Link>
            {onRestore ? (
              <Link asChild>
                <button type="button" className="v3-log-link" onClick={onRestore}>
                  {t('v3Log.restore')}
                </button>
              </Link>
            ) : null}
          </div>
        </div>
        <div className="v3-log-tags">
          {tagLabels(t, changes ?? []).map((label) => (
            <Tag key={label} data-size="sm" data-color="neutral">
              {label}
            </Tag>
          ))}
          <span className="v3-log-by">
            {t('v3Log.publishedBy', {
              who: version.publishedByName ?? lowerFirst(actor(version.publishedBy)),
            })}
          </span>
        </div>
        {open ? (
          <div
            tabIndex={0}
            role="region"
            aria-label={t('v3Log.diffLabel', { date })}
            className="v3-log-diff"
          >
            {!changes ? (
              <p className="v3-log-line">{t('v3Log.firstPublish')}</p>
            ) : lines.length === 0 ? (
              <p className="v3-log-line">{t('v3Log.noSetupChange')}</p>
            ) : (
              lines.map((line, i) => (
                <p key={i} className="v3-log-line" data-op={line.op}>
                  <span aria-hidden="true">{signs[line.op]} </span>
                  {line.op === 'remove' ? <del>{line.text}</del> : null}
                  {line.op === 'add' ? <ins>{line.text}</ins> : null}
                  {line.op === 'note' ? line.text : null}
                </p>
              ))
            )}
          </div>
        ) : null}
      </div>
    </li>
  );
};

export const LogChanges = ({ view }: { view: ReactNode }) => {
  const { api, tenant, id, definition, files, replace, editFile, removeFile, readOnly } =
    useServiceV3();
  const { t, f } = usePortalFormat();
  const [filter, setFilter] = useState<ChangeFilter>('all');
  const [open, setOpen] = useState<number>();
  const [restored, setRestored] = useState<string>();
  const [state, retry] = useAsync(
    async (signal) => {
      const history = await api.getDefinition(tenant, 'Service', id, signal);
      const versions = await Promise.all(
        history.versions.map((v) =>
          v.version === history.latest.version
            ? Promise.resolve(history.latest)
            : api.getVersion(tenant, 'Service', id, v.version, signal),
        ),
      );
      return publishesOf(versions);
    },
    [api, tenant, id],
  );

  const restore = (publish: Publish) => {
    const old = publish.version;
    replace(keepSharing(asServiceDefinition(old.definition), definition));
    for (const [path, text] of Object.entries(old.files ?? {})) editFile(path, text);
    for (const path of filesToRemove(files, old.files ?? {})) removeFile(path);
    setRestored(shortDay(old.publishedAt, f));
  };

  const chips = (
    <fieldset className="v3-log-chips">
      <legend className="visually-hidden">{t('v3Log.changesFilterLabel')}</legend>
      {changeFilters.map((key) => (
        <Chip.Radio
          key={key}
          name="v3-log-changes-filter"
          data-size="sm"
          data-color="neutral"
          checked={filter === key}
          onChange={() => setFilter(key)}
        >
          {t(filterKeys[key])}
        </Chip.Radio>
      ))}
    </fieldset>
  );

  if (state.status === 'loading')
    return (
      <div className="v3-log-changes">
        <div className="v3-log-bar">
          {view}
          {chips}
        </div>
        <Loading label={t('v3Log.changesLoading')} shape="list" onRetry={retry} />
      </div>
    );
  if (state.status === 'error')
    return (
      <div className="v3-log-changes">
        <div className="v3-log-bar">
          {view}
          {chips}
        </div>
        {state.error instanceof ApiError && state.error.status === 404 ? (
          <Paragraph data-size="sm" className="v3-log-meta">
            {t('v3Log.changesEmpty')}
          </Paragraph>
        ) : (
          <ErrorState error={state.error} onRetry={retry} />
        )}
      </div>
    );

  const shown = state.data.filter((p) => filter === 'all' || p.tags.has(filter));
  return (
    <div className="v3-log-changes">
      <div className="v3-log-bar">
        {view}
        {chips}
      </div>
      <p className="v3-log-status" role="status">
        {restored ? t('v3Log.restored', { date: restored }) : ''}
      </p>
      {shown.length ? (
        <ul className="v3-log-publishes">
          {shown.map((p) => (
            <PublishRow
              key={p.version.version}
              publish={p}
              open={open === p.version.version}
              onToggle={() =>
                setOpen((o) => (o === p.version.version ? undefined : p.version.version))
              }
              onRestore={readOnly ? undefined : () => restore(p)}
            />
          ))}
        </ul>
      ) : (
        <Paragraph data-size="sm" className="v3-log-meta">
          {filter === 'all' ? t('v3Log.changesEmpty') : t('v3Log.changesNoMatch')}
        </Paragraph>
      )}
      <Paragraph data-size="sm" className="v3-log-meta">
        {t('v3Log.changesMeta')}
      </Paragraph>
    </div>
  );
};
