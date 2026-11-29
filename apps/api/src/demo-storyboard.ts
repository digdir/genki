import { isDeepStrictEqual } from 'node:util';
import { platformScope, type ConfigEntry, type ConfigEntryStore } from './config-store.js';
import { demoSeedActor, type DemoSpec } from './demos.js';

export const storyboardKind = 'demo-storyboard';

export interface StoryboardSpec {
  demoVersion: number;
}

export const storyboardNotApprovedType = 'urn:genai:problem:storyboard-not-approved';
export const claimWithoutSourceType = 'urn:genai:problem:claim-without-source';

export const claudeReasonPrefix = 'Fra Claude';

export const claudeReason = (reason: string, viaConnector: boolean) =>
  viaConnector && !reason.startsWith(claudeReasonPrefix)
    ? `${claudeReasonPrefix}: ${reason}`.slice(0, 500)
    : reason;

export const claudeSaveKind = 'demo-claude-save';

export interface ClaudeSaveSpec {
  demoVersion: number;
}

export const claudeSavesOf = async (store: ConfigEntryStore, demo: string) =>
  (await store.history(claudeSaveKind, platformScope, demo)) as ConfigEntry<ClaudeSaveSpec>[];

export const latestStoryboard = async (store: ConfigEntryStore, demo: string) =>
  (await store.history(storyboardKind, platformScope, demo)).at(-1) as
    ConfigEntry<StoryboardSpec> | undefined;

export const storyboardContent = (spec: DemoSpec) => ({
  title: spec.title,
  app: spec.app,
  path: spec.path,
  scrub: spec.scrub,
  exampleData: spec.exampleData,
  claims: spec.claims,
  intro: spec.intro,
  outro: spec.outro,
  steps: spec.steps.map((s) => ({
    say: s.say,
    spoken: s.spoken,
    chapter: s.chapter,
    page: s.page,
    focus: s.focus,
    scene: s.scene,
  })),
});

export const approvedVersionOf = (
  versions: readonly ConfigEntry<DemoSpec>[],
  approval: ConfigEntry<StoryboardSpec> | undefined,
) =>
  Math.max(
    0,
    ...versions.filter((v) => v.by === demoSeedActor).map((v) => v.version),
    approval?.spec.demoVersion ?? 0,
  );

export const storyboardOf = (
  versions: readonly ConfigEntry<DemoSpec>[],
  approval: ConfigEntry<StoryboardSpec> | undefined,
  actor: string,
) => {
  const approved = approvedVersionOf(versions, approval);
  const latest = versions.at(-1);
  const approvedSpec = versions.find((v) => v.version === approved)?.spec;
  const byApproval = approval && approval.spec.demoVersion === approved ? approval : undefined;
  const since = versions.filter((v) => v.version > approved);
  return {
    approved: Boolean(
      latest &&
      approvedSpec &&
      isDeepStrictEqual(storyboardContent(latest.spec), storyboardContent(approvedSpec)),
    ),
    ownDraft: latest?.by === actor && since.every((v) => v.by === actor),
    ...(approved > 0 ? { approvedVersion: approved } : {}),
    ...(byApproval ? { approvedBy: byApproval.by, approvedAt: byApproval.at } : {}),
  };
};
