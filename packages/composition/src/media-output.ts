import { randomUUID } from 'node:crypto';
import {
  defaultMediaOutputMaxBytes,
  mediaOutputPolicy,
  mediaOutputRules,
  type MediaInputSource,
  type MediaOutput,
  type MediaOutputConfig,
} from '@genai/kernel';
import { pathIn, sha256, type BlobStore } from '@genai/port-blob';

export const defaultMediaOutputTypes = 'image/*,audio/*,video/*,application/pdf,text/csv';

/** `GENAI_MEDIA_OUTPUT_TYPES` lists the allowed types with an optional cap each; `GENAI_MEDIA_OUTPUT_MAX_BYTES` is the default cap. */
export const mediaOutputConfigOf = (env: Record<string, string | undefined>): MediaOutputConfig => {
  const maxBytes = Number(env.GENAI_MEDIA_OUTPUT_MAX_BYTES ?? defaultMediaOutputMaxBytes);
  if (!Number.isInteger(maxBytes) || maxBytes <= 0)
    throw new Error('GENAI_MEDIA_OUTPUT_MAX_BYTES must be a whole number of bytes');
  return {
    types: mediaOutputRules(env.GENAI_MEDIA_OUTPUT_TYPES ?? defaultMediaOutputTypes),
    maxBytes,
  };
};

export const mediaFolder = (task: string) => `runs/${task.replace(/[^A-Za-z0-9._-]/g, '-')}/media`;

export const blobMediaOutput = (config: MediaOutputConfig, blobs: BlobStore): MediaOutput =>
  mediaOutputPolicy(config, async (ctx, body, mediaType) => {
    const info = await blobs.put(
      { tenant: ctx.tenant, path: `${mediaFolder(ctx.task)}/${randomUUID()}` },
      body,
      mediaType,
    );
    return { tenant: info.tenant, path: info.path, sha256: info.sha256 };
  });

/** Folders that hold one person's or one project's own documents; a media reference never reads them (ADR 0077). */
const personalFolders = ['users', 'projects'];

/** The folder name as a case-blind store finds it: SMB shares ignore letter case and trailing dots. */
const storedName = (segment: string) => {
  let end = segment.length;
  while (end > 0 && segment[end - 1] === '.') end -= 1;
  return segment.slice(0, end).toLowerCase();
};

/** A media ref's stored file: clean path, not a personal folder, same sha256; never throws, so no path leaks. */
const readMediaRef = async (
  blobs: BlobStore,
  tenant: string,
  ref: { tenant: string; path: string; sha256: string },
) => {
  const top = ref.path.split('/')[0] ?? '';
  if (ref.tenant !== tenant || !pathIn(ref.path, top) || personalFolders.includes(storedName(top)))
    return undefined;
  const found = await blobs.get({ tenant, path: ref.path }).catch(() => undefined);
  return found && sha256(found.body) === ref.sha256 ? found : undefined;
};

/** Reads media a run kept or was given, so a later step may send it once the gate admits it. */
export const blobMediaInput = (blobs: BlobStore): MediaInputSource => ({
  read: async (ctx, ref) => (await readMediaRef(blobs, ctx.tenant, ref))?.body,
});

/** Reads a media reference for the media download route, with the same check as the run's reader. */
export const blobMediaReader =
  (blobs: BlobStore) => async (ref: { tenant: string; path: string; sha256: string }) => {
    const found = await readMediaRef(blobs, ref.tenant, ref);
    return found && { body: found.body, contentType: found.info.contentType };
  };
