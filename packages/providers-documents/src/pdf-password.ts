import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * Whether a PDF needs a password to open: pdf.js tries it with an empty one. A PDF encrypted only
 * against printing or copying opens, so it does not (ADR 0077).
 */
export const pdfNeedsPassword = async (bytes: Uint8Array): Promise<boolean> => {
  const task = getDocument({
    data: new Uint8Array(bytes),
    password: '',
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  try {
    await task.promise;
    return false;
  } catch (error) {
    return error instanceof Error && error.name === 'PasswordException';
  } finally {
    await task.destroy();
  }
};
