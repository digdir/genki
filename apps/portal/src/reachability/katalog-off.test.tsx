// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { crawl, knownGapsNowReached, unexplained } from './crawl.test-utils';

it('every portal route is reachable from navigation with the new Katalog off', async () => {
  const { reached, unknown, broken } = await crawl('katalogOff');
  expect(unexplained('katalogOff', reached), 'routes no navigation reaches').toEqual([]);
  expect([...unknown], 'addresses missing from portalRoutes').toEqual([]);
  expect([...broken], 'links that end on a not found page').toEqual([]);
  expect(knownGapsNowReached('katalogOff', reached), 'known gaps that are fixed').toEqual([]);
}, 240_000);
