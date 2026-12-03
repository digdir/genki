import { useSyncExternalStore } from 'react';
import { useT } from '../../i18n';
import './ask.css';
import './new-service.css';

export interface TalkLine {
  from: 'you' | 'assistant';
  text: string;
}

export interface Handoff {
  talk: TalkLine[];
  questions: string[];
}

const storageKey = 'genki:v3-builder-handoff';
const listeners = new Set<() => void>();
const empty: Handoff = { talk: [], questions: [] };

const load = (): Record<string, Handoff> => {
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as Record<string, Handoff>) : {};
  } catch {
    return {};
  }
};

const persist = (value: Record<string, Handoff>) => {
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(value));
  } catch {
    return;
  }
};

let byScope: Record<string, Handoff> | undefined;

const all = () => (byScope ??= load());

export const handoffScope = (tenant: string, service: string) => `${tenant}/${service}`;

export const builderHandoff = {
  read: (scope: string) => all()[scope] ?? empty,
  set: (scope: string, handoff: Handoff) => {
    byScope = { ...all(), [scope]: handoff };
    persist(byScope);
    listeners.forEach((listen) => listen());
  },
  subscribe: (listen: () => void) => {
    listeners.add(listen);
    return () => {
      listeners.delete(listen);
    };
  },
  clear: () => {
    byScope = {};
    persist(byScope);
    listeners.forEach((listen) => listen());
  },
};

export const useHandoff = (scope: string) =>
  useSyncExternalStore(builderHandoff.subscribe, () => builderHandoff.read(scope));

export const TalkLines = ({ talk }: { talk: TalkLine[] }) => (
  <>
    {talk.map((line, i) => (
      <div key={i} className="v3-ask-turn">
        {line.from === 'you' ? (
          <p className="v3-ask-you">{line.text}</p>
        ) : (
          <div className="v3-ask-reply">
            <p>{line.text}</p>
          </div>
        )}
      </div>
    ))}
  </>
);

export const BuilderTalk = ({ scope }: { scope: string }) => {
  const { talk } = useHandoff(scope);
  return talk.length ? <TalkLines talk={talk} /> : null;
};

export const useSuggestedQuestions = (scope: string, saved: Set<string>) =>
  useHandoff(scope).questions.filter((q) => !saved.has(q.toLowerCase()));

export const SuggestedChips = ({
  questions,
  onAsk,
}: {
  questions: string[];
  onAsk: (question: string) => void;
}) => {
  const t = useT();
  if (!questions.length) return null;
  return (
    <div className="v3-new-suggestions">
      <h4 className="v3-try-label">{t('v3New.suggestions')}</h4>
      <div className="v3-try-chips">
        {questions.map((question) => (
          <button
            key={question}
            type="button"
            className="v3-try-chip v3-new-suggested"
            title={question}
            aria-label={t('v3New.askSuggested', { question })}
            onClick={() => onAsk(question)}
          >
            <span className="v3-try-chip-text">{question}</span>
          </button>
        ))}
      </div>
    </div>
  );
};
