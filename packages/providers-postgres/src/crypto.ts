import {
  aeadOpen,
  aeadOverhead,
  aeadSeal,
  contentPolicy,
  type ContentFormat,
  type ContentPolicy,
} from '@genai/crypto-policy/node';

export interface KeyContext {
  tenant: string;
  scope: string;
}

export interface KeyWrapper {
  wrap(key: Buffer, context: KeyContext): Promise<Buffer>;
  unwrap(wrapped: Buffer, context: KeyContext): Promise<Buffer>;
}

export interface MasterKey {
  version: number;
  key: Buffer;
}

const KEY = 32;
const MAGIC = [0x47, 0x4b];
const HEADER = 5;
const MAX_VERSION = 0xffff;
const WRAP_AAD = 'content-key';
const ENV = 'CONTENT_MASTER_KEY';
const ACTIVE_ENV = `${ENV}_ACTIVE`;

const suiteOf = (policy: ContentPolicy, format: number): ContentFormat => {
  const suite = policy.formats[format];
  if (!suite) throw new Error('the value is not a wrapped content key');
  return suite;
};

const untaggedLength = (policy: ContentPolicy) =>
  aeadOverhead(suiteOf(policy, policy.untagged)) + KEY;

const header = (format: number, version: number) =>
  Buffer.from([...MAGIC, format, version >> 8, version & 0xff]);

const taggedForm = (value: Buffer, policy: ContentPolicy) =>
  value.length > HEADER &&
  value[0] === MAGIC[0] &&
  value[1] === MAGIC[1] &&
  policy.formats[value[2] as number] !== undefined
    ? { format: value[2] as number, version: value.readUInt16BE(3) }
    : undefined;

const isVersion = (version: number) =>
  Number.isInteger(version) && version >= 1 && version <= MAX_VERSION;

const wrapAad = (format: ContentFormat, context: KeyContext) =>
  format.binding === 'tenant-and-scope'
    ? `${WRAP_AAD}\u0000${context.tenant}\u0000${context.scope}`
    : WRAP_AAD;

export const seal = (key: Buffer, plaintext: Buffer, aad: string): Buffer =>
  aeadSeal(suiteOf(contentPolicy, contentPolicy.untagged), key, plaintext, Buffer.from(aad));

export const sealTagged = (
  key: Buffer,
  version: number,
  plaintext: Buffer,
  aad: string,
  policy: ContentPolicy = contentPolicy,
  format: number = policy.untagged,
) => {
  if (!isVersion(version)) throw new Error('a key version is a whole number from 1 to 65535');
  const tag = header(format, version);
  return Buffer.concat([
    tag,
    aeadSeal(suiteOf(policy, format), key, plaintext, Buffer.concat([tag, Buffer.from(aad)])),
  ]);
};

const openTagged = (key: Buffer, sealed: Buffer, aad: string, policy: ContentPolicy) =>
  aeadOpen(
    suiteOf(policy, sealed[2] as number),
    key,
    sealed.subarray(HEADER),
    Buffer.concat([sealed.subarray(0, HEADER), Buffer.from(aad)]),
  );

const openUntagged = (key: Buffer, sealed: Buffer, aad: string, policy: ContentPolicy) =>
  aeadOpen(suiteOf(policy, policy.untagged), key, sealed, Buffer.from(aad));

export const open = (
  key: Buffer,
  sealed: Buffer,
  aad: string,
  policy: ContentPolicy = contentPolicy,
): Buffer => {
  if (taggedForm(sealed, policy) === undefined) return openUntagged(key, sealed, aad, policy);
  try {
    return openTagged(key, sealed, aad, policy);
  } catch (error) {
    try {
      return openUntagged(key, sealed, aad, policy);
    } catch {
      throw error;
    }
  }
};

const decodedKey = (name: string, value: string) => {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) throw new Error(`${name} must be base64`);
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY) throw new Error(`${name} must be ${KEY} bytes in base64`);
  return key;
};

const versionFromName = (name: string) => {
  const suffix = name.slice(ENV.length + 1);
  const version = Number(suffix);
  if (String(version) !== suffix || !isVersion(version) || version === 1)
    throw new Error(
      `${name} is not a master key setting: version 1 is ${ENV}, later ones ${ENV}_2 to ${ENV}_${MAX_VERSION}`,
    );
  return version;
};

export class LocalKeyWrapper implements KeyWrapper {
  readonly #keys: ReadonlyMap<number, Buffer>;
  readonly #policy: ContentPolicy;
  readonly active: number;

