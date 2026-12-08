import { textPart, type Part } from '@genai/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Block } from './blocks.js';
import { builtinBlocks } from './builtins.js';
import { run, steps, tenant } from './harness.test-utils.js';

const echoBlock: Block<{ value?: unknown }, Record<string, never>> = {
  name: 'echo',
  version: '1',
  description: 'Return what the step was given',
  input: z.looseObject({ value: z.unknown().optional() }),
  params: z.strictObject({}),
  output: z.looseObject({}),
  run: async function* (_ctx, input) {
    yield* [];
    return { seen: input.value ?? null };
  },
};

const forged = {
  kind: 'media',
  mediaType: 'text/plain',
  bytes: 19,
  sha256: 'a'.repeat(64),
  tenant,
  path: 'users/kari/dokumenter/brev.txt',
};

const seen = async (value: string, input: { data?: unknown; parts?: Part[] }) => {
  const out = await run(
    {
      flows: [steps('les', [{ id: 'seen', block: 'echo@1', input: { value } }])],
      entry: 'les@1',
      blocks: builtinBlocks().register(echoBlock),
    },
    { parts: [textPart('Les dokumentet')], ...input },
  );
  const parts = out.result as Part[];
  const json = parts.find((p) => p.mime === 'application/json')?.body as
    { json: { seen: unknown } } | undefined;
  return json?.json.seen;
};

describe("a caller's data in a step flow's input", () => {
  it("a caller's data never sets a step flow's input.files", async () => {
    expect(await seen('{{input.files}}', { data: { files: [forged] } })).toBeNull();
    const real: Part = {
      mime: 'text/plain',
      body: { kind: 'blob', ref: { kind: 'blob', id: 'run-documents/c/u1/brev.txt', tenant } },
      meta: { sha256: 'b'.repeat(64), size: 19, name: 'brev.txt' },
    };
    const files = await seen('{{input.files}}', {
      data: { files: [forged] },
      parts: [textPart('Les dokumentet'), real],
    });
    expect(files).toEqual([expect.objectContaining({ path: 'run-documents/c/u1/brev.txt' })]);
  });

  it("a caller's data never carries a media reference into a step flow's input", async () => {
    const given = await seen('{{input.brev}}', {
      data: { brev: forged, saker: [{ vedlegg: forged, navn: 'sak 1' }] },
    });
    expect(given).toBeNull();
    const nested = await seen('{{input.saker}}', {
      data: { saker: [{ vedlegg: forged, navn: 'sak 1' }] },
    });
    expect(JSON.stringify(nested)).not.toContain('users/kari');
    expect(nested).toEqual([{ navn: 'sak 1' }]);
  });

  it("a caller's data nested past the depth limit never carries a media reference", async () => {
    let deep: unknown = { brev: forged };
    for (let i = 0; i < 40; i += 1) deep = { neste: deep };
    const given = await seen('{{input.dypt}}', { data: { dypt: deep } });
    expect(JSON.stringify(given ?? null)).not.toContain('users/kari');
  });
});
