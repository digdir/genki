import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { propsMissingFromPage } from '../docs-props.test-utils.js';

const read = (path: string) => readFileSync(`${import.meta.dirname}/${path}`, 'utf8');

describe('the Document parts page', () => {
  it('names every field of the view’s props', () => {
    const page = read('../../../../docs/components/document-parts.html');
    expect(propsMissingFromPage(read('DocumentParts.tsx'), 'DocumentPartsProps', page)).toEqual([]);
  });
});
