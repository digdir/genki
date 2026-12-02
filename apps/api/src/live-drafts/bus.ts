export interface LiveBus {
  publish(text: string): Promise<void>;
  subscribe(listener: (text: string) => void): () => void;
  onReconnect(listener: () => void): () => void;
}

export const memoryLiveBus = (): LiveBus => {
  const listeners = new Set<(text: string) => void>();
  return {
    publish: async (text) => {
      for (const listener of [...listeners]) queueMicrotask(() => listener(text));
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onReconnect: () => () => undefined,
  };
};
