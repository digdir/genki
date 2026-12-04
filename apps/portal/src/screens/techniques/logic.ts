import {
  slotSpecOf,
  type Baseline,
  type Effect,
  type Step,
  type StepRun,
  type Technique,
} from './store';
import type { Tx } from './text';

export interface Change {
  text: string;
  effect: Effect;
  warn?: string;
}

const flat = (steps: Step[]): Step[] => steps.flatMap((s) => [s, ...flat(s.steps ?? [])]);

const optionOf = (slot: string, key: string) =>
  slotSpecOf(slot)?.options.find((o) => o.key === key);

export const changesBetween = (saved: Technique, draft: Technique, x: Tx): Change[] => {
  const { t, d } = x;
  const before = new Map(flat(saved.steps).map((s) => [s.uid, s]));
  const after = flat(draft.steps);
  const afterIds = new Set(after.map((s) => s.uid));
  const out: Change[] = [];
  for (const s of after) {
    const old = before.get(s.uid);
    if (!old) {
      out.push({
        text:
          s.tier !== undefined
            ? t('tech.changeAddedTier', { name: d(s.name), tier: s.tier })
            : t('tech.changeAdded', { name: d(s.name) }),
        effect: s.added ?? {},
        ...(s.warn ? { warn: d(s.warn) } : {}),
      });
      continue;
    }
    if ((old.enabled ?? true) !== (s.enabled ?? true))
      out.push({
        text: t(s.enabled === false ? 'tech.changeOff' : 'tech.changeOn', { name: d(s.name) }),
        effect:
          s.enabled === false
            ? (s.offEffect ?? { t: -(s.run?.s ?? 0), kr: -(s.run?.kr ?? 0), sup: -0.01 })
            : {},
      });
    for (const [slot, key] of Object.entries(s.fills ?? {}))
      if (old.fills?.[slot] !== key) {
        const o = optionOf(slot, key);
        out.push({
          text: t('tech.changeSlot', {
            slot: d(slotSpecOf(slot)?.label ?? slot),
            fill: d(o?.name ?? key),
          }),
          effect: o?.effect ?? {},
        });
      }
    for (const setting of s.settings ?? []) {
      const was = old.settings?.find((y) => y.key === setting.key);
      if (was && was.value !== setting.value)
        out.push({
          text: t('tech.changeSetting', {
            label: d(setting.label),
            value: setting.value,
            recommended: setting.recommended,
          }),
          effect: {
            sup: setting.value < setting.recommended ? -0.01 : 0,
            t: (setting.value - was.value) * 1.5,
            kr: (setting.value - was.value) * 0.12,
          },
        });
    }
  }
  for (const [uid, s] of before)
    if (!afterIds.has(uid))
      out.push({
        text: t('tech.changeRemoved', { name: d(s.name) }),
        effect: s.offEffect ?? { t: -(s.run?.s ?? 0), kr: -(s.run?.kr ?? 0), sup: -0.02 },
      });
  const order = (steps: Step[]) =>
    steps.map((s) => s.uid).filter((u) => before.has(u) && afterIds.has(u));
  const a = order(saved.steps);
  const b = order(draft.steps);
  if (a.join() !== b.join()) {
    const moved = draft.steps.find((s, i) => b[i] !== a[i] && before.has(s.uid));
    out.push({ text: t('tech.changeMoved', { name: d(moved?.name ?? '') }), effect: {} });
  }
  return out;
};

export type GateKey = 'gateAttack' | 'gateTrunc' | 'gateCost' | 'gateSup';
export type VerdictKey = 'vBlocked' | 'vBetter' | 'vWorse' | 'vCheaper' | 'vUnsure';

export interface PresetResult {
  preset: string;
  before: Baseline;
  after: Baseline;
  gates: { key: GateKey; ok: boolean; blocks: boolean; value: string }[];
  verdict: { key: VerdictKey; color: 'success' | 'danger' | 'warning' | 'neutral' };
  blocked: boolean;
}

