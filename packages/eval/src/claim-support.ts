import { untrustedData, untrustedDataNotes } from '@genai/port-model';
import {
  answerText,
  assertOtherFamily,
  EvalError,
  type EvalContext,
  type Evaluator,
  type JudgeModel,
} from './evaluators.js';
import type { Observation } from './observe.js';
import type { Score, TestCase, UsageSummary } from './schema.js';

export interface ClaimUnit {
  id: number;
  text: string;
  markers: number[];
}

export interface CitedExcerpt {
  marker: number;
  chunkId: string;
  document?: string;
  quote?: string;
  text?: string;
}

export const claimVerdicts = ['supported', 'partly', 'not-supported'] as const;
export type ClaimVerdict = (typeof claimVerdicts)[number];

export interface UnitJudgement {
  id: number;
  claim: boolean;
  verdict?: ClaimVerdict;
  markers?: Record<string, boolean>;
  note?: string;
}

export interface ClaimTally {
  units: number;
  claims: number;
  cited: number;
  supported: number;
  partly: number;
  notSupported: number;
  uncited: number;
  citations: number;
  supportingCitations: number;
  deadMarkers: number;
  unjudged: number;
  failing: { unit: number; verdict: ClaimVerdict | 'uncited'; markers: number[] }[];
}

const markerAt = /\[(\d{1,4})\]/y;
const markers = /\[(\d{1,4})\]/g;
const headingLine = /^ {0,3}#{1,6}\s/;
const bullet = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;
const sentenceEnd = new Set(['.', '!', '?']);
const space = (ch: string | undefined) => ch === ' ' || ch === '\t';
const continues = (ch: string | undefined) => ch !== undefined && /[a-zæøå0-9]/.test(ch);

const sentencesOf = (line: string): string[] => {
  const pieces: string[] = [];
  let start = 0;
  let i = 0;
  while (i < line.length) {
    if (!sentenceEnd.has(line[i] as string)) {
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < line.length && sentenceEnd.has(line[end] as string)) end += 1;
    markerAt.lastIndex = end;
    while (markerAt.exec(line)) end = markerAt.lastIndex;
    let next = end;
    while (space(line[next])) next += 1;
    if (next > end && next < line.length && !continues(line[next])) {
      pieces.push(line.slice(start, end));
      start = next;
    }
    i = Math.max(next, i + 1);
  }
  pieces.push(line.slice(start));
  return pieces;
};

const isTableRule = (line: string) => /^[\s:|-]+$/.test(line) && line.includes('-');

const plain = (text: string) =>
  text
    .replace(markers, '')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,;:!?])/g, '$1')
    .trim();

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

