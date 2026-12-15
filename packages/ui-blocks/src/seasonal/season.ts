export interface Decorations {
  christmas: boolean;
  until?: string | undefined;
}

export const inChristmasSeason = (now: Date) =>
  now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);

const dayOf = (now: Date) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-');

export const christmasShown = (decorations: Decorations | null | undefined, now = new Date()) =>
  decorations?.christmas === true &&
  inChristmasSeason(now) &&
  (decorations.until === undefined || dayOf(now) <= decorations.until);
