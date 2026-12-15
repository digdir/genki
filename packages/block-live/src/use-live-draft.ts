import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  createLiveDraft,
  type LiveDraft,
  type LiveDraftOptions,
  type LiveDraftState,
} from './live-draft.js';

export type LiveDraftHookOptions<Op> = Omit<LiveDraftOptions<Op>, 'draft' | 'session'> & {
  draft: string | undefined;
  session: LiveDraftOptions<Op>['session'] | undefined;
};

const idle: LiveDraftState<never> = { status: 'connecting', others: [], proposals: [] };
const noListeners = () => () => undefined;

const liveFor = <Op>(options: LiveDraftHookOptions<Op>) =>
  options.draft && options.session
    ? createLiveDraft({ ...options, draft: options.draft, session: options.session })
    : undefined;

export const useLiveDraft = <Op>(
  options: LiveDraftHookOptions<Op>,
): { state: LiveDraftState<Op>; live: LiveDraft<Op> | undefined } => {
  const key = `${options.tenant}/${options.block}/${options.draft ?? ''}`;
  const [held, setHeld] = useState(() => ({
    key,
    session: options.session,
    live: liveFor(options),
  }));
  if (held.key !== key || held.session !== options.session)
    setHeld({ key, session: options.session, live: liveFor(options) });
  const live = held.live;
  useEffect(() => {
    live?.start();
    return () => live?.stop();
  }, [live]);
  const getState = live ? live.getState : () => idle;
  const state = useSyncExternalStore(live ? live.subscribe : noListeners, getState, getState);
  return { state, live };
};
