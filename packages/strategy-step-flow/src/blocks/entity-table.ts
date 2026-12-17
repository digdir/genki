import { z } from 'zod';
import type { Block } from '../blocks.js';
import type { FlowChunk } from '../services.js';
import { contextFromChunks } from './context.js';
import { languageOf } from './plan.js';
import { chunkSchema } from './retrieval.js';
import {
  chunkSource,
  columnLabel,
  columnLabels,
  type CellSource,
  type ColumnLabel,
  type FlowTable,
  type TableCell,
} from './table.js';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const filled = (v: unknown) =>
  v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');

const entityInput = z.looseObject({
  entities: z.array(z.string()),
  cut: z.array(z.string()).nullish(),
  items: z.array(z.unknown()),
  labels: columnLabels,
  labelsEn: z.array(z.string()).nullish(),
});

const entityParams = z.strictObject({
  entityColumn: columnLabel.default({ nb: 'Virksomhet', en: 'Organisation' }),
  labelsFrom: z.string().min(1).default('values'),
  sourcesPerMissing: z.number().int().min(1).max(5).default(2),
});

const words = {
  nb: {
    notStated: 'ikke oppgitt',
    list: (items: string[]) =>
      items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} og ${items.at(-1)}`,
    cut: (named: number, kept: number, cut: string[]) =>
      `Spørsmålet nevner ${named} virksomheter. Tabellen tar med de ${kept} første, så ${words.nb.list(cut)} ble ikke lest.`,
    notStatedFor: (entity: string, columns: string[], documents: string[], queries: string[]) =>
      `${entity}: ${words.nb.list(columns)} er ikke oppgitt i ${words.nb.list(documents)} (søkte etter ${words.nb.list(queries.map((q) => `«${q}»`))}).`,
    noDocuments: (entities: string[], queries: string[]) =>
      `Fant ingen dokumenter for ${words.nb.list(entities)}${queries.length ? ` (søkte etter ${words.nb.list(queries.map((q) => `«${q}»`))})` : ''}.`,
    notRead: (entities: string[], code: string | undefined) =>
      `${words.nb.list(entities)} ble ikke lest${code === 'deadline' ? ' før tidsgrensen' : code === 'budget' ? ' innenfor kronetaket' : ''}.`,
  },
  en: {
    notStated: 'not stated',
    list: (items: string[]) =>
      items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`,
    cut: (named: number, kept: number, cut: string[]) =>
      `The question names ${named} organisations. The table takes the first ${kept}, so ${words.en.list(cut)} were not read.`,
    notStatedFor: (entity: string, columns: string[], documents: string[], queries: string[]) =>
      `${entity}: ${words.en.list(columns)} not stated in ${words.en.list(documents)} (searched for ${words.en.list(queries.map((q) => `“${q}”`))}).`,
    noDocuments: (entities: string[], queries: string[]) =>
      `Found no documents for ${words.en.list(entities)}${queries.length ? ` (searched for ${words.en.list(queries.map((q) => `“${q}”`))})` : ''}.`,
    notRead: (entities: string[], code: string | undefined) =>
      `${words.en.list(entities)} ${entities.length === 1 ? 'was' : 'were'} not read${code === 'deadline' ? ' before the time limit' : code === 'budget' ? ' within the kroner cap' : ''}.`,
  },
};

const labelText = (label: ColumnLabel, language: 'nb' | 'en') =>
  typeof label === 'string' ? label : label[language];

const labelled = (label: ColumnLabel, en: string | undefined) => {
  const english = en?.trim().slice(0, 80);
  const text = typeof label === 'string' && english ? { nb: label, en: english } : label;
  return typeof text === 'string' ? { label: text } : { label: text.nb, text };
};

const citedAt = (citations: unknown, path: string): CellSource[] => {
  if (!isRecord(citations)) return [];
  const list = citations[path];
  return Array.isArray(list) ? (list as CellSource[]) : [];
};

const chunksIn = (value: unknown): FlowChunk[] =>
  Array.isArray(value)
    ? value.flatMap((c) => {
        const parsed = chunkSchema.safeParse(c);
        return parsed.success ? [parsed.data as FlowChunk] : [];
      })
    : [];

const textsIn = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.flatMap((v) => (typeof v === 'string' && v.trim() ? [v.trim()] : [])))]
    : [];

const titlesOf = (chunks: FlowChunk[]) => [
  ...new Set(chunks.flatMap((c) => ((c.title ?? c.document) ? [c.title ?? c.document ?? ''] : []))),
];

