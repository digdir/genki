import { MemoryLine as MemoryLineBlock, type ConversationAnswer } from '@genai/ui-blocks';
import { useEffect, useRef, type ReactNode } from 'react';
import type { AssistantState } from './useAssistant.js';

const refreshAfterMs = [4_000, 10_000];

/** The «Husket» line under an answer that saved a memory; the writer runs after the answer. */
export const MemoryLine = ({
  a,
  turn,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
}): ReactNode => {
  const memory = a.memory;
  const runId = a.turns.find((one) => one.id === turn.id)?.answer?.runId;
  const latest = a.turns.at(-1)?.id === turn.id;
  const watched = useRef<string>(undefined);
  const learning = !!memory?.offers.learn && memory.remember;
  const refresh = memory?.refresh;
  useEffect(() => {
    if (!learning || !latest || !runId || turn.status !== 'complete' || !refresh) return;
    if (watched.current === runId) return;
    watched.current = runId;
    const timers = refreshAfterMs.map((ms) => setTimeout(() => void refresh(), ms));
    return () => timers.forEach(clearTimeout);
  }, [learning, latest, runId, turn.status, refresh]);
  if (!memory || !runId) return null;
  const saved = memory.memories.filter((m) => m.task === runId);
  return <MemoryLineBlock memories={saved} onUndo={memory.forget} />;
};
