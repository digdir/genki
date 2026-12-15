export interface StreamRules {
  members: Set<string>;
  stages: Set<string>;
  events: Set<string>;
  unlabelled: Set<string>;
  toolCallMembers: Set<string>;
}

const section = (doc: string, from: string, to: string) => {
  const start = doc.indexOf(from);
  const end = doc.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`docs/frontend-contract.md has no section ${from}`);
  return doc.slice(start, end);
};

const ticked = (text: string) => new Set([...text.matchAll(/`([^`\s]+)`/g)].map((m) => m[1] ?? ''));

const lineOf = (text: string, start: string) => {
  const found = text.split('\n').find((l) => l.startsWith(start));
  if (!found) throw new Error(`docs/frontend-contract.md has no line starting ${start}`);
  return found;
};

export const streamRules = (doc: string): StreamRules => {
  const streaming = section(doc, '### Streaming', '### Picking up a dropped stream');
  const flowStages = lineOf(streaming, '- `stage` names the work:');
  const agentEvents = lineOf(streaming, '- `event`:');
  const agentStages = lineOf(streaming, '- `stage` without an event:');
  const toolCalls = lineOf(streaming, '- `tool-calls` lists');
  const [labelled = '', unlabelled = ''] = agentStages.split('; and ');
  return {
    members: ticked(streaming),
    stages: new Set([
      ...[...ticked(flowStages)].filter((s) => s !== 'stage' && s !== 'label'),
      ...[...ticked(agentStages)].filter((s) => s !== 'stage' && s !== 'label' && s !== 'retract'),
      'tool',
    ]),
    events: new Set([...ticked(agentEvents)].filter((e) => e.includes('/'))),
    unlabelled: new Set(
      [...ticked(unlabelled)].filter((s) => s !== 'retract' && !ticked(labelled).has(s)),
    ),
    toolCallMembers: new Set(
      [...toolCalls.matchAll(/`\{([^}]*)\}`/g)]
        .flatMap((m) => (m[1] ?? '').split(','))
        .map((k) => k.trim().replace(/\?$/, ''))
        .filter(Boolean)
        .concat(['args']),
    ),
  };
};

export interface StreamCheck {
  live?: boolean;
  maxRetracts?: number;
}

type Frame = Record<string, unknown> & {
  id?: unknown;
  model?: unknown;
  choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[];
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const framesOf = (text: string) =>
  text.split('\n\n').flatMap((block) => {
    const data = block
      .split('\n')
      .filter((l) => l.startsWith('data: '))
      .map((l) => l.slice(6))
      .join('\n');
    return data ? [data] : [];
  });

const checkStep = (step: unknown, rules: StreamRules, at: number): string[] => {
  if (!isRecord(step)) return [`frame ${at}: genai_step is not an object`];
  const keys = Object.keys(step);
  const problems = keys
    .filter((k) => !rules.members.has(k))
    .map((k) => `frame ${at}: undocumented step member ${k}`);
  if (keys.length === 0) problems.push(`frame ${at}: empty step`);
  if (typeof step.stage === 'string') {
    if (!rules.stages.has(step.stage))
      problems.push(`frame ${at}: undocumented stage ${step.stage}`);
    else if (step.label === undefined && step.stage !== 'tool' && !rules.unlabelled.has(step.stage))
      problems.push(`frame ${at}: stage ${step.stage} has no label`);
  }
  if (typeof step.event === 'string' && !rules.events.has(step.event))
    problems.push(`frame ${at}: undocumented event ${step.event}`);
  if (step['tool-calls'] !== undefined) {
    const calls = Array.isArray(step['tool-calls']) ? step['tool-calls'] : [];
    for (const call of calls) {
      for (const k of Object.keys(isRecord(call) ? call : {}))
        if (!rules.toolCallMembers.has(k)) problems.push(`frame ${at}: tool call carries ${k}`);
      const args = isRecord(call) && isRecord(call.args) ? Object.keys(call.args) : [];
      for (const k of args)
        if (k !== 'chunk_ids') problems.push(`frame ${at}: tool call carries argument ${k}`);
    }
  }
  return problems;
};

export const checkStream = (text: string, rules: StreamRules, check: StreamCheck = {}) => {
  const raw = framesOf(text);
  const problems: string[] = [];
  if (raw.at(-1) !== '[DONE]') problems.push('the stream does not end with [DONE]');
  const frames: Frame[] = [];
  raw.forEach((data, at) => {
    if (data === '[DONE]') return;
    try {
      frames.push(JSON.parse(data) as Frame);
    } catch {
      problems.push(`frame ${at}: not JSON`);
    }
  });
  const ids = new Set(frames.map((f) => f.id));
  if (ids.size > 1) problems.push(`frames carry ${ids.size} ids`);
  const models = new Set(frames.map((f) => f.model));
  if (models.size > 1) problems.push(`frames carry ${models.size} models`);
  let shown = '';
  let retracts = 0;
  let markers: Set<string> | undefined;
  let indexes = new Set<string>();
  let declined = false;
  frames.forEach((f, at) => {
    if (f.object !== 'chat.completion.chunk') problems.push(`frame ${at}: not a chunk`);
    if (f.genai_step !== undefined) problems.push(...checkStep(f.genai_step, rules, at));
    if (f.retract === true) {
      retracts += 1;
      shown = '';
      if (!check.live) problems.push(`frame ${at}: a retract outside live mode`);
    }
    const content = f.choices?.[0]?.delta?.content;
    if (typeof content === 'string') {
      if (/^Error: /.test(content) || content.includes('[stream error:'))
        problems.push(`frame ${at}: an error as answer text`);
      shown += content;
    }
    if (Array.isArray(f.markers))
      markers = new Set(f.markers.map((m) => String(isRecord(m) ? m.marker : '')));
    if (Array.isArray(f.sources) && f.sources.some((s) => isRecord(s) && s.index !== undefined))
      indexes = new Set(
        f.sources.flatMap((s) => (isRecord(s) && s.index !== undefined ? [String(s.index)] : [])),
      );
    if (f.no_answer === true) declined = true;
  });
  const finishes = frames.filter((f) => f.choices?.[0]?.finish_reason != null);
  if (finishes.length !== 1) problems.push(`${finishes.length} frames end the answer`);
  const end = finishes[0];
  const reason = end?.choices?.[0]?.finish_reason;
  if (end && end !== frames.at(-1)) problems.push('frames follow the end of the answer');
  if (reason === 'error') {
    const error = isRecord(end?.error) ? end.error : {};
    if (typeof error.failure_code !== 'string') problems.push('an error end without failure_code');
  }
  if (reason === 'stop') {
    const resolves = markers ?? indexes;
    for (const m of shown.matchAll(/\[(\d{1,3})\](?!\()/g))
      if (!resolves.has(m[1] ?? '')) problems.push(`[${m[1]}] in the text resolves to no source`);
    if (shown.trim() === '' && !declined) problems.push('an empty answer without no_answer');
    if (check.maxRetracts !== undefined && retracts > check.maxRetracts)
      problems.push(`${retracts} retracts on a kept answer`);
  }
  return problems;
};
