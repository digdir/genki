import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  answerOps,
  applyOps,
  applyToDefinition,
  createDraftSession,
  diffSource,
  emitSource,
  findNode,
  idProblems,
  InMemoryBlockDrafts,
  mintIds,
  OpError,
  OpsRefused,
  parseSource,
  rebase,
  resolution,
  setToken,
  sourceWithIds,
  withIds,
  type BlockDoc,
  type DraftEntry,
  type DraftState,
  type Op,
  type OpsRequest,
  type ServedDraft,
} from './index.js';

const fixture = readFileSync(join(import.meta.dirname, 'fixtures', 'source-list.yaml'), 'utf8');

const stateOf = (source: string): DraftState => {
  const parsed = parseSource(source);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return { definition: parsed.definition, source };
};

const fixtureState = () => stateOf(fixture);

const changedLines = (before: string, after: string) => {
  const kept = new Set(after.split('\n'));
  return before.split('\n').filter((line) => !kept.has(line));
};

const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof OpError) return error.code;
    throw error;
  }
  return undefined;
};

describe('applying ops to the YAML of a design element', () => {
  it('changes only the line of the attribute a set touches and keeps hand formatting elsewhere', () => {
    const { state } = applyOps(fixtureState(), [
      { op: 'set', node: 'open', attr: 'variant', value: 'primary' },
    ]);
    expect(changedLines(fixture, state.source)).toEqual(['                  variant: tertiary']);
    expect(state.source).toContain('                - {\n                    type: paragraph,\n');
    expect(state.source).toContain('      gap: md # the gap between cards');
  });

  it('puts a new attribute before the children of its node', () => {
    const { state } = applyOps(fixtureState(), [
      { op: 'set', node: 'source-card', attr: 'look.padding', value: 'size.4' },
    ]);
    const card = state.source.slice(state.source.indexOf('id: source-card'));
    expect(card.indexOf('look:')).toBeLessThan(card.indexOf('children:'));
    expect(changedLines(fixture, state.source)).toEqual([]);
  });

  it('inserts a new node with its id first and leaves its neighbours as they were', () => {
    const { state } = applyOps(fixtureState(), [
      {
        op: 'insert',
        at: { parent: 'list', slot: 'children', after: 'title' },
        node: { type: 'divider', id: 'line' },
      },
    ]);
    expect(state.source).toContain(
      '        - { type: heading, id: title, level: 3, text: { t: title } }\n        - id: line\n          type: divider\n',
    );
    expect(changedLines(fixture, state.source)).toEqual([]);
  });

  it('keeps the comment of an attribute that is removed', () => {
    const { state } = applyOps(fixtureState(), [{ op: 'set', node: 'list', attr: 'gap' }]);
    expect(state.source).toContain('# the gap between cards');
    expect(findNode(state.definition, 'list')?.node.gap).toBeUndefined();
  });

  it("a set on a node in a slot's default list changes no line outside it", () => {
    const source = [
      'apiVersion: genai/v1',
      'kind: Block',
      'metadata:',
      '  tenant: "991825827"',
      '  id: element',
      '  name: Element',
      'spec:',
      '  tier: declarative',
      '  title:',
      '    nb: svar',
      '  template:',
      '    version: 1',
      '    slots:',
      '      footer:',
      '        default:',
      '          - id: paragraph-1',
      '            type: paragraph',
      '            text: åpne',
      '            size: md # tail 28',
      '    states: # tail 29',
      '      empty:',
      '        id: tag-2',
      '        type: tag',
      '        text: svar',
      '    root:',
      '      id: stack-1',
      '      type: stack',
      '      children: []',
      '',
    ].join('\n');
    const { state } = applyOps(stateOf(source), [{ op: 'set', node: 'paragraph-1', attr: 'size' }]);
    const before = source.split('\n');
    const after = state.source.split('\n');
    expect(after.slice(0, 18)).toEqual(before.slice(0, 18));
    expect(after.slice(19)).toEqual(before.slice(19));
    expect(after[18]).toContain('# tail 28');
  });

  it("a set on the last of several nodes in a slot's default list keeps the keys after it", () => {
    const source = [
      'apiVersion: genai/v1 # tail 0',
      'kind: Block # tail 1',
      'metadata: # tail 2',
      '  tenant: "991825827" # tail 3',
      '  id: element # tail 4',
      '  name: Element # tail 5',
      'spec: # tail 6',
      '  tier: declarative # tail 7',
      '  title: # tail 8',
      '    nb: kilder # tail 9',
      '  template: # tail 10',
      '    version: 1 # tail 11',
      '    slots: # tail 12',
      '      footer: # tail 13',
      '        default: # tail 14',
      '          - id: paragraph-1 # tail 15',
      '            type: paragraph # tail 16',
      '            text: neste # tail 17',
      '            size: sm # tail 18',
      '          - id: paragraph-2 # tail 19',
      '            type: paragraph # tail 20',
      '            text: mer # tail 21',
      '            size: md # tail 22',
      '    states: # tail 23',
      '      empty: # tail 24',
      '        id: heading-1 # tail 25',
      '        type: heading # tail 26',
      '        level: 2 # tail 27',
      '        text: lukk # tail 28',
      '    root: # tail 29',
      '      id: stack-1 # tail 30',
      '      type: stack # tail 31',
      '      children: [] # tail 32',
      '',
    ].join('\n');
    const { state } = applyOps(stateOf(source), [{ op: 'set', node: 'paragraph-2', attr: 'size' }]);
    const before = source.split('\n');
    const after = state.source.split('\n');
    expect(after.slice(0, 22)).toEqual(before.slice(0, 22));
    expect(after.slice(23)).toEqual(before.slice(23));
    expect(after[22]).toContain('# tail 22');
  });

  it('moves a node with its comment', () => {
    const { state } = applyOps(fixtureState(), [
      { op: 'move', node: 'open', to: { parent: 'list', slot: 'children', after: 'title' } },
    ]);
    const moved = state.source.indexOf('# The open button');
    expect(moved).toBeGreaterThan(state.source.indexOf('id: title'));
    expect(moved).toBeLessThan(state.source.indexOf('id: rows'));
  });

  it('writes a text with setText and a token with setToken', () => {
    const { state } = applyOps(fixtureState(), [
      { op: 'setText', lang: 'nb', key: 'title', value: 'Kildene' },
      setToken('cardGap', 'size.3'),
    ]);
    expect(state.source).toContain(
      'nb: { title: Kildene, empty: Ingen kilder funnet, open: Åpne kilde }',
    );
    expect(state.definition).toMatchObject({
      spec: { template: { tokens: { cardGap: 'size.3' } } },
    });
  });

  it('applies all ops or none', () => {
    const before = fixtureState();
    expect(
      refusal(() =>
        applyOps(before, [
          { op: 'set', node: 'open', attr: 'variant', value: 'primary' },
          { op: 'set', node: 'missing', attr: 'variant', value: 'primary' },
        ]),
      ),
    ).toBe('unknown-node');
    expect(findNode(before.definition, 'open')?.node.variant).toBe('tertiary');
  });
});

