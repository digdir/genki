import {
  capEvidence,
  documentKey,
  mergeVerdicts,
  numberByAppearance,
  parseCitations,
  parseVerdict,
  partialPolicies,
  segmentAnswer,
  stripPageMarkers,
  truncatedNotes,
  unsupportedSegments,
  verdictBatches,
  verifiedAnswer,
  verifierRequest,
  type AnswerLine,
  type SupportRules,
  type Verdict,
} from '@genai/strategy-agent-loop';
import { z } from 'zod';
import type { Block, BlockContext } from '../blocks.js';
import { evidenceNotice } from './agent2.js';
import { callModel } from './model.js';
import type { FlowChunk } from '../services.js';
import { chunkSchema } from './retrieval.js';

const checkInput = z.looseObject({
  text: z.string(),
  chunks: z.array(chunkSchema).nullish(),
  query: z.string().nullish(),
  citeBy: z.enum(['document', 'excerpt']).nullish(),
  cut: z.boolean().nullish(),
  citations: z.array(z.looseObject({ index: z.number(), chunkId: z.string() })).nullish(),
});

const checkParams = z.strictObject({
  abstain: z.enum(partialPolicies).default('gaps'),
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

const removedNotes = {
  nb: {
    one: 'Én påstand uten støtte i kildene er tatt ut av svaret.',
    other: (count: number) => `${count} påstander uten støtte i kildene er tatt ut av svaret.`,
  },
  en: {
    one: 'One claim without support in the sources was removed from the answer.',
    other: (count: number) =>
      `${count} claims without support in the sources were removed from the answer.`,
  },
};

const languageOf = (ctx: BlockContext) => {
  const languages = (ctx.config as { languages?: unknown }).languages;
  return Array.isArray(languages) && languages[0] === 'en' ? 'en' : 'nb';
};

const notesOf = (ctx: BlockContext, removed: number, cut: boolean) => {
  const language = languageOf(ctx);
  const removedNote = removedNotes[language];
  return [
    ...(removed === 1 ? [removedNote.one] : removed > 1 ? [removedNote.other(removed)] : []),
    ...(cut ? [truncatedNotes[language]] : []),
  ];
};

const markedInOrder = (text: string, chunks: FlowChunk[], citeBy: 'document' | 'excerpt') => {
  const byId = new Map(chunks.map((c) => [c.chunkId, c]));
  const shown = numberByAppearance(
    text,
    chunks.map((c, i) => ({ index: i + 1, chunkId: c.chunkId })),
    new Map(),
  );
  return {
    text: shown.text,
    citations: shown.citations.map((c) => {
      const chunk = byId.get(c.chunkId);
      return citeBy === 'excerpt' && chunk ? { ...c, document: documentKey(chunk) } : c;
    }),
  };
};

const referring =
  /^[*_"«(]*(?:den|det|de|dette|disse|denne|dei|etaten|virksomheten|verksemda|rapporten|dokumentet|evalueringen|evalueringa|utredningen|direktoratet|departementet|kommunen|organisasjonen|hun|han|ho|her|it|its|they|their|this|these|he|she|the (?:agency|report|document|evaluation|organisation|organization|directorate|ministry))(?![\p{L}\d])/iu;

const orphansOf = (lines: AnswerLine[], unsupported: ReadonlySet<number>) => {
  const orphans = new Set<number>();
  for (const line of lines) {
    let after = false;
    for (const segment of line.segments) {
      if (unsupported.has(segment.id)) after = true;
      else if (after && referring.test(segment.text.trim())) orphans.add(segment.id);
      else after = false;
    }
  }
  return orphans;
};

const withoutOrphans = (text: string, verdict: Verdict, rules: SupportRules): Verdict => {
  const lines = segmentAnswer(text);
  const orphans = orphansOf(lines, unsupportedSegments(lines, verdict, rules).unsupported);
  if (orphans.size === 0) return verdict;
  return {
    ...verdict,
    segments: [
      ...verdict.segments.filter((s) => !orphans.has(s.id)),
      ...[...orphans].map((id) => ({ id, claim: true, supported: false, excerpts: [] })),
    ],
  };
};

const markersByPosition = (
  text: string,
  citations: { index: number; chunkId: string }[],
  chunks: FlowChunk[],
) => {
  const position = new Map(chunks.map((c, i) => [c.chunkId, i + 1]));
  const byMarker = new Map(citations.map((c) => [c.index, position.get(c.chunkId)]));
  return text.replace(/\[(\d+)\]/g, (whole, n: string) => {
    const at = byMarker.get(Number(n));
    return at === undefined ? whole : `[${at}]`;
  });
};

export const sourceCheckBlock: Block<z.infer<typeof checkInput>, z.infer<typeof checkParams>> = {
  name: 'source-check',
  version: '1',
  seconds: () => 22,
  models: [{ use: 'verifier', fallback: 'primary' }],
  description: 'Check each claim in a text against the sources and keep only what they support',
  input: checkInput,
  params: checkParams,
  output: z.looseObject({
    text: z.string(),
    outcome: z.enum(['answer', 'partial', 'not-covered']),
    citations: z.array(z.looseObject({ index: z.number(), chunkId: z.string() })),
  }),
  run: async function* (ctx, input, params) {
    const chunks = input.chunks ?? [];
    const written = input.citations
      ? markersByPosition(input.text, input.citations, chunks)
      : input.text;
    const index = new Map(chunks.map((c, i) => [i + 1, c.chunkId]));
    const evidence = capEvidence(
      chunks.map((c, i) => ({
        id: c.chunkId,
        ...(c.title === undefined ? {} : { title: c.title }),
        text: stripPageMarkers(c.content ?? ''),
        markers: [i + 1],
      })),
    );
    const lines = segmentAnswer(written);
    const verdicts = [];
    for (const batch of verdictBatches(lines)) {
      const reply = yield* callModel(
        asVerifier(ctx),
        verifierRequest(input.query ?? written, batch, evidence, params.temperature),
      );
      verdicts.push({ lines: batch, verdict: parseVerdict(reply.content, evidence) });
    }
    const rules: SupportRules = {
      evidence: new Set(evidence.map((e) => e.id)),
      keyOf: (id) => id,
      markerKeys: (text) => parseCitations(text, index).map((c) => c.chunkId),
    };
    const verdict = withoutOrphans(written, mergeVerdicts(verdicts), rules);
    const checked = verifiedAnswer(written, verdict, rules, input.query ?? '');
    const outcome =
      checked.outcome === 'partial' && params.abstain === 'not-covered'
        ? 'not-covered'
        : checked.outcome;
    const position = new Map(chunks.map((c, i) => [c.chunkId, i + 1]));
    const backing = [
      ...new Set(
        verdict.segments
          .filter((s) => s.claim && s.supported)
          .flatMap((s) => s.excerpts.filter((id) => position.has(id))),
      ),
    ];
    const shown =
      input.citeBy && outcome !== 'not-covered'
        ? markedInOrder(checked.text, chunks, input.citeBy)
        : undefined;
    const citations = shown
      ? shown.citations
      : outcome === 'not-covered'
        ? []
        : backing.map((chunkId) => ({ index: position.get(chunkId) as number, chunkId }));
    yield evidenceNotice(
      ctx.step,
      chunks.map((c) => c.chunkId),
      citations.map((c) => c.chunkId),
      { checked: checked.claims, supported: checked.claims - checked.removed },
    );
    if (checked.removed > 0 && outcome !== 'not-covered')
      yield {
        type: 'kernel.notice',
        data: {
          stage: 'answer-discarded',
          step: ctx.step,
          reason: 'unsupported-claims',
          removed: checked.removed,
        },
      };
    const kept = shown?.text ?? checked.text;
    const notes =
      outcome === 'not-covered' ? [] : notesOf(ctx, checked.removed, input.cut === true);
    return {
      text: outcome === 'not-covered' ? '' : [kept, ...notes].filter(Boolean).join('\n\n'),
      ...(input.citeBy === 'excerpt' ? { meta: { citeBy: 'excerpt' } } : {}),
      outcome,
      citations,
      gaps: checked.gaps,
      claims: checked.claims,
      removed: checked.removed,
    };
  },
};