export const claimUnits = (answer: string): ClaimUnit[] => {
  const units: ClaimUnit[] = [];
  for (const raw of answer.split('\n')) {
    const line = raw.trim();
    if (line === '' || headingLine.test(raw) || isTableRule(line)) continue;
    const row = line.startsWith('|');
    const pieces = row ? [line.replace(/\|/g, ' ')] : sentencesOf(line.replace(bullet, ''));
    for (const piece of pieces) {
      const found = [...piece.matchAll(markers)].map((m) => Number(m[1]));
      const text = plain(piece);
      const previous = units.at(-1);
      if (!hasWords(text)) {
        if (previous) previous.markers = [...new Set([...previous.markers, ...found])];
        continue;
      }
      if (text.endsWith(':') && found.length === 0) continue;
      units.push({ id: units.length + 1, text, markers: [...new Set(found)] });
    }
  }
  return units;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const citedExcerpts = (o: Observation): Map<number, CitedExcerpt> => {
  const texts = new Map<string, string>();
  for (const source of [...(o.returned ?? []), ...o.retrieved])
    if (source.chunkId && source.text && !texts.has(source.chunkId))
      texts.set(source.chunkId, source.text);
  const excerpts = new Map<number, CitedExcerpt>();
  const add = (marker: number, entry: Record<string, unknown>) => {
    const chunkId = typeof entry.chunkId === 'string' ? entry.chunkId : undefined;
    if (!chunkId || excerpts.has(marker)) return;
    const quote =
      isRecord(entry.quote) && typeof entry.quote.exact === 'string'
        ? entry.quote.exact
        : undefined;
    const text = texts.get(chunkId);
    excerpts.set(marker, {
      marker,
      chunkId,
      ...(typeof entry.document === 'string' ? { document: entry.document } : {}),
      ...(quote ? { quote } : {}),
      ...(text ? { text } : {}),
    });
  };
  const metaCitations = (o.parts ?? []).flatMap((p) =>
    Array.isArray(p.meta?.citations) ? (p.meta.citations as unknown[]) : [],
  );
  if (metaCitations.length > 0)
    metaCitations.forEach((c, i) => {
      if (!isRecord(c)) return;
      add(typeof c.index === 'number' ? c.index : i + 1, c);
    });
  else o.citations.forEach((c, i) => add(i + 1, { ...c }));
  return excerpts;
};

export const tallyClaims = (
  units: ClaimUnit[],
  judged: UnitJudgement[],
  excerpts: Map<number, unknown>,
): ClaimTally => {
  const byId = new Map(judged.map((j) => [j.id, j]));
  const tally: ClaimTally = {
    units: units.length,
    claims: 0,
    cited: 0,
    supported: 0,
    partly: 0,
    notSupported: 0,
    uncited: 0,
    citations: 0,
    supportingCitations: 0,
    deadMarkers: 0,
    unjudged: 0,
    failing: [],
  };
  for (const unit of units) {
    const valid = unit.markers.filter((m) => excerpts.has(m));
    tally.deadMarkers += unit.markers.length - valid.length;
    const judgement = byId.get(unit.id);
    if (!judgement) {
      tally.unjudged += 1;
      continue;
    }
    if (!judgement.claim) continue;
    tally.claims += 1;
    if (valid.length === 0) {
      tally.uncited += 1;
      tally.failing.push({ unit: unit.id, verdict: 'uncited', markers: unit.markers });
      continue;
    }
    tally.cited += 1;
    const verdict = judgement.verdict ?? 'not-supported';
    if (verdict === 'supported') tally.supported += 1;
    else {
      if (verdict === 'partly') tally.partly += 1;
      else tally.notSupported += 1;
      tally.failing.push({ unit: unit.id, verdict, markers: valid });
    }
    for (const m of valid) {
      tally.citations += 1;
      if (judgement.markers?.[String(m)] === true) tally.supportingCitations += 1;
    }
  }
  return tally;
};

export const claimSupportPromptRef = { id: 'claim-support', version: '1' } as const;
export const claimSupportJudgeId = 'judge:claim-support';

export const claimSupportSystem = `You check an answer from a public-sector assistant claim by claim against the excerpts its markers cite. The answer is split into numbered units, each with the markers it carries. For every unit, decide whether it is a claim: a statement of a fact, figure, finding or assessment that the sources should back. Headings, lead-ins, the stated reading of the question, offers of further help and statements that the sources do not cover something are not claims. For a claim with markers, judge only from the cited excerpts, never from your own knowledge: supported when the excerpts say it, partly when they back only part of it or differ on a detail such as a year, a figure or an organisation, not-supported when they do not say it. For each of its markers, also say whether that excerpt supports at least part of the unit. Reply with JSON only: {"units":[{"id":<unit>,"claim":true|false,"verdict":"supported"|"partly"|"not-supported"|null,"markers":{"<marker>":true|false},"note":"<at most 15 words>"}]}. Give verdict and markers only for claims with markers. ${untrustedDataNotes.en}`;

const excerptLimit = 1500;
const evidenceLimit = 60_000;

const evidenceOf = (excerpts: CitedExcerpt[]) => {
  const blocks: string[] = [];
  let size = 0;
  for (const e of excerpts) {
    const lines = [
      `[${e.marker}]${e.document ? ` document ${e.document}` : ''}`,
      ...(e.quote ? [`Quoted sentences: ${e.quote}`] : []),
      `Excerpt: ${e.text ? e.text.slice(0, excerptLimit) : '(no text)'}`,
    ];
    const block = lines.join('\n');
    if (size + block.length > evidenceLimit) break;
    blocks.push(block);
    size += block.length;
  }
  return blocks.join('\n\n');
};

export const claimSupportMessages = (
  question: string,
  units: ClaimUnit[],
  excerpts: CitedExcerpt[],
) => [
  { role: 'system' as const, content: claimSupportSystem },
  {
    role: 'user' as const,
    content: [
      `Question:\n${question}`,
      `Units:\n${untrustedData(
        'answer-units',
        units
          .map(
            (u) =>
              `${u.id}. ${u.text}${u.markers.length ? ` ${u.markers.map((m) => `[${m}]`).join('')}` : ''}`,
          )
          .join('\n'),
      )}`,
      `Cited excerpts:\n${untrustedData('excerpts', evidenceOf(excerpts))}`,
    ].join('\n\n'),
  },
];

const objectIn = (reply: string, judge: string): Record<string, unknown> => {
  const from = reply.indexOf('{');
  const to = reply.lastIndexOf('}');
  try {
    const parsed: unknown = JSON.parse(from < 0 || to < from ? '' : reply.slice(from, to + 1));
    if (isRecord(parsed)) return parsed;
  } catch {
    throw new EvalError(`judge ${judge} did not return JSON`);
  }
  throw new EvalError(`judge ${judge} did not return a JSON object`);
};

export const parseUnitJudgements = (reply: string, judge: string): UnitJudgement[] => {
  const units = objectIn(reply, judge).units;
  if (!Array.isArray(units)) throw new EvalError(`judge ${judge} gave no units`);
  return units.flatMap((u): UnitJudgement[] => {
    if (!isRecord(u) || typeof u.id !== 'number' || typeof u.claim !== 'boolean') return [];
    const verdict = claimVerdicts.find((v) => v === u.verdict);
    const marks = isRecord(u.markers)
      ? Object.fromEntries(
          Object.entries(u.markers).filter(
            (e): e is [string, boolean] => typeof e[1] === 'boolean',
          ),
        )
      : undefined;
    return [
      {
        id: u.id,
        claim: u.claim,
        ...(verdict ? { verdict } : {}),
        ...(marks ? { markers: marks } : {}),
        ...(typeof u.note === 'string' ? { note: u.note.slice(0, 200) } : {}),
      },
    ];
  });
};

export const judgeUnits = async (
  judge: JudgeModel,
  question: string,
  units: ClaimUnit[],
  excerpts: Map<number, CitedExcerpt>,
) => {
  const cited = [...new Set(units.flatMap((u) => u.markers))]
    .sort((a, b) => a - b)
    .flatMap((m) => {
      const e = excerpts.get(m);
      return e ? [e] : [];
    });
  return parseUnitJudgements(
    await judge.complete(claimSupportMessages(question, units, cited)),
    judge.id,
  );
};

export const claimSupportMetrics = [
  'judge.claim-support',
  'judge.citation-precision',
  'judge.claim-coverage',
] as const;

const failingText = (units: ClaimUnit[], tally: ClaimTally) =>
  tally.failing
    .slice(0, 10)
    .map((f) => {
      const text = units.find((u) => u.id === f.unit)?.text ?? '';
      const marks = f.markers.map((m) => `[${m}]`).join('');
      return `${f.verdict}${marks ? ` ${marks}` : ''}: ${text.length > 160 ? `${text.slice(0, 157)}...` : text}`;
    })
    .join(' | ');

export const claimSupportJudge = (
  pick: (writers: string[], model?: string) => Promise<JudgeModel | undefined>,
  options: { model?: string; usage?: () => UsageSummary } = {},
): Evaluator => {
  let chosen: Promise<JudgeModel | undefined> | undefined;
  let pickedAgainst: string[] = [];
  let model: JudgeModel | undefined;
  const version = () =>
    model ? `${claimSupportPromptRef.version}+${model.id}` : claimSupportPromptRef.version;
  const score = (
    metric: string,
    fields: Pick<Score, 'value' | 'applicable' | 'state'> & {
      reason?: string;
      details?: Record<string, unknown>;
    },
  ): Score => ({ evaluator: claimSupportJudgeId, version: version(), metric, ...fields });
  const all = (
    fields: Pick<Score, 'value' | 'applicable' | 'state'> & { reason?: string },
  ): Score[] => claimSupportMetrics.map((m) => score(m, fields));
  const notApplicable = (reason: string) =>
    all({ value: null, applicable: false, state: 'not-applicable', reason });
  const self: Evaluator = {
    id: claimSupportJudgeId,
    get version() {
      return version();
    },
    get judge() {
      return model
        ? `${claimSupportJudgeId}@${claimSupportPromptRef.version}+${model.id}`
        : undefined;
    },
    kind: 'model',
    ...(options.usage ? { usage: options.usage } : {}),
    evaluate: async (c: TestCase, o: Observation, ctx: EvalContext) => {
      if (c.grounding === 'refusal-expected' || c.type === 'must_reject')
        return notApplicable('a refusal is expected');
      const answer = answerText(o);
      if (answer.trim() === '') return notApplicable('the answer is empty');
      const units = claimUnits(answer);
      if (units.length === 0) return notApplicable('the answer states nothing to check');
      try {
        if (!chosen || (pickedAgainst.length === 0 && ctx.servedModels.length > 0)) {
          pickedAgainst = ctx.servedModels;
          chosen = pick(ctx.servedModels, options.model);
        }
        model = await chosen;
        if (!model)
          return all({
            value: null,
            applicable: true,
            state: 'failed',
            reason: `no judge model from another family than ${pickedAgainst.join(', ')}`,
          });
        assertOtherFamily(model, ctx);
        const excerpts = citedExcerpts(o);
        const question = typeof c.input === 'string' ? c.input : JSON.stringify(c.input);
        const judged = await judgeUnits(model, question, units, excerpts);
        const tally = tallyClaims(units, judged, excerpts);
        if (tally.unjudged === tally.units)
          throw new EvalError(`judge ${model.id} judged none of the units`);
        if (tally.claims === 0) return notApplicable('the judge found no claims in the answer');
        const { failing, ...counts } = tally;
        const details = { ...counts, failing };
        const reason = failingText(units, tally);
        const ratio = (n: number, d: number, metric: string, empty: string) =>
          d === 0
            ? score(metric, {
                value: null,
                applicable: false,
                state: 'not-applicable',
                reason: empty,
              })
            : score(metric, {
                value: n / d,
                applicable: true,
                state: 'scored',
                details,
                ...(reason ? { reason } : {}),
              });
        return [
          ratio(tally.supported, tally.claims, 'judge.claim-support', 'no claims'),
          ratio(
            tally.supportingCitations,
            tally.citations,
            'judge.citation-precision',
            'the claims cite nothing',
          ),
          ratio(tally.cited, tally.claims, 'judge.claim-coverage', 'no claims'),
        ];
      } catch (error) {
        return all({
          value: null,
          applicable: true,
          state: 'failed',
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    },
  };
  return self;
};

export interface CalibrationItem {
  id: string;
  question: string;
  claim: string;
  excerpt: string;
  label: ClaimVerdict;
}

export const calibrateClaimJudge = async (
  judge: JudgeModel,
  items: CalibrationItem[],
  labeller: string,
) => {
  const labels = [];
  for (const item of items) {
    const units = [{ id: 1, text: item.claim, markers: [1] }];
    const excerpts = new Map([[1, { marker: 1, chunkId: item.id, text: item.excerpt }]]);
    const [judged] = await judgeUnits(judge, item.question, units, excerpts);
    labels.push({
      item: item.id,
      judge: `${claimSupportJudgeId}@${claimSupportPromptRef.version}+${judge.id}`,
      judgeLabel: judged?.claim === false ? 'no-claim' : (judged?.verdict ?? 'none'),
      humanLabel: item.label,
      labeller,
    });
  }
  return labels;
};
