// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { translator } from '../../i18n';
import { ownFields } from './AdjustPanel';
import { looksOf } from '../../api/design';
import { mergeLooks } from './Catalogue';
import { handoffTarget, reviewOf, selectionPointers } from './ClaudeHandoff';
import { bundledDefinition } from './CodeBundle';
import { checkMessages, checkSource } from './CodePane';
import { partLabel, variableLabel } from './labels';
import {
  axesOf,
  lookStyle,
  partTexts,
  partVariables,
  strongerText,
  textOf,
  type LookManifest,
} from './look';
import { newElementPrompt } from './NewElement';
import { matchCommands } from './Palette';
import { focusRoots, measureProblems, pickAt, stepPast } from './Stage';
import {
  applyChanges,
  claudeUrl,
  applyOps,
  applyToHistory,
  diffDocs,
  emitSource,
  hunksOf,
  parseSource,
  redoHistory,
  startHistory,
  undoHistory,
  type Doc,
} from './studio-model';
import { issueBody } from './StudioDialogs';
import type { BlockSummary } from '@genai/contracts/blocks';

const t = translator('nb');

const manifest: LookManifest = {
  variables: {
    '--genai-sources-title-gap': { type: 'size', default: 'size.2' },
    '--genai-sources-caption-color': { type: 'textColor', default: 'color.text-subtle' },
    '--genai-sources-body-padding': { type: 'fixed', default: 'var(--_body-padding)' },
  },
  texts: { 'sources.title': [] },
};

const look = (spec: Doc = {}): Doc => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant: '999888777', id: 'sources' },
  spec: { tier: 'built-in', builtIn: 'sources', look: {}, texts: {}, ...spec },
});

const block = (): Doc => ({
  apiVersion: 'genai/v1',
  kind: 'Block',
  metadata: { tenant: '999888777', id: 'kildeliste' },
  spec: {
    tier: 'declarative',
    template: {
      tokens: { cardGap: 'size.3' },
      variants: {
        emphasis: {
          values: ['plain', 'tinted'],
          default: 'plain',
          apply: { tinted: { card: { variant: 'tinted' } } },
        },
      },
      root: {
        type: 'stack',
        id: 'list',
        look: { gap: 'cardGap' },
        children: [
          { type: 'heading', id: 'title', text: { t: 'title' } },
          {
            type: 'card',
            id: 'card',
            look: { padding: 'size.4' },
            children: [{ type: 'paragraph', id: 'body' }],
          },
        ],
      },
    },
  },
});

describe('the draft history', () => {
  it('records one entry per change, undoes and redoes it, and keeps the source in sync', () => {
    let history = startHistory(look());
    history = applyToHistory(
      history,
      [{ op: 'setField', path: ['spec', 'look', '--genai-sources-title-gap'], value: 'size.4' }],
      'Luft',
      'stage',
    );
    history = applyToHistory(
      history,
      [{ op: 'setText', lang: 'nb', key: 'sources.title', value: 'Kildene' }],
      'Tekst',
      'panel',
    );
    expect(history.past.map((e) => [e.label, e.origin])).toEqual([
      ['Luft', 'stage'],
      ['Tekst', 'panel'],
    ]);
    expect(history.draft.source).toContain('--genai-sources-title-gap: size.4');
    expect(history.draft.source).toContain('sources.title: Kildene');
    const undone = undoHistory(history);
    expect(undone.draft.source).not.toContain('Kildene');
    expect(redoHistory(undone).draft).toEqual(history.draft);
  });

  it('adds no entry for a change that changes nothing', () => {
    const history = startHistory(look());
    expect(
      applyToHistory(
        history,
        [{ op: 'setField', path: ['spec', 'tier'], value: 'built-in' }],
        'Ingen',
        'panel',
      ),
    ).toBe(history);
  });

  it('deletes a field when an op sets no value', () => {
    const doc = applyOps(look({ look: { '--genai-sources-title-gap': 'size.4' } }), [
      { op: 'setField', path: ['spec', 'look', '--genai-sources-title-gap'] },
    ]);
    expect((doc.spec as Doc).look).toEqual({});
  });
});

