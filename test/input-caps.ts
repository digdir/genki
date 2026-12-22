/** Bytes exactly at a reader's cap and one byte past it, both starting as `start` does, such as `%PDF-`. */
export const bytesAround = (cap: number, start: string | Uint8Array = '') => {
  const head = typeof start === 'string' ? new TextEncoder().encode(start) : start;
  if (head.byteLength > cap)
    throw new Error(`the start is ${head.byteLength} bytes, longer than the cap of ${cap}`);
  const filled = (size: number) => {
    const bytes = new Uint8Array(size).fill('x'.charCodeAt(0));
    bytes.set(head);
    return bytes;
  };
  return { atCap: filled(cap), pastCap: filled(cap + 1) };
};

/** Exactly as many entries (files, pages, parts, rows) as a reader's cap, and one more. */
export const entriesAround = <T>(cap: number, entry: (index: number) => T) => {
  const made = (count: number) => Array.from({ length: count }, (_, i) => entry(i));
  return { atCap: made(cap), pastCap: made(cap + 1) };
};
