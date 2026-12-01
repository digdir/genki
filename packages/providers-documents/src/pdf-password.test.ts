import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createLocalConverter, pdfNeedsPassword } from './index.js';
import { encryptedPdf, pdfWithBrokenPages } from './testing/index.js';

const word = () => randomBytes(6).toString('hex');

describe('the password check of an uploaded PDF', () => {
  it('a PDF that needs a password to open is found before it is read', async () => {
    const locked = await encryptedPdf(['Hemmelig side'], {
      userPassword: word(),
      ownerPassword: word(),
    });

    expect(await pdfNeedsPassword(locked)).toBe(true);
  });

  it('a PDF locked only against printing opens, and its text is read', async () => {
    const printLocked = await encryptedPdf(['Fristen er 1. mars'], {
      ownerPassword: word(),
      print: false,
    });

    expect(await pdfNeedsPassword(printLocked)).toBe(false);
    const read = await createLocalConverter().convert({ name: 'a.pdf', bytes: printLocked });
    expect(read.pages).toEqual(['Fristen er 1. mars']);
  });

  it('a plain PDF needs no password', async () => {
    expect(await pdfNeedsPassword(pdfWithBrokenPages(['Side'], []))).toBe(false);
  });
});
