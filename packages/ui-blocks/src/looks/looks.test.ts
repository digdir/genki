import {
  builtInLooks,
  lookTokens,
  type LookTokenType,
} from '@genai/contracts/block-look-manifests';
import {
  lookTokenProperty,
  textSlots,
  type BuiltInLookManifest,
} from '@genai/contracts/block-looks';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as answerActions from '../answer-actions/i18n.js';
import * as answer from '../answer/i18n.js';
import * as approach from '../approach/i18n.js';
import * as composer from '../composer/i18n.js';
import * as conversation from '../conversation/i18n.js';
import * as corpus from '../corpus/i18n.js';
import * as documentView from '../document-view/i18n.js';
import * as documents from '../documents/i18n.js';
import * as figure from '../figure/i18n.js';
import * as filter from '../filter/i18n.js';
import * as memory from '../memory/i18n.js';
import * as settings from '../settings/i18n.js';
import * as sources from '../sources/i18n.js';
import * as threads from '../threads/i18n.js';
import * as plan from '../plan/i18n.js';
import * as projects from '../projects/i18n.js';
import * as screened from '../screened/i18n.js';
import * as variantPicker from '../variant-picker/i18n.js';
import * as welcome from '../welcome/i18n.js';

const src = `${import.meta.dirname}/..`;

const owners: Record<string, { sheets: string[]; texts: Record<string, Record<string, unknown>> }> =
  {
    chat: {
      sheets: [
        'answer',
        'answer-actions',
        'composer',
        'conversation',
        'figure',
        'memory',
        'plan',
        'screened',
        'variant-picker',
        'welcome',
      ],
      texts: {
        answer: answer.nb.answer,
        answerActions: answerActions.nb.answerActions,
        composer: composer.nb.composer,
        conversation: conversation.nb.conversation,
        figure: figure.nb.figure,
        memory: memory.nb.memory,
        plan: plan.nb.plan,
        screened: screened.nb.screened,
        variantPicker: variantPicker.nb.variantPicker,
        welcome: welcome.nb.welcome,
      },
    },
    filter: {
      sheets: ['filter', 'corpus', 'documents'],
      texts: {
        filter: filter.nb.filter,
        corpus: corpus.nb.corpus,
        documents: documents.nb.documents,
      },
    },
    projects: { sheets: ['projects'], texts: { projects: projects.nb.projects } },
    threads: { sheets: ['threads'], texts: { threads: threads.nb.threads } },
    settings: { sheets: ['settings'], texts: { settings: settings.nb.settings } },
    approach: { sheets: ['approach'], texts: { approach: approach.nb.approach } },
    sources: { sheets: ['sources'], texts: { sources: sources.nb.sources } },
    'document-view': {
      sheets: ['document-view'],
      texts: { documentView: documentView.nb.documentView },
    },
  };

// No service has document-parts, so none can style it: only the admin apps draw it.
const notABlock = ['shell', 'declarative', 'markdown', 'states', 'seasonal', 'document-parts'];

const variableUses = (css: string) => {
  const text = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\( /g, '(');
  const uses: { name: string; fallback: string }[] = [];
  for (let start = text.indexOf('var(--genai-'); start >= 0;) {
    let depth = 0;
    let end = start;
    for (; end < text.length; end += 1) {
      if (text[end] === '(') depth += 1;
      if (text[end] === ')' && --depth === 0) break;
    }
    const inner = text.slice(start + 4, end);
    const comma = inner.indexOf(',');
    uses.push({
      name: comma < 0 ? inner : inner.slice(0, comma),
      fallback: comma < 0 ? '' : inner.slice(comma + 1).trim(),
    });
    start = text.indexOf('var(--genai-', start + 1);
  }
  return uses;
};

const sheetUses = (sheets: string[]) =>
  sheets.flatMap((sheet) => variableUses(readFileSync(`${src}/${sheet}/${sheet}.css`, 'utf8')));

export const undeclaredVariables = (manifest: BuiltInLookManifest, css: string) =>
  [...new Set(variableUses(css).map((use) => use.name))].filter(
    (name) => !Object.hasOwn(manifest.variables, name),
  );

const tokenProperty = (token: string) => `var(${lookTokenProperty(token) ?? ''})`;

