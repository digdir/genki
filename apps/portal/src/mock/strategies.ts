import type { StrategyEntry } from '../data/strategies';
import catalogue from './strategies.json';
import platformTools from './platform-tools.json';
import served from './strategy-schemas.json';
import datasetRunSettings from './dataset-run-settings-schema.json';
import kudosSource from './kudos-source-schema.json';
import parquetMapping from './parquet-mapping-schema.json';

export const platformStrategies = catalogue.data as StrategyEntry[];

export const strategyRoutes = (path: string): unknown => {
  if (/^\/tenants\/[^/]+\/definitions\/strategies$/.test(path)) return { data: platformStrategies };
  if (/^\/tenants\/[^/]+\/definitions\/tools$/.test(path)) return platformTools;
  if (decodeURIComponent(path) === '/schemas/KudosSource@v1') return kudosSource;
  if (decodeURIComponent(path) === '/schemas/DatasetRunSettings@v1') return datasetRunSettings;
  if (path === '/schemas') return { data: served.list };
  if (decodeURIComponent(path) === '/schemas/ParquetMapping@v1') return parquetMapping;
  return (served.schemas as Record<string, unknown>)[path];
};
