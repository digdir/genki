import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const textOf = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/**
 * The Title in a PDF's metadata, as its Info dictionary or, without one, its XMP `dc:title` holds it;
 * undefined when it has none or pdf.js cannot open it (#1377). Read once by `upload.convert`, never
 * logged: a title can name a person (ADR 0077).
 */
export const pdfTitle = async (bytes: Uint8Array): Promise<string | undefined> => {
  const task = getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  try {
    const { info, metadata } = await (await task.promise).getMetadata();
    return (
      textOf((info as { Title?: unknown } | undefined)?.Title) ?? textOf(metadata?.get('dc:title'))
    );
  } catch {
    return undefined;
  } finally {
    await task.destroy();
  }
};
