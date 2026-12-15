import { userMemoryRoutes } from '../../memory-routes.js';
import { isBoundToServices } from '@genai/identity';
import {
  userProjectRoutes,
  nanoId as conversationId,
  conversationRoutes,
} from '@genai/conversations';
import { actorOf, type Admin } from '../../admin.js';
import { answerDocumentRoutes } from '../../answer-documents.js';
import { defaultServiceLimits } from '@genai/composition';
import { assistantTurn } from '@genai/adapter-openai';
import type { Hono, Env, Schema } from 'hono';
import type { PlatformInput } from '../input.js';
import type { RuntimeParts } from '../runtime.js';
import type { CallersParts } from '../callers.js';
import type { ConversationsParts } from '../conversations.js';
import type { ProtocolsParts } from './protocols.js';

/** A person's memory, projects, answer documents and conversations. */
export const mountUserRoutes = <E extends Env, S extends Schema, B extends string>(
  app: Hono<E, S, B>,
  _admin: Admin | undefined,
  input: PlatformInput,
  deps: Pick<RuntimeParts, 'kernel' | 'registry'> &
    Pick<CallersParts, 'callerOf'> &
    Pick<
      ConversationsParts,
      | 'conversationDeleted'
      | 'conversations'
      | 'guestEnded'
      | 'memoryPlace'
      | 'memorySettingOf'
      | 'projectDocuments'
      | 'recordMemory'
      | 'userMemory'
      | 'userProjects'
    > &
    Pick<ProtocolsParts, 'selectAgent'>,
) => {
  const {
    callerOf,
    conversationDeleted,
    conversations,
    guestEnded,
    kernel,
    memoryPlace,
    memorySettingOf,
    projectDocuments,
    recordMemory,
    registry,
    selectAgent,
    userMemory,
    userProjects,
  } = deps;
  app.route(
    '/',
    userMemoryRoutes({
      store: userMemory,
      auth: { authenticate: (request) => callerOf(request) },
      settingOf: memorySettingOf,
      environmentFor: memoryPlace,
      mayUse: async (caller, service) =>
        !isBoundToServices(caller.principal) || (await selectAgent(caller, service)).ok,
      onEvent: recordMemory,
      guestEnded,
    }),
  );
  app.route(
    '/',
    userProjectRoutes({
      projects: userProjects,
      conversations,
      auth: { authenticate: (request) => callerOf(request) },
      ...(projectDocuments ? { documents: projectDocuments } : {}),
      // Ids and who, never the name or the goal: both are free text that can name a person.
      onEvent: async (event) => {
        await input.audit?.({
          task: conversationId(),
          tenant: event.tenant,
          action: `assistant.project.${event.action}`,
          actor: actorOf(event.principal),
          at: (input.now ? new Date(input.now()) : new Date()).toISOString(),
          outcome: 'applied',
          target: `user-project:${event.project}`,
          reason: event.thread ? `thread:${event.thread}` : '',
        });
      },
    }),
  );
  app.route(
    '/',
    answerDocumentRoutes({
      conversations,
      auth: { authenticate: (request) => callerOf(request) },
    }),
  );
  app.route(
    '/',
    conversationRoutes({
      store: conversations,
      auth: { authenticate: (request) => callerOf(request) },
      runOf: async ({ principal }, task) => {
        const run = await kernel.task(principal, task);
        return {
          status: run.status,
          createdAt: Date.parse(run.createdAt),
          deadlineMs:
            registry.all().find((c) => c.descriptor.id === run.service.capability.id)?.deadlineMs ??
            input.serviceLimits?.deadlineMs ??
            defaultServiceLimits.deadlineMs,
          ...(run.endedAt ? { endedAt: Date.parse(run.endedAt) } : {}),
          ...(run.thread ? { thread: run.thread } : {}),
          ...(run.status === 'completed' && run.entryPoint === 'openai' && run.result
            ? { answer: assistantTurn(run.result, run.id) }
            : {}),
        };
      },
      ...(input.now ? { now: input.now } : {}),
      onDeleted: conversationDeleted,
      selectAgent,
    }),
  );
};
