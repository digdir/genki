import {
  Assistant,
  profileOf,
  useLogOnly,
  useNotice,
  type AssistantProfile,
  type RefBlocks,
} from '@genai/ui-assembly';
import '@genai/ui-assembly/styles.css';
import { profileIn, zones, type AssistantLayout } from '@genai/ui-blocks/builder';
import '@genai/ui-blocks/styles.css';
import { useEffect, useMemo, useState } from 'react';
import type { ApiClient } from '../../../api';
import type { ElementLooks } from '../../../api/design';
import { useT } from '../../../i18n';
import { draftChannels } from './channels';
import { createDraftApi, type DraftApi } from './draftApi';
import { draftServiceOf, type DraftSource, type RunProblem } from './draftService';
import { previewWidth } from './preview-size';
import type { PinnedRef } from './layoutStore';
import { drawnProfile } from './profileEdit';
import { ThemedPreview, type PreviewTheme } from './previewTheme';

/** What the try view needs to run the assistant: the person's own login, and the draft. */
export interface TryRun {
  api: ApiClient;
  tenant: string;
  source?: DraftSource | undefined;
  pinned?: readonly PinnedRef[] | undefined;
  refBlocks?: RefBlocks | undefined;
  looks?: ElementLooks | undefined;
  theme?: PreviewTheme | undefined;
}

/** Why the thread's answer failed, or without a thread why the draft was refused; or nothing. */
export type ReportProblem = (problem: RunProblem | undefined, thread?: string) => void;

interface Kept {
  api: DraftApi;
  source: DraftSource | undefined;
  profile: AssistantProfile | undefined;
  report: ReportProblem;
}

const kept = new WeakMap<ApiClient, Map<string, Kept>>();

const sentNowhere = () => undefined;

/** One draft API per client, tenant and service, so this visit's threads outlive a remount. */
const draftApiFor = (run: TryRun, service: string, name: string): Kept => {
  const byKey = kept.get(run.api) ?? new Map<string, Kept>();
  kept.set(run.api, byKey);
  const key = `${run.tenant}\n${service}`;
  const found = byKey.get(key);
  if (found) return found;
  const holder: Omit<Kept, 'api'> = {
    source: run.source,
    profile: undefined,
    report: () => undefined,
  };
  const api = createDraftApi({
    api: run.api,
    tenant: run.tenant,
    source: () => holder.source,
    name,
    onProblem: (problem, thread) => holder.report(problem, thread),
    profile: () => holder.profile,
  });
  const entry: Kept = Object.assign(holder, { api });
  byKey.set(key, entry);
  return entry;
};

/** The assistant the layout describes, live on the draft through the portal's playground. */
export const TryView = ({
  layout,
  run,
  onProblem,
  onThreadChange,
}: {
  layout: AssistantLayout;
  run: TryRun;
  onProblem?: ReportProblem | undefined;
  /** The thread on screen: its id, or `undefined` for a new one. */
  onThreadChange?: ((thread: string | undefined) => void) | undefined;
}) => {
  const t = useT();
  const language = t.locale === 'en' ? 'en' : 'nb';
  const service = draftServiceOf(run.source);
  const entry = draftApiFor(run, service, t('playground.pageTitle'));
  entry.source = run.source;
  const pinned = run.pinned;
  // What the person typed, drawn: an empty text draws nothing.
  const drawn = useMemo(() => {
    const worded = layout.profile
      ? { ...layout, profile: drawnProfile(profileIn(layout.profile, language)) }
      : layout;
    if (!pinned?.length) return worded;
    return {
      ...worded,
      zones: Object.fromEntries(
        zones.map((zone) => [
          zone,
          [...worded.zones[zone], ...pinned.filter((p) => p.zone === zone).map((p) => p.placed)],
        ]),
      ) as unknown as AssistantLayout['zones'],
    };
  }, [layout, language, pinned]);
  // The portal has no profile of its own for a draft: the layout's is the one it is drawn with.
  entry.profile = profileOf(drawn, undefined, language);
  // The assistant reads a collection's fields and names once per api: a change of them is read
  // again when the typing settles, on the same draft API and so the same threads.
  const corpora = JSON.stringify(drawn.profile?.corpora ?? null);
  const [settled, setSettled] = useState(corpora);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(corpora), 400);
    return () => clearTimeout(timer);
  }, [corpora]);
  // `settled`, or a draft changed while the try view was out of sight, makes it another api.
  const draft = run.source;
  const api = useMemo(() => ({ ...entry.api }), [entry, settled, draft?.definition, draft?.files]);
  useEffect(() => {
    entry.report = onProblem ?? (() => undefined);
    return () => {
      entry.report = () => undefined;
    };
  }, [entry, onProblem]);
  const [say, notice] = useNotice();
  const { onFeedback } = useLogOnly(say, sentNowhere);
  return (
    <ThemedPreview theme={run.theme}>
      <Assistant
        api={api}
        layout={drawn}
        service={service}
        tenant={run.tenant}
        channels={draftChannels}
        frameWidth={previewWidth}
        refBlocks={run.refBlocks}
        {...(run.looks ? { looks: run.looks } : {})}
        onThreadChange={onThreadChange}
        onFeedback={onFeedback}
        onNotice={say}
        // The visit's projects, the same object on every render; their goal reaches no preview
        // answer, since a playground run has no thread on the server to read it from (ADR 0081).
        projects={entry.api.projects}
        projectGoalInAnswers={false}
        shellSizes={run.theme?.shell}
      />
      {notice}
    </ThemedPreview>
  );
};

export default TryView;
