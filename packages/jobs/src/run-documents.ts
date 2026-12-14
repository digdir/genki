import type { CompiledCapability, SettingsRegistry } from '@genai/definitions';
import type { BlobStore } from '@genai/port-blob';
import { retentionFor } from './retention-policy.js';

export const runDocumentsFolder = 'run-documents';

const folderName = (id: string) => id.replace(/[^A-Za-z0-9._-]+/g, '.');

export const runDocumentFolder = (capability: string) =>
  `${runDocumentsFolder}/${folderName(capability)}`;

export const serviceDocumentFolder = (capability: string) =>
  runDocumentFolder(capability.split('/').slice(0, 2).join('/'));

export const runDocumentServiceFolder = (folder: string) => {
  const name = folder.split('/')[1] ?? '';
  const [tenant, service] = name.split('.');
  return `${runDocumentsFolder}/${tenant && service && /^\d+$/.test(tenant) ? `${tenant}.${service}` : name}`;
};

export const serviceFolderRetention = (
  settings: SettingsRegistry,
  tenant: string,
  capabilities: readonly CompiledCapability[],
  folder: string,
) => {
  const service = runDocumentServiceFolder(folder);
  const policies = capabilities
    .filter((c) => serviceDocumentFolder(c.capability.descriptor.id) === service)
    .map((c) => retentionFor(settings, tenant, c));
  return policies.length === 0
    ? retentionFor(settings, tenant, undefined)
    : policies.reduce((a, b) => (b.payloadDays < a.payloadDays ? b : a));
};

const dayMs = 86_400_000;

export const purgeRunDocuments = async (input: {
  blobs: Pick<BlobStore, 'list' | 'delete'>;
  settings: SettingsRegistry;
  capabilities: CompiledCapability[];
  tenants: Iterable<string>;
  now: Date;
}): Promise<number> => {
  let deleted = 0;
  for (const tenant of input.tenants)
    for (const blob of await input.blobs.list(tenant, `${runDocumentsFolder}/`)) {
      const policy = serviceFolderRetention(input.settings, tenant, input.capabilities, blob.path);
      if (new Date(blob.createdAt).getTime() >= input.now.getTime() - policy.payloadDays * dayMs)
        continue;
      if (await input.blobs.delete({ tenant, path: blob.path })) deleted += 1;
    }
  return deleted;
};
