import type { CatItem, Setting, Snapshot } from '../../mock/catalogue-v4';
import { specsFor } from '../../mock/catalogue-v4-specs';
import { f, type Field, type SectionSpec } from './field-model';

export type { Field, FieldType, SectionSpec, Special } from './field-model';

const known = (specs: SectionSpec[]) => new Set(specs.flatMap((s) => s.fields.map((x) => x.key)));

export const sectionsFor = (item: CatItem, proto = true): SectionSpec[] => {
  const specs = proto ? specsFor(item) : [];
  const keys = known(specs);
  const value = (fl: Field) => item.settings.find((s) => s.key === fl.key)?.value ?? fl.value;
  const filled = specs.map((sp) => ({
    ...sp,
    fields: sp.fields.map((fl) => {
      const set = item.settings.find((s) => s.key === fl.key);
      const options = set?.options ?? fl.options;
      return { ...fl, value: value(fl), ...(options ? { options } : {}) };
    }),
  }));
  const rest = item.settings.filter(
    (s) => !keys.has(s.key) && !['source', 'ops', 'cases'].includes(s.key),
  );
  const fixed = new Set(['id', 'residency', 'dataLocation', 'endpoint', 'tool', 'model']);
  const yesNo = (v: string) => (v === 'true' ? 'Ja' : v === 'false' ? 'Nei' : v);
  const asField = (st: Setting) =>
    st.value === 'true' || st.value === 'false'
      ? f(st.key, st.label, 'select', yesNo(st.value), { options: ['Ja', 'Nei'] })
      : f(st.key, st.label, st.options ? 'select' : st.long ? 'long' : 'text', st.value, {
          ...(st.options ? { options: st.options } : {}),
          ...(st.advanced ? { advanced: true } : {}),
          ...(st.advanced && fixed.has(st.key) ? { readOnly: true } : {}),
        });
  const open = rest.filter((st) => !st.advanced);
  const hidden = rest.filter((st) => st.advanced);
  const editable = (fl: Field) => (proto || item.schema?.[fl.key] ? fl : { ...fl, readOnly: true });
  if (!open.length && !hidden.length) return filled;
  const generic: SectionSpec = {
    id: 'settings',
    title: 'Innstillinger',
    fields: [...open, ...hidden]
      .map(asField)
      .map(editable)
      .map((fl) => (open.length ? fl : { ...fl, advanced: false })),
  };
  return [...filled, generic];
};

export const applyFields = (item: CatItem, fields: Field[]): Setting[] => {
  const next = [...item.settings];
  for (const fl of fields) {
    const i = next.findIndex((s) => s.key === fl.key);
    const s: Setting = {
      key: fl.key,
      label: fl.label,
      value: fl.value,
      ...(fl.options ? { options: fl.options } : {}),
      ...(fl.advanced ? { advanced: true } : {}),
    };
    if (i >= 0) next[i] = { ...next[i], ...s };
    else next.push(s);
  }
  return next;
};

export const snapshotOf = (item: CatItem): Snapshot => ({
  name: item.name,
  line: item.line,
  settings: item.settings,
  cases: item.cases,
  sources: item.sources,
  docs: item.docs,
});

export const variablesIn = (text: string) => [
  ...new Set([...text.matchAll(/\{\{\s*([\wæøå]+)\s*\}\}/gi)].map((m) => m[1] ?? '')),
];

export const opsOf = (item: CatItem) =>
  (item.settings.find((s) => s.key === 'ops')?.value ?? 'sok, hent')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
