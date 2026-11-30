import type { PublishedVersion, ServiceInterface } from '@genai/definitions';
import { describe, expect, it } from 'vitest';
import { resolveInterfaceBlocks, resolveInterfaceLooks } from './interface-blocks.js';

const digdir = '991825827';
const nav = '889640782';

const edition = (
  publisher: string,
  id: string,
  version: number,
  spec: Record<string, unknown>,
): PublishedVersion =>
  ({
    version,
    publishedAt: '2026-11-21T09:00:00.000Z',
    publishedBy: 'employee:test:kari',
    reason: 'utgave',
    files: {},
    definition: {
      apiVersion: 'genai/v1',
      kind: 'Block',
      metadata: { tenant: publisher, id },
      spec: {
        title: { nb: id },
        zones: ['main'],
        events: [],
        states: ['filled'],
        sharing: 'everyone',
        ...spec,
      },
    },
  }) as unknown as PublishedVersion;

const declarative = (sharing = 'everyone') => ({
  tier: 'declarative',
  sharing,
  template: { version: 1, root: { type: 'paragraph', text: { t: 'label' } } },
  texts: { nb: { label: 'Spørsmålet ditt:' } },
});
const code = {
  tier: 'code',
  code: { sha256: 'b'.repeat(64), bytes: 80, reads: ['question.text'] },
};

const store = (editions: PublishedVersion[]) => ({
  get: async (_kind: string, tenant: string, id: string, version?: number) =>
    editions.find(
      (e) =>
        e.definition.metadata.tenant === tenant &&
        e.definition.metadata.id === id &&
        e.version === version,
    ),
});

const layout = (main: { block: string; ref?: string }[]): ServiceInterface['layout'] =>
  ({ version: 1, zones: { primary: [], main, secondary: [] } }) as ServiceInterface['layout'];

const noFrame = () => undefined;

describe('the blocks an interface pins, served with it', () => {
  it("serves each ref block's pinned edition with the interface", async () => {
    const editions = [
      edition(digdir, 'kort', 1, declarative()),
      edition(digdir, 'kort', 2, { ...declarative(), title: { nb: 'Nytt kort' } }),
      edition(digdir, 'figur', 1, code),
    ];

    const blocks = await resolveInterfaceBlocks(
      store(editions),
      nav,
      layout([
        { block: 'chat' },
        { block: 'ref', ref: `${digdir}/kort@1` },
        { block: 'ref', ref: `${digdir}/figur@1` },
      ]),
      noFrame,
      async () => 'Digitaliseringsdirektoratet',
    );

    expect(Object.keys(blocks)).toEqual([`${digdir}/kort@1`, `${digdir}/figur@1`]);
    expect(blocks[`${digdir}/kort@1`]).toMatchObject({
      tier: 'declarative',
      publisher: digdir,
      publisherName: 'Digitaliseringsdirektoratet',
      title: { nb: 'kort' },
      template: { version: 1 },
      texts: { nb: { label: 'Spørsmålet ditt:' } },
    });
    expect(blocks[`${digdir}/figur@1`]).toMatchObject({ tier: 'code', reads: ['question.text'] });
  });

  it('serves nothing of a block but its pinned edition', async () => {
    const editions = [
      edition(digdir, 'kort', 1, declarative('organisation')),
      edition(digdir, 'kort', 2, declarative()),
      edition(digdir, 'annet', 1, declarative()),
    ];

    const blocks = await resolveInterfaceBlocks(
      store(editions),
      nav,
      layout([
        { block: 'ref', ref: `${digdir}/kort@1` },
        { block: 'ref', ref: `${digdir}/kort@2` },
        { block: 'ref', ref: `${digdir}/borte@1` },
      ]),
      noFrame,
    );

    expect(Object.keys(blocks)).toEqual([`${digdir}/kort@2`]);
    expect(JSON.stringify(blocks)).not.toContain('annet');
  });

  it("serves an organisation's own edition that it has not shared", async () => {
    const blocks = await resolveInterfaceBlocks(
      store([edition(nav, 'egen', 1, declarative('private'))]),
      nav,
      layout([{ block: 'ref', ref: `${nav}/egen@1` }]),
      noFrame,
    );

    expect(Object.keys(blocks)).toEqual([`${nav}/egen@1`]);
  });

  it("leaves a code block's frame out while no block origin is set", async () => {
    const editions = [edition(digdir, 'figur', 1, code)];
    const ref = `${digdir}/figur@1`;

    const without = await resolveInterfaceBlocks(
      store(editions),
      nav,
      layout([{ block: 'ref', ref }]),
      noFrame,
    );
    const withOrigin = await resolveInterfaceBlocks(
      store(editions),
      nav,
      layout([{ block: 'ref', ref }]),
      (e) => `http://localhost:8090/frame/${e.publisher}/${e.id}/${e.version}/${e.sha256}`,
    );

    expect(without[ref]?.frame).toBeUndefined();
    expect(withOrigin[ref]?.frame).toEqual({
      url: `http://localhost:8090/frame/${digdir}/figur/1/${'b'.repeat(64)}`,
      sha256: 'b'.repeat(64),
    });
  });

  it('serves a template without the x- notes tools keep in it', async () => {
    const template = {
      version: 1,
      'x-studio': { zoom: 2 },
      root: { type: 'paragraph', text: { t: 'label' }, 'x-figma': { node: '1:2' } },
    };
    const blocks = await resolveInterfaceBlocks(
      store([edition(digdir, 'kort', 1, { ...declarative(), template })]),
      nav,
      layout([{ block: 'ref', ref: `${digdir}/kort@1` }]),
      noFrame,
      async () => 'Digitaliseringsdirektoratet',
    );

    expect(blocks[`${digdir}/kort@1`]?.template).toEqual({
      version: 1,
      root: { type: 'paragraph', text: { t: 'label' } },
    });
  });

  it('serves no blocks for a layout with only built-in blocks', async () => {
    const blocks = await resolveInterfaceBlocks(
      store([]),
      nav,
      layout([{ block: 'chat', ref: `${digdir}/chat@1` }]),
      noFrame,
    );

    expect(blocks).toEqual({});
  });
});

