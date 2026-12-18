import { resolve } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { firstOf, firstVariable } from './verify-first.js';

// A failure in the change's own tests then shows within seconds, and --bail ends the run there.
export default class ChangedFirst extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    const named = (process.env[firstVariable] ?? '').split('\n').filter(Boolean);
    if (!named.length) return sorted;
    const root = this.ctx.config.root;
    return firstOf(sorted, (file) => file.moduleId, new Set(named.map((p) => resolve(root, p))));
  }
}