describe('the source check', () => {
  const say = checkMessages(t, 'Kilder');
  it('accepts tokens and refuses raw values, unknown variables, fixed variables and unknown texts', () => {
    const base = look();
    const ok = checkSource(
      emitSource(look({ look: { '--genai-sources-title-gap': 'size.4' } })),
      base,
      { kind: 'look', manifest },
      say,
      t,
    );
    expect('definition' in ok).toBe(true);
    const bad = checkSource(
      emitSource(
        look({
          look: {
            '--genai-sources-title-gap': '8px',
            '--genai-sources-nope': 'size.1',
            '--genai-sources-body-padding': 'size.1',
          },
          texts: { nb: { 'sources.nope': 'x' } },
        }),
      ),
      base,
      { kind: 'look', manifest },
      say,
      t,
    );
    expect('problems' in bad && bad.problems.map((p) => p.message)).toEqual([
      '«8px» er ikke et designtoken. Bruk for eksempel size.2.',
      'Kilder har ingen variabel --genai-sources-nope.',
      '--genai-sources-body-padding kan ikke endres.',
      'Kilder har ingen tekst sources.nope.',
    ]);
  });

  it('refuses a changed identity and a tab', () => {
    const changed = checkSource(
      emitSource(look({ builtIn: 'chat' })),
      look(),
      { kind: 'look', manifest },
      say,
      t,
    );
    expect('problems' in changed && changed.problems[0]?.message).toBe(
      'spec.builtIn kan ikke endres her.',
    );
    const tab = checkSource(
      emitSource(look()).replace('\n  tier:', '\n\ttier:'),
      look(),
      { kind: 'look', manifest },
      say,
      t,
    );
    expect('problems' in tab && tab.problems[0]?.message).toBe('Bruk mellomrom, ikke tabulator.');
  });

  it('accepts a template look alias and refuses a variant that targets no node', () => {
    const base = block();
    expect(
      'definition' in
        checkSource(emitSource(base), base, { kind: 'block', manifest: undefined }, say, t),
    ).toBe(true);
    const next = structuredClone(base);
    (
      (next.spec as Doc).template as { variants: { emphasis: { apply: Doc } } }
    ).variants.emphasis.apply = {
      tinted: { ghost: { variant: 'tinted' } },
    };
    const result = checkSource(
      emitSource(next),
      base,
      { kind: 'block', manifest: undefined },
      say,
      t,
    );
    expect('problems' in result && result.problems.map((p) => p.message)).toEqual([
      'Ingen del har id ghost.',
    ]);
  });

  it('reports a YAML error with its line', () => {
    const result = parseSource('kind: Block\nspec: [');
    expect(result.ok).toBe(false);
  });
});

describe('looks', () => {
  it('maps look tokens to Designsystemet variables on the stage', () => {
    expect(
      lookStyle({
        '--genai-sources-title-gap': 'size.4',
        '--genai-sources-caption-color': 'color.text-default',
      }),
    ).toEqual({
      '--genai-sources-title-gap': 'var(--ds-size-4)',
      '--genai-sources-caption-color': 'var(--ds-color-text-default)',
    });
  });

  it('finds a part’s variables by its class prefix, never the fixed ones', () => {
    expect(partVariables(manifest, 'sources', 'title')).toEqual(['--genai-sources-title-gap']);
    expect(partVariables(manifest, 'sources', 'body')).toEqual([]);
  });

  it('finds a part’s texts by their default wording and falls back to the default text', () => {
    expect(partTexts(manifest, 'Kilder')).toEqual(['sources.title']);
    expect(textOf(look(), 'nb', 'sources.title')).toBe('Kilder');
    expect(
      textOf(look({ texts: { nb: { 'sources.title': 'Kildene' } } }), 'nb', 'sources.title'),
    ).toBe('Kildene');
  });

  it('fixes low contrast with the stronger text token', () => {
    expect(strongerText('color.text-subtle')).toBe('color.text-default');
    expect(strongerText('color.neutral.text-subtle')).toBe('color.neutral.text-default');
  });

  it('labels parts and variables in plain bokmål', () => {
    expect(partLabel(t, 'title')).toBe('Overskrift');
    expect(variableLabel(t, '--genai-sources-title-gap', 'sources', 'title')).toBe('Avstand');
    expect(variableLabel(t, '--genai-sources-ex-card-background', 'sources', 'ex')).toBe(
      'Del «card»: bakgrunn',
    );
    expect(variableLabel(t, '--genai-sources-ex-title-background', 'sources', 'ex')).toBe(
      'Overskrift: bakgrunn',
    );
    expect(variableLabel(t, '--genai-sources-ex-shadow', 'sources', 'ex')).toBe('Del «shadow»');
  });
});

