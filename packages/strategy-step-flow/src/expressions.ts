export interface StepRecord {
  status: 'done' | 'skipped' | 'defaulted';
  output: unknown;
  part?: 'figure' | 'plan';
  gaps?: string[];
}

export interface Scope {
  input: Record<string, unknown>;
  config: Record<string, unknown>;
  settings?: Record<string, unknown>;
  vars: Record<string, unknown>;
  steps: Record<string, StepRecord>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const walk = (value: unknown, path: string[]): unknown => {
  let current = value;
  for (const [at, key] of path.entries()) {
    if (key === '*')
      return Array.isArray(current)
        ? current.flatMap((item) => walk(item, path.slice(at + 1)) ?? [])
        : undefined;
    if (Array.isArray(current) && /^\d+$/.test(key)) current = current[Number(key)];
    else if (Array.isArray(current) && key === 'length') current = current.length;
    else if (isRecord(current)) current = current[key];
    else return undefined;
  }
  return current;
};

const literal = (text: string): { ok: true; value: unknown } | { ok: false } => {
  const t = text.trim();
  if (t === 'true') return { ok: true, value: true };
  if (t === 'false') return { ok: true, value: false };
  if (t === 'null') return { ok: true, value: null };
  if (/^-?\d+(\.\d+)?$/.test(t)) return { ok: true, value: Number(t) };
  if (/^'(?:[^'\\]|\\.)*'$/.test(t))
    return { ok: true, value: t.slice(1, -1).replace(/\\'/g, "'") };
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) return { ok: true, value: JSON.parse(t) as unknown };
  return { ok: false };
};

export const resolvePath = (expression: string, scope: Scope): unknown => {
  const alternatives = expression.split('??').map((a) => a.trim());
  for (const alternative of alternatives.slice(0, -1)) {
    const value = resolveOne(alternative, scope);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return resolveOne(alternatives.at(-1) ?? '', scope);
};

const resolveOne = (expression: string, scope: Scope): unknown => {
  const parsed = literal(expression);
  if (parsed.ok) return parsed.value;
  const [head = '', ...rest] = expression.split('.');
  if (head === 'input') return walk(scope.input, rest);
  if (head === 'config') return walk(scope.config, rest);
  if (head === 'settings') return walk(scope.settings ?? {}, rest);
  if (head === 'vars') return walk(scope.vars, rest);
  if (head === 'steps') {
    const [id = '', field, ...tail] = rest;
    const record = scope.steps[id];
    if (!record) return undefined;
    if (field === 'status') return record.status;
    if (field === 'output') return walk(record.output, tail);
    return walk(record.output, field === undefined ? [] : [field, ...tail]);
  }
  if (head in scope.vars) return walk(scope.vars[head], rest);
  const record = scope.steps[head];
  return record ? walk(record.output, rest) : undefined;
};

const operators = ['==', '!=', '>=', '<=', '>', '<'] as const;

const operatorAt = (text: string, at: number) => operators.find((op) => text.startsWith(op, at));

export const leftOfComparison = (expression: string) => {
  for (let at = 0; at < expression.length; at += 1)
    if (operatorAt(expression, at)) return expression.slice(0, at).trimEnd();
  return expression;
};

const splitComparison = (expression: string) => {
  if (expression.includes('\n')) return undefined;
  for (let at = 1; at < expression.length; at += 1) {
    const op = operatorAt(expression, at);
    if (!op) continue;
    const left = expression.slice(0, at).trimEnd();
    const right = expression.slice(at + op.length).trimStart();
    if (left && right) return { left, op, right };
  }
  return undefined;
};

const truthy = (v: unknown) =>
  !(
    v === undefined ||
    v === null ||
    v === false ||
    v === '' ||
    v === 0 ||
    (Array.isArray(v) && v.length === 0)
  );

export const evaluateCondition = (expression: string, scope: Scope): boolean => {
  const trimmed = expression.trim();
  if (trimmed.startsWith('!')) return !evaluateCondition(trimmed.slice(1), scope);
  const match = splitComparison(trimmed);
  if (!match) return truthy(resolvePath(trimmed, scope));
  const { left, op, right } = match;
  const a = resolvePath(left, scope);
  const b = resolvePath(right, scope);
  switch (op) {
    case '==':
      return sameValue(a, b);
    case '!=':
      return !sameValue(a, b);
    case '>':
      return Number(a) > Number(b);
    case '>=':
      return Number(a) >= Number(b);
    case '<':
      return Number(a) < Number(b);
    default:
      return Number(a) <= Number(b);
  }
};

export const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
};

const template = /\{\{([^{}]+)\}\}/g;
const whole = /^\{\{([^{}]+)\}\}$/;

const asText = (value: unknown) =>
  value === undefined || value === null
    ? ''
    : typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value);

export type StepFrame = (step: string, text: string) => string;

export const render = (value: unknown, scope: Scope, frame?: StepFrame): unknown => {
  if (typeof value === 'string') {
    const single = whole.exec(value);
    if (single?.[1]) return resolvePath(single[1].trim(), scope);
    return value.replace(template, (_m, path: string) => {
      const text = asText(resolvePath(path.trim(), scope));
      const step = stepsIn(path.trim()).find((id) => id in scope.steps);
      return frame && step !== undefined && text ? frame(step, text) : text;
    });
  }
  if (Array.isArray(value)) return value.map((v) => render(v, scope, frame));
  if (isRecord(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, scope, frame)]));
  return value;
};

export const referencedSteps = (value: unknown): string[] => {
  const out: string[] = [];
  const visit = (v: unknown) => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(template)) out.push(...stepsIn((m[1] ?? '').trim()));
    } else if (Array.isArray(v)) v.forEach(visit);
    else if (isRecord(v)) Object.values(v).forEach(visit);
  };
  visit(value);
  return out;
};

export const stepsIn = (expression: string): string[] =>
  expression
    .split('??')
    .map((part) => part.trim())
    .flatMap((part) => {
      if (literal(part).ok) return [];
      const [head = '', id] = part.split('.');
      if (head === 'steps') return id ? [id] : [];
      return ['input', 'config', 'settings', 'vars'].includes(head) ? [] : [head];
    });
