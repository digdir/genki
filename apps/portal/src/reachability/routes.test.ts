import { describe, expect, it } from 'vitest';
import {
  allowedUnreachable,
  portalRoutes,
  routeOf,
  sampleHash,
  staleAllowlistEntries,
} from './routes';

describe('the portal route table', () => {
  it('a deep-link allowlist entry that is no longer a route fails', () => {
    expect(staleAllowlistEntries(allowedUnreachable)).toEqual([]);
    const gone = { path: '/services/:service/gone', kind: 'deep link', reason: 'removed' } as const;
    expect(staleAllowlistEntries([...allowedUnreachable, gone])).toEqual([gone]);
  });

  it('every allowlist entry says why the route has no way in', () => {
    expect(allowedUnreachable.filter((entry) => entry.reason.trim().length < 20)).toEqual([]);
  });

  it('a sample address of every route matches that route', () => {
    expect(
      portalRoutes.filter(
        (route) => routeOf(portalRoutes, sampleHash(route.path))?.path !== route.path,
      ),
    ).toEqual([]);
  });
});
