import { useEffect, useRef, useState } from 'react';

/** Keeps showing the old value for `exitMs` after `key` changes, then shows the new one. */
export function useExitThenEnter<T>(key: string, value: T, exitMs: number) {
  const [shownKey, setShownKey] = useState(key);
  const last = useRef(value);
  const leaving = key !== shownKey;
  useEffect(() => {
    if (!leaving) last.current = value;
  });
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setShownKey(key), exitMs);
    return () => clearTimeout(timer);
  }, [key, leaving, exitMs]);
  return leaving ? { key: shownKey, value: last.current, leaving } : { key, value, leaving };
}
