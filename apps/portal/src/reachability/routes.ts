import { navigation } from '../Shell';
import { detailTabs } from '../screens/datasets/model';
import { developerToolIds } from '../screens/DeveloperTools';
import { advancedItems, availableSections } from '../screens/service/sections';
import { v3AdvancedItems, v3Tabs } from '../screens/service-v3/tabs';

export type FlagState = 'katalogOff' | 'katalogOn';

export interface PortalRoute {
  path: string;
  only?: FlagState;
}

export interface AllowedUnreachable {
  path: string;
  only?: FlagState;
  kind: 'deep link' | 'form step' | 'known gap';
  reason: string;
}

export const sampleParams: Record<string, string> = {
  service: 'rapportassistenten',
  sharedService: 'klarsprak',
  dataset: '999888777%2Fveiledere',
  task: 't1',
  hook: 'fnr',
  stepFlow: 'postruting',
  model: 'aivar%2Fborealis-27b',
  block: 'lovdata',
  skill: 'skrive-vedtaksbrev',
  setupArea: 'model',
  technique: 'svar-med-kilder',
  knowledge: '999888777%2Fveiledere',
  step: 'retrieve%401',
};

const off = (path: string): PortalRoute => ({ path, only: 'katalogOff' });
const on = (path: string): PortalRoute => ({ path, only: 'katalogOn' });
const both = (path: string): PortalRoute => ({ path });

const classicServiceRoutes = [
  ...availableSections({ isNew: false })
    .filter((section) => section !== 'overview')
    .map((section) => off(`/services/:service/${section}`)),
  ...advancedItems.map((item) => off(`/services/:service/advanced/${item}`)),
];

const newServiceRoutes = [
  ...v3Tabs.filter((tab) => tab !== 'overview').map((tab) => on(`/services/:service/${tab}`)),
  ...v3AdvancedItems.map((item) => on(`/services/:service/advanced/${item}`)),
  on('/services/:service/log/changes'),
];

const developerRoutes = developerToolIds.map((id) => both(`/developer/${id}`));

const oldBuildingBlockKinds = [
  'models',
  'search_engine',
  'tool',
  'skill',
  'guardrail',
  'judge',
  'step-types',
];

const skillTabs = ['versions', 'yaml', 'tests', 'sharing'];

const oldBuildingBlockDetails = ['search_engine', 'tool', 'guardrail', 'judge'];

export const portalRoutes: readonly PortalRoute[] = [
  ...navigation.map((item) => (item.path === '/datasets' ? off(item.path) : both(item.path))),
  both('/profile'),
  both('/onboarding'),
  both('/data-handling'),
  both('/contact'),
  both('/about/price-and-terms'),
  both('/services/new'),
  both('/services/:service'),
  both('/services/:service/setup/:setupArea'),
  off('/services/:service/interface/preview'),
  off('/services/:service/log/:task'),
  ...classicServiceRoutes,
  ...newServiceRoutes,
  both('/shared-services/:sharedService'),
  off('/datasets/:dataset'),
  both('/datasets/new'),
  ...detailTabs.map((tab) => both(`/datasets/:dataset/${tab}`)),
  both('/datasets/:dataset/settings'),
  ...developerRoutes,
  both('/developer/api/reference'),
  both('/developer/hooks/new'),
  both('/developer/hooks/:hook'),
  both('/developer/step-flows/new'),
  both('/developer/step-flows/:stepFlow'),
  both('/log/changes'),
  both('/log/runs'),
  both('/log/:task'),
  both('/access/services'),
  both('/access/people'),
  both('/playground/backend'),
  off('/playground/preview'),
  off('/building-blocks/new'),
  off('/building-blocks/connectors'),
  ...oldBuildingBlockKinds.map((kind) => off(`/building-blocks/${kind}`)),
  off('/building-blocks/models/in-use'),
  ...oldBuildingBlockDetails.flatMap((kind) => [
    off(`/building-blocks/${kind}/:block`),
    off(`/building-blocks/${kind}/:block/versions`),
    off(`/building-blocks/${kind}/:block/used-by`),
  ]),
  off('/building-blocks/model/:model'),
  off('/building-blocks/model/:model/versions'),
  off('/building-blocks/model/:model/used-by'),
  both('/building-blocks/skill/:skill'),
  ...skillTabs.map((tab) => both(`/building-blocks/skill/:skill/${tab}`)),
  on('/building-blocks/model/:model'),
  on('/building-blocks/tool/:block'),
  on('/building-blocks/knowledge/:knowledge'),
  on('/building-blocks/instruction/:skill'),
  on('/building-blocks/technique/:technique'),
  on('/building-blocks/rule/:block'),
  on('/building-blocks/step/:step'),
];

const oldSkillTab = (tab: string): AllowedUnreachable => ({
  path: `/building-blocks/skill/:skill/${tab}`,
  only: 'katalogOn',
  kind: 'known gap',
  reason:
    'The new Katalog shows an instruction without this tab; it lives on the old skill page, five clicks in (Katalog > Vis alle > the instruction > Åpne i Arbeidsinstrukser > tab).',
});

export const allowedUnreachable: readonly AllowedUnreachable[] = [
  ...skillTabs.map(oldSkillTab),
  {
    path: '/about/price-and-terms',
    kind: 'known gap',
    reason:
      'The price page has a signed-in route, but no menu, tab or link in the portal leads to it.',
  },
  {
    path: '/datasets/:dataset/settings',
    kind: 'known gap',
    reason:
      'Settings for one dataset: nothing links to it; its own target picker only shows once you are on it.',
  },
  {
    path: '/services/:service/test',
    only: 'katalogOff',
    kind: 'known gap',
    reason:
      'Prøv on the old service page opens only from an assistant card or action, not a tab or link.',
  },
  {
    path: '/datasets/new',
    only: 'katalogOn',
    kind: 'form step',
    reason: 'Katalog > Ny > Kunnskap > Fortsett, a choice in a dialog the crawl does not fill in.',
  },
];

export const routesFor = (state: FlagState) =>
  portalRoutes.filter((route) => route.only === undefined || route.only === state);

const segmentsOf = (path: string) => path.split('/').filter(Boolean);

const literalCount = (pattern: string) =>
  segmentsOf(pattern).filter((segment) => !segment.startsWith(':')).length;

export const matches = (pattern: string, path: string) => {
  const want = segmentsOf(pattern);
  const have = segmentsOf(path);
  return (
    want.length === have.length &&
    want.every((segment, i) => segment.startsWith(':') || segment === have[i])
  );
};

export const routeOf = (routes: readonly PortalRoute[], hash: string) => {
  const path = hash.replace(/^#/, '').split('?')[0] ?? '';
  return routes
    .filter((route) => matches(route.path, path))
    .sort((a, b) => literalCount(b.path) - literalCount(a.path))[0];
};

export const sampleHash = (pattern: string) =>
  `#/${segmentsOf(pattern)
    .map((segment) => (segment.startsWith(':') ? (sampleParams[segment.slice(1)] ?? 'x') : segment))
    .join('/')}`;

export const staleAllowlistEntries = (
  allowlist: readonly AllowedUnreachable[],
  routes: readonly PortalRoute[] = portalRoutes,
) =>
  allowlist.filter(
    (entry) =>
      !routes.some(
        (route) =>
          route.path === entry.path &&
          (entry.only === undefined || route.only === undefined || route.only === entry.only),
      ),
  );
