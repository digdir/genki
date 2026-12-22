// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { reloadOnce } from './reload-once';

const gone = () => new Event('vite:preloadError', { cancelable: true });
beforeEach(() => window.sessionStorage.clear());

it('a page whose files a deploy took away reloads once for each build', () => {
  const reload = vi.fn();
  const first = gone();
  reloadOnce('build-1', window.sessionStorage, reload)(first);
  expect(first.defaultPrevented).toBe(true);
  const again = gone();
  reloadOnce('build-1', window.sessionStorage, reload)(again);
  expect(again.defaultPrevented).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);
  reloadOnce('build-2', window.sessionStorage, reload)(gone());
  expect(reload).toHaveBeenCalledTimes(2);
});

it('a page that cannot remember a reload does not reload', () => {
  const reload = vi.fn();
  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {},
  };
  reloadOnce('build-1', blocked, reload)(gone());
  expect(reload).not.toHaveBeenCalled();
});