describe('what an op may not do', () => {
  const definition = fixtureState().definition;
  const refused = (op: Op) => refusal(() => applyToDefinition(definition, [op]));

  it('refuses a set of the id or the type', () => {
    expect(refused({ op: 'set', node: 'open', attr: 'id', value: 'other' })).toBe('protected-attr');
    expect(refused({ op: 'set', node: 'open', attr: 'type', value: 'link' })).toBe(
      'protected-attr',
    );
  });

  it('refuses a set that adds or drops nodes', () => {
    expect(refused({ op: 'set', node: 'list', attr: 'children', value: [] })).toBe(
      'nodes-through-set',
    );
    expect(refused({ op: 'setField', path: ['spec', 'template', 'states'], value: {} })).toBe(
      'nodes-through-set',
    );
  });

  it('refuses a field that names the element or its organisation', () => {
    expect(refused({ op: 'setField', path: ['metadata', 'tenant'], value: '1' })).toBe(
      'protected-field',
    );
    expect(refused({ op: 'setField', path: ['metadata'], value: { name: 'x' } })).toBe(
      'protected-field',
    );
    expect(refused({ op: 'setField', path: ['kind'], value: 'Service' })).toBe('protected-field');
  });

  it('refuses a field op that reaches into a node', () => {
    expect(
      refused({ op: 'setField', path: ['spec', 'template', 'root', 'gap'], value: 'sm' }),
    ).toBe('protected-field');
  });

  it('refuses a move into its own subtree', () => {
    expect(
      refused({
        op: 'move',
        node: 'rows',
        to: { parent: 'source-card', slot: 'children', after: null },
      }),
    ).toBe('into-itself');
  });

  it('refuses an insert that brings an id already in use', () => {
    expect(
      refused({
        op: 'insert',
        at: { parent: 'list', slot: 'children', after: null },
        node: { type: 'divider', id: 'open' },
      }),
    ).toBe('duplicate-id');
  });

  it('refuses to remove or move the root', () => {
    expect(refused({ op: 'remove', node: 'list' })).toBe('root');
  });

  it('refuses a node in a state that already has one', () => {
    expect(
      refused({ op: 'insert', at: { state: 'empty' }, node: { type: 'divider', id: 'line' } }),
    ).toBe('state-taken');
  });
});

