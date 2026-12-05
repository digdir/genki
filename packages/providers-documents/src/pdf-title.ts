import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** The longest title kept: a card's name, not a paragraph a tool put in the metadata. */
const maxTitleLength = 300;

const textOf = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxTitleLength) : undefined;

/**
 * The Title in a PDF's metadata, as its Info dictionary or, without one, its XMP `dc:title` holds it;
 * undefined when it has none or pdf.js cannot open it (#1377). Read once by `upload.convert`, never
 * logged: a title can name a person (ADR 0077). Bounded like `readPdfLayout`: a file over
 * `maxBytes` (50 MiB by default) is not opened, and a title is cut at 300 characters.
 */
export const pdfTitle = async (
  bytes: Uint8Array,
  limits: { maxBytes?: number } = {},
): Promise<string | undefined> => {
  if (bytes.byteLength > (limits.maxBytes ?? 50 * 1024 * 1024)) return undefined;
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
