import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { platformScope } from './config-store.js';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { pipelineSpec, type IngestionService, type Pipeline } from './ingestion.js';

export const pipelineSeedActor = 'platform:seed';

const pipelineSeed = z.strictObject({
  dataset: z.string().min(1),
  id: z.string().min(1),
  spec: pipelineSpec,
});

export type PipelineSeed = z.infer<typeof pipelineSeed>;

export const readPipelineSeeds = (
  dir: string,
): { seeds: PipelineSeed[]; unreadable: { file: string; error: string }[] } => {
  const seeds: PipelineSeed[] = [];
  const unreadable: { file: string; error: string }[] = [];
  if (!existsSync(dir)) return { seeds, unreadable };
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()) {
    const parsed = pipelineSeed.safeParse(parseYaml(readFileSync(join(dir, file), 'utf8')));
    if (parsed.success) seeds.push(parsed.data);
    else unreadable.push({ file, error: parsed.error.message });
  }
  return { seeds, unreadable };
};

export type PipelineSeedOutcome = {
  dataset: string;
  id: string;
  state: 'created' | 'updated' | 'present' | 'kept' | 'failed';
  errors?: { path: string; message: string }[];
};

type Pipelines = Pick<IngestionService, 'executions' | 'get' | 'save' | 'versions'>;

const withoutEnabled = (spec: object) => {
  const rest: Record<string, unknown> = { ...spec };
  delete rest.enabled;
  return rest;
};

/** Whether a person changed more than enabled since the seed last wrote it (issue 1436). */
const changedByHand = async (ingestion: Pipelines, current: Pipeline) => {
  if (current.by === pipelineSeedActor) return false;
  const seeded = (await ingestion.versions(platformScope, current.dataset, current.id))
    .filter((v) => v.by === pipelineSeedActor && !v.deleted)
    .at(-1);
  return !seeded || !isDeepStrictEqual(withoutEnabled(seeded.spec), withoutEnabled(current.spec));
};

export const seedPipelines = async (
  ingestion: Pipelines,
  seeds: PipelineSeed[],
  reason = 'local configuration',
): Promise<PipelineSeedOutcome[]> => {
  const outcomes: PipelineSeedOutcome[] = [];
  for (const seed of seeds) {
    const current = await ingestion.get(platformScope, seed.dataset, seed.id);
    const last = (await ingestion.versions(platformScope, seed.dataset, seed.id)).at(-1);
    // Deleted by a person with its documents (issue 249): a restart brings neither back.
    if (
      last?.deleted &&
      last.by !== pipelineSeedActor &&
      (await ingestion.executions(seed.dataset, seed.id)).some((run) => run.removes)
    ) {
      outcomes.push({ dataset: seed.dataset, id: seed.id, state: 'kept' });
      continue;
    }
    // A pipeline that exists keeps whether it is on: turning it off or on is the owner's.
    const spec = current ? { ...seed.spec, enabled: current.spec.enabled } : seed.spec;
    if (current && isDeepStrictEqual(current.spec, spec)) {
      outcomes.push({ dataset: seed.dataset, id: seed.id, state: 'present' });
      continue;
    }
    if (current && (await changedByHand(ingestion, current))) {
      outcomes.push({ dataset: seed.dataset, id: seed.id, state: 'kept' });
      continue;
    }
    const saved = await ingestion.save({
      scope: platformScope,
      dataset: seed.dataset,
      id: seed.id,
      spec,
      by: pipelineSeedActor,
      reason,
      ...(current ? { ifVersion: current.version } : {}),
    });
    outcomes.push(
      saved.ok
        ? { dataset: seed.dataset, id: seed.id, state: current ? 'updated' : 'created' }
        : { dataset: seed.dataset, id: seed.id, state: 'failed', errors: saved.errors },
    );
  }
  return outcomes;
};
