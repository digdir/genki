import { vi } from 'vitest';
import type { MountOptions } from './mount';

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

export const kaProxy = () =>
  vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith('/api/next/genki/v1/models'))
      return json({
        data: [
          { id: 'kunnskapsassistenten__default', _service: 'kunnskapsassistenten', _chat: true },
        ],
      });
    if (path.startsWith('/api/next/genki/api/conversations')) return json({ data: [] });
    return json({});
  });

/** The options Kunnskapsassistenten mounts the assembly with (its App.tsx `optionsFor`). */
export const kaOptions = (fetch: typeof globalThis.fetch): MountOptions => ({
  baseUrl: '/api/next/genki',
  fetch,
  tenant: 'digdir',
  service: 'kunnskapsassistenten',
  model: 'kunnskapsassistenten__default',
  layout: {
    version: 1,
    look: 'next',
    zones: {
      primary: [{ block: 'threads' }],
      main: [{ block: 'chat' }],
      secondary: [{ block: 'sources' }],
    },
  },
  blocks: {},
  theme: {
    css: `/v1/themes/${'1'.repeat(64)}.css`,
    colorScheme: 'dark',
  },
  profile: {
    assistantName: 'Kunnskapsassistenten',
    suggestions: ['Hva handler dokumentene i Kudos om?'],
    signedInAs: 'Testperson Testesen',
    signOut: { href: '/auth/logout' },
    family: (service) => service === 'kunnskapsassistenten',
    menu: {
      changelog: { href: '/endringslogg', onSelect: () => undefined },
      extra: [
        {
          id: 'about',
          label: 'Om prosjektet',
          href: '/om',
          onSelect: () => undefined,
          icon: 'book',
        },
      ],
    },
  },
  threadInUrl: true,
  paths: { home: '/', settings: '/innstillinger' },
  storagePrefix: 'ka-next.',
  colorSchemeKey: 'ka-next.colorScheme',
  onThreadChange: vi.fn(),
  onError: vi.fn(),
  onRename: vi.fn(async () => undefined),
  onDelete: vi.fn(async () => undefined),
  onFeedback: vi.fn(async () => undefined),
});