describe('picking on the stage', () => {
  const frame = (html: string) => {
    const el = document.createElement('div');
    el.innerHTML = html;
    document.body.append(el);
    return el;
  };

  it('picks the closest built-in part that has variables', () => {
    const el = frame('<div class="uib-sources-title"><span id="in">Kilder</span></div>');
    const picked = pickAt(el.querySelector('#in') as Element, {
      kind: 'look',
      builtIn: 'sources',
      manifest,
      definition: look(),
    });
    expect(picked).toEqual({
      kind: 'part',
      part: 'title',
      vars: ['--genai-sources-title-gap'],
      texts: ['sources.title'],
    });
    el.remove();
  });

  const chat: LookManifest = {
    variables: {
      '--genai-answer-body-padding': { type: 'size', default: 'size.4' },
      '--genai-composer-field-gap': { type: 'size', default: 'size.2' },
    },
    texts: {},
  };

  it('picks a part of another block the built-in draws, as chat draws the answer', () => {
    const el = frame('<div class="uib-answer-body"><p id="in">Svar</p></div>');
    const picked = pickAt(el.querySelector('#in') as Element, {
      kind: 'look',
      builtIn: 'chat',
      manifest: chat,
      definition: look({ builtIn: 'chat' }),
    });
    expect(picked).toEqual({
      kind: 'part',
      part: 'answer-body',
      vars: ['--genai-answer-body-padding'],
      texts: [],
    });
    el.remove();
  });

  it('marks every outermost part of the built-in being edited, and the zone of an own element', () => {
    const el = frame(
      '<div class="uia-chat"><div class="uib-answer-body"><p class="uib-answer-note">x</p></div><div class="uib-composer-field"></div></div><div class="uib-sources"></div><div class="studio-zone"></div>',
    );
    expect(
      focusRoots(el, { kind: 'look', builtIn: 'chat', manifest: chat }).map((r) => r.className),
    ).toEqual(['uib-answer-body', 'uib-composer-field']);
    expect(
      focusRoots(el, { kind: 'look', builtIn: 'sources', manifest }).map((r) => r.className),
    ).toEqual(['uib-sources']);
    expect(
      focusRoots(el, { kind: 'block', builtIn: '', manifest: undefined }).map((r) => r.className),
    ).toEqual(['studio-zone']);
    el.remove();
  });

  it('lets Tab step past the sample app in both directions, never into it', () => {
    const el = frame(
      '<button id="first">0</button><button id="before">A</button><div id="app"><button>i</button><textarea></textarea></div><input id="after">',
    );
    const shown = vi
      .spyOn(HTMLElement.prototype, 'getClientRects')
      .mockReturnValue([{}] as unknown as DOMRectList);
    const app = el.querySelector('#app') as Element;
    expect(stepPast(app, el.querySelector('#before') as Element)?.id).toBe('after');
    expect(stepPast(app, el.querySelector('#after') as Element)?.id).toBe('before');
    shown.mockRestore();
    el.remove();
  });

  it('picks a declarative node by its data-node id', () => {
    const el = frame('<div data-node="card"><p id="in">x</p></div>');
    const picked = pickAt(el.querySelector('#in') as Element, {
      kind: 'block',
      builtIn: '',
      manifest: undefined,
      definition: block(),
    });
    expect(picked).toMatchObject({ kind: 'node', id: 'card', type: 'card' });
    el.remove();
  });

  it('measures text below 4.5:1 and offers the stronger token as the fix', () => {
    const el = frame(
      '<div style="background-color: rgb(255, 255, 255)"><p class="uib-sources-caption" style="color: rgb(170, 170, 170)">Svak tekst</p></div>',
    );
    const withCaption: LookManifest = {
      ...manifest,
      variables: {
        ...manifest.variables,
        '--genai-sources-caption-color': { type: 'textColor', default: 'color.text-subtle' },
      },
    };
    const problems = measureProblems(el, 'filled', {
      kind: 'look',
      builtIn: 'sources',
      manifest: withCaption,
      definition: look(),
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      variable: '--genai-sources-caption-color',
      from: 'color.text-subtle',
      to: 'color.text-default',
    });
    expect(problems[0]?.ratio).toBeLessThan(4.5);
    el.remove();
  });
});

