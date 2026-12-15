import {
  capEvidence,
  parseVerdict,
  stripPageMarkers,
  verifierRequest,
  type AnswerLine,
} from '@genai/strategy-agent-loop';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import type { FlowChunk } from '../services.js';
import { evidenceNotice } from './agent2.js';
import { callModel } from './model.js';
import { chunkSchema } from './retrieval.js';
import { columnLabels, columnText, type CellSource } from './table.js';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const filled = (v: unknown) =>
  v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');

/** Every scalar value in an extracted row, by its dotted path, as `extract@1` cites them. */
const leavesOf = (value: unknown, path = ''): { path: string; value: unknown }[] => {
  if (Array.isArray(value))
    return value.flatMap((v, i) => leavesOf(v, path ? `${path}.${i}` : String(i)));
  if (isRecord(value))
    return Object.entries(value).flatMap(([k, v]) => leavesOf(v, path ? `${path}.${k}` : k));
  return [{ path, value }];
};

const setAt = (root: unknown, path: string, value: unknown) => {
  const keys = path.split('.');
  let at: unknown = root;
  for (const key of keys.slice(0, -1))
    at = Array.isArray(at) ? at[Number(key)] : isRecord(at) ? at[key] : undefined;
  const last = keys.at(-1) as string;
  if (Array.isArray(at)) at[Number(last)] = value;
  else if (isRecord(at)) at[last] = value;
};

const checkInput = z.looseObject({
  row: z.record(z.string(), z.unknown()),
  chunks: z.array(chunkSchema).nullish(),
  labels: columnLabels,
  document: z.string().nullish(),
  query: z.string().nullish(),
  carry: z.record(z.string(), z.unknown()).nullish(),
});

const checkParams = z.strictObject({
  labelsFrom: z.string().min(1).default('values'),
  temperature: z.number().min(0).max(2).default(0),
});

const roles = (ctx: BlockContext) =>
  (ctx.config.model as { roles?: Record<string, string | undefined> } | undefined)?.roles ?? {};

const asVerifier = (ctx: BlockContext): BlockContext => {
  const id = roles(ctx).verifier ?? roles(ctx).judge;
  return id && ctx.config.model
    ? { ...ctx, config: { ...ctx.config, model: { ...ctx.config.model, primary: id } } }
    : ctx;
};

interface Cell {
  path: string;
  value: unknown;
  sources: CellSource[];
}

