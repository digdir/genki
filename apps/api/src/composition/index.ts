import type { PlatformModule } from '../platform-modules.js';
import type { PlatformInput } from './input.js';
import type { Later } from './later.js';
import { setupStores } from './stores.js';
import { setupHosting, setupAddresses } from './hosting.js';
import { setupTracing } from './tracing.js';
import { setupUsage } from './usage.js';
import { setupRuntime } from './runtime.js';
import { setupIngestion } from './ingestion.js';
import { setupPublishing } from './publishing.js';
import { setupCapabilities } from './capabilities.js';
import { setupCallers } from './callers.js';
import { setupConversations, setupMemoryWriter } from './conversations.js';
import { setupConsole } from './console.js';
import { setupModuleDeps, assembleModules } from './assembly.js';
import { setupExtensions } from './extensions.js';
import { setupMount } from './mount.js';
import { platformOf } from './platform.js';

export const createPlatform = async (input: PlatformInput) => {
  let modules: PlatformModule[] = [];
  const later: Later = {
    addressOnPublish: () => addressesParts.addressOnPublish,
    caseSlots: () => callersParts.caseSlots,
    config: () => ingestionParts.config,
    definitions: () => publishingParts.definitions,
    directory: () => callersParts.directory,
    moduleDeps: () => moduleDepsParts.moduleDeps,
    modules: () => modules,
  };
  const storesParts = setupStores(input, later);
  const hostingParts = setupHosting(input, storesParts);
  const tracingParts = setupTracing(input, { ...storesParts, ...hostingParts }, later);
  const usageParts = setupUsage(input, { ...storesParts, ...hostingParts });
  const runtimeParts = await setupRuntime(
    input,
    { ...storesParts, ...hostingParts, ...tracingParts, ...usageParts },
    later,
  );
  const ingestionParts = await setupIngestion(
    input,
    { ...storesParts, ...tracingParts, ...runtimeParts },
    later,
  );
  const publishingParts = setupPublishing(
    input,
    { ...storesParts, ...hostingParts, ...tracingParts, ...runtimeParts, ...ingestionParts },
    later,
  );
  const addressesParts = setupAddresses(input, {
    ...storesParts,
    ...hostingParts,
    ...publishingParts,
  });
  const capabilitiesParts = setupCapabilities(input, {
    ...storesParts,
    ...hostingParts,
    ...usageParts,
    ...runtimeParts,
    ...ingestionParts,
    ...publishingParts,
  });
  const callersParts = setupCallers(input, {
    ...storesParts,
    ...hostingParts,
    ...usageParts,
    ...runtimeParts,
    ...publishingParts,
  });
  const conversationsParts = setupConversations(input, {
    ...storesParts,
    ...hostingParts,
    ...usageParts,
    ...runtimeParts,
    ...publishingParts,
  });
  const consoleParts = setupConsole(
    input,
    {
      ...storesParts,
      ...hostingParts,
      ...tracingParts,
      ...runtimeParts,
      ...ingestionParts,
      ...publishingParts,
      ...capabilitiesParts,
      ...callersParts,
    },
    later,
  );
  const moduleDepsParts = setupModuleDeps(
    input,
    {
      ...storesParts,
      ...hostingParts,
      ...tracingParts,
      ...usageParts,
      ...runtimeParts,
      ...ingestionParts,
      ...publishingParts,
      ...addressesParts,
      ...capabilitiesParts,
      ...callersParts,
      ...conversationsParts,
      ...consoleParts,
    },
    later,
  );
  const memoryWriterParts = setupMemoryWriter(input, {
    ...storesParts,
    ...runtimeParts,
    ...publishingParts,
    ...conversationsParts,
    ...moduleDepsParts,
  });
  const moduleListParts = assembleModules(input, {
    ...storesParts,
    ...runtimeParts,
    ...moduleDepsParts,
  });
  modules = moduleListParts.modules;
  const extensionsParts = await setupExtensions(
    input,
    {
      ...storesParts,
      ...hostingParts,
      ...usageParts,
      ...runtimeParts,
      ...ingestionParts,
      ...publishingParts,
      ...addressesParts,
      ...callersParts,
      ...conversationsParts,
      ...consoleParts,
      ...moduleDepsParts,
      ...moduleListParts,
    },
    later,
  );
  const mountParts = setupMount(
    input,
    {
      ...storesParts,
      ...hostingParts,
      ...tracingParts,
      ...usageParts,
      ...runtimeParts,
      ...ingestionParts,
      ...publishingParts,
      ...addressesParts,
      ...capabilitiesParts,
      ...callersParts,
      ...conversationsParts,
      ...consoleParts,
      ...moduleDepsParts,
      ...memoryWriterParts,
      ...extensionsParts,
    },
    later,
  );
  return platformOf(
    input,
    {
      ...storesParts,
      ...hostingParts,
      ...tracingParts,
      ...usageParts,
      ...runtimeParts,
      ...ingestionParts,
      ...publishingParts,
      ...addressesParts,
      ...capabilitiesParts,
      ...callersParts,
      ...conversationsParts,
      ...consoleParts,
      ...moduleDepsParts,
      ...extensionsParts,
      ...mountParts,
    },
    later,
  );
};
