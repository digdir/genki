// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { App } from '../../App';
import { mockAnsattporten } from '../../auth';
import { mockFetch } from '../../mock';
import { kari } from '../../test-utils';
import { v3AdvancedItems, v3Tabs } from './tabs';

afterEach(cleanup);

const serviceWrite = /\/services\/[^/]+(\/|$)|\/definitions$/;

const open = async (flags: Record<string, boolean>) => {
  const writes: string[] = [];
  const base = boundToTechnique(
    mockFetch(undefined, undefined, undefined, undefined, {
      example: true,
      features: { flags: { tenant: flags } },
    }),
  );
  const fetch: typeof globalThis.fetch = (input, init) => {
    const method = init?.method ?? 'GET';
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (method !== 'GET' && serviceWrite.test(new URL(url, 'http://x').pathname))
      writes.push(`${method} ${url}`);
    return base(input, init);
  };
  const auth = mockAnsattporten(kari);
  await auth.login();
  window.location.hash = '#/services/rapportassistenten';
  render(<App auth={auth} fetch={fetch} live />);
  await screen.findByRole('heading', { level: 1, name: 'Rapportassistenten' });
  return writes;
};

const go = async (hash: string) => {
  await act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
};

const clicked = new Set<string>();

const signature = (control: HTMLElement) =>
  control instanceof HTMLInputElement
    ? `${control.closest('fieldset')?.getAttribute('aria-label') ?? ''}:${control.value}`
    : `tab:${control.textContent ?? ''}`;

const viewSwitches = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '.ds-toggle-group input[type="radio"]:not(:checked), [role="tab"][aria-selected="false"]',
    ),
  ].filter((control) => !clicked.has(signature(control)));

const clickEveryViewSwitch = async () => {
  const at = window.location.hash;
  let count = 0;
  for (let control = viewSwitches()[0]; control; control = viewSwitches()[0]) {
    clicked.add(signature(control));
    count++;
    fireEvent.click(control);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    if (window.location.hash !== at) await go(at);
  }
  return count;
};

const pages = [
  ...v3Tabs.map((tab) => (tab === 'overview' ? '' : `/${tab}`)),
  ...v3AdvancedItems.map((item) => `/advanced/${item}`),
];

const browse = async () => {
  let switches = 0;
  for (const page of pages) {
    await go(`#/services/rapportassistenten${page}`);
    switches += await clickEveryViewSwitch();
  }
  for (const page of pages) await go(`#/services/rapportassistenten${page}?edition=in-use`);
  return switches;
};

const boundToTechnique =
  (base: typeof globalThis.fetch): typeof globalThis.fetch =>
  async (input, init) => {
    const answer = await base(input, init);
    if ((init?.method ?? 'GET') !== 'GET') return answer;
    if (!answer.headers.get('content-type')?.includes('json')) return answer;
    const bind = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(bind);
      if (!value || typeof value !== 'object') return value;
      const node = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, bind(v)]));
      const metadata = node.metadata as { id?: string } | undefined;
      return node.kind === 'Service' && metadata?.id === 'rapportassistenten'
        ? {
            ...node,
            spec: {
              ...(node.spec as object),
              strategy: {
                id: 'step-flow',
                version: 1,
                config: { flow: 'svar-fra-dokumenter@1', preset: 'standard' },
              },
            },
          }
        : node;
    };
    return Response.json(bind(await answer.json()), { status: answer.status });
  };

it.each([
  ['the new Katalog', { serviceV4: true }],
  ['the new Katalog and techniques', { serviceV4: true, techniques: true }],
])(
  'opening a service and moving between tabs creates no draft, with %s',
  async (_, flags) => {
    clicked.clear();
    const writes = await open(flags);
    expect(await browse()).toBeGreaterThan(0);
    await waitFor(() => expect(window.location.hash).toContain('rapportassistenten'));
    await act(() => new Promise((resolve) => setTimeout(resolve, 800)));
    expect(writes).toEqual([]);
  },
  120_000,
);
