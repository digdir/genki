import { describe, expect, it } from 'vitest';
import { announcing } from './announcing.js';

class Drafts {
  readonly #revisions = new Map<string, number>();

  async create(draft: { tenant: string; block: string }) {
    if (this.#revisions.has(draft.block)) return false;
    this.#revisions.set(draft.block, 0);
    return true;
  }

  async advance(next: { tenant: string; block: string; revision: number }, expected: number) {
    if (this.#revisions.get(next.block) !== expected) return false;
    this.#revisions.set(next.block, next.revision);
    return true;
  }

  async remove(_tenant: string, block: string) {
    return this.#revisions.delete(block);
  }

  async get(_tenant: string, block: string) {
    return this.#revisions.get(block);
  }
}

describe('announcing draft store', () => {
  it('tells the live hub after every write that took, and only those', async () => {
    const told: string[] = [];
    const store = announcing(new Drafts(), (tenant, block) => {
      told.push(`${tenant}/${block}`);
    });
    expect(await store.create({ tenant: 'a', block: 'kort' })).toBe(true);
    expect(await store.create({ tenant: 'a', block: 'kort' })).toBe(false);
    expect(await store.advance({ tenant: 'a', block: 'kort', revision: 1 }, 0)).toBe(true);
    expect(await store.advance({ tenant: 'a', block: 'kort', revision: 2 }, 0)).toBe(false);
    expect(await store.get('a', 'kort')).toBe(1);
    expect(await store.remove('a', 'kort')).toBe(true);
    expect(await store.remove('a', 'kort')).toBe(false);
    expect(told).toEqual(['a/kort', 'a/kort', 'a/kort']);
  });

  it('never fails a write because telling the hub failed', async () => {
    const errors: unknown[] = [];
    const store = announcing(
      new Drafts(),
      () => Promise.reject(new Error('bus down')),
      (error) => errors.push(error),
    );
    expect(await store.create({ tenant: 'a', block: 'kort' })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(errors).toHaveLength(1);
  });
});
