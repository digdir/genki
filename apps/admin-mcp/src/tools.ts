import { basename, extname } from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { blockTools } from './block-tools.js';
import { GenkiError, segment, tenantPath, type GenkiClient } from './client.js';
import {
  fail,
  lines,
  markedReason,
  messageOf,
  minimumReason,
  readLocalFile,
  tool,
  untrusted,
  viaAgent,
  type Spend,
  type Tool,
  type ToolContext,
  type ToolOutput,
} from './kit.js';

export {
  untrusted,
  viaAgent,
  type Spend,
  type Tool,
  type ToolContext,
  type ToolKind,
  type ToolOutput,
} from './kit.js';

const charge = (spend: Spend, nok: number | null | undefined) => {
  spend.spentNok =
    typeof nok === 'number' && Number.isFinite(nok)
      ? spend.spentNok + nok
      : Math.max(spend.spentNok, spend.budgetNok);
};

interface ServiceSummary {
  id: string;
  name: string;
  purpose: string;
  latestVersion: number | null;
  status: string;
  lifecycle?: string;
}

interface Version {
  version: number;
  publishedAt: string;
  publishedBy: string;
  publishedByName?: string;
  reason?: string;
}

type Definition = {
  metadata?: { tenant?: string; id?: string };
  spec?: Record<string, unknown> & { variants?: (string | { id: string })[] };
} & Record<string, unknown>;

interface Published extends Version {
  definition: Definition;
  files: Record<string, string>;
}

interface Overview {
  latest: Published;
  versions: Version[];
}

interface Testutgave {
  revision: number;
  definition: Definition;
  files: Record<string, string>;
  baseVersion: number | null;
}

interface Problem {
  path?: string;
  message: string;
}

interface PlaygroundResult {
  text?: string;
  fields?: Record<string, unknown>;
  noAnswer?: true;
  clarification?: { question: string; options: string[] };
  sources: { title?: string; url?: string; score?: number }[];
  steps: unknown[];
  tokensIn: number;
  tokensOut: number;
  costNok: number;
  timeMs: number;
  dataLocation: string | null;
  runId: string;
}

interface Usage {
  inputTokens: number;
  outputTokens: number;
  costMicroNok: number | null;
}

interface Erasure {
  reason: 'conversation-deleted' | 'retention' | 'erased';
  at?: string;
}

interface TaskRow {
  id: string;
  status: string;
  service: string;
  serviceName?: string;
  createdAt: string;
  endedAt: string | null;
  usage?: Usage;
  excerpt?: string;
  erasure?: Erasure;
  actor?: { kind: string; name?: string };
}

interface TimelineBlock {
  kind: string;
  label?: string;
  text?: string;
  rows?: [string, string][];
  items?: (string | [string, string])[];
  sources?: string[];
}

interface TimelineStep {
  type: string;
  title: string;
  summary: string;
  durationSeconds?: number;
  state?: string;
  warning?: true;
  model?: string;
  tokens?: number;
  iteration?: number;
  blocks: TimelineBlock[];
  reads?: { chunks: ReadChunk[]; auto?: true }[];
  raw?: unknown;
}

interface ReadChunk {
  id: string;
  document?: string;
  position?: number;
  page?: number;
  title?: string;
}

interface Timeline {
  status: string;
  serviceName?: string;
  service: string;
  startedAt: string;
  durationSeconds: number;
  inputTokens?: number;
  outputTokens?: number;
  costMicroNok?: number | null;
  priced?: boolean;
  erasure?: Erasure;
  steps: TimelineStep[];
  omittedSteps?: number;
}

interface Strategy {
  id: string;
  version: number;
  how: string;
  title: { en: string };
  description: { en: string };
  takes: { instructions: string; examples: string };
  newConfig: Record<string, unknown>;
  defaultInstructions?: { text: { en: string }; layered?: boolean };
  phases?: StrategyPhase[];
  schema: string;
}

interface StrategyPhase {
  id: string;
  title: { en: string };
  description: { en: string };
  repeats?: boolean;
  settings: string[];
  instructions?: string;
  models?: { use: string; fallback?: string }[];
  tools: string[];
}

const phaseLine = (p: StrategyPhase, i: number) =>
  [
    `${i + 1}. ${p.title.en} (${p.id}${p.repeats ? ', repeats' : ''}): ${p.description.en}`,
    p.settings.length ? `settings ${p.settings.join(', ')}` : '',
    p.instructions ? `instructions in ${p.instructions}` : '',
    p.models?.length
      ? `models ${p.models.map((m) => (m.fallback ? `${m.use} (else ${m.fallback})` : m.use)).join(', ')}`
      : '',
    p.tools.length ? `tools ${p.tools.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('; ');

interface ModelOption {
  id: string;
  dataLocation: string | null;
  status: string;
  candidate?: boolean;
  price?: { inputPerThousand: number; outputPerThousand: number } | null;
}

interface CatalogModel {
  id: string;
  residency: string;
  capabilities: string[];
  operations?: string[];
  price: { inputPerThousand: number; outputPerThousand: number } | null;
  available?: boolean;
  reason?: string;
}

const short = (value: unknown, max = 160) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text === undefined ? 'nothing' : text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const portalLink = (client: GenkiClient, service: string, tab?: string) =>
  client.portal
    ? `${client.portal}/#/services/${encodeURIComponent(service)}${tab ? `/${tab}` : ''}`
    : undefined;

const servicePath = (client: GenkiClient, id: string) =>
  `${tenantPath(client.tenant)}/definitions/services/${segment(id)}`;

const variantsOf = (definition: Definition) =>
  (definition.spec?.variants ?? ['default']).map((v) => (typeof v === 'string' ? v : v.id));

const published = async (client: GenkiClient, id: string) => {
  try {
    return await client.request<Overview>('GET', servicePath(client, id));
  } catch (error) {
    if (error instanceof GenkiError && error.status === 404) return undefined;
    throw error;
  }
};

const testutgaveOf = (client: GenkiClient, id: string) =>
  client.request<Testutgave | null>(
    'GET',
    `${tenantPath(client.tenant)}/services/${segment(id)}/draft`,
  );

const read = (client: GenkiClient, yaml: string) => {
  let definition: Definition;
  try {
    definition = parse(yaml) as Definition;
  } catch (error) {
    return { error: fail(`The YAML could not be read: ${(error as Error).message}`) };
  }
  if (!definition || typeof definition !== 'object')
    return { error: fail('The YAML is not a definition.') };
  if (definition.metadata?.tenant !== client.tenant)
    return {
      error: fail(
        `metadata.tenant is ${definition.metadata?.tenant ?? 'missing'}, but this server works for ${client.tenant} only.`,
      ),
    };
  if (!definition.metadata?.id) return { error: fail('metadata.id is missing.') };
  return { definition, id: definition.metadata.id };
};

const collectChanges = (
  before: unknown,
  after: unknown,
  limit: number,
  path: string,
  out: string[],
): string[] => {
  if (out.length >= limit) return out;
  const isObject = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let i = 0; i < Math.max(before.length, after.length); i += 1)
      collectChanges(before[i], after[i], limit, `${path}[${i}]`, out);
    return out;
  }
  if (isObject(before) && isObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
      collectChanges(before[key], after[key], limit, path ? `${path}.${key}` : key, out);
    return out;
  }
  if (JSON.stringify(before) !== JSON.stringify(after))
    out.push(`${path}: ${short(before, 80)} -> ${short(after, 80)}`);
  return out;
};

export const changedPaths = (before: unknown, after: unknown, limit = 40) =>
  collectChanges(before, after, limit, '', []);

const fileArgs = z
  .record(z.string(), z.string())
  .optional()
  .describe(
    'Prompt files the definition refers to, path to text. A definition refers to one by its path, e.g. instructions: prompts/svar.md. Send the files you got from get_service',
  );

const definitionBody = (yaml: string, files?: Record<string, string>) => ({
  definition: yaml,
  ...(files ? { files } : {}),
});

const modelSuggestions = async (client: GenkiClient, problems: Problem[]) => {
  if (!problems.some((p) => /unknown model/i.test(p.message))) return '';
  const options = await client
    .request<{ models: ModelOption[] }>('GET', `${tenantPath(client.tenant)}/playground/options`)
    .catch(() => undefined);
  const allowed = options?.models.filter((m) => m.status === 'allowed').map((m) => m.id) ?? [];
  return allowed.length ? `\nModels this organisation may use: ${allowed.join(', ')}` : '';
};

