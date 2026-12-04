import { dataEn } from '../../mock/techniques-en';
import { useT, type T } from '../../i18n';

export interface Tx {
  t: T;
  d: (s: string | undefined) => string;
  nok: (v: number) => string;
  sec: (v: number) => string;
  date: (iso: string) => string;
  en: boolean;
}

export const txFor = (t: T): Tx => {
  const en = t.locale === 'en';
  const locale = en ? 'en-GB' : 'nb-NO';
  const num = (v: number, digits: number) =>
    v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return {
    t,
    en,
    d: (s) => (s === undefined ? '' : en ? (dataEn[s] ?? s) : s),
    nok: (v) => num(v, 2),
    sec: (v) =>
      v >= 3600
        ? `${Math.floor(v / 3600)} ${en ? 'h' : 't'} ${Math.round((v % 3600) / 60)} min`
        : v >= 60
          ? `${Math.floor(v / 60)} min ${Math.round(v % 60)} s`
          : `${v.toLocaleString(locale, { maximumFractionDigits: 1 })} s`,
    date: (iso) => new Date(iso).toLocaleDateString(locale),
  };
};

export const useTx = () => txFor(useT());
