import { describe, expect, it } from 'vitest';
import { docxBodyBytes } from '@genai/port-blob';
import { filePartsOf, partsDerivationOf, partsFormatOf } from '@genai/ingest';

describe('how a file’s parts format is picked (#1524)', () => {
  const encode = (text: string) => new TextEncoder().encode(text);

  it('picks a format by the bytes, and markdown by the media type text cannot show', async () => {
    const word = docxBodyBytes('<w:p><w:r><w:t>Hei</w:t></w:r></w:p>');
    expect(partsFormatOf(encode('%PDF-1.7'))).toBe('pdf');
    expect(partsFormatOf(word, 'application/octet-stream')).toBe('docx');
    expect(partsFormatOf(encode('﻿<?xml version="1.0"?>\n<html xmlns="x">'))).toBe('html');
    expect(partsFormatOf(encode('<!DOCTYPE html><p>Hei</p>'))).toBe('html');
    expect(partsFormatOf(encode('# Hei'), 'text/markdown; charset=utf-8')).toBe('markdown');
    expect(partsFormatOf(encode('# Hei'), 'text/plain')).toBeUndefined();
    expect((await filePartsOf({ bytes: word }))?.derivation).toEqual(partsDerivationOf.docx);
    expect(partsDerivationOf.pdf).toEqual({ name: 'docling-parts', version: 3 });
  });

  it('a text/html media type picks html-parts, with or without a doctype', async () => {
    const page = '<main><h1>Rammeverk</h1><h2>Hoveddeler</h2><p>Tre lag.</p></main>';
    expect(partsFormatOf(encode(page), 'text/html; charset=utf-8')).toBe('html');
    expect(partsFormatOf(encode(`<!DOCTYPE html>${page}`), 'text/html')).toBe('html');
    expect(partsFormatOf(encode(page), 'application/xhtml+xml')).toBe('html');
    const parts = await filePartsOf({ bytes: encode(page), mediaType: 'text/html' });
    expect(parts?.derivation).toEqual({ name: 'html-parts', version: 1 });
    expect(parts?.units[0]?.parts.at(-1)?.headingPath).toEqual(['Rammeverk', 'Hoveddeler']);
  });

  it('a text media type picks markdown, HTML or nothing, whatever its bytes look like', async () => {
    const markdown = 'Veileder\n========\n\nOm %PDF-1.7.\n\n## Neste\n\nTekst.';
    expect(partsFormatOf(encode(markdown), 'text/markdown')).toBe('markdown');
    const parts = await filePartsOf({ bytes: encode(markdown), mediaType: 'text/markdown' });
    expect(parts?.units[0]?.parts[1]?.headingPath).toEqual(['Veileder']);
    expect(partsFormatOf(encode('<!DOCTYPE html><p>Hei</p>'), 'text/plain')).toBeUndefined();
    expect(partsFormatOf(encode('%PDF-1.7'), 'text/plain')).toBeUndefined();
  });
});
