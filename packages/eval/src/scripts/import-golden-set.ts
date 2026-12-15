import { readFileSync, writeFileSync } from 'node:fs';
import { testSetYaml } from '../drafting.js';
import { goldenTestSet } from '../golden-import.js';

const [itemsFile, out] = process.argv.slice(2);
if (!itemsFile || !out) throw new Error('usage: import-golden-set <dataset-items.json> <out.yaml>');

const raw = JSON.parse(readFileSync(itemsFile, 'utf8')) as unknown;
const items = Array.isArray(raw) ? raw : ((raw as { data?: unknown[] }).data ?? []);
const kudosDocument =
  /^https:\/\/kudos\.dfo\.no\/dokument\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/;

const set = goldenTestSet(items, {
  tenant: '991825827',
  id: 'ka-golden-kudos-til-2026',
  name: 'Kunnskapsassistenten, gullsett (Kudos til 2026)',
  service: 'kunnskapsassistenten',
  corpus: 'digdir/kudos',
  dataset: 'golden-set/kudos-kunnskap-v1-til-2026',
  documentOf: (url) => {
    const uuid = kudosDocument.exec(url)?.[1];
    return uuid ? `kudos:${uuid}` : undefined;
  },
  evaluators: [{ id: 'claim-support' }, { id: 'trajectory' }],
  provenance: { imported: new Date().toISOString().slice(0, 10), from: 'Langfuse dataset items' },
});

writeFileSync(out, testSetYaml(set));
console.log(JSON.stringify({ cases: set.spec.cases.length, out }));
