import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { App } from '../App';
import { mockAnsattporten } from '../auth';
import { translator } from '../i18n';
import { mockFetch } from '../mock';
import { kari } from '../test-utils';
import {
  allowedUnreachable,
  routeOf,
  routesFor,
  type AllowedUnreachable,
  type FlagState,
} from './routes';

const maxClicks = 4;

const flagsOf: Record<FlagState, Record<string, boolean>> = {
  katalogOff: {},
  katalogOn: { serviceV4: true },
};

const nb = translator('nb');

const notFoundHeadings = new Set([
  nb('notFound.title'),
  nb('servicesScreen.notFoundTitle'),
  nb('logRun.notFoundTitle'),
]);

const wait = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 15)));

const preloadScreens = () =>
  Promise.all(
    Object.values(
      import.meta.glob(['../screens/**/*.tsx', '!../screens/**/*.test.tsx', '../Shell.tsx']),
    ).map((load) => load()),
  );

const pathOf = (hash: string) => hash.replace(/^#/, '').split('?')[0] ?? '';

const visitKey = (route: string, hash: string) => {
  const names = [...new URLSearchParams(hash.split('?')[1] ?? '').keys()].sort();
  return [route, ...names].join(' ');
};

export interface Crawl {
  reached: Map<string, readonly string[]>;
  unknown: Map<string, readonly string[]>;
  broken: Map<string, readonly string[]>;
}

export interface CrawlStart {
  hash: string;
  seed: (fetch: typeof globalThis.fetch) => Promise<void>;
  within: (hash: string) => boolean;
}

export const crawl = async (state: FlagState, start?: CrawlStart): Promise<Crawl> => {
  await preloadScreens();
  let pending = 0;
  let writesBlocked = false;
  const base = mockFetch(undefined, undefined, undefined, undefined, {
    example: true,
    features: { flags: { tenant: flagsOf[state] } },
  });
  await start?.seed(base);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    pending++;
    try {
      if (writesBlocked && (init?.method ?? 'GET') !== 'GET')
        return Response.json({ title: 'blocked while exploring' }, { status: 503 });
      return await base(input, init);
    } finally {
      pending--;
    }
  };
  const settle = async () => {
    let quiet = 0;
    let last = '';
    for (let i = 0; i < 600 && quiet < 4; i++) {
      await wait();
      const now = `${window.location.hash}\n${document.body.innerHTML.length}`;
      const busy = pending > 0 || document.querySelector('.screen-loading, .loading-label');
      quiet = !busy && now === last ? quiet + 1 : 0;
      last = now;
    }
  };
  const go = async (hash: string) => {
    await act(() => {
      window.location.hash = hash;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await settle();
  };
  const links = () =>
    [...document.querySelectorAll('a[href^="#/"]')].map((a) => a.getAttribute('href') ?? '');
  const menuLinks = async () => {
    const found: string[] = [];
    const triggers = [
      ...document.querySelectorAll<HTMLElement>(
        'button[aria-haspopup="menu"], button[aria-haspopup="true"]',
      ),
    ];
    for (const trigger of triggers) {
      if (!trigger.isConnected) continue;
      fireEvent.click(trigger);
      await wait();
      found.push(...links());
      if (trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true')
        fireEvent.click(trigger);
      await wait();
    }
    return found;
  };
  const navigatingButtons = () =>
    [...document.querySelectorAll<HTMLElement>('button, [role="tab"], [role="menuitem"]')].filter(
      (button) => {
        if (button instanceof HTMLAnchorElement) return false;
        if (button.getAttribute('role') === 'tab')
          return button.getAttribute('aria-selected') !== 'true';
        const key = Object.keys(button).find((k) => k.startsWith('__reactProps$'));
        const props = key ? (button as unknown as Record<string, { onClick?: unknown }>)[key] : {};
        const source = typeof props?.onClick === 'function' ? String(props.onClick) : '';
        return /\bnavigate\)?\(|location\.hash\s*=|location\.replace\(|location\.assign\(/.test(
          source,
        );
      },
    );
  const buttonTargets = async (at: string) => {
    const found: string[] = [];
    const count = navigatingButtons().length;
    writesBlocked = true;
    try {
      for (let i = 0; i < count; i++) {
        const button = navigatingButtons()[i];
        if (!button) break;
        fireEvent.click(button);
        for (let tick = 0; tick < 3 && window.location.hash === at; tick++) await wait();
        if (window.location.hash !== at) {
          found.push(window.location.hash);
          await go(at);
        }
      }
    } finally {
      writesBlocked = false;
    }
    return found;
  };

  const routes = routesFor(state);
  const auth = mockAnsattporten(kari);
  await auth.login();
  const first = start?.hash ?? '#/overview';
  window.location.hash = first;
  render(<App auth={auth} fetch={fetch} live />);
  for (let i = 0; i < 600 && !document.querySelector('nav a[href^="#/"]'); i++) await wait();
  await settle();

  const result: Crawl = { reached: new Map(), unknown: new Map(), broken: new Map() };
  const visited = new Set<string>();
  const queued = new Set<string>([first]);
  const queue: { hash: string; trail: readonly string[] }[] = [{ hash: first, trail: [first] }];
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const linked = routeOf(routes, next.hash);
    if (linked && visited.has(visitKey(linked.path, next.hash))) continue;
    await go(next.hash);
    const landed = window.location.hash;
    const route = routeOf(routes, landed);
    const trail =
      landed === next.hash ? next.trail : [...next.trail.slice(0, -1), `${next.hash} -> ${landed}`];
    const heading = document.querySelector('h1')?.textContent ?? '';
    if (notFoundHeadings.has(heading)) {
      if (!result.broken.has(next.hash)) result.broken.set(next.hash, trail);
      continue;
    }
    if (!route) {
      if (!result.unknown.has(pathOf(landed))) result.unknown.set(pathOf(landed), trail);
      continue;
    }
    if (!result.reached.has(route.path)) result.reached.set(route.path, trail);
    if (linked && !result.reached.has(linked.path)) result.reached.set(linked.path, next.trail);
    const key = visitKey(route.path, landed);
    if (visited.has(key)) continue;
    visited.add(key);
    if (linked) visited.add(visitKey(linked.path, next.hash));
    if (trail.length > maxClicks) continue;
    const found = [...links(), ...(await menuLinks()), ...(await buttonTargets(landed))];
    for (const hash of found) {
      if (queued.has(hash) || (start && !start.within(hash))) continue;
      queued.add(hash);
      queue.push({ hash, trail: [...trail, hash] });
    }
  }
  cleanup();
  return result;
};

export const unreachedRoutes = (state: FlagState, reached: Crawl['reached']) =>
  routesFor(state)
    .filter((route) => !reached.has(route.path))
    .map((route) => route.path);

const allowedIn = (state: FlagState) =>
  allowedUnreachable.filter((entry) => entry.only === undefined || entry.only === state);

export const unexplained = (state: FlagState, reached: Crawl['reached']) => {
  const allowed = new Set(allowedIn(state).map((entry) => entry.path));
  return unreachedRoutes(state, reached).filter((path) => !allowed.has(path));
};

export const knownGapsNowReached = (state: FlagState, reached: Crawl['reached']) =>
  allowedIn(state)
    .filter((entry: AllowedUnreachable) => entry.kind === 'known gap' && reached.has(entry.path))
    .map((entry) => ({ path: entry.path, via: reached.get(entry.path) }));