describe('the interface looks', () => {
  const look = (publisher: string, sharing: string) =>
    edition(publisher, 'kilder-ka', 1, {
      tier: 'built-in',
      builtIn: 'sources',
      sharing,
      look: { '--genai-sources-gap': 'size.4' },
      texts: { nb: { 'sources.title': 'Kildeliste' }, nn: { 'sources.title': 'Kjeldeliste' } },
    });
  const pinned = (publisher: string) =>
    ({
      version: 1,
      zones: {
        primary: [],
        main: [],
        secondary: [{ block: 'sources', ref: `${publisher}/kilder-ka@1` }],
      },
    }) as ServiceInterface['layout'];

  it('serves the look and words of a pinned built-in edition, keyed by the block it draws', async () => {
    expect(
      await resolveInterfaceLooks(store([look(nav, 'organisation')]), nav, pinned(nav)),
    ).toEqual({
      sources: {
        variables: { '--genai-sources-gap': 'size.4' },
        texts: { nb: { 'sources.title': 'Kildeliste' } },
      },
    });
  });

  it("serves no look of another organisation's edition it did not share with everyone", async () => {
    expect(
      await resolveInterfaceLooks(store([look(digdir, 'organisation')]), nav, pinned(digdir)),
    ).toEqual({});
  });

  it('serves one look per built-in block, the first pinned edition, since the host draws each built-in once', async () => {
    const two = {
      version: 1,
      zones: {
        primary: [],
        main: [{ block: 'sources', ref: `${nav}/kilder-ka@1` }],
        secondary: [{ block: 'sources', ref: `${nav}/kilder-ka@2` }],
      },
    } as unknown as ServiceInterface['layout'];
    const later = edition(nav, 'kilder-ka', 2, {
      tier: 'built-in',
      builtIn: 'sources',
      sharing: 'organisation',
      look: { '--genai-sources-gap': 'size.8' },
    });
    expect(
      (await resolveInterfaceLooks(store([look(nav, 'organisation'), later]), nav, two)).sources
        ?.variables,
    ).toEqual({ '--genai-sources-gap': 'size.4' });
  });

  it('serves nothing for a built-in edition with no look', async () => {
    const plain = edition(digdir, 'kilder-ka', 1, { tier: 'built-in', builtIn: 'sources' });
    expect(await resolveInterfaceLooks(store([plain]), nav, pinned(digdir))).toEqual({});
  });
});
