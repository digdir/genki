/**
 * Puts entries from several scores files into one, renamed `<entry> + <label>`, so compare.ts can set
 * them against one baseline.
 *
 *   npx tsx benchmarks/chunking/combine.ts <out.json> <label>=<scores.json> ...
 */
import { readFileSync, writeFileSync } from 'node:fs';

const [out, ...inputs] = process.argv.slice(2);
if (!out) throw new Error('usage: combine.ts <out.json> <label>=<scores.json>...');
const result: Record<string, unknown> = {};
for (const input of inputs) {
  const [label, file] = input.split('=') as [string, string];
  const scores = JSON.parse(readFileSync(file, 'utf8')) as { result: Record<string, unknown> };
  for (const [entry, value] of Object.entries(scores.result))
    result[label === 'none' ? entry : `${entry} + ${label}`] = value;
}
writeFileSync(out, JSON.stringify({ result }));
