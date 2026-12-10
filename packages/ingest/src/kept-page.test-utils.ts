import { ConversionPending, type DocumentConverter } from './converter.js';

/**
 * A converter as an index job reads html-parts pages with (issue 1376): the first read of a page
 * keeps its bytes and waits on its parts; once `derive` is called, as the convert job does, the page
 * is read, and `kept` gives the bytes the first read kept.
 */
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
