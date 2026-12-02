import { en, nb, requestLocale, translatorFor } from './i18n/index.js';

type SystemReason = keyof typeof nb.systemReasons;

const keys = Object.keys(nb.systemReasons) as SystemReason[];
const byText = new Map<string, SystemReason>(
  keys.flatMap((key) => [
    [nb.systemReasons[key].toLowerCase(), key],
    [en.systemReasons[key].toLowerCase(), key],
  ]),
);

export const storedSystemReason = (key: SystemReason) =>
  translatorFor('nb')(`systemReasons.${key}`);

/** A reason the platform or the portal writes itself comes back in the caller's language and marked as such. */
export const shownReason = (reason: string): { reason: string; systemReason?: true } => {
  const key = byText.get(reason.trim().toLowerCase());
  return key
    ? { reason: translatorFor(requestLocale())(`systemReasons.${key}`), systemReason: true }
    : { reason };
};
