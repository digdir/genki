const encoder = new TextEncoder();

/**
 * A PDF with one text page per entry; the pages in `broken` (counted from 1) carry a stray `)` in
 * their dictionary, which pdf.js reads as `Illegal character: 41`, as some KUDOS files do.
 */
export const pdfWithBrokenPages = (
  texts: string[],
  broken: number[],
  /** The document's Info dictionary, its Title written as UTF-16 so any letter fits. */
  info: { title?: string } = {},
) => {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) + 1;
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pagesId = 2 + texts.length * 2 + 1;
  const ids: number[] = [];
  texts.forEach((text, i) => {
    const ops = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    const content = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    const bad = broken.includes(i + 1) ? ' )' : '';
    ids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R${bad} /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  });
  add(`<< /Type /Pages /Kids [${ids.map((id) => `${id} 0 R`).join(' ')}] /Count ${ids.length} >>`);
  const all = [`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, ...objects];
  const utf16 = (text: string) =>
    `<FEFF${[...text]
      .flatMap((c) => {
        const code = c.codePointAt(0) ?? 0;
        return code > 0xffff
          ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)]
          : [code];
      })
      .map((u) => u.toString(16).padStart(4, '0'))
      .join('')}>`;
  const infoId =
    info.title === undefined ? undefined : all.push(`<< /Title ${utf16(info.title)} >>`);
  let out = '%PDF-1.4\n';
  const offsets = all.map((body, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = out.length;
  out += `xref\n0 ${all.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  const infoRef = infoId === undefined ? '' : ` /Info ${infoId} 0 R`;
  out += `trailer\n<< /Size ${all.length + 1} /Root 1 0 R${infoRef} >>\nstartxref\n${xref}\n%%EOF\n`;
  return encoder.encode(out);
};

/** The PDF standard's padding for the security handler's keys (ISO 32000-1, 7.6.3.3). */
const pad = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');

const padded = (lock: string) => Buffer.concat([Buffer.from(lock, 'latin1'), pad]).subarray(0, 32);

const rc4 = (key: Uint8Array, data: Uint8Array) => {
  const s = Array.from({ length: 256 }, (_, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 255;
    [s[i], s[j]] = [s[j] ?? 0, s[i] ?? 0];
  }
  const out = Buffer.alloc(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n += 1) {
    a = (a + 1) & 255;
    b = (b + (s[a] ?? 0)) & 255;
    [s[a], s[b]] = [s[b] ?? 0, s[a] ?? 0];
    out[n] = (data[n] ?? 0) ^ (s[((s[a] ?? 0) + (s[b] ?? 0)) & 255] ?? 0);
  }
  return out;
};

/**
 * A PDF with one text page per entry, encrypted with the standard security handler (RC4, 40 bits),
 * whose keys the standard derives with MD5. With an `open` lock (the user password) it cannot be
 * opened without it; with only an `owner` lock (the owner password) it opens, and `print: false`
 * only forbids printing. The locks are random test words, not anyone's password.
 */
export const encryptedPdf = async (
  texts: string[],
  options: { open?: string; owner: string; print?: boolean },
) => {
  const { createHash } = await import('node:crypto');
  const md5 = (...parts: Uint8Array[]) => {
    const hash = createHash('md5');
    for (const part of parts) hash.update(part);
    return hash.digest();
  };
  const user = padded(options.open ?? '');
  const owner = rc4(md5(padded(options.owner)).subarray(0, 5), user);
  const permissions = options.print === false ? -8 : -4;
  const p = Buffer.alloc(4);
  p.writeInt32LE(permissions);
  const id = md5(Buffer.from(texts.join('|')));
  const key = md5(user, owner, p, id).subarray(0, 5);
  const userEntry = rc4(key, pad);
  const objectKey = (n: number) =>
    md5(key, Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, 0, 0])).subarray(0, 10);

  const bodies: Buffer[] = [];
  const add = (body: Buffer | string) =>
    bodies.push(typeof body === 'string' ? Buffer.from(body, 'latin1') : body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pages: number[] = [];
  for (const text of texts) {
    const n = bodies.length + 1;
    const ops = rc4(objectKey(n), Buffer.from(`BT /F1 12 Tf 72 720 Td (${text}) Tj ET`, 'latin1'));
    add(
      Buffer.concat([
        Buffer.from(`<< /Length ${ops.length} >>\nstream\n`, 'latin1'),
        ops,
        Buffer.from('\nendstream', 'latin1'),
      ]),
    );
    pages.push(bodies.length + 1);
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${n} 0 R >>`,
    );
  }
  bodies[1] = Buffer.from(
    `<< /Type /Pages /Kids [${pages.map((n) => `${n} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    'latin1',
  );
  add(
    `<< /Filter /Standard /V 1 /R 2 /O <${owner.toString('hex')}> /U <${userEntry.toString('hex')}> /P ${permissions} >>`,
  );
  const encrypt = bodies.length;
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')];
  let length = chunks[0]?.length ?? 0;
  const offsets = bodies.map((body, i) => {
    const offset = length;
    const object = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, 'latin1'),
      body,
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    chunks.push(object);
    length += object.length;
    return offset;
  });
  const hex = id.toString('hex');
  chunks.push(
    Buffer.from(
      `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n${offsets
        .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
        .join(
          '',
        )}trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R /Encrypt ${encrypt} 0 R /ID [<${hex}><${hex}>] >>\nstartxref\n${length}\n%%EOF\n`,
      'latin1',
    ),
  );
  return new Uint8Array(Buffer.concat(chunks));
};
