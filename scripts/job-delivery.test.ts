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

  it('gives each delivery its own copy of the message, so a mark on the first is not seen', async () => {
    const rows: string[] = [];
    const message = { data: { id: 'a', done: false }, signal: new AbortController().signal };
    const handler = async ({ data, signal }: typeof message) => {
      signal.throwIfAborted();
      if (data.done) return;
      data.done = true;
      rows.push(data.id);
    };

    await expect(deliverTwice(handler, message, () => rows)).rejects.toThrow('delivered twice');
  });

  it('delivers a date in the message as a date', async () => {
    const seen: Date[] = [];
    const message = { at: new Date(0), signal: new AbortController().signal };

    await deliverTwice(
      async ({ at }: typeof message) => void seen.push(at),
      message,
      () => 0,
    );

    expect(seen).toEqual([new Date(0), new Date(0)]);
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

  /** A job on several watched deps that writes the text when the upload was there at its last look. */
  const leaking = <D extends object>(
    depsOf: (store: ReturnType<typeof folder>) => D,
    job: (deps: D) => Promise<void>,
  ) =>
    deleteAfterEachStep((watch) => {
      const store = folder();
      return {
        run: () => job(watch(depsOf(store))),
        deleteTarget: async () => store.files.clear(),
        check: () => expect([...store.files]).toEqual([]),
      };
    });

  it('sees the steps of a store nested in the deps', async () => {
    const leaked = leaking(
      (store) => ({ store, catalog: async () => true }),
      async (deps) => {
        await deps.catalog();
        if (await deps.store.get('upload')) await deps.store.put('text');
      },
    );

    await expect(leaked).rejects.toThrow('after step 2 (get)');
  });

  it('sees a dep that is itself a function', async () => {
    const read = async () => true;
    const moments = await deleteAfterEachStep((watch) => ({
      run: watch(read),
      deleteTarget: async () => undefined,
      check: () => undefined,
    }));

    expect(moments).toEqual(['before the first step', 'after step 1 (read)']);
  });

  it('sees each item a dep streams as a step', async () => {
    const leaked = leaking(
      (store) => ({
        store,
        async *pages() {
          yield store.files.has('upload');
        },
      }),
      async (deps) => {
        for await (const there of deps.pages()) if (there) await deps.store.put('text');
      },
    );

    await expect(leaked).rejects.toThrow('after step 1 (next)');
  });

  it('sees each item of an iterator written by hand as a step', async () => {
    const moments = await deleteAfterEachStep((watch) => {
      const deps = watch({
        pages: { [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: 0 }) }) },
      });
      return {
        run: async () => {
          for await (const page of deps.pages) expect(page).toBe(0);
        },
        deleteTarget: async () => undefined,
        check: () => undefined,
      };
    });

    expect(moments).toEqual(['before the first step', 'after step 1 (next)']);
  });

  it('hands the job a built-in in its deps as it is, such as bytes', async () => {
    const read: string[] = [];
    await deleteAfterEachStep((watch) => {
      const deps = watch({ bytes: new TextEncoder().encode('a'), get: async () => true });
      return {
        run: async () => {
          await deps.get();
          read.push(new TextDecoder().decode(deps.bytes));
        },
        deleteTarget: async () => undefined,
        check: () => undefined,
      };
    });

    expect(new Set(read)).toEqual(new Set(['a']));
  });

  it('counts a call that fails as a step, also when the job goes on', async () => {
    const moments = await deleteAfterEachStep((watch) => {
      const deps = watch({
        convert: async () => {
          throw new Error('unreadable');
        },
      });
      return {
        run: () => deps.convert().catch(() => undefined),
        deleteTarget: async () => undefined,
        check: () => undefined,
      };
    });

    expect(moments).toEqual(['before the first step', 'after step 1 (convert)']);
  });

  it('fails when the delete itself fails, also when the job catches it', async () => {
    let runs = 0;
    const undeleted = deleteAfterEachStep((watch) => {
      runs += 1;
      const first = runs === 1;
      const store = watch(folder());
      return {
        run: () => store.get('upload').catch(() => undefined),
        deleteTarget: async () => {
          if (!first) throw new Error('delete refused');
        },
        check: () => undefined,
      };
    });

    await expect(undeleted).rejects.toThrow('after step 1 (get): delete refused');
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
