/** After a deploy an open page may ask for a file that is gone: it reloads, once for each build. */
export const reloadOnce =
  (build: string, storage: Pick<Storage, 'getItem' | 'setItem'>, reload: () => void) =>
  (event: Event) => {
    const key = 'genki:reloaded-for';
    try {
      if (storage.getItem(key) === build) return;
      storage.setItem(key, build);
    } catch {
      return;
    }
    event.preventDefault();
    reload();
  };