const validate = async (client: GenkiClient, yaml: string, files?: Record<string, string>) => {
  try {
    const result = await client.request<{ warnings?: Problem[] }>('POST', '/definitions/validate', {
      body: definitionBody(yaml, files),
    });
    return { valid: true as const, warnings: result.warnings ?? [] };
  } catch (error) {
    if (error instanceof GenkiError && error.status === 422)
      return { valid: false as const, errors: error.problem?.errors ?? [] };
    throw error;
  }
};

const describeInvalid = async (client: GenkiClient, errors: Problem[]) =>
  untrusted(`${lines(errors)}${await modelSuggestions(client, errors)}`);

const listServices = tool({
  name: 'list_services',
  title: 'List services',
  description:
    "List the organisation's services with id, name, latest version, status and variants. Start here to find a service id.",
  kind: 'read',
  args: z.strictObject({}),
  run: async ({ client }) => {
    const { data } = await client.request<{ data: ServiceSummary[] }>(
      'GET',
      `${tenantPath(client.tenant)}/services`,
    );
    const rows: (ServiceSummary & { variants: string[] | null })[] = [];
    for (let i = 0; i < data.length; i += 5)
      rows.push(
        ...(await Promise.all(
          data.slice(i, i + 5).map(async (s) => {
            const overview = await published(client, s.id).catch(() => undefined);
            return { ...s, variants: overview ? variantsOf(overview.latest.definition) : null };
          }),
        )),
      );
    const text = rows.length
      ? rows
          .map(
            (s) =>
              `- ${s.id} (${s.name}): version ${s.latestVersion ?? '-'}, ${s.lifecycle === 'archived' ? 'archived' : s.status}, variants: ${s.variants?.join(', ') ?? 'unknown'}`,
          )
          .join('\n')
      : 'No services.';
    return { text: rows.length ? untrusted(text) : text, data: { services: rows } };
  },
});

const callersOf = (runs: TaskRow[]) => {
  const counts = new Map<string, number>();
  for (const run of runs) {
    const actor = run.actor ?? { kind: 'unknown' };
    const who =
      actor.kind === 'api-key'
        ? `API key ${actor.name ?? '?'}`
        : actor.name
          ? `${actor.kind} ${actor.name}`
          : actor.kind;
    counts.set(who, (counts.get(who) ?? 0) + 1);
  }
  return [...counts].map(([who, n]) => ({ who, runs: n })).sort((a, b) => b.runs - a.runs);
};

const getService = tool({
  name: 'get_service',
  title: 'Read a service definition',
  description:
    'Read a service definition as YAML, its prompt files, version history and who called it lately. Without a version it reads the latest published one; with testutgave: true, the testutgave, the unpublished draft publish_definition saves into. The YAML is the stored definition, with defaults filled in.',
  kind: 'read',
  args: z.strictObject({
    id: z.string().min(1).describe('The service id, from list_services'),
    version: z.number().int().positive().optional().describe('A published version'),
    testutgave: z
      .boolean()
      .optional()
      .describe('true reads the testutgave instead of a published version'),
  }),
  run: async ({ client }, { id, version, testutgave }) => {
    const overview = await published(client, id);
    if (!overview) return fail(`There is no service ${id}. Use list_services to find the id.`);
    if (testutgave && version !== undefined)
      return fail('Give either version or testutgave: true, not both.');
    const draft = testutgave ? await testutgaveOf(client, id) : null;
    const chosen = draft
      ? { ...draft, version: draft.baseVersion ?? overview.latest.version }
      : version === undefined
        ? overview.latest
        : await client.request<Published>('GET', `${servicePath(client, id)}/versions/${version}`);
    const heading = !testutgave
      ? `Version ${chosen.version} of ${id}.`
      : draft
        ? `The testutgave of ${id}, unpublished changes on version ${chosen.version}.`
        : `The testutgave of ${id} has nothing unpublished: it is version ${chosen.version}.`;
    const history = overview.versions
      .map(
        (v) =>
          `- ${v.version}, ${v.publishedAt}, ${v.publishedByName ?? v.publishedBy}${v.reason ? `: ${v.reason}` : ''}`,
      )
      .join('\n');
    const files = Object.entries(chosen.files)
      .map(([path, text]) => `--- ${path}\n${text}`)
      .join('\n');
    const runs = await client
      .request<{ data: TaskRow[] }>('GET', `${tenantPath(client.tenant)}/tasks`, {
        query: { service: id, limit: 50 },
      })
      .then((r) => r.data)
      .catch(() => undefined);
    const callers = runs ? callersOf(runs) : undefined;
    const calledBy = !runs
      ? 'unknown (no access to the runs)'
      : callers?.length
        ? callers.map((c) => `- ${c.who}: ${c.runs}`).join('\n')
        : '- nobody yet';
    return {
      text: `${heading}\n${untrusted(`${stringify(chosen.definition)}${files ? `\nFiles:\n${files}\n` : ''}\nVersions:\n${history}\n\nCalled by, in the last ${runs?.length ?? 0} runs:\n${calledBy}`)}`,
      data: {
        id,
        version: chosen.version,
        testutgave: Boolean(testutgave),
        definition: chosen.definition,
        files: chosen.files,
        versions: overview.versions,
        callers: callers ?? null,
      },
    };
  },
});

const newServiceTemplate = tool({
  name: 'new_service_template',
  title: 'Start a new service',
  description:
    "A minimal valid definition for a new service in this organisation, with every required field and the platform's defaults. Change metadata.id, metadata.name and spec.purpose, then validate, and publish with newService: true.",
  kind: 'read',
  args: z.strictObject({}),
  run: async ({ client }) => {
    const { definition } = await client.request<{ definition: Definition }>(
      'GET',
      `${tenantPath(client.tenant)}/definitions/template`,
      { query: { kind: 'Service' } },
    );
    return {
      text: `${stringify(definition)}\nFields: riskClass is minimal, limited or high, and a person confirms limited and high in the portal. model.residency must allow where the model runs (list_models). strategy is one of describe_strategy. knowledge.datasets lists the datasets to search. input.accepts lists the media types a run may send; with uploads.conversation on, a question also takes every document type genki reads.`,
      data: { definition },
    };
  },
});

const trimSchema = (schema: Record<string, unknown>): Record<string, unknown> => {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  return Object.fromEntries(
    Object.entries(properties).map(([key, p]) => {
      const pick = Object.fromEntries(
        ['type', 'enum', 'minimum', 'maximum', 'default'].flatMap((k) =>
          p[k] === undefined ? [] : [[k, p[k]]],
        ),
      );
      const label = (p['x-label'] as { en?: string } | undefined)?.en;
      const help = (p['x-help'] as { en?: string } | undefined)?.en;
      const nested = p.type === 'object' && p.properties ? { fields: trimSchema(p) } : {};
      const union = p.anyOf ? { type: 'several forms, see full: true' } : {};
      return [
        key,
        { ...union, ...pick, ...(label ? { label } : {}), ...(help ? { help } : {}), ...nested },
      ];
    }),
  );
};

