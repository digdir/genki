import { sentenceUnits } from './sentences.js';

export interface ClaimCoverage {
  claims: number;
  cited: number;
}

const marker = /\[(\d{1,3})\]/g;
const letter = /\p{L}/u;
const emphasisOnly = /^[*_]{1,3}[^*_\n]{1,200}[*_]{1,3}:?$/;
const markersOnly = /^(?:\[\d{1,3}\][\s.,;:]*)+$/;
const wholeLineEmphasis = /^[ \t]*[*_][^*_\n]+[*_][ \t]*$/;

const statedLines = (answer: string) => {
  let fenced = false;
  return answer
    .split('\n')
    .filter((line) => {
      if (line.trimStart().startsWith('```')) {
        fenced = !fenced;
        return false;
      }
      return !fenced && !(wholeLineEmphasis.test(line) && !/\[\d{1,3}\]/.test(line));
    })
    .join('\n');
};

const isSeparator = (line: string) => {
  const t = line.trim();
  if (!t.includes('---')) return false;
  for (const ch of t) if (ch !== '|' && ch !== '-' && ch !== ':' && ch !== ' ') return false;
  return true;
};

const nextLine = (text: string, end: number) => {
  const start = text.indexOf('\n', end);
  if (start < 0) return '';
  const stop = text.indexOf('\n', start + 1);
  return text.slice(start + 1, stop < 0 ? text.length : stop);
};

const withoutTrailingEmphasis = (t: string) => {
  let end = t.length;
  while (end > 0 && (t[end - 1] === '*' || t[end - 1] === '_')) end--;
  return t.slice(0, end).trimEnd();
};

const isClaim = (unit: string, text: string, end: number) => {
  const t = unit.replace(marker, '').trim();
  if (!letter.test(t) || t.startsWith('#') || emphasisOnly.test(t)) return false;
  if (withoutTrailingEmphasis(t).endsWith(':')) return false;
  return !(t.startsWith('|') && isSeparator(nextLine(text, end)));
};

export const claimCoverage = (answer: string, isSource: (n: number) => boolean): ClaimCoverage => {
  const text = statedLines(answer);
  let claims = 0;
  let cited = 0;
  let last: { cited: boolean } | undefined;
  for (const unit of sentenceUnits(text)) {
    const t = text.slice(unit.start, unit.end).trim();
    const sourced = [...t.matchAll(marker)].some((m) => isSource(Number(m[1])));
    if (markersOnly.test(t)) {
      if (last && !last.cited && sourced) {
        last.cited = true;
        cited++;
      }
      continue;
    }
    last = undefined;
    if (!isClaim(t, text, unit.end)) continue;
    claims++;
    if (sourced) cited++;
    last = { cited: sourced };
  }
  return { claims, cited };
};
