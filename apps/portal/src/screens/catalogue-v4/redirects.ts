import type { ScreenProps } from '../../screen';

export const techniqueHashOfRecipe = (
  route: Pick<ScreenProps['route'], 'segments' | 'query'>,
): string | undefined => {
  const [area, kind, ...rest] = route.segments;
  const query = new URLSearchParams(route.query);
  const listsRecipes = area === 'building-blocks' && !kind && query.get('type') === 'recipe';
  if (!(area === 'building-blocks' && kind === 'recipe') && !listsRecipes) return undefined;
  if (listsRecipes) query.set('type', 'technique');
  const text = query.toString();
  const path = [
    '#/building-blocks',
    ...(kind ? ['technique'] : []),
    ...rest.map(encodeURIComponent),
  ];
  return `${path.join('/')}${text ? `?${text}` : ''}`;
};

const oldKindTypes: Record<string, string> = {
  models: 'model',
  model: 'model',
  tool: 'tool',
  guardrail: 'rule',
  judge: 'rule',
};

const oldDetailRoutes: Record<string, string> = {
  model: 'model',
  tool: 'tool',
  guardrail: 'rule',
  judge: 'rule',
};

const oldBuildingBlockHome = (kind: string, id?: string, sub?: string): string | undefined => {
  if (kind === 'models' && (!id || id === 'in-use'))
    return `#/building-blocks?view=all&type=model${id ? '&inuse=1' : ''}`;
  const type = oldKindTypes[kind];
  if (!id) return type ? `#/building-blocks?view=all&type=${type}` : undefined;
  const route = oldDetailRoutes[kind];
  if (!route) return undefined;
  if (sub === 'versions' || sub === 'used-by' || (!sub && route !== kind))
    return `#/building-blocks/${route}/${encodeURIComponent(id)}`;
  return undefined;
};

export const catalogueHomeOf = (
  route: Pick<ScreenProps['route'], 'segments'>,
  proto = false,
): string | undefined => {
  const [area, id, sub, deeper] = route.segments;
  const at = (id: string) => encodeURIComponent(id);
  if (area === 'building-blocks' && id) return oldBuildingBlockHome(id, sub, deeper);
  if (proto && area === 'shared-services')
    return id
      ? `#/building-blocks/shared/${at(id)}`
      : '#/building-blocks?view=all&type=tool&sub=shared';
  if (area === 'datasets') {
    if (!id) return '#/building-blocks?goal=knowledge';
    if (id === 'new') return proto ? '#/building-blocks?goal=knowledge&new=knowledge' : undefined;
    return sub ? undefined : `#/building-blocks/knowledge/${at(id)}`;
  }
  if (proto && area === 'developer' && !sub) {
    if (id === 'systems') return '#/building-blocks?goal=tool';
    if (id === 'triggers') return '#/building-blocks?goal=technique';
    if (id === 'step-flows') return '#/building-blocks?view=all&type=technique';
    if (id === 'hooks' || id === 'guardrails') return '#/building-blocks?view=all&type=rule';
  }
  return undefined;
};
