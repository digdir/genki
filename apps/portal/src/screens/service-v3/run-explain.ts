import type { T } from '../../i18n';
import type { TimelineStep } from '../../types';
import type { Edition } from '../service/sections';
import { v3Href } from './tabs';

export interface ExplainLine {
  text: string;
  deciding: boolean;
  link?: { href: string; label: string };
}

export interface ExplainContext {
  routeId: string;
  edition: Edition;
  modelName: (id: string) => string;
}

const sentence = (...parts: (string | undefined)[]) => {
  const text = parts
    .map((p) => p?.trim())
    .filter(Boolean)
    .join(', ');
  return text && !/[.!?]$/.test(text) ? `${text}.` : text;
};

const failed = (step: TimelineStep) =>
  step.state === 'failed' ||
  step.state === 'rejected' ||
  step.state === 'partial' ||
  step.warning === true ||
  step.type === 'error';

const skipShortKeys = {
  no_text: 'v3Try.skipShortNoText',
  unsupported_type: 'v3Try.skipShortType',
  conversion_failed: 'v3Try.skipShortUnreadable',
  outside_access: 'v3Try.skipShortOutside',
} as const;

const skippedLine = (step: TimelineStep, t: T) => {
  const reasons = step.blocks
    .filter((b) => b.kind === 'list')
    .flatMap((b) => (b.items ?? []).map((item) => (Array.isArray(item) ? item[1] : '')));
  if (!reasons.length) return sentence(step.title, step.summary);
  const words = [
    ...new Set(
      reasons
        .filter(Boolean)
        .map((r) => (r in skipShortKeys ? t(skipShortKeys[r as keyof typeof skipShortKeys]) : r)),
    ),
  ];
  return words.length
    ? t('v3Try.explainSkipped', { count: reasons.length, reasons: words.join(', ') })
    : t('v3Try.explainSkippedPlain', { count: reasons.length });
};

const searchLine = (step: TimelineStep, t: T) => {
  const query = (step.raw as { query?: unknown } | undefined)?.query;
  if (typeof query !== 'string') return sentence(step.title, step.summary);
  const hits = step.summary.split(' · ').slice(1).join(' · ');
  return hits
    ? t('v3Try.explainSearchedHits', { query, hits })
    : t('v3Try.explainSearchedFor', { query });
};

export const techniqueLine = (steps: TimelineStep[]) => {
  const step = steps.find((s) => s.type === 'technique');
  return step
    ? [step.title, step.summary]
        .filter(Boolean)
        .map((s) => sentence(s))
        .join(' ')
    : undefined;
};

export const explainSteps = (steps: TimelineStep[], t: T, ctx: ExplainContext): ExplainLine[] => {
  const href = (tab: 'setup' | 'advanced', rest: string) =>
    v3Href(ctx.routeId, tab, ctx.edition, rest);
  const technique = techniqueLine(steps);
  const lines: ExplainLine[] = technique ? [{ text: technique, deciding: false }] : [];
  const written = steps.filter((s) => s.type === 'model' && !s.role).at(-1);
  let searched = false;
  for (const step of steps) {
    switch (step.type) {
      case 'plan':
        if (step.model)
          lines.push({
            text: t('v3Try.explainPlanned', { model: ctx.modelName(step.model) }),
            deciding: false,
          });
        break;
      case 'search':
        lines.push({
          text: searchLine(step, t),
          deciding: failed(step),
          ...(searched
            ? {}
            : { link: { href: href('setup', '/sources'), label: t('v3Try.linkSources') } }),
        });
        searched = true;
        break;
      case 'model':
        if (step.role && step.model)
          lines.push({
            text: t(step.role === 'planner' ? 'v3Try.explainPlanned' : 'v3Try.explainChecked', {
              model: ctx.modelName(step.model),
            }),
            deciding: false,
          });
        else if (step === written)
          lines.push({
            text: step.model
              ? t('v3Try.explainWrote', { model: ctx.modelName(step.model) })
              : t('v3Try.explainWroteUnknown'),
            deciding: false,
            link: { href: href('setup', '/model'), label: t('v3Try.linkModel') },
          });
        break;
      case 'searchnote':
        lines.push({ text: skippedLine(step, t), deciding: failed(step) });
        break;
      case 'rank':
      case 'deliver':
        lines.push({
          text: sentence(
            step.summary
              ? `${step.title}: ${step.summary.charAt(0).toLowerCase()}${step.summary.slice(1)}`
              : step.title,
          ),
          deciding: failed(step),
        });
        break;
      case 'assess':
        lines.push({ text: sentence(step.summary || step.title), deciding: failed(step) });
        break;
      case 'read':
        lines.push({ text: sentence(step.title, step.summary), deciding: failed(step) });
        break;
      case 'guard':
        lines.push({
          text: sentence(step.title, step.summary),
          deciding: true,
          link: { href: href('advanced', '/config'), label: t('v3Try.linkSourceRule') },
        });
        break;
      case 'tool':
        lines.push({
          text: sentence(step.title, step.summary),
          deciding: failed(step),
          link: { href: href('advanced', '/tools'), label: t('v3Try.linkTools') },
        });
        break;
      case 'error':
        lines.push({ text: sentence(step.summary || step.title), deciding: true });
        break;
      default:
        break;
    }
  }
  if (!lines.some((l) => l.deciding) && lines.length) {
    const last = lines.at(-1) as ExplainLine;
    lines[lines.length - 1] = { ...last, deciding: true };
  }
  return lines;
};

const sentencesOf = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Sentences of the retracted text that the final answer no longer has. */
export const removedClaims = (retracted: string | undefined, final: string) => {
  if (!retracted?.trim()) return [];
  const kept = new Set(sentencesOf(final));
  return sentencesOf(retracted).filter((s) => !kept.has(s));
};

export const questionOf = (steps: TimelineStep[]) =>
  steps
    .find((s) => s.type === 'trigger')
    ?.blocks.find((b) => b.kind === 'quote' && b.text)
    ?.text?.trim();

export const answerOf = (steps: TimelineStep[]) =>
  steps
    .flatMap((s) => s.blocks)
    .filter((b) => b.kind === 'answer' && b.text)
    .at(-1)?.text;

export const modelOfSteps = (steps: TimelineStep[]) =>
  steps.filter((s) => s.type === 'model' && s.model && !s.role).at(-1)?.model;