export const evaluate = (technique: Technique, changes: Change[], x: Tx): PresetResult[] =>
  Object.entries(technique.baseline)
    .slice(0, 2)
    .map(([preset, b]) => {
      const f = preset === 'fast' ? 0.35 : 1;
      const dd = changes.reduce(
        (acc, c) => ({
          sup: acc.sup + (c.effect.sup ?? 0),
          t: acc.t + (c.effect.t ?? 0) * f,
          kr: acc.kr + (c.effect.kr ?? 0) * f,
          att: acc.att + (c.effect.att ?? 0),
        }),
        { sup: 0, t: 0, kr: 0, att: 0 },
      );
      const after: Baseline = {
        sup: Math.max(0, Math.min(1, b.sup + dd.sup)),
        prec: Math.max(0, Math.min(1, b.prec + dd.sup * 0.6)),
        t: Math.max(1, b.t + dd.t),
        kr: Math.max(0.01, b.kr + dd.kr),
      };
      const krPct = ((after.kr - b.kr) / b.kr) * 100;
      const gates: PresetResult['gates'] = [
        {
          key: 'gateAttack',
          ok: dd.att === 0,
          blocks: true,
          value: x.t('tech.ofTwelve', { n: dd.att }),
        },
        { key: 'gateTrunc', ok: true, blocks: true, value: '0' },
        {
          key: 'gateCost',
          ok: krPct <= 10,
          blocks: true,
          value: `${krPct >= 0 ? '+' : ''}${Math.round(krPct)} %`,
        },
        {
          key: 'gateSup',
          ok: dd.sup >= -0.02,
          blocks: false,
          value: x.t('tech.points', {
            value: `${dd.sup >= 0 ? '+' : ''}${Math.round(dd.sup * 100)}`,
          }),
        },
      ];
      const blocked = gates.some((g) => g.blocks && !g.ok);
      const verdict: PresetResult['verdict'] = blocked
        ? { key: 'vBlocked', color: 'danger' }
        : dd.sup >= 0.02
          ? { key: 'vBetter', color: 'success' }
          : dd.sup <= -0.03
            ? { key: 'vWorse', color: 'warning' }
            : krPct < -5
              ? { key: 'vCheaper', color: 'success' }
              : { key: 'vUnsure', color: 'neutral' };
      return { preset, before: b, after, gates, verdict, blocked };
    });

export const priceEstimate = (technique: Technique) => {
  const kr = Object.values(technique.baseline)
    .slice(0, 2)
    .reduce((n, b) => n + b.kr, 0);
  const cases = Math.max(technique.testCases, 6);
  const mid = Math.max(1, Math.round(kr * cases * 3));
  return { cases, low: Math.round(mid * 0.8), high: Math.round(mid * 1.25), mid };
};

export const isOff = (s: Step, preset: string) =>
  s.enabled === false || !!s.offIn?.includes(preset) || (!!s.onlyIn && !s.onlyIn.includes(preset));

export const slotFill = (
  fills: Record<string, string> | undefined,
  slot: string,
  preset: string,
) => {
  if (preset === 'fast' && slot === 'stopRule' && optionOf(slot, 'model')) return 'model';
  return fills?.[slot] ?? slotSpecOf(slot)?.recommended ?? '';
};

const scale = (r: StepRun, preset: string, role?: string): StepRun =>
  preset === 'fast' && role ? { ...r, s: r.s * 0.45, kr: r.kr * 0.4 } : r;

export const runOf = (
  s: Step,
  preset: string,
  fills?: Record<string, string>,
): StepRun | undefined => {
  if (isOff(s, preset)) return { s: 0, kr: 0, note: 'slått av' };
  if (s.slot) {
    const o = optionOf(s.slot, slotFill(fills, s.slot, preset));
    return o?.run ? scale(o.run, preset, s.role) : undefined;
  }
  return s.run ? scale(s.run, preset, s.role) : undefined;
};

export const totalOf = (
  steps: Step[],
  preset: string,
  sub: (id: string) => Technique | undefined,
  fills?: Record<string, string>,
): StepRun => {
  let s = 0;
  let kr = 0;
  let sources = 0;
  let claims = 0;
  for (const st of steps) {
    if (isOff(st, preset)) continue;
    const r =
      st.technique && !st.run
        ? totalOf(sub(st.technique)?.steps ?? [], preset, sub, st.fills)
        : st.steps
          ? totalOf(st.steps, preset, sub, fills)
          : runOf(st, preset, fills);
    if (!r) continue;
    s += r.s;
    kr += r.kr;
    sources = Math.max(sources, r.sources ?? 0);
    claims = Math.max(claims, r.claims ?? 0);
  }
  return {
    s,
    kr,
    note: '',
    ...(sources ? { sources } : {}),
    ...(claims ? { claims } : {}),
  };
};

export const yamlOf = (s: Step) => {
  const lines = [`- id: ${s.id}`, `  name: ${s.name}`];
  if (s.slot) lines.push(`  uses: slot:${s.slot}  # ${slotSpecOf(s.slot)?.iface ?? ''}`);
  else if (s.control) lines.push(`  ${s.control}: ${s.steps?.length ?? s.cases?.length ?? 0}`);
  else if (s.uses) lines.push(`  uses: ${s.uses}`);
  if (s.role) lines.push(`  model: ${s.role}`);
  for (const y of s.settings ?? []) lines.push(`  params:\n    ${y.key}: ${y.value}`);
  if (s.fills) {
    lines.push('  fill:');
    for (const [k, val] of Object.entries(s.fills)) {
      const name = optionOf(k, val)?.name;
      lines.push(`    ${k}: ${!val || name === 'Tom' ? 'null' : (name ?? val)}`);
    }
  }
  if (s.enabled === false) lines.push('  enabled: false');
  if (s.offIn?.length) lines.push(`  # off in presets: ${s.offIn.join(', ')}`);
  return lines.join('\n');
};

export const techniqueHref = (id: string, service?: string) =>
  `#/building-blocks/technique/${encodeURIComponent(id)}${
    service ? `?service=${encodeURIComponent(service)}` : ''
  }`;
