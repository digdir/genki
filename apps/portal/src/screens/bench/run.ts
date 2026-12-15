import type { Figure } from '@genai/contracts/figures';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { CatItem } from '../../mock/catalogue-v4';
import type { Tx } from '../techniques/text';

export type Kind =
  'service' | 'model' | 'knowledge' | 'skill' | 'technique' | 'step' | 'tool' | 'rule';
export const realKinds: Kind[] = ['service', 'model', 'knowledge', 'skill'];
export const simulatedKinds: Kind[] = ['technique', 'tool', 'rule', 'step'];
export const isSimulated = (kind: Kind) => simulatedKinds.includes(kind);

export interface Metrics {
  ttft?: number;
  total: number;
  tokensIn?: number;
  tokensOut?: number;
  price?: number;
}

export interface Hit {
  title: string;
  score?: number;
  excerpt: string;
}

export interface StepRun {
  name: string;
  ms: number;
}

export interface Result {
  text: string;
  hits?: Hit[];
  figures?: Figure[];
  request?: string;
  steps?: StepRun[];
  metrics?: Metrics;
  error?: string;
  runId?: string;
  done: boolean;
}

export interface Turn {
  id: string;
  q: string;
  r: Result;
}

export interface Setup {
  kind: Kind;
  item: string;
  model: string;
  datasets: string[];
  temp: number;
  maxTokens: number;
  topP: number;
  topK: number;
  instructions: string;
  op: string;
}

export type Edition = 'test' | 'live';

export interface ServicePick {
  id: string;
  edition: Edition;
}

export interface Try {
  id: string;
  at: string;
  setup: Setup;
  service?: ServicePick;
  name: string;
  turns: Turn[];
  saved: boolean;
}

let tries: Try[] = [];
const listeners = new Set<() => void>();
const emit = () => {
  tries = [...tries];
  for (const l of listeners) l();
};
export const useTries = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => tries,
  );
export const saveTry = (
  id: string,
  setup: Setup,
  name: string,
  turns: Turn[],
  service?: ServicePick,
) => {
  const old = tries.find((t) => t.id === id);
  const next: Try = {
    id,
    at: new Date().toISOString(),
    setup,
    ...(service ? { service } : {}),
    name,
    turns,
    saved: old?.saved ?? false,
  };
  tries = [next, ...tries.filter((t) => t.id !== id)].slice(0, 20);
  emit();
};
export const toggleSaved = (id: string) => {
  tries = tries.map((t) => (t.id === id ? { ...t, saved: !t.saved } : t));
  emit();
};

export const kindOf = (i: CatItem): Kind | undefined =>
  i.kind === 'technique'
    ? i.sub === 'step'
      ? 'step'
      : 'technique'
    : (['model', 'knowledge', 'tool', 'rule'] as string[]).includes(i.kind)
      ? (i.kind as Kind)
      : undefined;

const setting = (i: CatItem | undefined, key: string) =>
  i?.settings.find((s) => s.key === key)?.value;

const priceOut = (i: CatItem | undefined) => {
  const p = Number(setting(i, 'priceOut') ?? 0.06);
  return Number.isFinite(p) ? p : 0.06;
};
const priceIn = (i: CatItem | undefined) => {
  const p = Number(setting(i, 'priceIn') ?? priceOut(i) / 3);
  return Number.isFinite(p) ? p : 0.02;
};

export const kr = (v: number, en: boolean) =>
  v.toLocaleString(en ? 'en-GB' : 'nb-NO', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

const parsed = (q: string): unknown => {
  try {
    return JSON.parse(q);
  } catch {
    return q;
  }
};

export const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 997, 7);

const answerFor = (s: Setup, item: CatItem | undefined, q: string, x: Tx, turn: number) => {
  const { t, d } = x;
  const name = d(item?.name ?? '');
  if (s.kind === 'tool')
    return JSON.stringify(
      {
        status: 200,
        treff: 3,
        saker: [
          { saksnummer: '26/04112', tittel: t('bench.case1'), status: t('bench.caseOpen') },
          { saksnummer: '26/03987', tittel: t('bench.case2'), status: t('bench.caseClosed') },
        ],
      },
      null,
      2,
    );
  if (s.kind === 'rule')
    return /\d{11}/.test(q) ? t('bench.ruleHit', { name }) : t('bench.ruleOk', { name });
  if (s.kind === 'step') return JSON.stringify({ resultat: t('bench.stepOut', { name }) }, null, 2);
  const base = turn > 0 ? t('bench.answerFollow') : t('bench.answer');
  const warm = s.temp > 0.6 ? `${base} ${t('bench.answerWarm')}` : base;
  if (item && hash(item.key) % 2 && s.kind === 'model')
    return `${warm.split('. ').slice(0, 2).join('. ')}.`;
  return s.maxTokens < 300 ? `${warm.split('. ')[0] ?? warm}.` : warm;
};

export const useRun = () => {
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((n) => window.clearTimeout(n)), []);
  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));
  return (
    s: Setup,
    item: CatItem | undefined,
    q: string,
    turn: number,
    x: Tx,
    stepNames: string[],
    onUpdate: (r: Result) => void,
  ) => {
    const seed = hash(item?.key ?? s.kind);
    const fast = s.kind === 'tool' || s.kind === 'rule';
    const ttft = Math.round((fast ? 0.1 + (seed % 3) / 10 : 0.3 + (seed % 9) / 10) * 100) / 100;
    const started = performance.now();
    const elapsed = () => Math.round(((performance.now() - started) / 1000) * 100) / 100;
    const tokensIn = Math.round((q.length + s.instructions.length) / 4) + 180 + turn * 140;
    const request =
      s.kind === 'tool'
        ? JSON.stringify({ operasjon: s.op || 'sok', argumenter: parsed(q) }, null, 2)
        : undefined;
    const steps =
      s.kind === 'technique'
        ? (stepNames.length ? stepNames : ['Søk', 'Rangering', 'Svar']).map((name, n) => ({
            name,
            ms: 120 + ((seed + n * 37) % 9) * 90,
          }))
        : undefined;
    const full = answerFor(s, item, q, x, turn);
    const words = full.split(/(\s+)/);
    const step = 30 + (seed % 5) * 15;
    const extra = { ...(request ? { request } : {}), ...(steps ? { steps } : {}) };
    onUpdate({ text: '', done: false, ...extra });
    let at = 0;
    const tick = () => {
      at += 4;
      const text = words.slice(0, at).join('');
      const done = at >= words.length;
      const tokensOut = Math.round(text.length / 4);
      const llm = s.kind === 'model' || s.kind === 'technique';
      onUpdate({
        text,
        done,
        ...extra,
        ...(done
          ? {
              metrics: {
                ttft,
                total: elapsed(),
                tokensIn: llm ? tokensIn : 0,
                tokensOut: llm ? tokensOut : 0,
                price: llm ? (tokensIn * priceIn(item) + tokensOut * priceOut(item)) / 1000 : 0,
              },
            }
          : {}),
      });
      if (!done) later(tick, step);
    };
    later(tick, ttft * 1000);
  };
};
