import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parquetPreviewOf, parquetPreviewSpec } from '@genai/ingest';
import { parquetReader } from '@genai/providers-parquet';
import { afterEach, describe, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('a Parquet preview with the real reader (issue 1441)', () => {
  it("a file that is not Parquet is refused without the decoder's words", async () => {
    const root = await mkdtemp(join(tmpdir(), 'parquet-preview-reader-'));
    roots.push(root);
    const body = new TextEncoder().encode('id,title\n1,Not Parquet\n');
    const get = async () => ({
      body,
      info: { size: body.byteLength, sha256: 'x', createdAt: '2026-12-21T00:00:00.000Z' },
    });
    const failed = parquetPreviewOf(
      { reader: parquetReader(), workingDirectory: root },
      parquetPreviewSpec.parse({ kind: 'parquet', upload: { name: 'records.parquet' } }),
      {},
      { tenant: 'digdir', dataset: 'digdir/policies', blobs: { get } as never },
    );
    await expect(failed).rejects.toMatchObject({
      name: 'SourceRefused',
      message: 'The file is not a readable Parquet file',
    });
  });
});