export const entityTableBlock: Block<z.infer<typeof entityInput>, z.infer<typeof entityParams>> = {
  name: 'entity-table',
  version: '1',
  seconds: () => 0,
  description:
    'Assemble one table row per named entity from a loop over the entities, saying what was not stated or not read',
  input: entityInput,
  params: entityParams,
  output: z.strictObject({
    kind: z.literal('table'),
    columns: z.array(
      z.strictObject({
        key: z.string(),
        label: z.string(),
        text: z.strictObject({ nb: z.string(), en: z.string() }).optional(),
      }),
    ),
    rows: z.array(
      z.strictObject({
        cells: z.record(
          z.string(),
          z.strictObject({ value: z.unknown(), sources: z.array(z.looseObject({})) }),
        ),
      }),
    ),
    skipped: z.array(z.looseObject({ index: z.number() })),
    chunks: z.array(z.looseObject({ chunkId: z.string() })),
    contextDocs: z.array(z.strictObject({ content: z.string(), source: z.string() })),
    note: z.string(),
  }),
  run: async function* (ctx, input, params) {
    yield* [];
    const language = languageOf(ctx);
    const say = words[language];
    const labels = input.labels.flatMap((label, i) =>
      label ? [{ key: `c${i + 1}`, index: i, label, en: input.labelsEn?.[i] }] : [],
    );
    const table: FlowTable = {
      kind: 'table',
      columns: [
        { key: 'entity', ...labelled(params.entityColumn, undefined) },
        ...labels.map((l) => ({ key: l.key, ...labelled(l.label, l.en) })),
      ],
      rows: [],
      skipped: [],
    };
    const pool = new Map<string, FlowChunk>();
    const notStated: string[] = [];
    const noDocuments: { entity: string; queries: string[] }[] = [];
    const notRead = new Map<string | undefined, string[]>();
    input.entities.forEach((entity, index) => {
      const item = input.items[index];
      const cells: Record<string, TableCell> = { entity: { value: entity, sources: [] } };
      const empty = () => {
        for (const l of labels) cells[l.key] = { value: null, sources: [] };
      };
      if (!isRecord(item) || item.skipped === true) {
        const code = isRecord(item) && typeof item.code === 'string' ? item.code : undefined;
        notRead.set(code, [...(notRead.get(code) ?? []), entity]);
        table.skipped.push({ index, ...(code ? { code } : {}) });
        empty();
        table.rows.push({ cells });
        return;
      }
      const carry = isRecord(item.carry) ? item.carry : {};
      const read = chunksIn(carry.chunks);
      const queries = textsIn(carry.queries);
      for (const c of chunksIn(item.evidence)) pool.set(c.chunkId, c);
      const values = Array.isArray(item[params.labelsFrom])
        ? (item[params.labelsFrom] as unknown[])
        : [];
      if (read.length === 0) {
        noDocuments.push({ entity, queries });
        empty();
        table.rows.push({ cells });
        return;
      }
      const shown = read.slice(0, params.sourcesPerMissing);
      const missing: string[] = [];
      for (const l of labels) {
        const value = values[l.index];
        const sources = citedAt(item.citations, `${params.labelsFrom}.${l.index}`);
        if (filled(value) && sources.length > 0) {
          cells[l.key] = { value, sources };
          continue;
        }
        missing.push(labelText(l.label, language));
        for (const c of shown) pool.set(c.chunkId, c);
        cells[l.key] = { value: say.notStated, sources: shown.map(chunkSource) };
      }
      if (missing.length > 0)
        notStated.push(say.notStatedFor(entity, missing, titlesOf(read), queries));
      table.rows.push({ cells });
    });
    const cut = input.cut ?? [];
    const queriesOfMissing = [...new Set(noDocuments.flatMap((n) => n.queries))];
    const note = [
      ...(cut.length > 0
        ? [say.cut(input.entities.length + cut.length, input.entities.length, cut)]
        : []),
      ...notStated,
      ...(noDocuments.length > 0
        ? [
            say.noDocuments(
              noDocuments.map((n) => n.entity),
              queriesOfMissing,
            ),
          ]
        : []),
      ...[...notRead.entries()].map(([code, entities]) => say.notRead(entities, code)),
    ].join(' ');
    const chunks = [...pool.values()];
    return {
      ...table,
      chunks,
      contextDocs: contextFromChunks(chunks, chunks.length, Infinity).docs,
      note: note ? `${note}\n\n` : '',
    };
  },
};
