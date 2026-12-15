import {
  InMemoryConversationStore,
  InMemoryUserProjectStore,
  InMemoryUserMemoryStore,
  type ConversationCaller,
  type MemoryEvent,
  nanoId as conversationId,
  userKey,
  type UserProjectDocuments,
  type TurnMemory,
  readMemory,
} from '@genai/conversations';
import { environmentsOf, chooseEnvironment, allowedEnvironments } from '../service-environments.js';
import { serviceMemoryOf, serviceMemoryInUse } from '../memory-routes.js';
import { seeingInternalServices } from '../internal-services.js';
import { actorOf } from '../admin.js';
import { deleteConversationFiles, deleteConversationDocuments } from '../runtime-documents.js';
import { runDocumentFolder, keptLoginOf, guestKeptLogin } from '@genai/jobs';
import type { LoginMode } from '@genai/identity';
import { endGuestsOnModeChange, guestHasEnded, type GuestRecord } from '../app-guests.js';
import type { Principal } from '@genai/contracts';
import { answerIn } from '../answer-document.js';
import type { PlatformInput } from './input.js';
import type { StoresParts } from './stores.js';
import type { HostingParts } from './hosting.js';
import type { UsageParts } from './usage.js';
import type { RuntimeParts } from './runtime.js';
import type { PublishingParts } from './publishing.js';
import { modelChoice } from '../model-choice.js';
import { PROVENANCE_MIME } from '@genai/guardrails';
import { memoryWriter } from '../memory-writer.js';
import { scheduleMemoryRetention } from '../memory-retention.js';
import { memoryWriterPrincipal } from './callers.js';
import type { ModuleDepsParts } from './assembly.js';

/** Conversations, projects, user memory and erasure. */
export const setupConversations = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'configEntries' | 'threadErasure'> &
    Pick<HostingParts, 'clients'> &
    Pick<UsageParts, 'appGuests'> &
    Pick<RuntimeParts, 'blobStore' | 'registry'> &
    Pick<PublishingParts, 'compiled' | 'definitions'>,
) => {
  const {
    appGuests,
    blobStore,
    clients,
    compiled,
    configEntries,
    definitions,
    registry,
    threadErasure,
  } = deps;
  const conversations = input.conversations ?? new InMemoryConversationStore();
  const userProjects = input.userProjects ?? new InMemoryUserProjectStore();
  const userMemory = input.userMemory ?? new InMemoryUserMemoryStore();
  const memoryEnvironments = (tenant: string, service: string) =>
    environmentsOf(configEntries, tenant, service);
  const memorySettingOf = serviceMemoryOf(definitions, memoryEnvironments);
  const memoryPlace = async (caller: ConversationCaller, request: Request, service: string) => {
    const tenant = caller.principal.tenant ?? '';
    const asked = Number(request.headers.get('genai-version'));
    const latest = (await seeingInternalServices(() => definitions.get('Service', tenant, service)))
      ?.version;
    const choice = await chooseEnvironment(
      configEntries,
      { tenant, id: service },
      request.headers.get('genai-environment') ?? undefined,
      await allowedEnvironments(caller.principal, clients),
      Number.isInteger(asked) && asked > 0 && latest !== undefined
        ? { version: asked, latest }
        : undefined,
    );
    // A pinned version no environment runs has no setting of its own: memory is off for it.
    return choice.ok && choice.name ? { ok: true, name: choice.name } : { ok: false };
  };
  // Ids and counts, never the text: a memory is what a person said about themselves.
  const recordMemory = async (event: MemoryEvent) => {
    await input.audit?.({
      task: conversationId(),
      tenant: event.tenant,
      action: `assistant.memory.${event.action}`,
      actor: actorOf(event.principal),
      at: (input.now ? new Date(input.now()) : new Date()).toISOString(),
      outcome: 'applied',
      target: event.memory
        ? `user-memory:${event.service}/${event.memory}`
        : `user-memory:${event.service}`,
      reason: event.count === undefined ? '' : `count:${event.count}`,
    });
  };
  const conversationDeleted = async (owner: { tenant: string }, id: string) => {
    await threadErasure?.erase(owner.tenant, id);
    // Its searched files' chunks go by the one delete order of ADR 0077 (#1170 Q1).
    if (input.kept) await deleteConversationFiles(input.kept, owner.tenant, id, 'user');
    if (blobStore) {
      // Known service folders too, shared and pinned: one may hold only unlisted leftovers (#1323).
      const known = new Set(
        [
          ...(await compiled.get().catch(() => [])).map((c) => c.capability.descriptor.id),
          ...registry.all().map((c) => c.descriptor.id),
        ].map(runDocumentFolder),
      );
      await deleteConversationDocuments(blobStore, owner.tenant, id, known);
    }
  };
  const guestEnded = (principal: Principal) =>
    guestHasEnded(appGuests, principal, input.now ? new Date(input.now()) : new Date());
  const guestOwnData = async (guest: GuestRecord) => {
    if (input.kept) {
      const login = guestKeptLogin(guest.tenant, guest.client, guest.issuer, guest.personKey);
      const user = await input.kept.store.userOf(login, false);
      const ids = user ? await input.kept.store.markUserDeleting(guest.tenant, user) : [];
      for (const document of ids)
        await input.kept.sendDelete({ tenant: guest.tenant, document }).catch(() => undefined);
    }
    await userMemory.clearUser(guest.tenant, `${guest.issuer}|${guest.personKey}`);
  };
  const guestErasure = {
    conversations,
    conversationDeleted,
    projects: userProjects,
    ownData: guestOwnData,
    warn: (message: string, fields?: Record<string, string>) =>
      input.logger?.(message, fields ?? {}),
  };
  const guestsLeft = (tenant: string, client: string, before: LoginMode, after?: LoginMode) =>
    endGuestsOnModeChange({ ...guestErasure, store: appGuests }, tenant, client, before, after);
  /** Whether the caller owns the project, owned as its threads are: another user's is not found. */
  const ownProject = async (principal: Principal, project: string) =>
    principal.tenant !== undefined &&
    (await userProjects.get({ tenant: principal.tenant, user: userKey(principal) }, project)) !==
      undefined;
  const answerOf = async (principal: Principal, conversation: string, task: string) =>
    principal.tenant === undefined
      ? undefined
      : answerIn(
          conversations,
          { tenant: principal.tenant, user: userKey(principal) },
          conversation,
          task,
        );
  /** A project's own documents are kept documents with the project (#1188): counted and deleted here. */
  const projectDocuments: UserProjectDocuments | undefined = input.kept
    ? (() => {
        const kept = input.kept;
        const userOf = async (principal: Principal) => {
          const login = keptLoginOf(principal);
          const user = login && (await kept.store.userOf(login, false));
          return login && user ? { tenant: login.tenant, user } : undefined;
        };
        return {
          counts: async (principal) => {
            const found = await userOf(principal);
            return found ? kept.store.countProjects(found.tenant, found.user) : {};
          },
          remove: async (principal, project) => {
            const found = await userOf(principal);
            if (!found) return;
            const ids = await kept.store.markProjectDeleting(found.tenant, found.user, project);
            // A job lost here is sent again by the nightly retention, which finds the `deleting` row.
            for (const document of ids)
              await kept.sendDelete({ tenant: found.tenant, document }).catch(() => undefined);
          },
        };
      })()
    : undefined;
  return {
    answerOf,
    conversationDeleted,
    conversations,
    guestEnded,
    guestErasure,
    guestsLeft,
    memoryEnvironments,
    memoryPlace,
    memorySettingOf,
    ownProject,
    projectDocuments,
    recordMemory,
    userMemory,
    userProjects,
  };
};

