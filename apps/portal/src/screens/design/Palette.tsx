import { useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';

export interface Command {
  label: string;
  hint?: string;
  run: () => void;
}

export const matchCommands = (commands: readonly Command[], query: string) => {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return commands.filter((c) => words.every((w) => c.label.toLowerCase().includes(w))).slice(0, 8);
};

export const Palette = ({ commands, onClose }: { commands: Command[]; onClose: () => void }) => {
  const t = useT();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const back = useRef<Element | null>(document.activeElement);
  useEffect(() => {
    input.current?.focus();
    const was = back.current;
    return () => {
      if (was instanceof HTMLElement) was.focus();
    };
  }, []);
  const found = matchCommands(commands, query);
  const at = Math.min(index, Math.max(0, found.length - 1));
  const run = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div className="studio-pal" onClick={onClose}>
      <div
        className="studio-palbox"
        role="dialog"
        aria-modal="true"
        aria-label={t('studio.commands')}
        onClick={(e) => e.stopPropagation()}
      >
        <label htmlFor="studio-palq" className="visually-hidden">
          {t('studio.paletteLabel')}
        </label>
        <input
          id="studio-palq"
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls="studio-pal-list"
          aria-activedescendant={found[at] ? `studio-pal-${at}` : undefined}
          autoComplete="off"
          value={query}
          placeholder={t('studio.palettePlaceholder')}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setIndex(Math.min(at + 1, found.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex(Math.max(at - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(found[at]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <div id="studio-pal-list" role="listbox" aria-label={t('studio.commands')}>
          {found.map((c, i) => (
            <div
              key={c.label}
              id={`studio-pal-${i}`}
              role="option"
              aria-selected={i === at}
              className="studio-palitem"
              onClick={() => run(c)}
            >
              <span>{c.label}</span>
              {c.hint ? <kbd className="studio-kbd">{c.hint}</kbd> : null}
            </div>
          ))}
          {found.length === 0 ? (
            <div className="studio-palitem studio-sub">{t('studio.paletteNone')}</div>
          ) : null}
        </div>
        <div className="studio-palfoot">{t('studio.paletteKeys')}</div>
      </div>
    </div>
  );
};
