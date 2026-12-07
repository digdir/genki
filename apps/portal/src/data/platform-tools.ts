import type { ServiceSpec } from './service-definition';
import { datasetsOf } from './service-form';
import type { UiText } from './strategies';

/** A tool the platform runs, as GET /tenants/{tenant}/definitions/tools lists it (#669). */
export interface PlatformToolEntry {
  ref: string;
  name: UiText;
  description: UiText;
  strategies: string[];
  needs: 'dataset'[];
}

/** Why a service cannot use a platform tool: its strategy calls no tools, or it has no dataset. */
export type PlatformToolBlock = 'strategy' | 'dataset';

export const platformToolBlock = (
  tool: Pick<PlatformToolEntry, 'strategies' | 'needs'>,
  spec: ServiceSpec,
): PlatformToolBlock | undefined => {
  if (!tool.strategies.includes(spec.strategy.id)) return 'strategy';
  if (tool.needs.includes('dataset') && datasetsOf(spec).length === 0) return 'dataset';
  return undefined;
};