  constructor(
    keys: Buffer | readonly MasterKey[],
    active?: number,
    policy: ContentPolicy = contentPolicy,
  ) {
    const list = Buffer.isBuffer(keys) ? [{ version: 1, key: keys }] : keys;
    if (list.length === 0) throw new Error(`${ENV} is not set`);
    const map = new Map<number, Buffer>();
    for (const { version, key } of list) {
      if (!isVersion(version))
        throw new Error('a master key version is a whole number from 1 to 65535');
      if (key.length !== KEY) throw new Error('the master key must be 32 bytes');
      if (map.has(version)) throw new Error(`master key version ${version} is set twice`);
      const same = [...map].find(([, other]) => other.equals(key));
      if (same)
        throw new Error(`master key version ${version} is the same key as version ${same[0]}`);
      map.set(version, Buffer.from(key));
    }
    this.#keys = map;
    this.#policy = policy;
    this.active = active ?? Math.max(...map.keys());
    if (!map.has(this.active))
      throw new Error(`the active master key version ${this.active} is not set`);
  }
  static fromEnv(
    env: Readonly<Record<string, string | undefined>>,
    policy: ContentPolicy = contentPolicy,
  ) {
    const keys: MasterKey[] = [];
    for (const [name, raw] of Object.entries(env)) {
      const value = raw?.trim();
      if (!value || name === ACTIVE_ENV) continue;
      if (name === ENV) keys.push({ version: 1, key: decodedKey(name, value) });
      else if (name.startsWith(`${ENV}_`))
        keys.push({ version: versionFromName(name), key: decodedKey(name, value) });
    }
    const active = env[ACTIVE_ENV]?.trim();
    if (!active) return new LocalKeyWrapper(keys, undefined, policy);
    const version = Number(active);
    if (String(version) !== active || !isVersion(version))
      throw new Error(`${ACTIVE_ENV} must be a master key version from 1 to ${MAX_VERSION}`);
    if (!keys.some((key) => key.version === version))
      throw new Error(`${ACTIVE_ENV} names version ${version}, whose key is not set`);
    return new LocalKeyWrapper(keys, version, policy);
  }

  get versions(): number[] {
    return [...this.#keys.keys()].sort((a, b) => a - b);
  }
  get wrappedForm(): { length: number; prefix: Buffer } {
    const policy = this.#policy;
    return this.active === 1
      ? { length: untaggedLength(policy), prefix: Buffer.alloc(0) }
      : {
          length: HEADER + aeadOverhead(suiteOf(policy, policy.write)) + KEY,
          prefix: header(policy.write, this.active),
        };
  }

  versionOf(wrapped: Buffer): number {
    const policy = this.#policy;
    if (wrapped.length === untaggedLength(policy)) return 1;
    const form = taggedForm(wrapped, policy);
    if (
      form === undefined ||
      form.version === 0 ||
      wrapped.length !== HEADER + aeadOverhead(suiteOf(policy, form.format)) + KEY
    )
      throw new Error('the value is not a wrapped content key');
    return form.version;
  }

  async wrap(key: Buffer, context: KeyContext) {
    if (key.length !== KEY) throw new Error('a content key must be 32 bytes');
    const policy = this.#policy;
    const kek = this.#keys.get(this.active) as Buffer;
    if (this.active === 1)
      return aeadSeal(
        suiteOf(policy, policy.untagged),
        kek,
        key,
        Buffer.from(wrapAad(suiteOf(policy, policy.untagged), context)),
      );
    const format = suiteOf(policy, policy.write);
    return sealTagged(kek, this.active, key, wrapAad(format, context), policy, policy.write);
  }

  async unwrap(wrapped: Buffer, context: KeyContext) {
    const policy = this.#policy;
    const version = this.versionOf(wrapped);
    const kek = this.#keys.get(version);
    if (!kek)
      throw new Error(
        `the content key is wrapped with master key version ${version}, which is not set`,
      );
    const untagged = wrapped.length === untaggedLength(policy);
    const format = suiteOf(policy, untagged ? policy.untagged : (wrapped[2] as number));
    const aad = wrapAad(format, context);
    const key = untagged
      ? openUntagged(kek, wrapped, aad, policy)
      : openTagged(kek, wrapped, aad, policy);
    if (key.length !== KEY) throw new Error('the unwrapped content key is not 32 bytes');
    return key;
  }
}
