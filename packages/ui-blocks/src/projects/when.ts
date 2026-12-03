import { useFormat } from '@genai/i18n/react';
import { useT } from './i18n.js';

const hour = 60 * 60 * 1000;

/** «I dag», «I går» or the date, for a thread's row: reckoned from `now`. */
export const useWhen = (now: number) => {
  const t = useT();
  const f = useFormat();
  const today = f.date(now, 'short');
  // The day before is the first other date going back from now an hour at a time: a day has 23
  // to 25 hours where the clocks change, so `now` minus 24 hours can miss it.
  let back = now - hour;
  while (f.date(back, 'short') === today) back -= hour;
  const yesterday = f.date(back, 'short');
  return (at: string | number | Date) => {
    const date = f.date(new Date(at), 'short');
    if (date === today) return t('projects.today');
    if (date === yesterday) return t('projects.yesterday');
    return date;
  };
};
