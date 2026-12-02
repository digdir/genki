import { useSyncExternalStore } from 'react';

const key = 'genai.christmas';
const listeners = new Set<() => void>();

export const inChristmasSeason = (now: Date) =>
  now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);

const stored = () => {
  try {
    return window.localStorage.getItem(key) === 'on';
  } catch {
    return false;
  }
};

let chosen = stored();

export const christmasOn = (now = new Date()) => chosen && inChristmasSeason(now);

export const applyChristmas = (now = new Date()) => {
  if (christmasOn(now)) document.documentElement.setAttribute('data-christmas', '');
  else document.documentElement.removeAttribute('data-christmas');
};

export const saveChristmas = (on: boolean) => {
  chosen = on;
  applyChristmas();
  listeners.forEach((l) => l());
  try {
    if (on) window.localStorage.setItem(key, 'on');
    else window.localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useChristmas = () => useSyncExternalStore(subscribe, () => christmasOn());
