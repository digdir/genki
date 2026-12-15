import { ConversionPending, type DocumentConverter } from './converter.js';

/** An html-parts converter: keeps the first read and waits until `derive` (#1376). */
export const keptPageConverter = () => {
  let kept: Uint8Array | undefined;
  let derived = false;
  const converter: DocumentConverter = {
    convert: () => Promise.reject(new Error('an index job never converts')),
    html: async (file) => {
      if (derived) return undefined;
      kept = file.bytes;
      throw new ConversionPending([{ name: file.name, sha256: file.sha256, converter: 'html' }]);
    },
    kept: async () => kept,
  };
  return {
    converter,
    derive: () => {
      derived = true;
    },
  };
};