const describeStrategy = tool({
  name: 'describe_strategy',
  title: 'Describe a technique',
  description:
    'Without an id, list the strategies a service can use. With an id, give its phases with the config keys, instructions, models and tools of each, the keys its config takes (also the keys a variant may override in overrides), the starting config and its built-in instructions: used when the service has none, or for a layered strategy always used, with the instructions of the service added after them.',
  kind: 'read',
  args: z.strictObject({
    id: z.string().min(1).optional().describe('A strategy id, e.g. rag-single-shot'),
    version: z.number().int().positive().optional().describe('Defaults to the newest'),
    full: z.boolean().optional().describe('Return the whole JSON schema instead of a summary'),
  }),
  run: async ({ client }, { id, version, full }) => {
    const { data } = await client.request<{ data: Strategy[] }>(
      'GET',
      `${tenantPath(client.tenant)}/definitions/strategies`,
    );
    if (!id)
      return {
        text: data
          .map((s) => `- ${s.id}@${s.version} (${s.how}): ${s.title.en}. ${s.description.en}`)
          .join('\n'),
        data: {
          strategies: data.map((s) => ({
            id: s.id,
            version: s.version,
            how: s.how,
            title: s.title.en,
          })),
        },
      };
    const found = data
      .filter((s) => s.id === id && (version === undefined || s.version === version))
      .sort((a, b) => b.version - a.version)[0];
    if (!found)
      return fail(
        `No strategy ${id}${version ? `@${version}` : ''}. Known: ${data.map((s) => `${s.id}@${s.version}`).join(', ')}`,
      );
    if (!found.schema.startsWith('/')) return fail(`Unexpected schema location for ${id}.`);
    const schema = await client.request<Record<string, unknown>>('GET', found.schema);
    const config = full ? schema : trimSchema(schema);
    const builtIn = found.defaultInstructions?.text.en;
    const builtInLead = found.defaultInstructions?.layered
      ? "Built-in sections, always used; the service's instructions are added after them, and promptSections edits one section:"
      : 'Built-in instructions, used when the service has none:';
    const phases = found.phases?.length
      ? `Phases, with the config keys under spec.strategy.config that tune each:\n${found.phases.map(phaseLine).join('\n')}\n`
      : '';
    return {
      text: `${found.id}@${found.version}: ${found.description.en}\nInstructions: ${found.takes.instructions}, examples: ${found.takes.examples}\n${phases}Starting config:\n${stringify(found.newConfig)}${builtIn ? `\n${builtInLead}\n${builtIn}\n` : ''}\nConfig keys:\n${JSON.stringify(config, null, 1)}`,
      data: { ...found, config },
    };
  },
});

const listModels = tool({
  name: 'list_models',
  title: 'List models',
  description:
    'The models this organisation can choose, with whether it may use them, where data is processed, the calls each serves (chat, decide) and the price per 1,000 tokens.',
  kind: 'read',
  args: z.strictObject({}),
  run: async ({ client }) => {
    const [options, catalog] = await Promise.all([
      client.request<{ models: ModelOption[] }>(
        'GET',
        `${tenantPath(client.tenant)}/playground/options`,
      ),
      client
        .request<{ data: CatalogModel[] }>('GET', '/models?all=true')
        .then((r) => r.data)
        .catch(() => [] as CatalogModel[]),
    ]);
    const byId = new Map(catalog.map((m) => [m.id, m]));
    const models = options.models.map((m) => {
      const known = byId.get(m.id);
      return {
        id: m.id,
        status: m.status,
        ...(m.candidate ? { candidate: true } : {}),
        dataLocation: m.dataLocation,
        price: known?.price ?? m.price ?? null,
        capabilities: known?.capabilities ?? [],
        operations: known?.operations ?? ['chat'],
        available: known?.available ?? true,
        ...(known?.reason ? { reason: known.reason } : {}),
      };
    });
    return {
      text: models
        .map(
          (m) =>
            `- ${m.id}: ${m.status.replace('_', ' ')}${m.candidate ? ' (candidate, not released: only operators see it, in the playground, until it is released on the quality page)' : ''}${m.available ? '' : ` (not available: ${(m.reason ?? 'unknown').replace('_', ' ')})`}, data in ${m.dataLocation ?? 'unknown'}, serves ${m.operations.join(', ')}, ${m.price ? `${m.price.inputPerThousand} kr in / ${m.price.outputPerThousand} kr out per 1,000 tokens` : 'not priced'}`,
        )
        .join('\n'),
      data: { models },
    };
  },
});

const validateDefinition = tool({
  name: 'validate_definition',
  title: 'Validate a definition',
  description:
    'Check a definition against the schema, the models and the rules without saving it, and list what differs from the published version. Errors name the field they are about.',
  kind: 'read',
  args: z.strictObject({
    yaml: z.string().min(1).describe('The whole definition as YAML'),
    files: fileArgs,
  }),
  run: async ({ client }, { yaml, files }) => {
    const parsed = read(client, yaml);
    if (parsed.error) return parsed.error;
    const result = await validate(client, yaml, files);
    if (!result.valid)
      return fail(`Not valid:\n${await describeInvalid(client, result.errors)}`, {
        valid: false,
        errors: result.errors,
      });
    const before = await published(client, parsed.id);
    const changes = before ? changedPaths(before.latest.definition, parsed.definition) : [];
    const diff = before
      ? changes.length
        ? `Differs from version ${before.latest.version} in:\n${untrusted(changes.map((c) => `- ${c}`).join('\n'))}`
        : `Same as version ${before.latest.version}.`
      : `${parsed.id} is a new service.`;
    return {
      text: `${result.warnings.length ? `Valid, with warnings:\n${lines(result.warnings)}` : 'Valid.'}\n${diff}`,
      data: { valid: true, warnings: result.warnings, changes, newService: !before },
    };
  },
});

const riskOf = (definition: Definition | undefined) =>
  JSON.stringify({
    riskClass: definition?.spec?.riskClass,
    riskConfirmation: definition?.spec?.riskConfirmation,
  });

const pathOf = (change: string) => change.slice(0, change.indexOf(': '));

const baseOf = async (
  client: GenkiClient,
  id: string,
  latest: Published,
  testutgave: Testutgave,
) =>
  !testutgave.baseVersion || testutgave.baseVersion === latest.version
    ? latest
    : client.request<Published>(
        'GET',
        `${servicePath(client, id)}/versions/${testutgave.baseVersion}`,
      );

const undoneBy = (
  base: Pick<Published, 'definition' | 'files'>,
  testutgave: Testutgave,
  next: Pick<Testutgave, 'definition' | 'files'>,
) => {
  const pending = new Set(
    changedPaths(
      { definition: base.definition, files: base.files },
      { definition: testutgave.definition, files: testutgave.files },
      Infinity,
    ).map(pathOf),
  );
  return changedPaths(
    { definition: testutgave.definition, files: testutgave.files },
    { definition: next.definition, files: next.files },
    Infinity,
  ).filter((c) => pending.has(pathOf(c)));
};

const inUseVersion = async (client: GenkiClient, id: string, latest: number) => {
  const listed = await client
    .request<{ environments: { name: string; version: number | null }[] }>(
      'GET',
      `${tenantPath(client.tenant)}/services/${segment(id)}/environments`,
    )
    .catch(() => undefined);
  return listed?.environments.find((e) => e.name === 'prod')?.version ?? latest;
};