describe('reading the YAML pane', () => {
  const problem = (text: string) => {
    const parsed = parseSource(text);
    return parsed.ok ? undefined : parsed.problems[0];
  };

  it('refuses anchors, aliases and tags with their line', () => {
    expect(problem('kind: Block\nspec: &a { tier: declarative }\n')).toMatchObject({
      code: 'anchor',
      line: 2,
    });
    expect(problem('kind: Block\nspec: !!map { tier: declarative }\n')).toMatchObject({
      code: 'tag',
      line: 2,
    });
    expect(problem('a: &x 1\nb: *x\n')?.code).toMatch(/anchor|alias|syntax/);
  });

  it('refuses a duplicate key and a tab indent with their line', () => {
    expect(problem('kind: Block\nkind: Block\n')).toMatchObject({ code: 'duplicate-key', line: 2 });
    expect(problem('kind: Block\nspec:\n\ttier: declarative\n')).toMatchObject({
      code: 'tab',
      line: 3,
    });
  });

  it('refuses text that is not a mapping or is too large', () => {
    expect(problem('- one\n')?.code).toBe('not-a-mapping');
    expect(problem(`kind: Block\nx: '${'a'.repeat(70_000)}'\n`)?.code).toBe('too-large');
  });

  it('turns an edit in the pane into ops by node id', () => {
    const diffed = diffSource(fixtureState(), fixture.replace('level: 3', 'level: 2'));
    expect(diffed.ok && diffed.ops).toEqual([
      { op: 'set', node: 'title', attr: 'level', value: 2 },
    ]);
  });

  it('keeps the pane text as typed when only its formatting changes', () => {
    const typed = fixture.replace('gap: md # the gap', 'gap:   md    # the gap');
    const diffed = diffSource(fixtureState(), typed);
    expect(diffed.ok && diffed.ops).toEqual([]);
    expect(diffed.ok && diffed.state.source).toBe(typed);
  });

  it('gives a pasted copy fresh ids and a new node an id after its type', () => {
    const pasted = fixture.replace(
      '        - { type: slot, id: footer, name: footer }',
      '        - { type: heading, id: title, level: 3, text: { t: title } }\n        - type: divider\n        - { type: slot, id: footer, name: footer }',
    );
    const diffed = diffSource(fixtureState(), pasted);
    if (!diffed.ok) throw new Error('not parsed');
    expect(idProblems(diffed.state.definition)).toEqual([]);
    expect(diffed.state.source).toContain('{ type: heading, id: heading-1, level: 3');
    expect(diffed.state.source).toContain('- type: divider\n          id: divider-1\n');
    expect(diffed.ops.map((op) => op.op)).toEqual(['insert', 'insert']);
  });
});

