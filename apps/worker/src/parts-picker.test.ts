import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { docxBodyBytes } from '@genai/port-blob';
import { filePartsOf, partsDerivationOf, partsFormatOf } from '@genai/ingest';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('one function picks a file’s parts (#1524)', () => {
  it('uploads, kept documents and the knowledge convert job pick parts from the same function', () => {
    // Chat files and kept documents make their parts through `partsOfUpload`, which is `filePartsOf`.
    const upload = source('./upload-convert.ts');
    expect(upload).toMatch(/await filePartsOf\(/);
    expect(source('./kept-documents.ts')).toMatch(/await partsOfUpload\(/);
    expect(upload).toMatch(/await partsOfUpload\(/);
    // The convert job picks a Word file's and a PDF's parts by the same function, with no sniffer of its own.
    const convert = source('./knowledge-handlers.ts');
    expect(convert).toMatch(/partsFormatOf\(file\.bytes\) === 'docx'/);
    expect(convert).toMatch(/partsFormatOf\(file\.bytes\) === 'pdf'/);
    expect(convert).toMatch(/await filePartsOf\(/);
    expect(convert).not.toMatch(/looksLikeZip|looksLikePdf/);
  });

  it('picks a format by the bytes, and markdown by the media type text cannot show', async () => {
    const word = docxBodyBytes('<w:p><w:r><w:t>Hei</w:t></w:r></w:p>');
    const encode = (text: string) => new TextEncoder().encode(text);
    expect(partsFormatOf(encode('%PDF-1.7'))).toBe('pdf');
    expect(partsFormatOf(word, 'application/octet-stream')).toBe('docx');
    expect(partsFormatOf(encode('﻿<?xml version="1.0"?>\n<html xmlns="x">'))).toBe('html');
    expect(partsFormatOf(encode('<!DOCTYPE html><p>Hei</p>'))).toBe('html');
    expect(partsFormatOf(encode('# Hei'), 'text/markdown; charset=utf-8')).toBe('markdown');
    expect(partsFormatOf(encode('# Hei'), 'text/plain')).toBeUndefined();
    expect((await filePartsOf({ bytes: word }))?.derivation).toEqual(partsDerivationOf.docx);
    expect(partsDerivationOf.pdf).toEqual({ name: 'docling-parts', version: 3 });
  });
});
