import fc from 'fast-check';
import { parseDocument } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  applyOps,
  applySourceOps,
  applyToDefinition,
  createDraftSession,
  diffDefinitions,
  diffSource,
  emitSource,
  mintIds,
  parseSource,
  rebase,
  withIds,
  type BlockDoc,
  type Op,
  type Place,
  type SpecNode,
} from './index.js';
import { indexNodes, subtreeIds, walk } from './tree.js';

const word = fc.constantFrom('kilder', 'svar', 'tittel', 'mer', 'lukk', 'åpne', 'neste');
const text = fc.oneof(
  word.map((t) => ({ t })),
  fc.constantFrom('s.title', 's.excerpt', 'question.text').map((bind) => ({ bind })),
  word,
);

const leaf: fc.Arbitrary<SpecNode> = fc.oneof(
  fc.record({ type: fc.constant('heading'), level: fc.constantFrom(2, 3, 4), text }),
  fc.record(
    { type: fc.constant('paragraph'), text, size: fc.constantFrom('sm', 'md') },
    { requiredKeys: ['type', 'text'] },
  ),
  fc.record({ type: fc.constant('divider') }),
  fc.record(
    { type: fc.constant('tag'), text, color: fc.constantFrom('info', 'success') },
    { requiredKeys: ['type', 'text'] },
  ),
  fc.record({
    type: fc.constant('button'),
    variant: fc.constantFrom('primary', 'tertiary'),
    text: word.map((t) => ({ t })),
    event: fc.constant({ name: 'ask', question: 'Mer?' }),
  }),
);

const { node } = fc.letrec<{ node: SpecNode }>((tie) => ({
  node: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    leaf,
    fc.record(
      {
        type: fc.constant('stack'),
        gap: fc.constantFrom('sm', 'md', 'lg'),
        children: fc.array(tie('node'), { maxLength: 3 }),
      },
      { requiredKeys: ['type', 'children'] },
    ),
    fc.record(
      {
        type: fc.constant('card'),
        variant: fc.constantFrom('default', 'tinted'),
        look: fc.record({ padding: fc.constantFrom('size.2', 'size.4') }),
        children: fc.array(tie('node'), { maxLength: 3 }),
      },
      { requiredKeys: ['type', 'children'] },
    ),
    fc.record({ type: fc.constant('list'), items: fc.array(tie('node'), { maxLength: 2 }) }),
    fc.record(
      {
        type: fc.constant('if'),
        when: fc.constant({ exists: 'sources' }),
        then: fc.array(tie('node'), { maxLength: 2 }),
        else: fc.array(tie('node'), { maxLength: 2 }),
      },
      { requiredKeys: ['type', 'when', 'then'] },
    ),
  ),
}));

const definition: fc.Arbitrary<BlockDoc> = fc
  .record(
    {
      children: fc.array(node, { maxLength: 4 }),
      empty: fc.option(leaf, { nil: undefined }),
      footer: fc.option(fc.array(leaf, { maxLength: 2 }), { nil: undefined }),
      title: word,
      texts: fc.dictionary(word, word, { maxKeys: 3 }),
    },
    { requiredKeys: ['children', 'title', 'texts'] },
  )
  .map(({ children, empty, footer, title, texts }) =>
    withIds({
      apiVersion: 'genai/v1',
      kind: 'Block',
      metadata: { tenant: '991825827', id: 'element', name: 'Element' },
      spec: {
        tier: 'declarative',
        title: { nb: title, en: title },
        zones: ['main'],
        texts: { nb: { ...texts }, en: { ...texts } },
        template: {
          version: 1,
          ...(empty ? { states: { empty } } : {}),
          ...(footer ? { slots: { footer: { allow: ['tag', 'button'], default: footer } } } : {}),
          root: { type: 'stack', children },
        },
      },
    }),
  );

const annotated = (source: string, seed: number[]) => {
  const lines = source.trimEnd().split('\n');
  const out: string[] = [];
  lines.forEach((line, i) => {
    const pick = seed[i % seed.length] as number;
    const indent = /^\s*/.exec(line)?.[0] ?? '';
    if (pick % 5 === 0) out.push(`${indent}# note ${i}`);
    if (pick % 7 === 0 && i > 0) out.push('');
    out.push(pick % 3 === 0 && !/[|>]$/.test(line) ? `${line} # tail ${i}` : line);
  });
  return `${out.join('\n')}\n`;
};