export type ConversationsParts = ReturnType<typeof setupConversations>;

/** The memory writer, which runs on the modules' models. */
export const setupMemoryWriter = (
  input: PlatformInput,
  deps: Pick<StoresParts, 'taskErasure'> &
    Pick<RuntimeParts, 'kernel'> &
    Pick<PublishingParts, 'definitions'> &
    Pick<
      ConversationsParts,
      | 'guestEnded'
      | 'memoryEnvironments'
      | 'memoryPlace'
      | 'memorySettingOf'
      | 'recordMemory'
      | 'userMemory'
    > &
    Pick<ModuleDepsParts, 'moduleDeps'>,
) => {
  const {
    definitions,
    guestEnded,
    kernel,
    memoryEnvironments,
    memoryPlace,
    memorySettingOf,
    moduleDeps,
    recordMemory,
    taskErasure,
    userMemory,
  } = deps;
  const memoryModels = modelChoice(moduleDeps);
  const turnMemory: TurnMemory = {
    read: async (owner, project, environment) => {
      const setting = await memorySettingOf(owner.tenant, owner.service, environment);
      return setting ? readMemory(userMemory, owner, setting, project) : undefined;
    },
    environment: memoryPlace,
    learn: async (turn) => {
      const run = await kernel.task(turn.principal, turn.task).catch(() => undefined);
      const refused = (run?.result ?? []).some(
        (part) =>
          part.mime === PROVENANCE_MIME &&
          (part.body as { json?: { refused?: unknown } }).json?.refused === true,
      );
      if (run && !refused)
        await writeMemory(turn).catch(() => input.onWarning?.('memory learning failed: writer'));
    },
  };
  const writeMemory = memoryWriter({
    store: userMemory,
    settingOf: memorySettingOf,
    modelFor: async (tenant, setting) => {
      const usable = (await memoryModels.usable(tenant)).filter(
        (m) => !setting.residency || m.residency === setting.residency,
      );
      return setting.model ? usable.find((m) => m.id === setting.model)?.id : usable[0]?.id;
    },
    complete: async (principal, tenant, service, model, system, user) => {
      let task: string | undefined;
      try {
        const outcome = await moduleDeps.drafts.run({
          principal: memoryWriterPrincipal(principal, tenant),
          tenant,
          definition: memoryModels.ephemeralService(tenant, service, 'Minne', system, model, {
            kind: 'answer',
          }),
          parts: [{ kind: 'text', text: user }],
          origin: 'memory',
        });
        task = outcome.task;
        if (!outcome.ok) throw new Error(outcome.errors.map((e) => e.message).join('; '));
        return outcome.answer;
      } finally {
        const erased = task;
        if (erased)
          await taskErasure
            ?.erase(tenant, erased)
            .catch(() => input.onWarning?.(`memory writer run ${erased} was not erased`));
      }
    },
    onEvent: recordMemory,
    guestEnded,
  });
  if (input.userMemory)
    scheduleMemoryRetention({
      store: input.userMemory,
      settingOf: serviceMemoryInUse(definitions, memoryEnvironments),
      onError: (error) =>
        input.onWarning?.(
          `memory retention failed: ${error instanceof Error ? error.message : 'unknown error'}`,
        ),
    });
  return { turnMemory };
};

export type MemoryWriterParts = ReturnType<typeof setupMemoryWriter>;
