# 0081 A project's goal joins the answer instructions

Status: accepted, 2026-12-06 (built; «Om deg» placed before the goal by ADR 0088, 2026-12-04; the goal logged with what the model got, 2026-12-08). Proposed 2026-12-01

Left: the goal in step-flow model steps that do not stream and in live-session, sharing a project, the goal on a resumed run, the goal in a playground run (the portal's preview keeps a visit's projects in memory and says on a project's page that the goal is not used there).

## Context

A person who works on one case over several threads gives the same context in each. A project groups their threads under a name and a goal, «Hva er målet med prosjektet?», and the goal should shape every answer in the project. ADR 0029 says a caller never adds instructions, and that the service's instructions, the house style and the service's text for the language reach the answer calls from one place. The goal is a user's own text, so it needs a place in that order and a way to the guard that a caller cannot forge.

## Decision

- **A project is a login's own.** `user_projects` is a tenant table with row-level security (ADR 0022), owned as a thread is: by the tenant and an owner hash of the verified principal, with `X-User-Id` only for a key bound to a service (ADR 0008). Another owner's project answers the same `404 project_not_found` as one that does not exist. A goal with an ID number, a phone number, an email address or an account number is refused when it is saved (`400 goal_has_personal_data`), so a service whose input check refuses personal data cannot refuse every question in the project. The name (1 to 100 characters) and the goal (1 to 4,000) are sealed with a content key of scope `user-project:<id>`, erased when the project is deleted. The routes are `/api/projects` and `PUT /api/conversations/{id}/project` (`docs/frontend-contract.md`). In code and tables it is a user project (`user_projects`, `UserProjectStore`), and it never shares a name with the organisation's `project` config kind or its `/tenants/{tenant}/projects` routes.
- **A thread names its project on the server.** `conversations.project_id` is nullable, set only after the server has found both the thread and the project owned by the caller, and read as no project where it is null. A thread is in at most one project. Deleting a project sets its threads' `project_id` back to null, through a foreign key `on delete set null`, so a thread moved in while its project is deleted is never left in it: the move answers `404 project_not_found`.
- **The goal is read, never sent.** When a turn opens its thread (`conversationTurns().open`), the API reads the goal from the thread's project as the caller, and hands it to the kernel in `InvokeOptions.userInstructions`, beside the input. The kernel gives it to the strategy as `InvocationContext.userInstructions`. It is never in `input.data`, and no request field sets it. A run without a thread, or with a thread in no project, has none.
- **The guard places it.** The guardrail wrapper of ADR 0029 adds the goal to the calls marked `purpose: 'answer'`, between its own `<project_goal>` marks (escaped inside the goal, so it cannot end early and pose as the text after it), in this order: the service's instructions, the user's goal, the house style for the language, the service's text for the language. The owner's and the organisation's text comes last and wins over a user's goal. Planning, search and judge calls are not given it, and it adds no model call. A service's `pii-before-model` rule masks personal data in the goal as in the question, with the same vault: the gate masks a request before the guard adds its instruction, so the guard masks the goal itself. The guard logs the goal, masked as the model got it and typed `project-goal`, with the user context in a `kernel.notice` of kind `model-context` for the audit log and the trace, never a client (ADR 0011, 0088).
- **The input checks read the goal.** A service's custom input rules, refused topics, purpose check and `pii-before-model` refusal read the goal and the question as one text on each turn. What a service refuses in a question, it refuses in a goal, and a goal that breaks a rule refuses every question in the project until it is changed. It adds no check call. A goal is not checked when it is saved: a project spans services, and each has its own checks.
- **Which answers get it.** Only calls marked `purpose: 'answer'`: agent-loop, rag-single-shot, single-call, step-flow's retrieval block and its model block with `stream: true`. A step-flow model step without `stream: true` (as in `apps/api/config/local/flows/summarization.yaml`) and live-session mark no call, so they answer without the goal. remote-agent, which calls no model, does not get it.
- **The audit log keeps ids.** A project made, changed, a thread moved in or out, and a project deleted are written to the audit log `appendAudit` writes, as `assistant.project.created`, `.changed`, `.thread-moved` and `.deleted`, with the target `user-project:<id>`, the thread as `thread:<id>` and who. Never the name or the goal, which can name a person or a case (as ADR 0077 rules for file names); the goal itself is kept only in the run's own audit-only `model-context` event, masked (above).

## Why

- Reading the goal on the server from the caller's own project keeps ADR 0029's rule that a caller never adds instructions: the goal is the person's, kept by the platform, not a per-call text a client could set for someone else. A thread id alone is not enough, since some entry points pass a client's thread id to the kernel unverified; the goal comes only through the owner-checked open of the thread.
- One layer in the guard, next to the house style, reaches every strategy at once and keeps the order in one place. A field on each strategy's config was turned down: the goal is per thread, not per service, and each strategy would have to place it.
- The goal before the house style, not after: an agency's rules and the answer language must hold whatever a user writes.

## Consequences

- A run resumed after an interrupt (a person's review or approval, a tool approval) answers without the goal: `userInstructions` is not kept with the task, as `entryPoint` is not.
- «Om deg» and learnt memories come between the service's instructions and the goal ([ADR 0088](0088-a-login-s-memory-in-a-service.md)).
- Retention deletes old threads but not projects: a project stays until its owner deletes it.
- Tests: "the service's instructions come before the project's goal", "the house style and answer language come after the project's goal", "every strategy that answers with a model gets the goal", "remote-agent does not get the project's goal", "the goal is read from the thread's project, never from the request", "the audit log never holds a project's name or goal", "masks personal data in the goal before the model, as in the question", "a service's input checks read the project's goal with the question", "the user_projects table forces row-level security on the tenant".

## Verified by

- The goal comes from the thread's project: `packages/adapter-openai/src/adapter.test.ts` "the goal is read from the thread’s project, never from the request"
- Service instructions come before the goal: `packages/guardrails/src/project-goal.test.ts` "the service’s instructions come before the project’s goal"
- The goal sits inside its own marks: `packages/guardrails/src/project-goal.test.ts` "keeps the goal inside its own marks, so it cannot pose as the house style after it"
- Personal data in the goal is masked: `packages/guardrails/src/project-goal.test.ts` "masks personal data in the goal before the model, as in the question"
- Input checks read the goal: `packages/guardrails/src/project-goal.test.ts` "a service’s input checks read the project’s goal with the question"
