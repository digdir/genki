import { untrustedData } from '@genai/port-model';
import type { Citation, CitationIndex } from './citations.js';
import type { SourceRecord } from './sources.js';

export const toolSourceTextLimit = 8000;
const askedLimit = 300;

export const toolSourceId = (run: string, n: number) => `tool:${run}:${n}`;

export const claimsToolId = (source: { id: string; document?: string | undefined }) =>
  source.id.startsWith('tool:') || (source.document?.startsWith('tool:') ?? false);

const statusKeys = new Set([
  'count',
  'total',
  'total_count',
  'totalcount',
  'hits_total',
  'status',
  'state',
  'ok',
  'success',
  'error',
  'code',
  'page',
  'page_size',
  'pagesize',
  'limit',
  'offset',
  'took',
  'elapsed',
  'ms',
]);

const statusWords = new Set([
  'ok',
  'success',
  'succeeded',
  'done',
  'completed',
  'complete',
  'none',
  'null',
  'empty',
  'true',
  'false',
  'n/a',
]);

const noHitPhrases = [
  'no results found',
  'no results',
  'no result',
  'no matches found',
  'no matches',
  'no hits',
  'nothing found',
  'not found',
  'no data',
  'ingen treff',
  'ingen resultater',
  'ingen resultat',
  'ingen funn',
  'ingen data',
  'fant ingen',
  'fant ikke',
  'fann ingen',
  'fann ikkje',
  'ikkje funne',
  'ikke funnet',
];

const fold = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

const alnum = (text: string) => (text.match(/[\p{L}\p{N}]/gu) ?? []).length;

const leaves = (value: unknown, key = ''): string[] => {
  if (statusKeys.has(key.toLowerCase())) return [];
  if (typeof value === 'string') return [value];
  if (typeof value === 'number') return value === 0 ? [] : [String(value)];
  if (Array.isArray(value)) return value.flatMap((v) => leaves(v));
  if (typeof value === 'object' && value !== null)
    return Object.entries(value).flatMap(([k, v]) => leaves(v, k));
  return [];
};

const argLeaves = (value: unknown): string[] =>
  typeof value === 'string' || typeof value === 'number'
    ? [String(value)]
    : Array.isArray(value)
      ? value.flatMap(argLeaves)
      : typeof value === 'object' && value !== null
        ? Object.values(value).flatMap(argLeaves)
        : [];

const parsed = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
};

const without = (text: string, asked: readonly string[]) => {
  let rest = fold(text);
  for (const value of [...asked, ...noHitPhrases].sort((x, y) => y.length - x.length))
    rest = rest.split(value).join(' ');
  return rest;
};

const meaningfulShare = 0.3;

const meaningfulText = (text: string, asked: readonly string[]) => {
  const left = alnum(without(text, asked));
  return left >= 3 && left >= alnum(fold(text)) * meaningfulShare;
};

const meaningfulLeaf = (leaf: string, asked: readonly string[]) => {
  const value = fold(leaf);
  if (value === '' || statusWords.has(value) || asked.includes(value)) return false;
  const left = alnum(without(value, asked));
  return left >= Math.min(3, alnum(value)) && left >= alnum(value) * meaningfulShare && left > 0;
};

export const informative = (pieces: readonly string[], args: unknown, query: string) => {
  const asked = [...argLeaves(args), query].map(fold).filter((v) => v.length > 0);
  return pieces.some((piece) => {
    const json = parsed(piece);
    return json.ok
      ? leaves(json.value).some((leaf) => meaningfulLeaf(leaf, asked))
      : meaningfulText(piece, asked);
  });
};

export const isToolSource = (source: { chunkId: string; tool?: string }) =>
  source.tool !== undefined && source.chunkId.startsWith('tool:');

export const toolCiteNote = (n: number) =>
  `To use this result in the answer, cite it as [T${n}] right after what it supports.`;

const valueText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));

