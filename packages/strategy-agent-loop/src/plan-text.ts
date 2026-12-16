// A final turn that says what the model will do next, or writes a tool call as text, is no answer (#1652).

const nameChar = /[\p{L}\p{N}_]/u;

const standsAlone = (text: string, at: number, length: number) =>
  !nameChar.test(text.charAt(at - 1)) && !nameChar.test(text.charAt(at + length));

// Tool names can come from MCP servers, so they are found by string compare, never in a regex.
const positionsOf = (text: string, name: string) => {
  const found: number[] = [];
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + name.length))
    if (standsAlone(text, at, name.length)) found.push(at);
  return found;
};

const codeBlocks = (text: string) => text.split('```').filter((_, i) => i % 2 === 1);

/** The text holds an offered tool's call: its name right before `(` or `{`, or in a code block. */
export const writesToolCall = (text: string, toolNames: readonly string[]): boolean =>
  toolNames.some(
    (name) =>
      name !== '' &&
      (positionsOf(text, name).some((at) => {
        const next = text.charAt(at + name.length);
        return next === '(' || next === '{';
      }) ||
        codeBlocks(text).some((block) => positionsOf(block, name).length > 0)),
  );

const searchVerbs =
  '(?:søke|søkje|lese|hente|slå opp|sjå på|se på|search|read|look up|look into|fetch|retrieve)';
const fillers = '(?:[\\p{L}]+ ){0,2}?';
const firstPersonPlan = new RegExp(
  [
    `(?:^|[^\\p{L}])(?:jeg|eg) (?:vil|skal)(?: [\\p{L}]+){0,2}? ${searchVerbs}(?![\\p{L}])`,
    `(?:^|[^\\p{L}])(?:vil|skal) (?:jeg|eg) ${fillers}${searchVerbs}(?![\\p{L}])`,
    `(?:^|[^\\p{L}])la meg ${fillers}${searchVerbs}(?![\\p{L}])`,
    `(?:^|[^\\p{L}])i (?:will|'ll|am going to|am now going to) ${fillers}${searchVerbs}(?![\\p{L}])`,
    `(?:^|[^\\p{L}])let me ${fillers}${searchVerbs}(?![\\p{L}])`,
  ].join('|'),
  'u',
);

// A sentence is the text up to its stop; a question («Skal jeg søke videre?») is an offer, not a plan.
const sentences = (text: string) =>
  text
    .toLowerCase()
    .replace(/[ \t]+/g, ' ')
    .split(/(?<=[.!?:\n])/)
    .map((s) => s.trim())
    .filter((s) => s !== '' && !s.endsWith('?'));

/** A sentence in the first person says the model will now search or read. */
export const announcesSearch = (text: string): boolean =>
  sentences(text).some((s) => firstPersonPlan.test(s));

/** The turn is a plan, not an answer. */
export const writesPlan = (text: string, toolNames: readonly string[]): boolean =>
  writesToolCall(text, toolNames) || announcesSearch(text);
