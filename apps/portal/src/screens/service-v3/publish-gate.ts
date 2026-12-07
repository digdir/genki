import { useAsync } from '../../hooks';
import type { PublishedDefinition } from '../../types';
import { sameValue, type DraftChange } from '../services/setup-diff';
import { useServiceV3 } from './context';

interface Edition {
  spec: unknown;
  files?: Record<string, string> | undefined;
}

const notAnswering = new Set([
  'riskConfirmation',
  'interface',
  'exposure',
  'availableTo',
  'visibility',
  'triggers',
  'batch',
  'audience',
  'evaluation',
]);

const answersOf = (edition: Edition) => ({
  spec:
    edition.spec && typeof edition.spec === 'object'
      ? Object.fromEntries(Object.entries(edition.spec).filter(([k]) => !notAnswering.has(k)))
      : edition.spec,
  files: edition.files ?? {},
});

export const sameAnswers = (a: Edition, b: Edition) => sameValue(answersOf(a), answersOf(b));

export const needsQualityRun = (draft: Edition, published: readonly Edition[]) =>
  published.length > 0 && !published.some((p) => sameAnswers(draft, p));

const editionOf = (v: PublishedDefinition): Edition => ({
  spec: (v.definition as { spec?: unknown }).spec,
  files: v.files,
});

export const useQualityRunNeeded = (): boolean | undefined => {
  const { api, tenant, id, definition, files, inUse, inUseFiles, inUseVersion } = useServiceV3();
  const draft = { spec: definition.spec, files };
  const differs =
    inUse !== undefined && !sameAnswers(draft, { spec: inUse.spec, files: inUseFiles });
  const [history] = useAsync(
    async (signal) => {
      if (!differs) return [];
      const found = await api.getDefinition(tenant, 'Service', id, signal);
      return Promise.all(
        found.versions.map((v) =>
          v.version === found.latest.version
            ? Promise.resolve(found.latest)
            : api.getVersion(tenant, 'Service', id, v.version, signal),
        ),
      );
    },
    [api, tenant, id, differs],
  );
  if (inUseVersion === undefined || !differs) return false;
  if (history.status !== 'ready') return history.status === 'error' ? true : undefined;
  return needsQualityRun(draft, history.data.map(editionOf));
};

export const measuredStale = (
  comparisonStale: boolean,
  runNeeded: boolean | undefined,
  published: boolean,
) => comparisonStale && (!published || runNeeded !== false);

export const useMeasuredStale = (comparisonStale: boolean) => {
  const { inUseVersion } = useServiceV3();
  return measuredStale(comparisonStale, useQualityRunNeeded(), inUseVersion !== undefined);
};

const notAnsweringTopics = new Set([
  'name',
  'audience',
  'riskConfirmation',
  'channels',
  'quality',
  'gate',
  'design',
]);

export const changesAnswers = (c: DraftChange) =>
  !notAnsweringTopics.has(c.topic) &&
  !(c.topic === 'other' && (c.subject === 'interface' || c.subject === 'visibility'));

export const noRunText = (changes: readonly DraftChange[]) =>
  changes.some(changesAnswers) ? 'v3Publish.sameAsEarlier' : 'v3Publish.noRunNeeded';

export const skipsQualityRun = (
  sameAnswers: boolean,
  server: { refusedGates?: string[] | undefined; blockers: { gate?: boolean | undefined }[] },
) =>
  sameAnswers && server.refusedGates === undefined && !server.blockers.some((b) => b.gate === true);
