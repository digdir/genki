import { Button, Textarea } from '@digdir/designsystemet-react';
import { demoBriefMaxChars } from '@genai/contracts';
import { useFormat } from '@genai/i18n/react';
import { useEffect, useRef, useState } from 'react';
import { useT, type PlainKey } from '../../i18n';
import { runHref } from '../operate/parts';

const platformTenant = '991825827';

export interface ChatChange {
  id?: string;
  n?: number;
  before?: string;
  after: string;
}

export interface ChatAction {
  key: string;
  label: string;
  title?: string;
  run: () => void;
}

export interface ChatItem {
  key: string;
  role: 'user' | 'director';
  text: string;
  list?: string[];
  note?: string;
  changes?: ChatChange[];
  runId?: string;
  costUsd?: number;
  costNok?: number;
  undone?: boolean;
  actions?: ChatAction[];
  typing?: boolean;
}

export interface Chip {
  label: string;
  group?: 'length' | 'app';
  pressed?: boolean;
}

const groupLabel: Record<NonNullable<Chip['group']>, PlainKey> = {
  length: 'studio.chipLength',
  app: 'studio.chipApp',
};

const Bubble = ({
  item,
  onSelect,
  onUndo,
  actionsDisabled,
}: {
  item: ChatItem;
  onSelect: (n: number) => void;
  onUndo?: ((runId: string) => void) | undefined;
  actionsDisabled: boolean;
}) => {
  const t = useT();
  const f = useFormat();
  if (item.role === 'user')
    return (
      <div className="dchat-msg is-me">
        <div className="dchat-bubble">
          {item.text}
          {item.note ? <div className="dchat-note">{item.note}</div> : null}
        </div>
      </div>
    );
  const cost =
    item.costUsd !== undefined
      ? `${f.number(item.costUsd, { maximumFractionDigits: 2, minimumFractionDigits: 2 })} USD`
      : item.costNok !== undefined
        ? `${f.number(item.costNok, { maximumFractionDigits: 2, minimumFractionDigits: 2 })} kr`
        : undefined;
  return (
    <div className="dchat-msg">
      <span className="dchat-mascot" aria-hidden="true" />
      <div className="dchat-bubble">
        {item.typing ? (
          <span className="dchat-typing" role="status" aria-label={t('studio.directorThinking')}>
            <i />
            <i />
            <i />
          </span>
        ) : (
          item.text
        )}
        {item.list?.length ? (
          <ul className="dchat-list">
            {item.list.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}
        {item.note ? <div className="dchat-note">{item.note}</div> : null}
        {cost || item.runId ? (
          <div className="dchat-meta">
            {cost ? <span>{cost}</span> : null}
            {item.runId ? (
              <a href={runHref(platformTenant, item.runId)}>{t('studio.seeRun')}</a>
            ) : null}
          </div>
        ) : null}
        {item.changes?.length ? (
          <div className="dchat-change">
            {item.changes.map((c) => (
              <button
                key={c.id ?? `${c.n ?? 'film'}-${c.after}`}
                type="button"
                className="dchat-change-row"
                disabled={c.n === undefined}
                onClick={() => c.n !== undefined && onSelect(c.n)}
              >
                <b>{c.n !== undefined ? t('studio.sceneN', { n: c.n }) : t('studio.film')}</b>
                <span>
                  {c.before !== undefined ? (
                    <>
                      <del>{c.before}</del>{' '}
                    </>
                  ) : null}
                  {c.after}
                </span>
              </button>
            ))}
            {item.runId && onUndo ? (
              <div className="dchat-change-foot">
                {item.undone ? (
                  <span className="scene-status">{t('studio.undone')}</span>
                ) : (
                  <button
                    type="button"
                    className="mini-button"
                    onClick={() => item.runId && onUndo(item.runId)}
                  >
                    {t('studio.undo')}
                  </button>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
        {item.actions?.length ? (
          <div className="dchat-actions">
            {item.actions.map((a) => (
              <Button
                key={a.key}
                data-size="sm"
                title={a.title}
                disabled={actionsDisabled}
                onClick={a.run}
              >
                {a.label}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
};

export const StudioChat = ({
  items,
  chips,
  scope,
  placeholder,
  busy,
  actionsDisabled = false,
  allowEmpty = false,
  maxChars = demoBriefMaxChars,
  onSend,
  onChip,
  onSelect,
  onClearScope,
  onUndo,
}: {
  items: ChatItem[];
  chips: Chip[];
  scope?: string | undefined;
  placeholder: string;
  busy: boolean;
  actionsDisabled?: boolean;
  allowEmpty?: boolean;
  maxChars?: number;
  onSend: (text: string) => void;
  onChip: (chip: Chip) => void;
  onSelect: (n: number) => void;
  onClearScope: () => void;
  onUndo?: (runId: string) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const [text, setText] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const tooLong = text.trim().length > maxChars;
  const nearLimit = text.length >= maxChars * 0.8;
  useEffect(() => {
    const box = log.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [items.length]);
  const send = () => {
    const message = text.trim();
    if (busy || tooLong || (!message && !allowEmpty)) return;
    setText('');
    onSend(message);
  };
  const groups = [...new Set(chips.map((c) => c.group))];
  const chipButton = (chip: Chip) => (
    <button
      key={chip.label}
      type="button"
      className="dchat-chip"
      aria-pressed={chip.group ? Boolean(chip.pressed) : undefined}
      disabled={busy && !chip.group}
      onClick={() => onChip(chip)}
    >
      {chip.label}
    </button>
  );
  return (
    <section className="dchat" aria-labelledby="dchat-title">
      <div className="dchat-head">
        <h2 id="dchat-title">{t('studio.director')}</h2>
        <span className="dchat-runs-on" title={t('studio.runsOnGenkiHelp')}>
          {t('studio.runsOnGenki')}
        </span>
      </div>
      <div className="dchat-log" ref={log} role="log">
        {items.map((item) => (
          <Bubble
            key={item.key}
            item={item}
            onSelect={onSelect}
            onUndo={onUndo}
            actionsDisabled={busy || actionsDisabled}
          />
        ))}
      </div>
      <form
        className="dchat-ask"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {scope ? (
          <span className="dchat-scope">
            <span>{scope}</span>
            <button type="button" aria-label={t('studio.clearScope')} onClick={onClearScope}>
              ×
            </button>
          </span>
        ) : null}
        {groups.map((group) =>
          group ? (
            <div
              key={group}
              className="dchat-chips is-group"
              role="group"
              aria-label={t(groupLabel[group])}
            >
              <span>{t(groupLabel[group])}</span>
              {chips.filter((c) => c.group === group).map(chipButton)}
            </div>
          ) : (
            <div key="actions" className="dchat-chips">
              {chips.filter((c) => !c.group).map(chipButton)}
            </div>
          ),
        )}
        <div className="dchat-row">
          <Textarea
            aria-label={t('studio.messageToDirector')}
            placeholder={placeholder}
            rows={2}
            value={text}
            aria-invalid={tooLong || undefined}
            aria-describedby={nearLimit ? 'dchat-count' : undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <Button
            type="submit"
            data-size="sm"
            loading={busy}
            disabled={tooLong || (!allowEmpty && !text.trim())}
          >
            {t('studio.send')}
          </Button>
        </div>
        {nearLimit ? (
          <span id="dchat-count" className={tooLong ? 'dchat-count is-over' : 'dchat-count'}>
            {t(tooLong ? 'studio.briefOver' : 'studio.briefCount', {
              used: f.number(text.trim().length),
              max: f.number(maxChars),
            })}
          </span>
        ) : null}
      </form>
    </section>
  );
};
