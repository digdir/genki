const match = (a: string[], b: string[]): Int32Array => {
  const out = new Int32Array(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    out[start] = start;
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
    out[endA] = endB;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0) return out;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      table[i * width + j] =
        a[start + i] === b[start + j]
          ? (table[(i + 1) * width + j + 1] as number) + 1
          : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      out[start + i] = start + j;
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number))
      i += 1;
    else j += 1;
  }
  return out;
};

const same = (a: string[], b: string[]) =>
  a.length === b.length && a.every((line, i) => line === b[i]);

const prefix = (lines: string[], start: string[]) => start.every((line, i) => lines[i] === line);

const suffix = (lines: string[], end: string[]) =>
  end.every((line, i) => lines[lines.length - end.length + i] === line);

const sideBySide = (base: string[], ours: string[], theirs: string[]) => {
  for (let at = 1; at < base.length; at += 1) {
    const top = base.slice(0, at);
    const bottom = base.slice(at);
    if (prefix(ours, top) && suffix(theirs, bottom))
      return [...theirs.slice(0, theirs.length - bottom.length), ...ours.slice(at)];
    if (prefix(theirs, top) && suffix(ours, bottom))
      return [...ours.slice(0, ours.length - bottom.length), ...theirs.slice(at)];
  }
  return undefined;
};

const around = (base: string[], ours: string[], theirs: string[]) => {
  let head = 0;
  while (head < base.length && head < theirs.length && base[head] === theirs[head]) head += 1;
  let tail = 0;
  while (
    tail < base.length - head &&
    tail < theirs.length - head &&
    base[base.length - 1 - tail] === theirs[theirs.length - 1 - tail]
  )
    tail += 1;
  if (head + tail !== base.length) return sideBySide(base, ours, theirs) ?? theirs;
  const added = theirs.slice(head, theirs.length - tail);
  if (head === 0) return [...added, ...ours];
  if (tail === 0) return [...ours, ...added];
  return sideBySide(base, ours, theirs) ?? theirs;
};

export const mergeLines = (base: string[], ours: string[], theirs: string[]): string[] => {
  const toOurs = match(base, ours);
  const toTheirs = match(base, theirs);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < base.length || j < ours.length || k < theirs.length) {
    if (i < base.length && toOurs[i] === j && toTheirs[i] === k) {
      out.push(base[i] as string);
      i += 1;
      j += 1;
      k += 1;
      continue;
    }
    let b = i;
    while (b < base.length && ((toOurs[b] as number) < j || (toTheirs[b] as number) < k)) b += 1;
    const oEnd = b < base.length ? (toOurs[b] as number) : ours.length;
    const tEnd = b < base.length ? (toTheirs[b] as number) : theirs.length;
    const baseChunk = base.slice(i, b);
    const ourChunk = ours.slice(j, oEnd);
    const theirChunk = theirs.slice(k, tEnd);
    if (same(ourChunk, baseChunk)) out.push(...theirChunk);
    else if (same(theirChunk, baseChunk) || same(ourChunk, theirChunk)) out.push(...ourChunk);
    else out.push(...around(baseChunk, ourChunk, theirChunk));
    i = b;
    j = oEnd;
    k = tEnd;
  }
  return out;
};

export const mergeText = (base: string, ours: string, theirs: string): string =>
  mergeLines(base.split('\n'), ours.split('\n'), theirs.split('\n')).join('\n');
