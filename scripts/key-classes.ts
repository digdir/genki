import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export type KeyClassName =
  'content-master-key' | 'hmac-key' | 'provider-api-key' | 'maskinporten-client-key' | 'other';

export type Rotation = 'rewrap' | 'new-version' | 'maskinporten' | 'manual' | 'none';

export interface SecretEntry {
  name?: string;
  pattern?: string;
  class: KeyClassName;
  rotation: Rotation;
  readers?: string[];
  clientIdVariable?: string;
  reason?: string;
}

export interface MaskinportenSettings {
  algorithm: string;
  accepted: string[];
  selfService: Record<string, string>;
  adminScope: string;
  adminKeySecret: string;
}

export interface KeyClassMap {
  vault: string;
  resourceGroup: string;
  classes: Record<KeyClassName, { maxAgeDays: number }>;
  secrets: SecretEntry[];
  maskinporten: MaskinportenSettings;
}

export interface ClassifiedSecret extends SecretEntry {
  name: string;
  maxAgeDays: number;
  classified: boolean;
}

export const keyClassMapPath = join(import.meta.dirname, '..', 'infra', 'key-classes.json');

export const loadKeyClassMap = (path = keyClassMapPath): KeyClassMap =>
  JSON.parse(readFileSync(path, 'utf8')) as KeyClassMap;

export const classify = (map: KeyClassMap, name: string): ClassifiedSecret => {
  const entry = map.secrets.find((s) =>
    s.name !== undefined ? s.name === name : new RegExp(s.pattern ?? '^$').test(name),
  );
  const found = entry ?? { class: 'other' as const, rotation: 'manual' as const };
  return {
    ...found,
    name,
    maxAgeDays: map.classes[found.class].maxAgeDays,
    classified: entry !== undefined,
  };
};

export const expiryFor = (now: Date, maxAgeDays: number) =>
  new Date(now.getTime() + maxAgeDays * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export type Run = (command: 'az' | 'gh', args: readonly string[], input?: string) => string;

export const runCommand: Run = (command, args, input) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    input,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
    maxBuffer: 16 * 1024 * 1024,
  });