const askedLine = (args: unknown) => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return '';
  const line = Object.entries(args as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${valueText(v)}`)
    .join(', ');
  return line.length > askedLimit ? `${line.slice(0, askedLimit - 1)}…` : line;
};

const builtinToolNames: Record<string, Record<'nb' | 'en', string>> = {
  source_facts: { nb: 'Fakta om kildene', en: 'Facts about the sources' },
  service_facts: { nb: 'Fakta om tjenesten', en: 'Facts about the service' },
  'state-organisation': { nb: 'Statens organisering', en: 'Organisation of the state' },
  'state-accounts': { nb: 'Statsregnskapet', en: 'State accounts' },
  stortinget: { nb: 'Stortinget', en: 'The Storting' },
};

export const friendlyToolName = (tool: string, language: 'nb' | 'en' = 'nb') => {
  const known = builtinToolNames[tool]?.[language];
  if (known) return known;
  const words = tool
    .slice(tool.lastIndexOf('.') + 1)
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .replace(/[_\-\s]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : tool;
};

export const toolResultsContext = (sources: readonly SourceRecord[]) =>
  sources.length === 0
    ? ''
    : `Tool results (cite one as [Tn] with its own marker, never as a numbered source):\n\n${sources
        .map(
          (s, i) =>
            `[T${i + 1}] ${untrustedData('tool', s.text ?? '', {
              tool: s.tool,
              title: s.title,
              ...(s.headers?.[0] ? { asked: s.headers[0] } : {}),
            })}`,
        )
        .join('\n\n')}`;

export const toolSource = (
  id: string,
  tool: string,
  args: unknown,
  text: string,
  language: 'nb' | 'en' = 'nb',
): SourceRecord => {
  const asked = askedLine(args);
  const shown = text.trim();
  return {
    chunkId: id,
    document: id,
    title: friendlyToolName(tool, language),
    tool,
    text:
      shown.length > toolSourceTextLimit ? `${shown.slice(0, toolSourceTextLimit - 1)}…` : shown,
    ...(asked ? { headers: [asked] } : {}),
  };
};

const toolMarkers = /( ?)\[(T\d{1,3}(?:\s*,\s*T\d{1,3})*)\]/g;
const plainMarker = / ?\[(\d{1,3})\]/g;

const numbersIn = (inside: string) => inside.split(',').map((one) => Number(one.trim().slice(1)));

export const dropUnknownToolMarkers = (text: string, given: number) =>
  text.replace(toolMarkers, (whole, space: string, inside: string) => {
    const known = numbersIn(inside).filter((n) => n >= 1 && n <= given);
    if (known.length === numbersIn(inside).length) return whole;
    return known.length ? `${space}[${known.map((n) => `T${n}`).join(', ')}]` : '';
  });

/**
 * A plain [n] the model wrote for a tool result, as a service that cites [n] teaches it (#758):
 * when it names no excerpt and the answer has no [T] marker, it can only mean [Tn]. A number past
 * the results, a link's text «[1](…)» and inline code «`[1]`» stay as they are.
 */
export const plainToolMarkers = (text: string, given: number, isExcerpt: (n: number) => boolean) =>
  given === 0 || citesTools(text, given)
    ? text
    : text.replace(/(?<!`)\[(\d{1,3})\](?![(`])/g, (whole, n: string) =>
        isExcerpt(Number(n)) || Number(n) < 1 || Number(n) > given ? whole : `[T${n}]`,
      );

export const citesTools = (text: string, given: number) =>
  [...text.matchAll(toolMarkers)].some((m) =>
    numbersIn(m[2] ?? '').some((n) => n >= 1 && n <= given),
  );

export const citeToolSources = (
  text: string,
  given: readonly SourceRecord[],
  index: CitationIndex,
  citations: readonly Citation[],
): { text: string; citations: Citation[]; cited: SourceRecord[] } => {
  if (!citesTools(text, given.length))
    return { text: dropUnknownToolMarkers(text, 0), citations: [], cited: [] };
  const taken = new Set([...index.keys(), ...citations.map((c) => c.index)]);
  let next = Math.max(0, ...taken);
  const numberOf = new Map<number, number>();
  const cited: SourceRecord[] = [];
  const out: Citation[] = [];
  const kept = text.replace(plainMarker, (whole, n: string) => (taken.has(Number(n)) ? whole : ''));
  const numbered = kept.replace(toolMarkers, (_whole, space: string, inside: string) => {
    const marks = numbersIn(inside).flatMap((k) => {
      const source = given[k - 1];
      if (!source) return [];
      let n = numberOf.get(k);
      if (n === undefined) {
        n = next += 1;
        numberOf.set(k, n);
        cited.push(source);
        out.push({ index: n, chunkId: source.chunkId });
      }
      return [`[${n}]`];
    });
    return marks.length ? `${space}${marks.join('')}` : '';
  });
  return { text: numbered, citations: out, cited };
};
