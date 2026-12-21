import { describe, expect, it } from 'vitest';
import { deleteAfterEachStep, deliverTwice } from '../test/job-delivery.ts';

/** A folder of files, as a job's blob store, whose file is the job's target. */
const folder = () => {
  const files = new Set(['upload']);
  return {
    files,
    get: async (name: string) => files.has(name),
    put: async (name: string) => void files.add(name),
    delete: async (name: string) => void files.delete(name),
    size: () => files.size,
  };
};

describe('a job delivered twice', () => {
  it('passes a job that gives the same outcome, and returns it', async () => {
    const rows = new Set<string>();
    const handler = async (id: string) => void rows.add(id);

    expect(await deliverTwice(handler, 'a', () => [...rows])).toEqual(['a']);
  });

  it('fails a job whose second delivery changes the outcome, also one read live', async () => {
    const rows: string[] = [];
    const handler = async (id: string) => void rows.push(id);

    await expect(deliverTwice(handler, 'a', () => rows)).rejects.toThrow('delivered twice');
  });

  it('fails a job whose second delivery throws', async () => {
    let runs = 0;
    const handler = async () => {
      runs += 1;
      if (runs === 2) throw new Error('no such row');
    };

    await expect(deliverTwice(handler, 'a', () => 0)).rejects.toThrow('no such row');
  });
});

describe('a target deleted mid-run', () => {
  const scenario = (job: (store: ReturnType<typeof folder>) => Promise<void>) => {
    const raw: ReturnType<typeof folder>[] = [];
    return {
      raw,
      start: (watch: <D extends object>(deps: D) => D) => {
        const store = folder();
        raw.push(store);
        return {
          run: () => job(watch(store)),
          deleteTarget: async () => store.files.clear(),
          check: () => expect([...store.files]).toEqual([]),
        };
      },
    };
  };

  it('runs the job anew with the target deleted before it and after each of its steps', async () => {
    const { raw, start } = scenario(async (store) => {
      if (!(await store.get('upload'))) return;
      await store.put('text');
      if (!(await store.get('upload'))) await store.delete('text');
    });

    expect(await deleteAfterEachStep(start)).toEqual([
      'before the first step',
      'after step 1 (get)',
      'after step 2 (put)',
      'after step 3 (get)',
    ]);
    expect(new Set(raw).size).toBe(raw.length);
  });

  it('names the step after which the job leaves something behind', async () => {
    const { start } = scenario(async (store) => {
      if (await store.get('upload')) await store.put('text');
    });

    await expect(deleteAfterEachStep(start)).rejects.toThrow('after step 1 (get)');
  });

  it('names the step after which the job throws', async () => {
    const { start } = scenario(async (store) => {
      await store.get('upload');
      if (!(await store.get('upload'))) throw new Error('gone');
    });

    await expect(deleteAfterEachStep(start)).rejects.toThrow('before the first step: gone');
  });

  it('refuses a job none of whose steps it can see', async () => {
    const { start } = scenario(async () => undefined);

    await expect(deleteAfterEachStep(start)).rejects.toThrow('no step');
  });

  it('leaves a call that is not awaited as it was, and not a step', async () => {
    let size: unknown;
    const { start } = scenario(async (store) => {
      size = store.size();
      await store.get('upload');
    });

    expect(await deleteAfterEachStep(start)).toHaveLength(2);
    expect(typeof size).toBe('number');
  });

  it('counts no step the scenario takes while it sets up', async () => {
    const moments = await deleteAfterEachStep(async (watch) => {
      const store = folder();
      const watched = watch(store);
      await watched.put('text');
      return {
        run: () => watched.get('upload'),
        deleteTarget: async () => store.files.clear(),
        check: () => expect([...store.files]).toEqual([]),
      };
    });

    expect(moments).toEqual(['before the first step', 'after step 1 (get)']);
  });
});