describe('node ids', () => {
  it('fills missing ids as type and number, skipping ids in use, like block spec v2', () => {
    const filled = withIds({
      spec: {
        template: {
          root: {
            type: 'stack',
            children: [
              { type: 'heading', id: 'heading-1' },
              { type: 'heading' },
              { type: 'keyValue' },
            ],
          },
        },
      },
    });
    expect(JSON.stringify(filled)).toContain('"id":"heading-2"');
    expect(JSON.stringify(filled)).toContain('"id":"keyvalue-1"');
    expect(JSON.stringify(filled)).toContain('"id":"stack-1"');
  });

  it('adds missing ids to the text right after the type', () => {
    const state = stateOf(
      'kind: Block\nspec:\n  template:\n    root:\n      type: stack # top\n      children: []\n',
    );
    expect(sourceWithIds(state).source).toBe(
      'kind: Block\nspec:\n  template:\n    root:\n      type: stack # top\n      id: stack-1\n      children: []\n',
    );
  });

  it('mints fresh ids for a duplicated subtree', () => {
    const found = findNode(fixtureState().definition, 'source-card');
    const copy = mintIds(found?.node as never, ['source-card', 'source-title', 'excerpt', 'open']);
    expect(JSON.stringify(copy)).not.toMatch(/"id":"(source-card|open|excerpt|source-title)"/);
  });
});

describe('emitting an edition without stored YAML', () => {
  it('writes keys in the canonical order with node ids first', () => {
    const text = emitSource({
      spec: {
        template: {
          root: { children: [], type: 'stack', id: 'list', look: { gap: 'size.2' }, gap: 'sm' },
          version: 1,
        },
        tier: 'declarative',
      },
      kind: 'Block',
      apiVersion: 'genai/v1',
    });
    expect(text).toBe(
      'apiVersion: genai/v1\nkind: Block\nspec:\n  tier: declarative\n  template:\n    version: 1\n    root:\n      id: list\n      type: stack\n      gap: sm\n      look:\n        gap: size.2\n      children: []\n',
    );
  });
});

describe('merging two people’s ops', () => {
  const base = fixtureState().definition;

  it('reports two moves of the same node to different places', () => {
    const merged = rebase(
      base,
      [{ op: 'move', node: 'open', to: { parent: 'list', slot: 'children', after: null } }],
      [{ op: 'move', node: 'open', to: { slotDefault: 'footer', after: null } }],
    );
    expect(merged.conflicts).toMatchObject([{ node: 'open', reason: 'moved' }]);
  });

  it('reports my removal of a node the other side edited inside', () => {
    const merged = rebase(
      base,
      [{ op: 'remove', node: 'rows' }],
      [{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }],
    );
    expect(merged.conflicts).toMatchObject([{ node: 'rows', reason: 'removed' }]);
    expect(resolution(merged.conflicts[0] as never, 'mine')).toEqual([
      { op: 'remove', node: 'rows' },
    ]);
  });

  it('restores my edited node when I keep mine over their removal', () => {
    const merged = rebase(
      base,
      [{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }],
      [{ op: 'remove', node: 'source-card' }],
    );
    const [conflict] = merged.conflicts;
    const restored = applyToDefinition(
      merged.definition,
      resolution(conflict as never, 'mine'),
    ).definition;
    expect(findNode(restored, 'open')?.node.variant).toBe('primary');
    expect(resolution(conflict as never, 'theirs')).toEqual([]);
  });

  it('drops an op the other side already made', () => {
    const op: Op = { op: 'set', node: 'open', attr: 'variant', value: 'primary' };
    expect(rebase(base, [op], [op])).toMatchObject({ ops: [], conflicts: [] });
  });

  it('places an insert at the end when the node it followed is gone', () => {
    const merged = rebase(
      base,
      [
        {
          op: 'insert',
          at: { parent: 'list', slot: 'children', after: 'title' },
          node: { type: 'divider', id: 'line' },
        },
      ],
      [{ op: 'remove', node: 'title' }],
    );
    expect(merged.conflicts).toEqual([]);
    expect(findNode(merged.definition, 'line')).toBeDefined();
  });
});