export const cellCheckBlock: Block<z.infer<typeof checkInput>, z.infer<typeof checkParams>> = {
  name: 'cell-check',
  version: '1',
  models: [{ use: 'verifier', fallback: 'primary' }],
  description:
    "Check each cell of an extracted row against its own excerpts and empty the ones they don't support",
  input: checkInput,
  params: checkParams,
  output: z.looseObject({
    citations: z.record(z.string(), z.array(z.looseObject({}))),
    evidence: z.array(chunkSchema),
    checked: z.strictObject({ cells: z.number(), supported: z.number() }),
  }),
  run: async function* (ctx, input, params) {
    const { citations: raw, ...values } = input.row;
    const citations = isRecord(raw) ? raw : {};
    const row = structuredClone(values);
    const labels = input.labels.map((l) => (l ? columnText(l) : undefined));
    const prefix = `${params.labelsFrom}.`;
    const indexOf = (path: string) => {
      const own = path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
      return own && /^\d+$/.test(own) ? Number(own) : undefined;
    };
    const unlabelled = (path: string) => {
      const i = indexOf(path);
      return input.labels.length > 0 && i !== undefined && labels[i] === undefined;
    };
    const leaves = leavesOf(row).filter((leaf) => filled(leaf.value));
    for (const leaf of leaves) if (unlabelled(leaf.path)) setAt(row, leaf.path, null);
    const cells: Cell[] = leaves
      .filter((leaf) => !unlabelled(leaf.path))
      .map((leaf) => ({
        ...leaf,
        sources: (Array.isArray(citations[leaf.path]) ? citations[leaf.path] : []) as CellSource[],
      }));
    const pool = new Map((input.chunks ?? []).map((c) => [c.chunkId, c]));
    const cited = [
      ...new Set(cells.flatMap((c) => c.sources.flatMap((s) => (s.chunkId ? [s.chunkId] : [])))),
    ];
    const chunks: FlowChunk[] = cited.flatMap((id) => {
      const chunk = pool.get(id);
      return chunk?.content ? [chunk] : [];
    });
    const number = new Map(chunks.map((c, i) => [c.chunkId, i + 1]));
    const labelOf = (path: string) => {
      const i = indexOf(path);
      return (i === undefined ? undefined : labels[i]) ?? path.split('.').at(-1);
    };
    const judged = cells.filter((c) => c.sources.some((s) => s.chunkId && number.has(s.chunkId)));
    const kept = new Map<string, Set<string>>();
    if (judged.length > 0) {
      const about = input.document ? ` (${input.document})` : '';
      const lines: AnswerLine[] = judged.map((cell, i) => {
        const marks = cell.sources
          .flatMap((s) => (s.chunkId && number.has(s.chunkId) ? [number.get(s.chunkId)] : []))
          .map((n) => `[${n}]`)
          .join('');
        return {
          prefix: '',
          segments: [
            {
              id: i + 1,
              line: i,
              text: `${labelOf(cell.path)}${about}: ${String(cell.value)} ${marks}`,
              after: '',
              claimable: true,
            },
          ],
        };
      });
      const evidence = capEvidence(
        chunks.map((c) => ({
          id: c.chunkId,
          ...(c.title === undefined ? {} : { title: c.title }),
          text: stripPageMarkers(c.content ?? ''),
          markers: [number.get(c.chunkId) as number],
        })),
      );
      const sent = new Set(evidence.map((e) => e.id));
      const reply = yield* callModel(
        asVerifier(ctx),
        verifierRequest(input.query ?? '', lines, evidence, params.temperature),
      );
      const verdict = parseVerdict(reply.content, evidence);
      const byId = new Map(verdict.segments.map((s) => [s.id, s]));
      judged.forEach((cell, i) => {
        const said = byId.get(i + 1);
        const own = new Set(cell.sources.flatMap((s) => (s.chunkId ? [s.chunkId] : [])));
        const backing = new Set(
          said?.supported ? said.excerpts.filter((id) => own.has(id) && sent.has(id)) : [],
        );
        if (backing.size > 0) kept.set(cell.path, backing);
      });
    }
    const checkedCitations: Record<string, CellSource[]> = {};
    for (const cell of cells) {
      const backing = kept.get(cell.path);
      if (!backing) {
        setAt(row, cell.path, null);
        continue;
      }
      checkedCitations[cell.path] = cell.sources.filter((s) => s.chunkId && backing.has(s.chunkId));
    }
    const supporting = new Set([...kept.values()].flatMap((s) => [...s]));
    const checkedValues = (row as Record<string, unknown>)[params.labelsFrom];
    if (Array.isArray(checkedValues))
      yield {
        type: 'kernel.notice',
        data: {
          kind: 'row',
          step: ctx.step,
          ...(input.document ? { document: input.document } : {}),
          columns: input.labels.map((l) =>
            l === undefined ? null : typeof l === 'string' ? { nb: l, en: l } : l,
          ),
          values: checkedValues.map((v) =>
            v === null || v === undefined ? null : typeof v === 'string' ? v : JSON.stringify(v),
          ),
        },
      };
    yield evidenceNotice(ctx.step, cited, [...supporting], {
      checked: cells.length,
      supported: kept.size,
    });
    return {
      ...row,
      citations: checkedCitations,
      evidence: chunks.filter((c) => supporting.has(c.chunkId)),
      checked: { cells: cells.length, supported: kept.size },
      ...(input.carry ? { carry: input.carry } : {}),
    };
  },
};