const designsystemet = [
  `${src}/../../../node_modules/@digdir/designsystemet-css/dist/theme/designsystemet.css`,
  `${src}/../../../node_modules/@digdir/designsystemet-css/dist/src/base.css`,
]
  .map((path) => readFileSync(path, 'utf8'))
  .join('\n');

const manifestOf = (block: string) => builtInLooks[block as keyof typeof builtInLooks];

describe('the looks of the built-in blocks', () => {
  it('give every block stylesheet one built-in block, but the shell, the declarative renderer, the parts several blocks draw and the admin apps’ document parts', () => {
    const sheets = readdirSync(src, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((dir) => readdirSync(`${src}/${dir}`).includes(`${dir}.css`));
    const owned = Object.values(owners).flatMap((owner) => owner.sheets);
    expect(new Set(owned).size).toBe(owned.length);
    expect([...owned, ...notABlock].sort()).toEqual(sheets.sort());
    expect(Object.keys(builtInLooks).sort()).toEqual(Object.keys(owners).sort());
  });

  it('declare every variable a block’s CSS reads', () => {
    for (const [block, owner] of Object.entries(owners)) {
      const manifest = manifestOf(block) as BuiltInLookManifest;
      const css = owner.sheets
        .map((sheet) => readFileSync(`${src}/${sheet}/${sheet}.css`, 'utf8'))
        .join('\n');
      expect(undeclaredVariables(manifest, css), block).toEqual([]);
    }
  });

  it('refuses a stylesheet that reads a variable its manifest does not declare', () => {
    const manifest = manifestOf('sources') as BuiltInLookManifest;
    const css = '.x { gap: var(--genai-sources-made-up-gap, var(--ds-size-2)); }';
    expect(undeclaredVariables(manifest, css)).toEqual(['--genai-sources-made-up-gap']);
  });

  it('reads a variable whose var( breaks over lines, as prettier writes a long one', () => {
    const manifest = manifestOf('sources') as BuiltInLookManifest;
    const css =
      '.x {\n  gap: var(\n    --genai-sources-made-up-gap,\n    var(--ds-size-2)\n  );\n}';
    expect(undeclaredVariables(manifest, css)).toEqual(['--genai-sources-made-up-gap']);
  });

  it('declare no variable the block’s CSS no longer reads', () => {
    for (const [block, owner] of Object.entries(owners)) {
      const read = new Set(sheetUses(owner.sheets).map((use) => use.name));
      const declared = Object.keys((manifestOf(block) as BuiltInLookManifest).variables);
      expect(
        declared.filter((name) => !read.has(name)),
        block,
      ).toEqual([]);
    }
  });

  it('type each variable by every fallback the CSS gives it, with one of them as the default', () => {
    for (const [block, owner] of Object.entries(owners)) {
      const manifest = manifestOf(block) as BuiltInLookManifest;
      for (const use of sheetUses(owner.sheets)) {
        const declared = manifest.variables[use.name];
        if (!declared || declared.type === 'fixed') continue;
        const allowed = (lookTokens[declared.type as LookTokenType] as readonly string[]).map(
          tokenProperty,
        );
        expect(allowed, `${use.name} ${use.fallback}`).toContain(use.fallback);
      }
      for (const [name, declared] of Object.entries(manifest.variables)) {
        const fallbacks = sheetUses(owner.sheets)
          .filter((use) => use.name === name)
          .map((use) => use.fallback);
        const shown =
          declared.type === 'fixed' ? declared.default : tokenProperty(declared.default);
        expect(fallbacks, name).toContain(shown);
      }
    }
  });

  it('take only tokens that name a custom property Designsystemet defines, brand3 when a theme adds it', () => {
    const missing = Object.values(lookTokens)
      .flat()
      .filter((token) => !token.startsWith('color.brand3.'))
      .map((token) => lookTokenProperty(token) ?? token)
      .filter((property) => !designsystemet.includes(`${property}:`));
    expect(missing).toEqual([]);
  });

  it('declare every plain text of the block’s own words, with its params and tags', () => {
    for (const [block, owner] of Object.entries(owners)) {
      const declared = (manifestOf(block) as BuiltInLookManifest).texts;
      const expected: Record<string, string[]> = {};
      for (const [namespace, words] of Object.entries(owner.texts))
        for (const [key, message] of Object.entries(words))
          if (typeof message === 'string') expected[`${namespace}.${key}`] = textSlots(message);
      expect(declared, block).toEqual(expected);
    }
  });
});
