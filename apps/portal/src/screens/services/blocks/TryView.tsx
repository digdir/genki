import {
  appPreviewProperty,
  createAppPreviewBridge,
  profileOf,
  type AppPreview,
  type AssistantProfile,
  type RefBlocks,
} from '@genai/ui-assembly';
import type { BuiltInLooks } from '@genai/ui-blocks';
import { profileIn, type AssistantLayout } from '@genai/ui-blocks/builder';
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import type { ApiClient } from '../../../api';
import type { ElementLooks } from '../../../api/design';
import { useT } from '../../../i18n';
import { useUserName } from '../../../Shell';
import { createDraftApi, type DraftApi } from './draftApi';
import { draftServiceOf, type DraftSource, type RunProblem } from './draftService';
import { placePins, type PinnedRef } from './layoutStore';
import { drawnProfile } from './profileEdit';
import type { PreviewTheme } from './previewTheme';

/** Where the portal serves the service's app for its preview: the app's own build, on this origin. */
export const appPreviewPath = '/preview/';

/** What the try view needs to run the assistant: the person's own login, and the draft. */
export interface TryRun {
  api: ApiClient;
  tenant: string;
  source?: DraftSource | undefined;
  pinned?: readonly PinnedRef[] | undefined;
  refBlocks?: RefBlocks | undefined;
  looks?: ElementLooks | undefined;
  theme?: PreviewTheme | undefined;
  /** The edition in use rather than the draft, which the frame's name says. */
  inUse?: boolean | undefined;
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

/** The service's app, drawn by its own code in a frame on this origin, live on the draft. */
export const TryView = ({
  layout,
  run,
  onProblem,
  thread,
  onThreadChange,
}: {
  layout: AssistantLayout;
  run: TryRun;
  onProblem?: ReportProblem | undefined;
  /** The thread the frame opens when it loads. */
  thread?: string | undefined;
  /** The thread on screen: its id, or `undefined` for a new one. */
  onThreadChange?: ((thread: string | undefined) => void) | undefined;
}) => {
  const t = useT();
  const language = t.locale === 'en' ? 'en' : 'nb';
  const person = useUserName();
  const service = draftServiceOf(run.source);
  const entry = draftApiFor(run, service, t('playground.pageTitle'));
  entry.source = run.source;
  const pinned = run.pinned;
  // What the person typed, drawn: an empty text draws nothing. Pins stand where the host has them.
  const drawn = useMemo(() => {
    const worded = layout.profile
      ? { ...layout, profile: drawnProfile(profileIn(layout.profile, language)) }
      : layout;
    return pinned?.length ? placePins(worded, pinned) : worded;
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
  const preview = useMemo<AppPreview>(
    () => ({
      tenant: run.tenant,
      service,
      layout: drawn,
      api,
      // The visit's projects, one object across renders; the goal reaches no answer (ADR 0081).
      projects: entry.api.projects,
      refBlocks: run.refBlocks,
      looks: run.looks as BuiltInLooks | undefined,
      theme: run.theme,
      language,
      person: person || undefined,
    }),
    [run.tenant, service, drawn, api, entry, run.refBlocks, run.looks, run.theme, language, person],
  );
  const [handle] = useState(() => createAppPreviewBridge(preview, thread));
  useLayoutEffect(() => handle.show(preview), [handle, preview]);
  useLayoutEffect(() => handle.hear(onThreadChange), [handle, onThreadChange]);
  // The frame reads the bridge from its frame element, which only a page of its own origin can reach.
  const offer = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (frame) Reflect.set(frame, appPreviewProperty, handle.bridge);
    },
    [handle],
  );
  return (
    <iframe
      ref={offer}
      className="service-preview-app"
      src={appPreviewPath}
      title={t(run.inUse ? 'builderBlocks.tryFrameTitleInUse' : 'builderBlocks.tryFrameTitle')}
    />
  );
};

export default TryView;