const publishDefinition = tool({
  name: 'publish_definition',
  title: 'Save a definition to the testutgave',
  description:
    "Save a definition into the service's testutgave, after validating it. The testutgave is the service's unpublished draft, the same one a person edits and publishes in the portal; users keep the version in use («I bruk») until a person publishes it there, so this tool never changes what users have. Refused when it would undo unpublished changes already in the testutgave: read it with get_service and testutgave: true, and change that. Only when the person has asked for this change. Needs a reason that says what changed and why; it is shown in Logg, marked as made through a coding agent. A new service (newService: true) is published as version 1, since nobody uses it yet. A new service with a risk class above minimal, or a change to riskClass or riskConfirmation, must be confirmed by a person in the portal: this tool refuses it and gives the link.",
  kind: 'write',
  args: z.strictObject({
    yaml: z.string().min(1).describe('The whole definition as YAML'),
    files: fileArgs,
    reason: z.string().describe('What changed and why, at least 10 characters'),
    newService: z
      .boolean()
      .optional()
      .describe(
        'true for a new service, as from new_service_template: publishes only a version 1, and is refused when another service, archived ones too, has metadata.id. Leave out to save into the testutgave of a service',
      ),
  }),
  run: async ({ client }, { yaml, files, reason, newService }) => {
    if (reason.replaceAll(viaAgent, '').trim().length < minimumReason)
      return fail(
        `A reason of at least ${minimumReason} characters is required: say what changed and why.`,
      );
    const parsed = read(client, yaml);
    if (parsed.error) return parsed.error;
    if (parsed.definition.kind === 'Block')
      return fail('publish_definition takes services only. Save a design element with save_block.');
    const before = await published(client, parsed.id);
    const link = portalLink(client, parsed.id);
    if (newService && before)
      return fail(
        `Not published: the service ${parsed.id} already exists. Give the new service another metadata.id.`,
      );
    const toTestutgave = before !== undefined && parsed.definition.kind === 'Service';
    const testutgave = toTestutgave ? await testutgaveOf(client, parsed.id) : null;
    const current = testutgave ?? before?.latest;
    const risky = current
      ? riskOf(current.definition) !== riskOf(parsed.definition)
      : parsed.definition.spec?.riskClass !== 'minimal' ||
        parsed.definition.spec?.riskConfirmation !== undefined;
    if (risky)
      return fail(
        `Not ${toTestutgave ? 'saved' : 'published'}: the risk class or its confirmation is new or changed, and a person must confirm it in the portal${link ? `: ${link}` : ''}. Leave riskClass and riskConfirmation as they are, or ask the person to make the change there.`,
      );
    const checked = await validate(client, yaml, files);
    if (!checked.valid)
      return fail(
        `Not ${toTestutgave ? 'saved' : 'published'}, the definition is not valid:\n${await describeInvalid(client, checked.errors)}`,
        { errors: checked.errors },
      );
    try {
      if (before && toTestutgave) {
        const next = { definition: parsed.definition, files: files ?? {} };
        const undone = testutgave
          ? undoneBy(await baseOf(client, parsed.id, before.latest, testutgave), testutgave, next)
          : [];
        if (undone.length)
          return fail(
            `Not saved: the testutgave of ${parsed.id} has unpublished changes this definition would undo:\n${untrusted(
              undone
                .slice(0, 40)
                .map((c) => `- ${c}`)
                .join('\n'),
            )}\nRead it with get_service and testutgave: true, make your change on that, and save again.`,
            { undone },
          );
        const saved = await client.request<Testutgave>(
          'PUT',
          `${tenantPath(client.tenant)}/services/${segment(parsed.id)}/draft`,
          {
            body: {
              definition: parsed.definition,
              files: next.files,
              ...(testutgave
                ? { revision: testutgave.revision }
                : { baseVersion: before.latest.version }),
            },
            reason: markedReason(reason),
          },
        );
        const changes = changedPaths(current?.definition, parsed.definition);
        const inUse = await inUseVersion(client, parsed.id, before.latest.version);
        const publishLink = portalLink(client, parsed.id, 'setup/publish');
        return {
          text: `Saved to the testutgave of ${parsed.id}, its unpublished draft. Users keep version ${inUse} («I bruk») until a person publishes the testutgave in the portal${publishLink ? `: ${publishLink}` : ''}.${changes.length ? `\nChanged:\n${untrusted(changes.map((c) => `- ${c}`).join('\n'))}` : '\nNothing changed in the testutgave.'}`,
          data: {
            id: parsed.id,
            savedTo: 'testutgave',
            revision: saved.revision,
            inUse,
            changes,
          },
        };
      }
      const result = await client.request<{ id: string; version: number }>('POST', '/definitions', {
        body: { ...definitionBody(yaml, files), ...(newService ? { newService } : {}) },
        reason: markedReason(reason),
      });
      const changes = before ? changedPaths(before.latest.definition, parsed.definition) : [];
      return {
        text: `Published ${result.id} version ${result.version}.${changes.length ? `\nChanged:\n${untrusted(changes.map((c) => `- ${c}`).join('\n'))}` : ''}${link ? `\n${link}` : ''}`,
        data: { id: result.id, version: result.version, changes },
      };
    } catch (error) {
      if (error instanceof GenkiError)
        return fail(
          `Not ${toTestutgave ? 'saved' : 'published'}:\n${messageOf(error)}${link ? `\nA person can look at it in the portal: ${link}` : ''}`,
          { status: error.status },
        );
      throw error;
    }
  },
});

const setupArgs = z.strictObject({
  yaml: z
    .string()
    .min(1)
    .optional()
    .describe(
      'An unsaved definition to try, as YAML; nothing is saved. Leave out to run a published version',
    ),
  files: fileArgs,
  version: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('A published version; the latest when left out. Ignored with yaml'),
  variant: z.string().min(1).optional().describe('A variant id; default when left out'),
  model: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Run on this model instead of the service model. local/echo is free but answers in a local setup only; on a deployed genki pick one of list_models, which gives each price',
    ),
});

type SetupArgs = z.infer<typeof setupArgs>;

const mediaTypes: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.html': 'text/html',
  '.csv': 'text/csv',
  '.json': 'application/json',
};

const maxDocument = 10 * 1024 * 1024;

const fileInput = async (path: string, root: string) => {
  const { real, data } = await readLocalFile(path, root, maxDocument, 'documentPath', '10 MB');
  return {
    name: basename(real),
    mediaType: mediaTypes[extname(real).toLowerCase()] ?? 'application/octet-stream',
    data: data.toString('base64'),
  };
};

