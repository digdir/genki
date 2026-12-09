import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  acceptCommand,
  algorithmsOf,
  baselinePath,
  generate,
  propertyValue,
  readCbom,
  renderedTable,
  tablePath,
  type Cbom,
  type Component,
} from './cbom.ts';

const publicKeyPrimitives = new Set(['signature', 'pke', 'kem', 'key-agree', 'unknown']);

export const isPublicKey = (component: Component) =>
  publicKeyPrimitives.has(component.cryptoProperties?.algorithmProperties.primitive ?? 'unknown') ||
  propertyValue(component, 'genki:quantum') === 'classical';

const describe = (component: Component) => {
  const parameters = component.cryptoProperties?.algorithmProperties.parameterSetIdentifier;
  return parameters ? `${component.name} (parameter set ${parameters})` : component.name;
};

const sitesOf = (component: Component) =>
  new Set(
    (component.evidence?.occurrences ?? []).map((occurrence) =>
      `${occurrence.location} ${occurrence.symbol ?? ''}`.trim(),
    ),
  );

export interface CbomDiff {
  added: string[];
  newSites: string[];
  removed: string[];
  removedSites: string[];
}

export const diffCbom = (baseline: Cbom, current: Cbom): CbomDiff => {
  const before = new Map(algorithmsOf(baseline).map((component) => [component.name, component]));
  const after = new Map(algorithmsOf(current).map((component) => [component.name, component]));
  const families = new Set(
    [...before.values()].map((component) => propertyValue(component, 'genki:family')),
  );
  const diff: CbomDiff = { added: [], newSites: [], removed: [], removedSites: [] };
  for (const [name, component] of after) {
    const old = before.get(name);
    if (!old) {
      const family = propertyValue(component, 'genki:family');
      diff.added.push(
        families.has(family)
          ? `new parameter set of ${family}: ${describe(component)}`
          : `new algorithm: ${describe(component)}`,
      );
      continue;
    }
    if (!isPublicKey(component)) continue;
    const known = sitesOf(old);
    for (const site of sitesOf(component))
      if (!known.has(site)) diff.newSites.push(`new use of ${name}: ${site}`);
  }
  for (const [name, component] of before) {
    const now = after.get(name);
    if (!now) {
      diff.removed.push(`removed: ${describe(component)}`);
      continue;
    }
    const current = sitesOf(now);
    for (const site of sitesOf(component))
      if (!current.has(site)) diff.removedSites.push(`no longer used by ${name}: ${site}`);
  }
  return diff;
};

export interface GateResult {
  ok: boolean;
  lines: string[];
}

export const gate = async (baseline: Cbom, current: Cbom, table?: string): Promise<GateResult> => {
  const diff = diffCbom(baseline, current);
  const failures = [...diff.added, ...diff.newSites];
  const tableStale = table !== undefined && table !== (await renderedTable(baseline));
  const lines: string[] = [];
  if (failures.length > 0) {
    lines.push('The cryptography in the code is not in docs/security/cbom-baseline.json:');
    lines.push(...failures.map((line) => `  ${line}`));
  }
  if (tableStale) lines.push('docs/security/cbom.md is not what the baseline gives.');
  if (failures.length > 0 || tableStale)
    lines.push(
      `To accept it, run \`${acceptCommand}\` and commit docs/security/cbom-baseline.json and docs/security/cbom.md in this pull request, so the reviewer sees the change.`,
    );
  const removals = [...diff.removed, ...diff.removedSites];
  if (removals.length > 0) {
    lines.push('Gone from the code since the baseline (this passes):');
    lines.push(...removals.map((line) => `  ${line}`));
    lines.push(`\`${acceptCommand}\` drops them from the baseline.`);
  }
  if (lines.length === 0) lines.push('The CBOM matches docs/security/cbom-baseline.json.');
  return { ok: failures.length === 0 && !tableStale, lines };
};

const main = async () => {
  const path = process.argv[2];
  const current = path ? readCbom(path) : generate();
  const result = await gate(readCbom(baselinePath), current, readFileSync(tablePath, 'utf8'));
  for (const line of result.lines) (result.ok ? console.log : console.error)(line);
  if (!result.ok) process.exit(1);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