const harness = () => {
  let current: ServedDraft = { draft: 'draft-1', revision: 0, state: fixtureState() };
  const log: DraftEntry[] = [];
  let online = true;
  const send = async (request: OpsRequest) => {
    if (!online) throw new Error('offline');
    const answer = answerOps(current, log, request, { by: 'test', at: '2026-11-29T00:00:00Z' });
    if ('invalid' in answer) throw answer.invalid;
    if (answer.next && answer.entry) {
      current = answer.next;
      log.push(answer.entry);
    }
    return answer.response;
  };
  const session = (client: string) =>
    createDraftSession({
      draft: { id: current.draft, revision: current.revision, state: current.state },
      send,
      client,
    });
  return {
    session,
    get current() {
      return current;
    },
    log,
    offline: (value: boolean) => {
      online = !value;
    },
    end: () => {
      current = { ...current, draft: 'draft-2' };
    },
  };
};

describe('a draft session', () => {
  it('saves ops and ends with the server state', async () => {
    const server = harness();
    const kari = server.session('kari');
    kari.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }]);
    expect(kari.status).toBe('saving');
    await kari.flush();
    expect(kari.status).toBe('saved');
    expect(kari.revision).toBe(1);
    expect(kari.state).toEqual(server.current.state);
  });

  it('brings two people editing different nodes to the same draft', async () => {
    const server = harness();
    const kari = server.session('kari');
    const ola = server.session('ola');
    kari.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }]);
    ola.apply([{ op: 'set', node: 'title', attr: 'level', value: 2 }]);
    await kari.flush();
    await ola.flush();
    kari.receive(server.log);
    expect(ola.state.definition).toEqual(server.current.state.definition);
    expect(kari.state.definition).toEqual(server.current.state.definition);
    expect(findNode(server.current.state.definition, 'open')?.node.variant).toBe('primary');
    expect(findNode(server.current.state.definition, 'title')?.node.level).toBe(2);
  });

  it('shows a conflict per node and saves the choice', async () => {
    const server = harness();
    const kari = server.session('kari');
    const ola = server.session('ola');
    kari.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }]);
    ola.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'secondary' }]);
    await kari.flush();
    await ola.flush();
    expect(ola.status).toBe('conflict');
    expect(ola.conflicts).toMatchObject([{ node: 'open', reason: 'same-attr' }]);
    ola.resolve(ola.conflicts[0] as never, 'mine');
    await ola.flush();
    expect(ola.status).toBe('saved');
    expect(findNode(server.current.state.definition, 'open')?.node.variant).toBe('secondary');
  });

  it('keeps the edit when the server cannot be reached and sends it later', async () => {
    const server = harness();
    const kari = server.session('kari');
    server.offline(true);
    kari.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }]);
    await kari.flush();
    expect(kari.status).toBe('offline');
    server.offline(false);
    await kari.flush();
    expect(kari.status).toBe('saved');
    expect(findNode(server.current.state.definition, 'open')?.node.variant).toBe('primary');
  });

  it('stops when the draft was published or discarded', async () => {
    const server = harness();
    const kari = server.session('kari');
    server.end();
    kari.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }]);
    await kari.flush();
    expect(kari.status).toBe('gone');
  });

  it('keeps the pane text as typed on the server', async () => {
    const server = harness();
    const kari = server.session('kari');
    const typed = fixture.replace('level: 3', 'level:   2');
    expect(kari.setSource(typed)).toEqual([]);
    await kari.flush();
    expect(server.current.state.source).toBe(typed);
    expect(server.log[0]).toMatchObject({ sourceReplaced: true, source: typed });
  });

  it('stops sending edits the server refused, drops them and sends later edits again', async () => {
    const sent: OpsRequest[] = [];
    let refuse = true;
    const kari = createDraftSession({
      draft: { id: 'draft-1', revision: 0, state: fixtureState() },
      send: async (request) => {
        sent.push(request);
        if (refuse) throw new OpsRefused({ status: 422 });
        return {
          ok: true,
          draft: 'draft-1',
          revision: 1,
          source: applyOps(fixtureState(), request.ops).state.source,
          definition: applyOps(fixtureState(), request.ops).state.definition,
          missed: [],
        };
      },
    });
    kari.apply([{ op: 'set', node: 'open', attr: 'variant', value: 'primary' }]);
    await kari.flush();
    await kari.flush();

    expect(kari.status).toBe('refused');
    expect(sent).toHaveLength(1);
    expect(kari.state.source).toBe(fixture);

    refuse = false;
    kari.apply([{ op: 'set', node: 'title', attr: 'level', value: 2 }]);
    await kari.flush();

    expect(kari.status).toBe('saved');
    expect(sent[1]?.ops).toEqual([{ op: 'set', node: 'title', attr: 'level', value: 2 }]);
  });

  it('keeps an undo step it could not apply', async () => {
    const server = harness();
    const kari = server.session('kari');
    const ola = server.session('ola');
    kari.apply([{ op: 'set', node: 'excerpt', attr: 'variant', value: 'muted' }]);
    await kari.flush();
    ola.receive(server.log);
    ola.apply([{ op: 'remove', node: 'excerpt' }]);
    await ola.flush();
    kari.receive(server.log);

    kari.undo();

    expect(kari.canUndo).toBe(true);
    expect(findNode(kari.state.definition, 'excerpt')).toBeUndefined();
  });

  it('keeps the last valid state while the pane text does not parse', () => {
    const server = harness();
    const kari = server.session('kari');
    const problems = kari.setSource('kind: Block\nkind: Block\n');
    expect(problems[0]?.code).toBe('duplicate-key');
    expect(kari.status).toBe('invalid');
    expect(kari.state.source).toBe(fixture);
  });

  it('undoes and redoes one group across stage and pane', async () => {
    const server = harness();
    const kari = server.session('kari');
    kari.apply([
      { op: 'set', node: 'open', attr: 'variant', value: 'primary' },
      { op: 'remove', node: 'excerpt' },
    ]);
    kari.setSource(kari.state.source.replace('level: 3', 'level: 4'));
    kari.undo();
    kari.undo();
    expect(kari.state.source).toBe(fixture);
    kari.redo();
    expect(findNode(kari.state.definition, 'excerpt')).toBeUndefined();
    await kari.flush();
    expect(server.current.state.definition).toEqual(kari.state.definition);
  });
});

