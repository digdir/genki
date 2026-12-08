import type { PlainKey } from '../../i18n';
import { servicePath, type Edition, type ServiceSection } from '../service/sections';

export const v3Tabs = ['overview', 'setup', 'interface', 'quality', 'log', 'advanced'] as const;

export type V3Tab = (typeof v3Tabs)[number];

/** Tabs with nothing to show until the service is published: they come back after the first publish. */
export const v3TabsAfterPublish: readonly V3Tab[] = ['overview', 'quality', 'log'];

/** Whether a service has been published, counting one whose version in use is still loading as published. */
export const v3Published = (service: {
  isNew: boolean;
  inUse: unknown;
  inUseLoading?: boolean | undefined;
}): boolean => !service.isNew && (service.inUse !== undefined || service.inUseLoading === true);

/** The tab a service shows: a never-published one opens on Oppsett instead of the hidden Oversikt. */
export const v3ShownTab = (tab: V3Tab, published: boolean): V3Tab =>
  !published && tab === 'overview' ? 'setup' : tab;

const setupAnchors: Record<string, string> = {
  risk: 'risk-class',
  how: 'way-of-working',
  tools: 'tool-use',
};

export const setupAnchor = (area: string) => setupAnchors[area] ?? area;

export const setupAreaOf = (anchor: string | undefined) =>
  Object.keys(setupAnchors).find((area) => setupAnchors[area] === anchor) ?? anchor;

export const v3TabLabels: Record<V3Tab, PlainKey> = {
  overview: 'v3Overview.tab',
  setup: 'v3Frame.tabSetup',
  interface: 'v3Frame.tabInterface',
  quality: 'v3Frame.tabQuality',
  log: 'v3Frame.tabLog',
  advanced: 'v3Frame.tabAdvanced',
};

export const v3AdvancedItems = [
  'how',
  'instructions',
  'tools',
  'variants',
  'limits',
  'channels',
  'environments',
  'app',
  'access',
  'config',
] as const;

export type V3MenuItem = (typeof v3AdvancedItems)[number];

export type V3AdvancedItem = Exclude<V3MenuItem, 'environments' | 'instructions'>;

export const v3AdvancedItemOf = (detail: string | undefined): V3MenuItem =>
  v3AdvancedItems.find((item) => item === detail?.split('/')[0]) ??
  (detail === 'yaml' ? 'config' : 'how');

const sectionTabs: Partial<Record<ServiceSection, V3Tab>> = {
  overview: 'overview',
  setup: 'setup',
  test: 'setup',
  settings: 'advanced',
  interface: 'interface',
  quality: 'quality',
  batch: 'quality',
  versions: 'log',
  log: 'log',
  environments: 'advanced',
  channels: 'advanced',
  definition: 'advanced',
  advanced: 'advanced',
};

export const v3TabOf = (section: ServiceSection): V3Tab => sectionTabs[section] ?? 'setup';

export type LogView = 'answers' | 'changes';

export const v3Path = (id: string, tab: V3Tab, rest = '') => servicePath(id, tab, rest);

export const v3Href = (id: string, tab: V3Tab, edition: Edition = 'test', rest = '') => {
  const path = v3Path(id, tab, rest);
  if (edition !== 'inUse') return `#${path}`;
  return `#${path}${path.includes('?') ? '&' : '?'}edition=in-use`;
};

/** Where an old service address lands in v3, or undefined when it is already a v3 address. */
export const v3Redirect = (
  id: string,
  section: ServiceSection,
  detail: string | undefined,
  edition: Edition = 'test',
): string | undefined => {
  const target = v3Target(id, section, detail);
  if (target === undefined || edition !== 'inUse') return target;
  return `${target}${target.includes('?') ? '&' : '?'}edition=in-use`;
};

const v3Target = (
  id: string,
  section: ServiceSection,
  detail: string | undefined,
): string | undefined => {
  if (section === 'versions') return v3Path(id, 'log', '/changes');
  if (section === 'test') return v3Path(id, 'setup');
  if (section === 'settings') return v3Path(id, 'advanced', '/limits');
  if (section === 'definition') return v3Path(id, 'advanced', '/config');
  if (section === 'channels')
    return v3Path(id, 'advanced', detail ? `/channels/${detail}` : '/channels');
  if (section === 'batch') return v3Path(id, 'quality');
  if (section === 'environments') return v3Path(id, 'advanced', '/environments');
  if (section === 'advanced' && detail === 'yaml') return v3Path(id, 'advanced', '/config');
  if (section === 'advanced' && detail === 'json') return v3Path(id, 'interface');
  return undefined;
};
