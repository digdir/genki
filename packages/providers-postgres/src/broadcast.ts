import type { Pool, PoolClient } from 'pg';

const CHANNEL = 'genai_live';
export const broadcastMaxBytes = 7900;

export class PostgresBroadcast {
  readonly #listeners = new Set<(text: string) => void>();
  readonly #reconnected = new Set<() => void>();
  readonly #reconnectMs: number;
  readonly #maxReconnectMs: number;
  readonly #onError: (error: unknown) => void;
  #client: PoolClient | undefined;
  #reconnect: NodeJS.Timeout | undefined;
  #attempts = 0;
  #closed = true;
  #lostOnce = false;
  #ended = false;

  constructor(
    private readonly pool: Pool,
    options: {
      reconnectMs?: number;
      maxReconnectMs?: number;
      onError?: (error: unknown) => void;
    } = {},
  ) {
    this.#reconnectMs = options.reconnectMs ?? 100;
    this.#maxReconnectMs = options.maxReconnectMs ?? 5000;
    this.#onError = options.onError ?? (() => undefined);
  }

  async start(): Promise<void> {
    if (!this.#closed) return;
    this.#closed = false;
    await this.#connect();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#ended = true;
    clearTimeout(this.#reconnect);
    this.#reconnect = undefined;
    const client = this.#client;
    this.#client = undefined;
    if (!client) return;
    client.removeAllListeners('notification');
    await client.query(`unlisten ${CHANNEL}`).catch(() => undefined);
    client.release(true);
  }

  async publish(text: string): Promise<void> {
    if (Buffer.byteLength(text) > broadcastMaxBytes) throw new Error('broadcast too large');
    await this.pool.query('select pg_notify($1, $2)', [CHANNEL, text]);
  }

  subscribe(listener: (text: string) => void): () => void {
    this.#listeners.add(listener);
    if (this.#closed && !this.#ended) void this.start();
    return () => {
      this.#listeners.delete(listener);
    };
  }

  onReconnect(listener: () => void): () => void {
    this.#reconnected.add(listener);
    return () => {
      this.#reconnected.delete(listener);
    };
  }

  async #connect() {
    let client: PoolClient | undefined;
    let gone = false;
    const lost = (error: unknown) => {
      if (gone) return;
      gone = true;
      this.#lost(client, error);
    };
    try {
      client = await this.pool.connect();
      client.on('error', lost);
      client.on('end', () => lost(new Error('listener connection ended')));
      client.on('notification', (n) => {
        if (n.channel !== CHANNEL || n.payload === undefined) return;
        for (const listener of [...this.#listeners]) {
          try {
            listener(n.payload);
          } catch (error) {
            this.#onError(error);
          }
        }
      });
      await client.query(`listen ${CHANNEL}`);
      if (this.#closed) {
        client.release(true);
        return;
      }
      this.#client = client;
      this.#attempts = 0;
      if (this.#lostOnce) for (const listener of [...this.#reconnected]) listener();
    } catch (error) {
      lost(error);
    }
  }

  #lost(client: PoolClient | undefined, error: unknown) {
    if (client && this.#client !== undefined && this.#client !== client) return;
    if (client && this.#client === client) this.#client = undefined;
    if (client) {
      client.removeAllListeners('notification');
      try {
        client.release(error instanceof Error ? error : true);
      } catch {
        this.#onError(error);
      }
    }
    if (this.#closed || this.#reconnect) return;
    this.#lostOnce = true;
    this.#onError(error);
    const delay = Math.min(this.#reconnectMs * 2 ** this.#attempts, this.#maxReconnectMs);
    this.#attempts += 1;
    this.#reconnect = setTimeout(() => {
      this.#reconnect = undefined;
      void this.#connect();
    }, delay);
    this.#reconnect.unref();
  }
}
