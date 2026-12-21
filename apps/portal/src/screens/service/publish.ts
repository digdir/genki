import { ApiError, type ApiClient } from '../../api';
import { residencyName } from '../../data/services';
import { translator, type PlainKey, type T } from '../../i18n';
import type { PublishedDefinition, PublishResult } from '../../types';
import { mediaKind } from '../../data/unmasked-input';
import { sameValue } from '../services/setup-diff';
import { problemErrors } from './definition';

export type PublishProblem = { path: string; message: string };

export type PublishOutcome =
  | { ok: true; published: PublishResult }
  | {
      ok: false;
      errors: PublishProblem[];
      refusedByGates: boolean;
      outdated?: true;
      archivedId?: string;
      takenId?: string;
    };

export const draftOutdated = 'urn:genai:problem:draft-outdated';
export const serviceArchived = 'urn:genai:problem:service-archived';
export const serviceIdTaken = 'urn:genai:problem:service-id-taken';

const idOf = (definition: Record<string, unknown>) => {
  const id = (definition.metadata as { id?: unknown } | undefined)?.id;
  return typeof id === 'string' ? id : '';
};

const omit = (value: unknown, keys: string[]) =>
  value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([k]) => !keys.includes(k)))
    : value;

const withoutStamps = (definition: Record<string, unknown>) => {
  const spec = (definition.spec ?? {}) as Record<string, unknown>;
  return {
    ...definition,
    metadata: omit(definition.metadata, ['version']),
    spec: { ...spec, riskConfirmation: omit(spec.riskConfirmation, ['by', 'at']) },
  };
};

export const sameEdition = (
  definition: Record<string, unknown>,
  files: Record<string, string>,
  edition: Pick<PublishedDefinition, 'definition' | 'files'>,
) =>
  sameValue(withoutStamps(definition), withoutStamps(edition.definition)) &&
  sameValue(files, edition.files ?? {});

const editionOnly = ({
  kind,
  tenant,
  id,
  version,
  definition,
  files,
  publishedBy,
  publishedByName,
  publishedAt,
  reason,
}: PublishedDefinition): PublishResult => ({
  kind,
  tenant,
  id,
  version,
  definition,
  publishedBy,
  publishedAt,
  reason,
  ...(files ? { files } : {}),
  ...(publishedByName ? { publishedByName } : {}),
});

export const publishDraft = async (
  api: ApiClient,
  definition: Record<string, unknown>,
  files: Record<string, string>,
  reason: string,
  draftRevision?: number,
  newService = false,
  testEdition?: PublishedDefinition,
): Promise<PublishOutcome> => {
  const failed = (errors: PublishProblem[]): PublishOutcome => ({
    ok: false,
    errors,
    refusedByGates: errors.some((e) => e.path === 'spec.evaluation'),
  });
  try {
    const completed = await api.completeDefinition(definition);
    const newest =
      testEdition && sameEdition(completed, files, testEdition)
        ? await api
            .getDefinition(testEdition.tenant, testEdition.kind, testEdition.id)
            .then((found) => found.latest)
            .catch(() => undefined)
        : undefined;
    if (newest && newest.version === testEdition?.version && sameEdition(completed, files, newest))
      return { ok: true, published: editionOnly(newest) };
    const check = await api.validate(completed, files);
    if (!check.valid) return failed(check.errors);
    return {
      ok: true,
      published: await api.publishDefinition(completed, files, reason, draftRevision, newService),
    };
  } catch (error) {
    if (error instanceof ApiError && error.problem?.type === draftOutdated)
      return {
        ok: false,
        errors: error.problem.errors ?? [],
        refusedByGates: false,
        outdated: true,
      };
    if (error instanceof ApiError && error.problem?.type === serviceIdTaken)
      return { ok: false, errors: [], refusedByGates: false, takenId: idOf(definition) };
    if (error instanceof ApiError && error.problem?.type === serviceArchived)
      return { ok: false, errors: [], refusedByGates: false, archivedId: idOf(definition) };
    return failed(problemErrors(error));
  }
};