describe('Claude’s answer', () => {
  it('sends the selected part’s variables as pointers and the element’s edition', () => {
    const ctx = {
      selection: {
        kind: 'part' as const,
        part: 'title',
        vars: ['--genai-sources-title-gap'],
        texts: [],
      },
      definition: look(),
    };
    expect(selectionPointers(ctx)).toEqual(['/spec/look/--genai-sources-title-gap']);
    expect(
      handoffTarget({
        detail: { id: 'sources', publisher: '991825827', latest: { version: 3 } } as never,
        tenant: '999888777',
        version: 0,
        kind: 'look',
        builtIn: 'sources',
      }),
    ).toEqual({ element: 'sources', publisher: '991825827', edition: 3 });
    expect(
      handoffTarget({
        detail: { id: 'kilder-ka', publisher: '999888777', latest: { version: 2 } } as never,
        tenant: '999888777',
        version: 2,
        kind: 'look',
        builtIn: 'sources',
      }),
    ).toEqual({ element: 'kilder-ka', edition: 2 });
  });

  it('groups changes by node, ticks only what was asked and never a change that breaks the rules', () => {
    const base = block();
    let after = applyOps(base, [
      {
        op: 'setField',
        path: ['spec', 'template', 'root', 'children', 1, 'look', 'padding'],
        value: 'size.5',
      },
      { op: 'setField', path: ['spec', 'template', 'root', 'children', 0, 'size'], value: 'sm' },
    ]);
    after = applyOps(after, [
      {
        op: 'setField',
        path: ['spec', 'template', 'root', 'children', 1, 'look', 'radius'],
        value: '#fff',
      },
    ]);
    const changes = diffDocs(base.spec, after.spec, '/spec');
    expect(hunksOf(base, after, changes).map((h) => h.key)).toEqual(['title', 'card']);
    const review = reviewOf(
      {
        phase: 'waiting',
        id: 'h-1',
        text: 'Mer luft',
        prompt: '',
        element: 'kildeliste',
        base: 1,
        selection: 'Card',
        ids: ['title'],
      },
      base,
      after,
      { from: 1, to: 2, changes },
    );
    expect(review.phase === 'review' && [review.picked, review.warned]).toEqual([
      ['title'],
      ['card'],
    ]);
  });

  it('removes several trailing items Claude dropped from an array', () => {
    const base = block();
    const after = applyOps(base, [
      {
        op: 'setField',
        path: ['spec', 'template', 'variants', 'emphasis', 'values'],
        value: ['plain'],
      },
    ]);
    const before = applyOps(base, [
      {
        op: 'setField',
        path: ['spec', 'template', 'variants', 'emphasis', 'values'],
        value: ['plain', 'tinted', 'quiet', 'loud'],
      },
    ]);
    const ops = applyChanges(before, diffDocs(before.spec, after.spec, '/spec'));
    expect(applyOps(before, ops)).toEqual(after);
  });

  it('turns picked changes back into draft ops', () => {
    const base = block();
    const after = applyOps(base, [
      {
        op: 'setField',
        path: ['spec', 'template', 'variants', 'emphasis', 'default'],
        value: 'tinted',
      },
    ]);
    const ops = applyChanges(base, diffDocs(base.spec, after.spec, '/spec'));
    expect(applyOps(base, ops)).toEqual(after);
  });
});

describe('variants and compare', () => {
  it('reads variant axes and whether a variant changes anything', () => {
    expect(axesOf(block())).toEqual([
      { name: 'emphasis', values: ['plain', 'tinted'], value: 'plain', styled: true },
    ]);
  });

  it('compares a node by its own fields, not its children', () => {
    expect(
      ownFields({ type: 'card', look: { padding: 'size.4' }, children: [{ type: 'paragraph' }] }),
    ).toEqual({
      type: 'card',
      look: { padding: 'size.4' },
    });
  });
});

