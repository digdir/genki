import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { propsMissingFromPage } from '../docs-props.test-utils.js';

const read = (path: string) => readFileSync(`${import.meta.dirname}/${path}`, 'utf8');
const page = read('../../../../docs/components/sources.html');
const css = read('screened.css');

describe('the Valgt bort part of the Sources page', () => {
  it('names every field of DroppedDocumentsProps', () => {
    expect(
      propsMissingFromPage(read('DroppedDocuments.tsx'), 'DroppedDocumentsProps', page),
    ).toEqual([]);
  });

  it('lists every variable the styles read', () => {
    const names = [...new Set([...css.matchAll(/var\((--genai-[a-z-]+)/g)].map((m) => m[1]))];
    expect(names.filter((name) => !page.includes(`<code>${name}</code>`))).toEqual([]);
  });
});