const sections: [RegExp, PlainKey][] = [
  [/^metadata\.(name|id)/, 'service.areaPurpose'],
  [/^spec\.(purpose|audience|riskClass|riskConfirmation)/, 'service.areaPurpose'],
  [/^spec\.(input|output)/, 'service.areaInOut'],
  [/^spec\.strategy\.config\.(instructions|examples)/, 'service.areaInstructions'],
  [/^spec\.knowledge/, 'service.areaKnowledge'],
  [/^spec\.(tools|skills)/, 'service.areaTools'],
  [/^spec\.strategy/, 'service.areaStrategy'],
  [/^spec\.model/, 'service.areaModel'],
  [/^spec\.guardrails/, 'service.areaGuardrails'],
  [/^spec\.(exposure|variants|triggers|batch|availableTo)/, 'service.areaStart'],
  [/^spec\.(evaluation|improve)/, 'service.areaQuality'],
  [/^spec\.settings/, 'service.areaSettings'],
];

export const sectionOf = (path: string, t: T = translator('nb')) => {
  const key = sections.find(([pattern]) => pattern.test(path))?.[1];
  return key ? t(key) : undefined;
};

// The API's dataset check (`packages/definitions/src/dataset-needs.ts`), on spec.strategy or on a step flow.
const missingDataset = /searches a dataset.*, and spec\.knowledge\.datasets is empty/;
// A technique setting that is required and has no default (`checkFlowSettings`).
const missingSetting = /^\S+ is required \(step flow \S+\)$/;

/** The technique searches and the service has no document collection, which is fixed under Kunnskap. */
export const needsDataset = (problem: PublishProblem) => missingDataset.test(problem.message);

const messages: [RegExp, (m: RegExpExecArray, t: T) => string][] = [
  [missingDataset, (_m, t) => t('service.datasetMissing')],
  [missingSetting, (_m, t) => t('service.techniqueChoiceMissing')],
  [
    /^step \S+ in \S+: \S+ takes (\S+) input, which cannot be masked/,
    (m, t) => t('unmaskedInput.refused', { kind: mediaKind(t, m[1] ?? ''), mediaType: m[1] ?? '' }),
  ],
  [
    /^(?:refused by evaluation gates|avvist av evalueringsportene) \(([^)]*)\)/,
    (m, t) =>
      t('service.gatesRefused', {
        gates: (m[1] ?? '')
          .split(',')
          .map((g) => `«${g.trim()}»`)
          .join(', '),
      }),
  ],
  [/no published step flow (\S+)/, (m, t) => t('service.flowNotPublished', { flow: m[1] ?? '' })],
  [
    /runs in (\w+), outside (\w+)/,
    (m, t) =>
      t('service.residencyMismatch', {
        actual: residencyName(m[1]),
        required: residencyName(m[2]),
      }),
  ],
  [
    /^Required$|received undefined|expected string to have >=1 characters/,
    (_m, t) => t('service.required'),
  ],
];

export const describeProblem = (problem: PublishProblem, t: T = translator('nb')) => {
  const section = needsDataset(problem)
    ? t('service.areaKnowledge')
    : (sectionOf(problem.path, t) ?? t('service.areaDefinition'));
  for (const [pattern, text] of messages) {
    const match = pattern.exec(problem.message);
    if (match) return { section, message: text(match, t) };
  }
  return { section, message: problem.message };
};

const setupPrefix = /^(?:setup|compareWith)\.(?:service\.definition\.)?/;

/** What is wrong with a playground setup. The API's own English is replaced by the part it is about. */
export const describeSetupProblem = (error: PublishProblem, t: T) => {
  const path = error.path.replace(setupPrefix, '');
  // The API writes this refusal in the reader's language.
  if (/^datasets\[/.test(path))
    return { section: t('service.areaKnowledge'), message: error.message, known: true };
  const described = describeProblem({ ...error, path }, t);
  return described.message === error.message
    ? {
        section: described.section,
        message: t('playground.setupNotRunnable', { section: described.section }),
        known: false,
      }
    : { ...described, known: true };
};