describe('the library', () => {
  const summary = (publisher: string, id: string, tier: BlockSummary['tier'], builtIn?: string) =>
    ({ publisher, id, tier, ...(builtIn ? { builtIn } : {}) }) as BlockSummary;

  it('shows our own look in place of genki’s built-in element', () => {
    const merged = mergeLooks(
      [
        summary('991825827', 'sources', 'built-in'),
        summary('999888777', 'kilder-ka', 'built-in', 'sources'),
        summary('991825827', 'chat', 'built-in'),
        summary('999888777', 'chat-ka', 'declarative'),
      ],
      '999888777',
    );
    expect(merged.map((m) => [m.block.publisher, m.block.id, m.look])).toEqual([
      ['999888777', 'kilder-ka', true],
      ['991825827', 'chat', false],
      ['999888777', 'chat-ka', false],
    ]);
  });

  it('draws a look edition’s variables and texts under the built-in block it changes', () => {
    expect(
      looksOf({
        spec: {
          tier: 'built-in',
          builtIn: 'sources',
          look: { '--genai-sources-title-gap': 'size.4' },
          texts: { nb: { 'sources.title': 'Kildene bak svaret' } },
        },
      }),
    ).toEqual({
      sources: {
        variables: { '--genai-sources-title-gap': 'size.4' },
        texts: { nb: { 'sources.title': 'Kildene bak svaret' } },
      },
    });
    expect(looksOf({ spec: { tier: 'declarative' } })).toEqual({});
  });
});

describe('small helpers', () => {
  it('matches every word of a palette query', () => {
    const commands = [
      { label: 'Vis i Rapportassistenten', run: () => undefined },
      { label: 'Mørk modus', run: () => undefined },
    ];
    expect(matchCommands(commands, 'rapport vis').map((c) => c.label)).toEqual([
      'Vis i Rapportassistenten',
    ]);
  });

  it('puts the request and only the changed lines in a needs-code issue', () => {
    const body = issueBody('Trenger animasjon', 'a\nb\nc\nd\ne\nf\ng', 'a\nb\nc\nd\ne\nf\nG');
    expect(body).toBe('Trenger animasjon\n\n```diff\n e\n f\n-g\n+G\n```\n');
  });

  it('opens Claude without the prompt when it is too long for the address, so it is copied instead', () => {
    expect(new URL(claudeUrl('Mer luft')).searchParams.get('q')).toBe('Mer luft');
    expect(claudeUrl('x'.repeat(9000))).toBe('https://claude.ai/new');
  });

  it('writes the new element prompt from text, a screenshot, pasted HTML or an artifact link', () => {
    expect(newElementPrompt(t, 'secondary', ' forslag til spørsmål ')).toBe(
      'Lag et nytt designelement i genki gjennom designkoblingen. Plassering: Høyre panel. Det skal: forslag til spørsmål.',
    );
    expect(newElementPrompt(t, 'main', '', { shot: true })).toBe(
      'Lag et nytt designelement i genki gjennom designkoblingen. Plassering: Innhold. Bruk skjermbildet jeg legger ved.',
    );
    expect(newElementPrompt(t, 'main', '', { html: '<div class="kort">Hei</div>' })).toBe(
      'Lag et nytt designelement i genki gjennom designkoblingen. Plassering: Innhold. Bruk dette designet:\n<div class="kort">Hei</div>',
    );
    expect(
      newElementPrompt(t, 'main', '', { html: ' https://claude.ai/public/artifacts/abc ' }),
    ).toBe(
      'Lag et nytt designelement i genki gjennom designkoblingen. Plassering: Innhold. Bruk Claude-artefakten https://claude.ai/public/artifacts/abc.',
    );
  });

  it('saves a new code bundle shared with the organisation only, so sharing with everyone goes to review again', () => {
    const definition = {
      apiVersion: 'genai/v1',
      kind: 'Block',
      metadata: { tenant: 't', id: 'figur' },
      spec: {
        tier: 'code',
        sharing: 'everyone',
        zones: ['main'],
        title: { nb: 'F' },
        code: { sha256: 'a', bytes: 1, reads: [] },
      },
    };
    const saved = bundledDefinition(
      definition,
      { text: 'x', sha256: 'b', bytes: 2 } as never,
      ['question.text'],
      ['notify'],
    );
    expect(saved).toMatchObject({
      spec: {
        sharing: 'organisation',
        events: ['notify'],
        code: { sha256: 'b', bytes: 2, reads: ['question.text'] },
      },
    });
  });
});
