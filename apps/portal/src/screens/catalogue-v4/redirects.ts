import type { ScreenProps } from '../../screen';

export const catalogueHomeOf = (
  route: Pick<ScreenProps['route'], 'segments'>,
  proto = false,
): string | undefined => {
  const [area, id, sub] = route.segments;
  const at = (id: string) => encodeURIComponent(id);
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