const containers = (doc: BlockDoc): Place[] =>
  walk(doc).flatMap((visit) => {
    const { node: n } = visit;
    const id = n.id as string;
    const slots = (['children', 'items', 'then', 'else'] as const).filter((slot) =>
      Array.isArray(n[slot]),
    );
    return slots.flatMap((slot) => {
      const list = n[slot] as SpecNode[];
      return [null, ...list.map((child) => child.id as string)].map((after) => ({
        parent: id,
        slot,
        after,
      }));
    });
  });

let fresh = 0;
const opFor = (doc: BlockDoc): fc.Arbitrary<Op> => {
  const visits = walk(doc);
  const ids = visits.map((visit) => visit.node.id as string);
  const placed = visits.filter((visit) => visit.place).map((visit) => visit.node.id as string);
  const places = containers(doc);
  const options: fc.Arbitrary<Op>[] = [
    fc
      .record({
        node: fc.constantFrom(...ids),
        attr: fc.constantFrom('variant', 'gap', 'size', 'x-note', 'look.padding', 'look.radius'),
        value: fc.option(fc.constantFrom('sm', 'tinted', 'size.3', 'radius.md', 'ny'), {
          nil: undefined,
        }),
      })
      .map(({ node: n, attr, value }) => ({
        op: 'set',
        node: n,
        attr,
        ...(value === undefined ? {} : { value }),
      })),
    fc
      .record({
        lang: fc.constantFrom('nb', 'en'),
        key: word,
        value: fc.option(word, { nil: undefined }),
      })
      .map(({ lang, key, value }) => ({
        op: 'setText',
        lang,
        key,
        ...(value === undefined ? {} : { value }),
      })),
    fc
      .record({
        path: fc.constantFrom(
          ['metadata', 'name'],
          ['spec', 'title', 'nb'],
          ['spec', 'template', 'tokens', 'gap'],
        ),
        value: word,
      })
      .map(({ path, value }) => ({ op: 'setField', path: [...path], value })),
  ];
  if (places.length > 0)
    options.push(
      fc.record({ at: fc.constantFrom(...places), leaf }).map(({ at, leaf: l }) => {
        fresh += 1;
        return { op: 'insert', at, node: { ...l, id: `fresh-${fresh}` } };
      }),
    );
  if (placed.length > 0) {
    options.push(fc.constantFrom(...placed).map((id) => ({ op: 'remove', node: id }) as Op));
    const moves = placed.flatMap((id) => {
      const inside = new Set(subtreeIds(indexNodes(doc).get(id)?.node as SpecNode));
      return places
        .filter((place) => 'parent' in place && !inside.has(place.parent) && place.after !== id)
        .map((to) => ({ op: 'move', node: id, to }) as Op);
    });
    if (moves.length > 0) options.push(fc.constantFrom(...moves));
  }
  return fc.oneof(...options);
};

const opsFor = (doc: BlockDoc, count: number): fc.Arbitrary<Op[]> =>
  count === 0
    ? fc.constant([])
    : opFor(doc).chain((op) => {
        const next = applyToDefinition(doc, [op]).definition;
        return opsFor(next, count - 1).map((rest) => [op, ...rest]);
      });

const withOps = (max: number) =>
  definition.chain((doc) =>
    fc.integer({ min: 1, max }).chain((count) => opsFor(doc, count).map((ops) => ({ doc, ops }))),
  );

const seed = fc.array(fc.nat(100), { minLength: 1, maxLength: 20 });

const parsed = (source: string) => {
  const result = parseSource(source);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.definition;
};