const summaryOf = (label: string, r: PlaygroundResult) =>
  [
    `${label}:`,
    untrusted(
      [
        r.noAnswer ? '(no answer)' : r.fields ? stringify(r.fields) : (r.text ?? ''),
        r.clarification
          ? `Asks back: ${r.clarification.question} (${r.clarification.options.join(' / ')})`
          : '',
        `Sources: ${r.sources.map((s) => s.title ?? s.url ?? '?').join('; ') || 'none'}`,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    `Steps: ${r.steps.length}, tokens in/out: ${r.tokensIn}/${r.tokensOut}, cost: ${r.costNok} kr, time: ${r.timeMs} ms, data processed: ${r.dataLocation ?? 'unknown'}, run: ${r.runId}`,
  ].join('\n');

const runPlayground = tool({
  name: 'run_playground',
  title: 'Try a service in the playground',
  description:
    'Ask a service a question in the playground, on a published version or on an unsaved definition (yaml), optionally next to a second setup of the same service (compareWith: {} runs the published version). Returns the answer, sources, steps, tokens, cost and time; read a run back with get_run. Each run calls a model and costs money, within a budget for the session.',
  kind: 'paid',
  args: setupArgs.extend({
    service: z.string().min(1).describe('The service id'),
    question: z.string().min(1).describe('What a user would ask or send'),
    documentPath: z
      .string()
      .min(1)
      .optional()
      .describe(
        'A file under the folder the server was started in (not a hidden file), sent as the input document, for services that read a document',
      ),
    output: z
      .enum(['text', 'fields'])
      .optional()
      .describe('fields for services that extract fields; text otherwise'),
    compareWith: setupArgs.optional().describe('A second setup of the same service to compare'),
  }),
  run: async (
    { client, spend, documentRoot },
    { service, question, documentPath, output, compareWith, ...setup },
  ) => {
    if (spend.spentNok >= spend.budgetNok)
      return fail(
        `The playground budget for this session (${spend.budgetNok} kr) is used up. Ask the person before spending more; they can raise GENKI_PLAYGROUND_BUDGET_NOK and restart the server.`,
      );
    const setupOf = async (
      args: SetupArgs,
    ): Promise<{ setup: Record<string, unknown> } | { error: ToolOutput }> => {
      const variant = args.variant ? { variant: args.variant } : {};
      const model = args.model ? { model: args.model } : {};
      const shape = output ?? 'text';
      if (args.yaml) {
        const parsed = read(client, args.yaml);
        if (parsed.error) return { error: parsed.error };
        if (parsed.id !== service)
          return { error: fail(`The yaml is service ${parsed.id}, not ${service}.`) };
        const checked = await validate(client, args.yaml, args.files);
        if (!checked.valid)
          return {
            error: fail(
              `Not run, the yaml is not valid:\n${await describeInvalid(client, checked.errors)}`,
            ),
          };
        return {
          setup: {
            service: {
              id: service,
              version: 'draft',
              definition: args.yaml,
              ...(args.files ? { files: args.files } : {}),
              ...variant,
            },
            ...model,
            output: shape,
          },
        };
      }
      const version = args.version ?? (await published(client, service))?.latest.version;
      if (version === undefined)
        return { error: fail(`There is no published ${service}; send it as yaml.`) };
      return { setup: { service: { id: service, version, ...variant }, ...model, output: shape } };
    };
    const first = await setupOf(setup);
    if ('error' in first) return first.error;
    const second = compareWith ? await setupOf(compareWith) : undefined;
    if (second && 'error' in second) return second.error;
    const input = documentPath
      ? { file: await fileInput(documentPath, documentRoot ?? process.cwd()) }
      : { text: question };
    const result = await client.request<PlaygroundResult & { compare?: PlaygroundResult }>(
      'POST',
      `${tenantPath(client.tenant)}/playground/runs`,
      {
        body: {
          setup: first.setup,
          ...(second ? { compareWith: second.setup } : {}),
          input,
        },
      },
    );
    charge(spend, result.costNok);
    if (result.compare) charge(spend, result.compare.costNok);
    return {
      text: [
        summaryOf('Setup', result),
        ...(result.compare ? [summaryOf('Compared with', result.compare)] : []),
        `Spent this session: ${spend.spentNok.toFixed(2)} of ${spend.budgetNok} kr.`,
      ].join('\n\n'),
      data: { ...result, spentNok: spend.spentNok, budgetNok: spend.budgetNok },
    };
  },
});

const seconds = (from: string, to: string | null) =>
  to ? `${Math.round((Date.parse(to) - Date.parse(from)) / 100) / 10} s` : 'still running';

const erasureReasons: Record<Erasure['reason'], string> = {
  'conversation-deleted': ' because the conversation was deleted',
  retention: ' after the retention period',
  erased: '',
};

const erasureText = (e: Erasure) =>
  `Content erased${e.at ? ` at ${e.at}` : ''}${erasureReasons[e.reason]}`;

const listRuns = tool({
  name: 'list_runs',
  title: 'List runs',
  description:
    'List recent service runs or playground runs, newest first, with time, tokens, cost, who started them and the start of the input. The service filter works for service runs only.',
  kind: 'read',
  args: z.strictObject({
    origin: z.enum(['service', 'playground']).default('service'),
    service: z.string().min(1).optional().describe('Only runs of this service id'),
    status: z
      .enum(['queued', 'running', 'interrupted', 'completed', 'failed', 'cancelled'])
      .optional(),
    limit: z.number().int().min(1).max(100).default(20),
  }),
  run: async ({ client }, { origin, service, status, limit }) => {
    if (origin === 'playground' && service)
      return fail(
        'The service filter works for service runs only; leave it out for playground runs.',
      );
    const { data } = await client.request<{ data: TaskRow[] }>(
      'GET',
      `${tenantPath(client.tenant)}/tasks`,
      { query: { ...(origin === 'playground' ? { origin } : {}), service, status, limit } },
    );
    if (!data.length) return { text: 'No runs.', data: { runs: [] } };
    const text = data
      .map((t) => {
        const usage = t.usage
          ? `, ${t.usage.inputTokens + t.usage.outputTokens} tokens, ${t.usage.costMicroNok === null ? 'not priced' : `${(t.usage.costMicroNok / 1e6).toFixed(3)} kr`}`
          : '';
        const who = t.actor ? `, by ${t.actor.kind}${t.actor.name ? ` ${t.actor.name}` : ''}` : '';
        const excerpt = t.erasure
          ? `, ${erasureText(t.erasure)}`
          : t.excerpt
            ? `, input: ${short(t.excerpt, 80)}`
            : '';
        return `- ${t.id}: ${t.serviceName ?? t.service}, ${t.status}, ${t.createdAt}, ${seconds(t.createdAt, t.endedAt)}${usage}${who}${excerpt}`;
      })
      .join('\n');
    return { text: untrusted(text), data: { runs: data } };
  },
});

const compactBlock = (b: TimelineBlock) => {
  const label = b.label ? `${b.label}: ` : '';
  if (b.text) return `    ${b.kind} ${label}${short(b.text, 300)}`;
  if (b.items)
    return `    ${b.kind} ${label}${b.items
      .slice(0, 5)
      .map((i) => (Array.isArray(i) ? `${i[0]} ${i[1]}` : i))
      .join('; ')}${b.items.length > 5 ? `; and ${b.items.length - 5} more` : ''}`;
  if (b.rows)
    return `    ${b.kind} ${label}${b.rows
      .slice(0, 5)
      .map(([k, v]) => `${k}=${short(v, 60)}`)
      .join(', ')}`;
  if (b.sources) return `    ${b.kind} ${label}${b.sources.slice(0, 5).join('; ')}`;
  return undefined;
};

const chunkText = (c: ReadChunk) =>
  `${c.id} (${[
    c.title ?? c.document,
    c.position === undefined ? undefined : `position ${c.position}`,
    c.page === undefined ? undefined : `page ${c.page}`,
  ]
    .filter(Boolean)
    .join(', ')})`;

const compactReads = (s: TimelineStep) => {
  const chunks = (s.reads ?? []).flatMap((r) => r.chunks);
  if (!chunks.length) return undefined;
  return `    read ${chunks.slice(0, 20).map(chunkText).join('; ')}${chunks.length > 20 ? `; and ${chunks.length - 20} more` : ''}`;
};

const compactTimeline = (t: Timeline, first = 1) => {
  const cost =
    t.costMicroNok === null || t.priced === false
      ? 'not fully priced'
      : t.costMicroNok === undefined
        ? 'unknown'
        : `${(t.costMicroNok / 1e6).toFixed(3)} kr`;
  const head = `${t.serviceName ?? t.service}, ${t.status}, started ${t.startedAt}, ${t.durationSeconds} s, tokens in/out ${t.inputTokens ?? '?'}/${t.outputTokens ?? '?'}, cost ${cost}`;
  const steps = t.steps.map((s, i) => {
    const flags = [s.state, s.warning ? 'warning' : undefined].filter(Boolean).join(', ');
    const detail = [
      s.durationSeconds !== undefined ? `${s.durationSeconds} s` : undefined,
      s.model,
      s.tokens ? `${s.tokens} tokens` : undefined,
    ]
      .filter(Boolean)
      .join(', ');
    const blocks = [...s.blocks.map(compactBlock), compactReads(s)].filter(Boolean).join('\n');
    return `${first + i}. ${s.type}${flags ? ` [${flags}]` : ''}: ${s.title}${detail ? ` (${detail})` : ''}. ${s.summary}${blocks ? `\n${blocks}` : ''}`;
  });
  const erased = t.erasure
    ? `\n${erasureText(t.erasure)}: input, steps and answer are gone; status, time, tokens and cost remain.`
    : '';
  const omitted = t.omittedSteps ? `\n${t.omittedSteps} steps left out by types, from or to.` : '';
  return `${head}${erased}\n${steps.join('\n')}${omitted}`;
};

const stepRange = (t: Timeline, from = 1, to = t.steps.length): Timeline => {
  const steps = t.steps.slice(from - 1, to);
  return { ...t, steps, omittedSteps: (t.omittedSteps ?? 0) + t.steps.length - steps.length };
};

const reasonOf = (result: PromiseSettledResult<unknown>) =>
  result.status === 'rejected' ? messageOf(result.reason) : '';

export const fullRunLimit = 60_000;
const hitsShown = 20;

const fewerHits = (step: TimelineStep): TimelineStep => {
  const raw = (step.raw ?? {}) as { retrieval?: { hits?: unknown } };
  const hits = raw.retrieval?.hits;
  if (!Array.isArray(hits) || hits.length <= hitsShown) return step;
  return {
    ...step,
    raw: {
      ...raw,
      retrieval: {
        ...raw.retrieval,
        hits: hits.slice(0, hitsShown),
        hitsOmitted: hits.length - hitsShown,
      },
    },
  };
};

export const fullRun = (timeline: Timeline, allHits = false, first = 1) => {
  const steps = allHits ? timeline.steps : timeline.steps.map(fewerHits);
  const kept: TimelineStep[] = [];
  const size = (list: TimelineStep[], omitted: number) =>
    JSON.stringify({ ...timeline, steps: list, omittedSteps: omitted }, null, 1).length;
  for (const step of steps) {
    if (size([...kept, step], steps.length - kept.length - 1) > fullRunLimit) break;
    kept.push(step);
  }
  const cut = steps.length - kept.length;
  const omitted = (timeline.omittedSteps ?? 0) + cut;
  const json = JSON.stringify(
    { ...timeline, steps: kept, ...(omitted ? { omittedSteps: omitted } : {}) },
    null,
    1,
  );
  return cut
    ? `${json}\n${cut} steps after step ${first + kept.length - 1} were left out to stay under ${fullRunLimit} characters; ask again with from, to or types.`
    : json;
};

const getRun = tool({
  name: 'get_run',
  title: 'Read a run and its timeline',
  description:
    'Read one service or playground run with its timeline: each step, what it did, model, tokens, time and warnings, and for read steps which chunks were read (id, document, position, page). Compact by default. full: true gives the steps as valid JSON, at most 60,000 characters, and says how many steps it left out; search steps keep their top 20 hits unless allHits is true. Narrow it with types (for example ["read", "model"]) and from/to, step numbers counted after the types filter.',
  kind: 'read',
  args: z.strictObject({
    id: z.string().min(1).describe('The run id from list_runs or run_playground'),
    full: z.boolean().optional(),
    types: z
      .array(z.string().min(1))
      .optional()
      .describe('Only steps of these types, for example ["read", "model"]'),
    from: z.number().int().min(1).optional().describe('First step number to return'),
    to: z.number().int().min(1).optional().describe('Last step number to return'),
    allHits: z.boolean().optional().describe('With full: true, every hit of each search step'),
  }),
  run: async ({ client }, { id, full, types, from, to, allHits }) => {
    const path = `${tenantPath(client.tenant)}/tasks/${segment(id)}`;
    const [run, timeline] = await Promise.allSettled([
      client.request<Record<string, unknown>>('GET', path),
      client.request<Timeline>(
        'GET',
        `${path}/timeline`,
        types?.length ? { query: { types: types.join(',') } } : undefined,
      ),
    ]);
    if (run.status === 'rejected' && timeline.status === 'rejected') return fail(reasonOf(run));
    const whole = timeline.status === 'fulfilled' ? timeline.value : undefined;
    const found = whole && (from || to) ? stepRange(whole, from, to) : whole;
    const summary = run.status === 'fulfilled' ? run.value : undefined;
    const body = found
      ? full
        ? fullRun(found, allHits, from ?? 1)
        : compactTimeline(found, from ?? 1)
      : `The timeline is not available: ${reasonOf(timeline)}\n${JSON.stringify(summary, null, 1)}`;
    return {
      text: untrusted(body),
      data: { run: summary ?? null, timeline: found ?? null },
    };
  },
});

interface Hit {
  chunkId?: string;
  document?: string;
  title?: string;
}

interface Attribution {
  searches: { queries: string[]; hits: Hit[]; displayed: Hit[] }[];
  pool: Hit[];
  read: Hit[];
}

export const diagnose = (timeline: Timeline, attribution?: Attribution) => {
  const findings: string[] = [];
  const cancelled = timeline.status === 'cancelled';
  const waiting = timeline.status === 'interrupted';
  if (cancelled)
    findings.push(
      `Cancelled after ${timeline.durationSeconds} s: the person or the client stopped it, so the steps after that did not run.`,
    );
  if (waiting)
    findings.push(
      'Waiting for a person to answer an approval or a question; it goes on when they do.',
    );
  const failed =
    timeline.steps.find((s) => s.type === 'error' && s.state === 'failed') ??
    (timeline.status === 'completed'
      ? undefined
      : timeline.steps.find((s) => s.state === 'failed'));
  if (timeline.status === 'failed' || (failed && !cancelled)) {
    const quoted = failed?.blocks.find((b) => b.kind === 'quote')?.text;
    const error =
      failed?.blocks.find((b) => b.kind === 'error')?.text ??
      ([failed?.summary, quoted].filter(Boolean).join(' ') || undefined);
    findings.push(
      `Failed${failed ? ` at step "${failed.title}"` : ''}${error ? `: ${short(error, 300)}` : ''}.`,
    );
  }
  const searched = timeline.steps.some(
    (s) => s.type === 'search' || s.type === 'read' || (s.reads?.length ?? 0) > 0,
  );
  if (
    timeline.status === 'completed' &&
    !searched &&
    timeline.steps.some((s) => s.iteration !== undefined)
  )
    findings.push(
      'No search: the agent answered without searching or reading, from the conversation or the model alone.',
    );
  if (attribution && !cancelled && !waiting) {
    if (attribution.searches.length && attribution.pool.length === 0)
      findings.push(
        `Retrieval miss: ${attribution.searches.length} searches found nothing. Check the datasets, filters and the search queries: ${attribution.searches
          .flatMap((s) => s.queries)
          .slice(0, 4)
          .join('; ')}.`,
      );
    else if (attribution.pool.length && attribution.read.length === 0)
      findings.push(
        `Reading gap: ${attribution.pool.length} chunks were found but none was read before answering.`,
      );
    else if (attribution.pool.length)
      findings.push(
        `Retrieval: ${attribution.pool.length} chunks found, ${attribution.read.length} read.`,
      );
  }
  const flagged = timeline.steps.filter(
    (s) => s.warning || s.state === 'partial' || s.state === 'skipped',
  );
  for (const s of flagged)
    findings.push(
      `Warning at "${s.title}"${s.state ? ` (${s.state})` : ''}: ${short(s.summary, 200)}`,
    );
  const timed = timeline.steps.filter((s) => (s.durationSeconds ?? 0) > 0);
  const slowest = [...timed].sort((a, b) => (b.durationSeconds ?? 0) - (a.durationSeconds ?? 0))[0];
  if (slowest && timeline.durationSeconds > 0) {
    const share = Math.round(((slowest.durationSeconds ?? 0) / timeline.durationSeconds) * 100);
    if (share >= 40)
      findings.push(
        `Time: "${slowest.title}" took ${slowest.durationSeconds} s of ${timeline.durationSeconds} s (${share} %).`,
      );
  }
  if (timeline.erasure)
    findings.push(
      `${erasureText(timeline.erasure)}, so only status, time, tokens and cost can be read.`,
    );
  const answer = timeline.steps.find((s) => s.blocks.some((b) => b.kind === 'answer'));
  if (timeline.status === 'completed' && !answer && !timeline.erasure)
    findings.push('No answer block in the timeline: the service may have given no answer.');
  if (timeline.priced === false || timeline.costMicroNok === null)
    findings.push('Cost is incomplete: a model in this run has no price.');
  return findings;
};

const explainRun = tool({
  name: 'explain_run',
  title: 'Explain a run',
  description:
    'Diagnose a run from its timeline: whether, where and why it failed or was cancelled, whether it searched at all, whether search found nothing or found sources it never read, which steps warned, and where the time went. Uses the search attribution too when the person may see it. Read get_run for the details behind each finding.',
  kind: 'read',
  args: z.strictObject({
    id: z.string().min(1).describe('The run id from list_runs or run_playground'),
  }),
  run: async ({ client }, { id }) => {
    const base = tenantPath(client.tenant);
    const [timeline, attribution] = await Promise.allSettled([
      client.request<Timeline>('GET', `${base}/tasks/${segment(id)}/timeline`),
      client.request<Attribution>('GET', `${base}/diagnostics/tasks/${segment(id)}/attribution`),
    ]);
    if (timeline.status === 'rejected') return fail(reasonOf(timeline));
    const found = attribution.status === 'fulfilled' ? attribution.value : undefined;
    const findings = diagnose(timeline.value, found);
    const head = `${timeline.value.serviceName ?? timeline.value.service}, ${timeline.value.status}, ${timeline.value.durationSeconds} s.`;
    return {
      text: untrusted(
        `${head}\n${findings.length ? findings.map((f) => `- ${f}`).join('\n') : '- Nothing stands out in the timeline.'}${found ? '' : '\n(Search attribution was not available to you, so retrieval was judged from the timeline only.)'}`,
      ),
      data: { findings, attribution: found ? 'used' : 'not available' },
    };
  },
});

interface TestSet {
  id: string;
  name: string;
  cases: number;
}

interface EvalRun {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  version: number | 'draft';
  score: number | null;
  passed: number;
  total: number;
  cost: number | null;
  error?: string;
  cases?: { caseId: string; input: string; pass: boolean; reason?: string }[];
}

const choose = (n: number, k: number) => {
  let result = 1;
  for (let i = 1; i <= k; i += 1) result = (result * (n - k + i)) / i;
  return result;
};

export const mcnemar = (improved: number, regressed: number) => {
  const n = improved + regressed;
  if (n === 0) return 1;
  let tail = 0;
  for (let k = 0; k <= Math.min(improved, regressed); k += 1) tail += choose(n, k);
  return Math.min(1, (2 * tail) / 2 ** n);
};

export const compareRuns = (draft: EvalRun, published: EvalRun) => {
  const before = new Map((published.cases ?? []).map((c) => [c.caseId, c]));
  const pairs = (draft.cases ?? []).flatMap((c) => {
    const old = before.get(c.caseId);
    return old
      ? [{ id: c.caseId, input: c.input, before: old.pass, after: c.pass, reason: c.reason }]
      : [];
  });
  const improved = pairs.filter((p) => !p.before && p.after);
  const regressed = pairs.filter((p) => p.before && !p.after);
  const p = mcnemar(improved.length, regressed.length);
  const verdict =
    improved.length + regressed.length === 0
      ? 'no difference: every case scored the same'
      : p < 0.05
        ? improved.length > regressed.length
          ? 'better'
          : 'worse'
        : 'no detectable difference';
  return { verdict, p, cases: pairs.length, improved, regressed };
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const evaluateChange = tool({
  name: 'evaluate_change',
  title: 'Evaluate a change on the test set',
  description:
    "Run the service's test set on an unsaved definition and on the published version, then compare case by case: which cases a change fixed or broke, and whether the difference is more than chance (exact McNemar test). Nothing is saved. Costs money: every case runs the service, and judged cases run a judge model. Waits up to waitSeconds; if the runs are not done, call again with runs to read them.",
  kind: 'paid',
  args: z.strictObject({
    service: z.string().min(1).describe('The service id'),
    yaml: z.string().min(1).optional().describe('The changed definition as YAML'),
    files: fileArgs,
    testSet: z
      .string()
      .min(1)
      .optional()
      .describe("A test set id; the service's only one when left out"),
    split: z.enum(['open', 'locked']).optional().describe('Only open or only locked cases'),
    runs: z
      .strictObject({ draft: z.string().min(1), published: z.string().min(1) })
      .optional()
      .describe('Read runs started earlier instead of starting new ones'),
    waitSeconds: z.number().int().min(0).max(300).default(120),
  }),
  run: async ({ client, spend }, { service, yaml, files, testSet, split, runs, waitSeconds }) => {
    const base = tenantPath(client.tenant);
    let ids = runs;
    if (!ids) {
      if (!yaml) return fail('Send the changed definition as yaml, or runs to read earlier runs.');
      if (spend.spentNok >= spend.budgetNok)
        return fail(
          `The budget for this session (${spend.budgetNok} kr) is used up. Ask the person before spending more.`,
        );
      if (spend.unchargedRuns?.size)
        return fail(
          `Evaluations started earlier have not been read to the end, so their cost is not counted yet: ${[...spend.unchargedRuns].join(', ')}. Call evaluate_change with runs first.`,
        );
      const parsed = read(client, yaml);
      if (parsed.error) return parsed.error;
      if (parsed.id !== service) return fail(`The yaml is service ${parsed.id}, not ${service}.`);
      const checked = await validate(client, yaml, files);
      if (!checked.valid)
        return fail(
          `Not run, the yaml is not valid:\n${await describeInvalid(client, checked.errors)}`,
        );
      const { data: sets } = await client.request<{ data: TestSet[] }>(
        'GET',
        `${base}/services/${segment(service)}/test-sets`,
      );
      const set = testSet ?? (sets.length === 1 ? sets[0]?.id : undefined);
      if (!set)
        return fail(
          sets.length
            ? `Choose a testSet: ${sets.map((s) => `${s.id} (${s.cases} cases)`).join(', ')}`
            : `${service} has no test set. Add one in the portal under Kvalitet, or turn failed runs into test cases.`,
        );
      const start = (body: Record<string, unknown>) =>
        client.request<{ id: string }>('POST', `${base}/services/${segment(service)}/eval-runs`, {
          body: { testSet: set, ...(split ? { split } : {}), ...body },
        });
      const started = await Promise.allSettled([
        start({ version: 'draft', definition: parsed.definition, ...(files ? { files } : {}) }),
        start({}),
      ]);
      spend.unchargedRuns ??= new Set();
      for (const s of started) if (s.status === 'fulfilled') spend.unchargedRuns.add(s.value.id);
      const [draft, published] = started;
      if (draft.status === 'rejected') throw draft.reason;
      if (published.status === 'rejected') throw published.reason;
      ids = { draft: draft.value.id, published: published.value.id };
    }
    const readRun = (id: string) =>
      client.request<EvalRun>('GET', `${base}/eval-runs/${segment(id)}`);
    const done = (r: EvalRun) => r.status === 'succeeded' || r.status === 'failed';
    const deadline = Date.now() + waitSeconds * 1000;
    let [draft, published] = await Promise.all([readRun(ids.draft), readRun(ids.published)]);
    while (!(done(draft) && done(published)) && Date.now() < deadline) {
      await sleep(2000);
      [draft, published] = await Promise.all([readRun(ids.draft), readRun(ids.published)]);
    }
    if (!(done(draft) && done(published)))
      return {
        text: `Still running (change: ${draft.status}, published: ${published.status}). Call evaluate_change again with runs: { draft: "${ids.draft}", published: "${ids.published}" }.`,
        data: { runs: ids, done: false },
      };
    const costNok = ((draft.cost ?? 0) + (published.cost ?? 0)) / 1e6;
    for (const run of [draft, published])
      if (spend.unchargedRuns?.delete(run.id))
        charge(spend, typeof run.cost === 'number' ? run.cost / 1e6 : undefined);
    if (draft.status === 'failed' || published.status === 'failed')
      return fail(
        `An evaluation failed:\n${untrusted(draft.error ?? published.error ?? 'no reason given')}`,
        {
          runs: ids,
        },
      );
    const result = compareRuns(draft, published);
    const list = (items: typeof result.improved) =>
      items
        .map(
          (c) =>
            `  - ${c.id}: ${short(c.input, 100)}${c.reason ? ` (${short(c.reason, 120)})` : ''}`,
        )
        .join('\n');
    return {
      text: [
        `Verdict: ${result.verdict} (${result.cases} cases compared, p = ${result.p.toFixed(3)}).`,
        `Change: ${draft.passed}/${draft.total} passed, score ${draft.score ?? '-'}. Published version ${published.version}: ${published.passed}/${published.total} passed, score ${published.score ?? '-'}.`,
        result.improved.length
          ? `Fixed by the change:\n${untrusted(list(result.improved))}`
          : 'Fixed by the change: none.',
        result.regressed.length
          ? `Broken by the change:\n${untrusted(list(result.regressed))}`
          : 'Broken by the change: none.',
        `Cost: ${costNok.toFixed(2)} kr. The publish gates still decide what may be published.`,
      ].join('\n'),
      data: {
        runs: ids,
        verdict: result.verdict,
        p: result.p,
        draft: { passed: draft.passed, total: draft.total, score: draft.score },
        published: {
          version: published.version,
          passed: published.passed,
          total: published.total,
          score: published.score,
        },
        improved: result.improved.map((c) => c.id),
        regressed: result.regressed.map((c) => c.id),
        costNok,
      },
    };
  },
});

interface SearchHit {
  id: string;
  document?: string;
  title?: string;
  url?: string;
  position?: number;
  page?: number;
  pageEnd?: number;
  score: number;
  text: string;
  fields: Record<string, unknown>;
}

type SearchAnswer = {
  dataset: string;
  profile: string;
  filters: Record<string, unknown>;
  limit: number;
  found?: number;
  warning?: string;
  tookMs: number;
  hits: SearchHit[];
};

/** A dataset id such as digdir/kudos: each part a valid segment, the slash kept encoded. */
const datasetSegment = (id: string) => id.split('/').map(segment).join('%2F');

const placeOf = (hit: SearchHit) =>
  [
    hit.position === undefined ? undefined : `chunk ${hit.position}`,
    hit.page === undefined
      ? undefined
      : hit.pageEnd === undefined
        ? `page ${hit.page}`
        : `pages ${hit.page}-${hit.pageEnd}`,
  ]
    .filter(Boolean)
    .join(', ');

const giveContentReason = tool({
  name: 'give_content_reason',
  title: "Give today's content reason for an organisation",
  description:
    "Operators only: give the reason for reading an organisation's content (runs, timelines, documents, test cases) today. It holds for you and that organisation until the day ends in Europe/Oslo. The reason, and every content read after it, is logged in the organisation's own log, which the organisation sees. Give it only when the person has said why they need the content, in their words; never make one up. Reads that answer content-reason-required work after this.",
  kind: 'write',
  args: z.strictObject({
    tenant: z
      .string()
      .regex(/^\d{9}$/)
      .optional()
      .describe("The organisation number; the server's organisation when left out"),
    reason: z.string().describe('Why the person needs the content, at least 10 characters'),
  }),
  run: async ({ client }, { tenant, reason }) => {
    if (reason.trim().length < minimumReason)
      return fail(`A reason of at least ${minimumReason} characters is required.`);
    const org = tenant ?? client.tenant;
    const given = await client.request<{ day: string; expiresAt: string }>(
      'POST',
      `/operator/tenants/${segment(org)}/content-reason`,
      { body: { reason: reason.trim() } },
    );
    return {
      text: `Content reason given for ${org} until ${given.expiresAt}. It is in the organisation's log.`,
      data: { tenant: org, ...given },
    };
  },
});

interface MemberName {
  id: string;
  name: string;
  addedBy: string;
  addedAt: string;
  reason: string;
  bound: boolean;
  boundAt?: string;
}

const memberNameLine = (n: MemberName) =>
  `${n.name} (id ${n.id}), added by ${n.addedBy} at ${n.addedAt}: ${n.reason}; ${n.bound ? `bound to a login at ${n.boundAt ?? 'an unknown time'}` : 'not bound yet'}`;

const listMemberNames = tool({
  name: 'list_member_names',
  title: 'List the names whose BankID or MinID login gets member rights',
  description:
    "Operators only: the full names on genki's name list. In the test tier, a BankID or MinID login through the portal or console whose full name is on the list gets member rights in the platform organisation, never operator rights. The first login with a name binds the entry to that person; another person with the same name is refused.",
  kind: 'read',
  args: z.strictObject({}),
  run: async ({ client }) => {
    const { data } = await client.request<{ data: MemberName[] }>('GET', '/operator/member-names');
    return {
      text: data.length
        ? untrusted(data.map(memberNameLine).join('\n'))
        : 'The name list is empty: no BankID or MinID login gets rights by name.',
      data: { names: data },
    };
  },
});

const addMemberName = tool({
  name: 'add_member_name',
  title: 'Put a full name on the name list',
  description:
    'Operators only: give the BankID or MinID login with this full name member rights in the test tier from its next login, never operator rights. Use the full name as in the national population register, at least two words. The first login with the name binds the entry to that person. Give the reason the person gave, in their words.',
  kind: 'write',
  args: z.strictObject({
    name: z.string().min(1).max(200).describe('The full name, such as Kari Nordmann'),
    reason: z.string().describe('Why this person gets access, at least 10 characters'),
  }),
  run: async ({ client }, { name, reason }) => {
    if (reason.trim().length < minimumReason)
      return fail(`A reason of at least ${minimumReason} characters is required.`);
    const added = await client.request<MemberName>('POST', '/operator/member-names', {
      body: { name },
      reason: markedReason(reason),
    });
    return {
      text: `Added ${added.name} (id ${added.id}). It counts from the next login.`,
      data: { ...added },
    };
  },
});

const removeMemberName = tool({
  name: 'remove_member_name',
  title: 'Take a name off the name list',
  description:
    "Operators only: the next login with this name gets no rights by name. Removing a name and adding it again clears the person it was bound to. Give the entry's id from list_member_names, or the name as it is listed.",
  kind: 'write',
  args: z.strictObject({
    id: z.string().min(1).optional().describe('The id from list_member_names'),
    name: z.string().min(1).optional().describe('The name as it is listed'),
    reason: z.string().describe('Why the name comes off the list, at least 10 characters'),
  }),
  run: async ({ client }, { id, name, reason }) => {
    if (reason.trim().length < minimumReason)
      return fail(`A reason of at least ${minimumReason} characters is required.`);
    let target = id;
    if (!target) {
      if (!name) return fail('Give the id or the name.');
      const wanted = name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('nb');
      const { data } = await client.request<{ data: MemberName[] }>(
        'GET',
        '/operator/member-names',
      );
      target = data.find((n) => n.name.toLocaleLowerCase('nb') === wanted)?.id;
      if (!target) return fail(`No name on the list is ${name}. See list_member_names.`);
    }
    const removed = await client.request<MemberName>(
      'DELETE',
      `/operator/member-names/${segment(target)}`,
      { reason: markedReason(reason) },
    );
    return {
      text: `Removed ${removed.name}. The next login with it gets no rights by name.`,
      data: { ...removed },
    };
  },
});

const searchDataset = tool({
  name: 'search_dataset',
  title: 'Search a dataset',
  description:
    'Search one dataset in this organisation\'s catalogue the way a service run searches it, and see the raw hits: chunk, document, score, page, fields and text. No chat model is called; a vector search embeds the query, which counts against the organisation\'s usage. Use it to check a filter or a query before changing a service. Filters take the shape a run takes, on the dataset\'s declared fields, for example {"owner_orgnr": "991825827"}. A filter that matches nothing gives no hits.',
  kind: 'read',
  args: z.strictObject({
    dataset: z.string().min(1).describe('The dataset id, such as digdir/kudos'),
    query: z.string().min(1).max(2000),
    filters: z.record(z.string(), z.unknown()).optional(),
    profile: z.string().min(1).optional().describe("One of the dataset's search profiles"),
    limit: z.number().int().min(1).max(100).optional().describe('How many hits, 10 by default'),
  }),
  run: async ({ client }, { dataset, ...body }) => {
    const answer = await client.request<SearchAnswer>(
      'POST',
      `${tenantPath(client.tenant)}/datasets/${datasetSegment(dataset)}/search`,
      { body },
    );
    const head = answer.hits.length
      ? `${answer.hits.length}${answer.found === undefined ? '' : ` of ${answer.found}`} hits from ${answer.dataset} (${answer.profile}) in ${answer.tookMs} ms.`
      : `No hits in ${answer.dataset} (${answer.profile}) in ${answer.tookMs} ms.`;
    const filters = Object.keys(answer.filters).length
      ? `\nFilters: ${JSON.stringify(answer.filters)}`
      : '';
    const warning = answer.warning ? `\nWarning: ${answer.warning}` : '';
    const hits = answer.hits
      .map(
        (h, i) =>
          `${i + 1}. ${h.score.toFixed(3)} ${h.title ?? h.document ?? h.id}${placeOf(h) ? `, ${placeOf(h)}` : ''}\n   ${short(h.text, 300)}\n   fields: ${short(h.fields, 300)}`,
      )
      .join('\n');
    return {
      text: `${head}${filters}${warning}${hits ? `\n${untrusted(hits)}` : ''}`,
      data: answer,
    };
  },
});

export const adminTools: Tool[] = [
  listServices,
  getService,
  newServiceTemplate,
  describeStrategy,
  listModels,
  searchDataset,
  validateDefinition,
  publishDefinition,
  runPlayground,
  listRuns,
  getRun,
  explainRun,
  evaluateChange,
  giveContentReason,
  listMemberNames,
  addMemberName,
  removeMemberName,
  ...blockTools,
];

export const toolsFor = (mode: { readOnly: boolean; playground: boolean }) =>
  adminTools.filter(
    (t) => !(mode.readOnly && t.kind === 'write') && !(t.kind === 'paid' && !mode.playground),
  );

export const runTool = async (
  tools: Tool[],
  name: string,
  args: unknown,
  context: ToolContext,
): Promise<ToolOutput> => {
  const found = tools.find((t) => t.name === name);
  if (!found) return fail(`Unknown tool ${name}.`);
  const parsed = found.args.safeParse(args ?? {});
  if (!parsed.success)
    return fail(
      `Invalid arguments:\n${lines(parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })))}`,
    );
  try {
    return await found.run(context, parsed.data as never);
  } catch (error) {
    return fail(messageOf(error));
  }
};