describe('the in-memory draft store', () => {
  const draft = {
    tenant: '991825827',
    block: 'source-list',
    draft: 'd1',
    revision: 0,
    baseVersion: 1,
    source: fixture,
    definition: fixtureState().definition as BlockDoc,
    updatedBy: 'kari',
    updatedAt: '2026-11-29T00:00:00Z',
  };
  const entry = (revision: number): DraftEntry => ({
    revision,
    ops: [],
    sourceReplaced: false,
    by: 'kari',
    at: draft.updatedAt,
  });

  it('advances only from the revision it holds', async () => {
    const store = new InMemoryBlockDrafts();
    expect(await store.create(draft)).toBe(true);
    expect(await store.create(draft)).toBe(false);
    expect(await store.advance({ ...draft, revision: 1 }, entry(1), 0)).toBe(true);
    expect(await store.advance({ ...draft, revision: 1 }, entry(1), 0)).toBe(false);
    expect(await store.since(draft.tenant, draft.block, 'd1', 0)).toHaveLength(1);
    expect(await store.since(draft.tenant, draft.block, 'other', 0)).toEqual([]);
  });

  it('keeps each organisation to its own drafts', async () => {
    const store = new InMemoryBlockDrafts();
    await store.create(draft);
    expect(await store.list('other')).toEqual([]);
    expect(await store.get('other', draft.block)).toBeUndefined();
    expect(await store.remove('other', draft.block, 'd1')).toBe(false);
    expect(await store.remove(draft.tenant, draft.block, 'd1')).toBe(true);
  });
});