const comments = (source: string) => source.match(/# (note|tail) \d+/g) ?? [];

const runs = { numRuns: 150 };

describe('the YAML source of a design element', () => {
  it('emits a definition so it parses back to the same data', () => {
    fc.assert(
      fc.property(definition, (doc) => {
        expect(parsed(emitSource(doc))).toEqual(doc);
      }),
      runs,
    );
  });

  it('applies an op to the text and the data alike, so they never drift', () => {
    fc.assert(
      fc.property(withOps(4), seed, ({ doc, ops }, marks) => {
        const source = annotated(emitSource(doc), marks);
        const after = applyOps({ definition: doc, source }, ops).state;
        expect(parsed(after.source)).toEqual(applyToDefinition(doc, ops).definition);
        expect(after.definition).toEqual(applyToDefinition(doc, ops).definition);
      }),
      runs,
    );
  });

  it('keeps every comment through an op that removes nothing', () => {
    fc.assert(
      fc.property(withOps(3), seed, ({ doc, ops }, marks) => {
        fc.pre(ops.every((op) => op.op !== 'remove'));
        const source = annotated(emitSource(doc), marks);
        const after = applyOps({ definition: doc, source }, ops).state.source;
        expect(comments(after).sort()).toEqual(comments(source).sort());
      }),
      runs,
    );
  });

  it('changes no line outside the node a set touches', () => {
    fc.assert(
      fc.property(withOps(1), seed, ({ doc, ops }, marks) => {
        const [op] = ops as [Op];
        fc.pre(op.op === 'set');
        const source = annotated(emitSource(doc), marks);
        const after = applyOps({ definition: doc, source }, [op]).state.source;
        const found = indexNodes(doc).get(op.node);
        const yamlNode = parseDocument(source).getIn(found?.path ?? [], true) as {
          range: [number, number, number];
        };
        const first = source.slice(0, yamlNode.range[0]).split('\n').length - 1;
        const last = source.slice(0, yamlNode.range[2]).split('\n').length - 1;
        const before = source.split('\n');
        const kept = after.split('\n');
        const outside = (lines: string[], end: number) => [
          ...lines.slice(0, first),
          ...lines.slice(lines.length - (before.length - end)),
        ];
        const tail = last + 1;
        expect(outside(kept, tail)).toEqual(outside(before, tail));
      }),
      runs,
    );
  });

  it('gives no ops for a pure reformat of the text and keeps the text as typed', () => {
    fc.assert(
      fc.property(definition, seed, (doc, marks) => {
        const state = { definition: doc, source: emitSource(doc) };
        const reformatted = annotated(state.source, marks);
        const diffed = diffSource(state, reformatted);
        expect(diffed.ok && diffed.ops).toEqual([]);
        expect(diffed.ok && diffed.state.source).toBe(reformatted);
      }),
      runs,
    );
  });
});

describe('ops on a design element', () => {
  it('undo by the inverse ops gives back the same data', () => {
    fc.assert(
      fc.property(withOps(4), ({ doc, ops }) => {
        const { definition: after, inverse } = applyToDefinition(doc, ops);
        expect(applyToDefinition(after, inverse).definition).toEqual(doc);
      }),
      runs,
    );
  });

  it('undo in a session gives back the exact text bytes', () => {
    fc.assert(
      fc.property(withOps(3), seed, ({ doc, ops }, marks) => {
        const source = annotated(emitSource(doc), marks);
        const session = createDraftSession({
          draft: { id: 'd', revision: 0, state: { definition: doc, source } },
          send: () => Promise.reject(new Error('offline')),
        });
        for (const op of ops) session.apply([op]);
        ops.forEach(() => session.undo());
        expect(session.state.source).toBe(source);
        expect(session.state.definition).toEqual(doc);
      }),
      runs,
    );
  });

  it('a diff of two definitions applies back to the second', () => {
    fc.assert(
      fc.property(withOps(5), ({ doc, ops }) => {
        const after = applyToDefinition(doc, ops).definition;
        expect(applyToDefinition(doc, diffDefinitions(doc, after)).definition).toEqual(after);
      }),
      runs,
    );
  });

  it('a diff of two unrelated definitions applies back to the second', () => {
    fc.assert(
      fc.property(definition, definition, (a, b) => {
        expect(applyToDefinition(a, diffDefinitions(a, b)).definition).toEqual(b);
      }),
      runs,
    );
  });

  it('a diff of a definition with itself is empty', () => {
    fc.assert(
      fc.property(definition, (doc) => {
        expect(diffDefinitions(doc, structuredClone(doc))).toEqual([]);
      }),
      runs,
    );
  });
});

const setsOn = (doc: BlockDoc, ids: string[]) =>
  fc
    .array(
      fc.record({
        node: fc.constantFrom(...ids),
        attr: fc.constantFrom('variant', 'gap', 'x-note', 'look.padding'),
        value: fc.constantFrom('sm', 'tinted', 'size.3', 'ny'),
      }),
      { minLength: 1, maxLength: 4 },
    )
    .map((sets) => sets.map((s) => ({ op: 'set', ...s }) as Op));

describe('merging two people’s ops', () => {
  it('ops on different nodes commute and are never reported', () => {
    fc.assert(
      fc.property(
        definition.filter((doc) => walk(doc).length >= 2),
        fc.nat(),
        (doc, cut) => {
          const ids = walk(doc).map((visit) => visit.node.id as string);
          const split = 1 + (cut % (ids.length - 1));
          return fc.assert(
            fc.property(
              setsOn(doc, ids.slice(0, split)),
              setsOn(doc, ids.slice(split)),
              (mine, theirs) => {
                const merged = rebase(doc, mine, theirs);
                expect(merged.conflicts).toEqual([]);
                const one = applyToDefinition(
                  applyToDefinition(doc, theirs).definition,
                  merged.ops,
                ).definition;
                const two = applyToDefinition(
                  applyToDefinition(doc, mine).definition,
                  theirs,
                ).definition;
                expect(one).toEqual(two);
              },
            ),
            { numRuns: 5 },
          );
        },
      ),
      { numRuns: 40 },
    );
  });

  it('two different values for the same node and attribute are always reported', () => {
    fc.assert(
      fc.property(definition, fc.nat(), (doc, pick) => {
        const ids = walk(doc).map((visit) => visit.node.id as string);
        const id = ids[pick % ids.length] as string;
        const merged = rebase(
          doc,
          [{ op: 'set', node: id, attr: 'gap', value: 'sm' }],
          [{ op: 'set', node: id, attr: 'gap', value: 'lg' }],
        );
        expect(merged.ops).toEqual([]);
        expect(merged.conflicts).toMatchObject([{ node: id, reason: 'same-attr' }]);
      }),
      runs,
    );
  });

  it('an edit on a node the other side removed is always reported', () => {
    fc.assert(
      fc.property(definition, fc.nat(), (doc, pick) => {
        const placed = walk(doc).filter((visit) => visit.place);
        fc.pre(placed.length > 0);
        const target = placed[pick % placed.length]?.node as SpecNode;
        const inner = subtreeIds(target);
        const edited = inner[pick % inner.length] as string;
        const merged = rebase(
          doc,
          [{ op: 'set', node: edited, attr: 'x-note', value: 'mine' }],
          [{ op: 'remove', node: target.id as string }],
        );
        expect(merged.conflicts).toMatchObject([{ node: target.id, reason: 'removed' }]);
        expect(merged.conflicts[0]?.restore).toMatchObject({ op: 'insert' });
      }),
      runs,
    );
  });
});

describe('node ids', () => {
  it('filling ids twice changes nothing the second time', () => {
    fc.assert(
      fc.property(definition, (doc) => {
        const stripped = structuredClone(doc);
        for (const visit of walk(stripped))
          if (Number(visit.node.id?.length) % 2 === 0) delete visit.node.id;
        const once = withIds(stripped);
        expect(withIds(once)).toEqual(once);
      }),
      runs,
    );
  });

  it('an op never changes the id of a node it does not touch', () => {
    fc.assert(
      fc.property(withOps(3), ({ doc, ops }) => {
        let state = doc;
        const removed = new Set<string>();
        for (const op of ops) {
          if (op.op === 'remove')
            for (const id of subtreeIds(indexNodes(state).get(op.node)?.node as SpecNode))
              removed.add(id);
          state = applyToDefinition(state, [op]).definition;
        }
        const now = indexNodes(state);
        for (const visit of walk(doc)) {
          const id = visit.node.id as string;
          if (removed.has(id)) continue;
          expect(now.get(id)?.node.type).toBe(visit.node.type);
        }
      }),
      runs,
    );
  });

  it('a duplicated node never brings an id that is already taken', () => {
    fc.assert(
      fc.property(definition, fc.nat(), (doc, pick) => {
        const visits = walk(doc);
        const original = visits[pick % visits.length]?.node as SpecNode;
        const taken = new Set(visits.map((visit) => visit.node.id as string));
        const copy = mintIds(original, taken);
        for (const id of subtreeIds(copy)) expect(taken.has(id)).toBe(false);
        expect(new Set(subtreeIds(copy)).size).toBe(subtreeIds(copy).length);
      }),
      runs,
    );
  });

  it('applySourceOps with no ops returns the text untouched', () => {
    fc.assert(
      fc.property(definition, seed, (doc, marks) => {
        const source = annotated(emitSource(doc), marks);
        expect(applySourceOps({ definition: doc, source }, []).source).toBe(source);
      }),
      { numRuns: 20 },
    );
  });
});
