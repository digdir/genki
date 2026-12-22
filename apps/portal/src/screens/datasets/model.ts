import type { Route } from '../../hooks';

export const datasetHref = (id: string, query = '') =>
  `#/datasets/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;

export const detailTabs = ['content', 'ingestions', 'used-by', 'source'] as const;

export type DetailTab = (typeof detailTabs)[number];

const tabNamed = (name: string | null | undefined): DetailTab | undefined =>
  name === 'filters' ? 'source' : detailTabs.find((tab) => tab === name);

export const detailTabOf = (route: Route): DetailTab =>
  tabNamed(route.segments[2]) ?? tabNamed(route.query.get('tab')) ?? 'content';

export const datasetTabPath = (id: string, tab: DetailTab, query = '') =>
  `/datasets/${encodeURIComponent(id)}/${tab}${query ? `?${query}` : ''}`;

/** The query that opens Innstillinger on the ingestion switch (issue 1436). */
export const toIngestionSwitch = 'til=innlesing';

export type NewSource = 'web' | 'upload' | 'endpoint' | 'kudos' | 'parquet' | 'jsonl';

const newSources: readonly NewSource[] = ['web', 'upload', 'endpoint', 'kudos', 'parquet', 'jsonl'];

export const newSourceOf = (kind: string | null): NewSource =>
  newSources.find((s) => s === kind) ?? 'web';

export const newDatasetHref = (kind: NewSource, service?: string) =>
  `#/datasets/new?kind=${kind}${service ? `&service=${encodeURIComponent(service)}` : ''}`;

export const addDatasetParam = 'addDataset';

export const serviceSourcesPath = (service: string, add?: string) =>
  `/services/${encodeURIComponent(service)}/setup/sources${
    add ? `?${addDatasetParam}=${encodeURIComponent(add)}` : ''
  }`;

export type PushedBy = { run: string | undefined } | 'find';
