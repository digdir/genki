// Gives every file of the Kudos dataset `docling-parts` 3 (issue 1184): sends one knowledge.rederive
// job per two-character sha256 prefix, at the lowest priority, which the worker works with no Docling
// call, fetching each PDF again for its layout. The jobs are sent to start now: the worker checks the
// configured `knowledge.nightWindow` when it takes one, and outside it sends it again for the
// window's next start, so the command needs no copy of the setting. A batch whose job still
// waits or runs is not sent again, and a file that already has version 3 is skipped, so the same
// command goes on from where a run stopped. `--prefixes 00,01` sends only those batches; `--report`
// sends nothing and prints where the files stand. On the worker in Azure:
// `node scripts/conversions-rederive.ts [--prefixes 00] [--report]`.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { seedPrefixes, sendRederive } from '@genai/jobs';
import { PgBossJobQueue } from '@genai/providers-pgboss';
import { openKnowledgePools, rederiveReport } from '@genai/providers-pgvector';
import { knowledgeSourceFromEnv } from '@genai/providers-postgres';
import type { Pool } from 'pg';

const envFile = join(import.meta.dirname, '..', '.env.local');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { values } = parseArgs({
  options: {
    dataset: { type: 'string', default: 'digdir/kudos' },
    prefixes: { type: 'string' },
    report: { type: 'boolean', default: false },
  },
});

const prefixes = values.prefixes ? values.prefixes.split(',') : seedPrefixes;
const unknown = prefixes.filter((p) => !seedPrefixes.includes(p));
if (unknown.length > 0) throw new Error(`not two hex characters: ${unknown.join(', ')}`);

const source = knowledgeSourceFromEnv(process.env, 'worker');
if (!source) throw new Error('set KNOWLEDGE_DATABASE_URL, as the worker has it');
const pools = openKnowledgePools(source, 'worker');
try {
  if (values.report) {
    const r = await rederiveReport(pools.pools.writer as Pool, values.dataset);
    console.log(
      [
        `${r.files} files the records of ${values.dataset} name:`,
        `  docling-parts 3      ${r.doclingParts3}`,
        `  text-layer-parts 1   ${r.textLayerParts}`,
        `  not PDF              ${r.notPdf}`,
        `  left or failed       ${r.left}  (reasons in the 'a re-derive batch ended' log lines)`,
        `best conversion now, of the files without version 3:`,
        `  docling-parts 2 ${r.doclingParts2}, 1 ${r.doclingParts1}; Docling output only ${r.doclingOutputOnly};`,
        `  Docling refused ${r.doclingRefused}; text layer only ${r.textLayerOnly}; nothing ${r.nothing}`,
      ].join('\n'),
    );
  } else {
    const queue = await PgBossJobQueue.start(pools.pools.writer as Pool, { works: false });
    try {
      const sent = await sendRederive(queue, values.dataset, new Date(), prefixes);
      console.log(
        `sent ${sent} of ${prefixes.length} re-derive jobs for ${values.dataset}; the worker waits for the night window it is configured with, and a batch whose job still waits or runs is not sent again`,
      );
    } finally {
      await queue.stop();
    }
  }
} finally {
  await pools.close();
}
