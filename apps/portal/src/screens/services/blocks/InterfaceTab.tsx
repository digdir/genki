import { Alert, Button, Heading, Paragraph } from '@digdir/designsystemet-react';
import {
  datasetsOfDefinition,
  factsFromDefinition,
  isBlockId,
  type AssistantLayout,
  type BlockId,
  type ServiceFacts,
} from '@genai/ui-blocks/builder';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ApiClient } from '../../../api';
import { useT } from '../../../i18n';
import { useServiceAddress } from '../../service/service-address';
import {
  conversationFilesOf,
  type ConversationFiles,
  type KeptDocumentsChange,
} from './BlocksPanel';
import { BlocksFullscreen, BlocksStep, useBlocksState } from './BlocksStep';
import { draftChannels } from './channels';
import { usePreviewTheme } from './previewTheme';
import { useDatasetFilters } from './datasetFilters';
import {
  draftLayoutOf,
  draftStart,
  forgetKept,
  keptStart,
  storedLayout,
  type BlocksStart,
  type PinnedRef,
} from './layoutStore';
import type { PinnedDraft } from '../../../api/design';
import { FromLibrary, usePinnedBlocks, usePinnedLooks, type PinActions } from './FromDesign';
import { useFlag, useFlags } from '../../../flags';
import type { TryRun } from './TryView';

/**
 * The service page's «Grensesnitt» tab: the building blocks, the templates and the try view, for
 * the service's draft, which keeps the layout in `spec.interface`.
 */
export const InterfaceTab = ({
  api,
  tenant,
  service,
  definition,
  files,
  narrow,
  onLayout,
  onConversationFiles,
  onKeptDocuments,
  fullscreen,
  backHref,
  adding,
  onAdded,
  onFullscreen,
  onExitFullscreen,
  pins,
  published = false,
  previewAddress,
  readOnly = false,
  inUse = false,
  chatOptionsHref,
}: {
  api: ApiClient;
  tenant: string;
  /** The id the layout is kept under: the service's, or its draft's while it is new. */
  service: string;
  /** The draft as the playground runs it. */
  definition: Record<string, unknown>;
  files: Record<string, string>;
  narrow: boolean;
  /** Writes a layout into the draft; without it the builder changes nothing that is kept. */
  onLayout?: ((layout: AssistantLayout) => void) | undefined;
  /** Writes Chat's files switch into the draft (`spec.uploads.conversation`, #1170). */
  onConversationFiles?: ((on: boolean) => void) | undefined;
  /** Writes the switches for documents a person keeps (`spec.uploads.kept`, `projectDocuments`, #1374). */
  onKeptDocuments?: ((next: KeptDocumentsChange) => void) | undefined;
  /** The preview on its own, larger. */
  fullscreen: boolean;
  backHref: string;
  /** Blocks the builder assistant chose, turned on once per key. */
  adding?: { key: string; blocks: readonly string[] } | undefined;
  onAdded?: () => void;
  onFullscreen: () => void;
  onExitFullscreen: () => void;
  pins?: PinActions | undefined;
  /** Published once, so it may have an address to look up. */
  published?: boolean;
  previewAddress?: ((host: string | undefined) => string) | undefined;
  readOnly?: boolean;
  /** Shows the edition in use rather than the draft. */
  inUse?: boolean;
  /** Where Samtale's options live instead of under its switch: Avansert, Samtale. */
  chatOptionsHref?: string | undefined;
}) => {
  const t = useT();
  const studio = useFlag('blockStudio');
  const flagsReady = useFlags().ready;
  const datasets = useMemo(() => datasetsOfDefinition(definition), [definition]);
  const datasetFilters = useDatasetFilters(api, datasets);
  const facts = useMemo(
    () =>
      factsFromDefinition(definition, {
        channels: draftChannels,
        filtersOf: (dataset) => datasetFilters[dataset],
      }),
    [definition, datasetFilters],
  );
  const stored = draftLayoutOf(definition);
  const storedJson = JSON.stringify(stored ?? null);
  const start = draftStart(stored, studio);
  const pinned = useMemo<readonly PinnedRef[]>(() => {
    const found = draftStart(JSON.parse(storedJson) ?? undefined, studio);
    return found && found !== 'foreign' ? (found.pinned ?? []) : [];
  }, [storedJson, studio]);
  const refBlocks = usePinnedBlocks(api, tenant, pinned);
  const looks = usePinnedLooks(api, tenant, stored);
  // Unscoped: the frame the service is drawn in has a `:root` of its own.
  const theme = usePreviewTheme(api, tenant, service, studio, false);
  const run = useMemo(
    () => ({ api, tenant, source: { definition, files }, pinned, refBlocks, looks, theme, inUse }),
    [api, tenant, definition, files, pinned, refBlocks, looks, theme, inUse],
  );
  const { address: serviceUrl } = useServiceAddress(
    api,
    tenant,
    service,
    published && previewAddress !== undefined,
  );
  const host = serviceUrl ? new URL(serviceUrl).host : undefined;
  const address = previewAddress ? previewAddress(host) : t('builderBlocks.noAddress');

  const written = useRef(storedJson);
  const [generation, setGeneration] = useState(0);
  // A layout changed elsewhere, by another tab, person or the YAML, starts the builder again.
  useEffect(() => {
    if (storedJson === written.current) return;
    written.current = storedJson;
    setGeneration((g) => g + 1);
  }, [storedJson]);
  const [offer, setOffer] = useState(() =>
    onLayout && stored === undefined ? keptStart(tenant, service) : undefined,
  );
  const write = useCallback(
    (layout: AssistantLayout) => {
      if (!onLayout) return;
      written.current = JSON.stringify(layout);
      onLayout(layout);
      if (offer) {
        forgetKept(tenant, service);
        setOffer(undefined);
      }
    },
    [onLayout, offer, tenant, service],
  );
  const shown = useRef<AssistantLayout | undefined>(undefined);
  const [settingsOpen, setSettingsOpen] = useState<readonly string[]>([]);
  if (start === 'foreign') return flagsReady ? <ForeignLayout /> : null;
  const actions =
    studio && pins
      ? {
          ...pins,
          settingsOpen,
          toggleSettings: (key: string, isOpen: boolean) =>
            setSettingsOpen((open) => [...open.filter((k) => k !== key), ...(isOpen ? [key] : [])]),
          beforePin: () => {
            const first = stored === undefined ? shown.current : undefined;
            if (first) written.current = JSON.stringify(first);
            return pins.beforePin(first);
          },
          onPinned: (draft: PinnedDraft, isPinned: boolean) => {
            written.current = JSON.stringify(draftLayoutOf(draft.definition) ?? null);
            pins.onPinned(draft, isPinned);
          },
        }
      : undefined;
  const builder = (
    <InterfaceBuilder
      key={generation}
      start={start ?? offer}
      facts={facts}
      write={write}
      adding={adding}
      onAdded={onAdded}
      fullscreen={fullscreen}
      narrow={narrow}
      transfer={false}
      run={run}
      address={address}
      backHref={backHref}
      onFullscreen={onFullscreen}
      onExitFullscreen={onExitFullscreen}
      shown={shown}
      pinned={pinned}
      readOnly={readOnly}
      chatOptionsHref={chatOptionsHref}
      conversationFiles={
        onConversationFiles
          ? conversationFilesOf(definition, onConversationFiles, onKeptDocuments)
          : undefined
      }
      refs={
        actions ? (
          <FromLibrary
            api={api}
            tenant={tenant}
            service={service}
            pinned={pinned}
            actions={actions}
          />
        ) : undefined
      }
    />
  );
  return (
    <>
      {offer && !fullscreen ? (
        <KeptOffer
          onSave={() => write(storedLayout(offer))}
          onDiscard={() => {
            forgetKept(tenant, service);
            setOffer(undefined);
            setGeneration((g) => g + 1);
          }}
        />
      ) : null}
      {builder}
    </>
  );
};

const ForeignLayout = () => {
  const t = useT();
  return (
    <Alert data-color="info" data-size="sm">
      <Heading level={2} data-size="2xs">
        {t('builderBlocks.foreignTitle')}
      </Heading>
      <Paragraph data-size="sm">{t('builderBlocks.foreignText')}</Paragraph>
    </Alert>
  );
};

const KeptOffer = ({ onSave, onDiscard }: { onSave: () => void; onDiscard: () => void }) => {
  const t = useT();
  return (
    <Alert data-color="warning" data-size="sm">
      <Heading level={2} data-size="2xs">
        {t('builderBlocks.keptTitle')}
      </Heading>
      <Paragraph data-size="sm">{t('builderBlocks.keptText')}</Paragraph>
      <div className="blocks-transfer-actions">
        <Button data-size="sm" onClick={onSave}>
          {t('builderBlocks.keptSave')}
        </Button>
        <Button variant="tertiary" data-size="sm" onClick={onDiscard}>
          {t('builderBlocks.keptDiscard')}
        </Button>
      </div>
    </Alert>
  );
};

const InterfaceBuilder = ({
  start,
  facts,
  write,
  adding,
  onAdded,
  fullscreen,
  narrow,
  transfer,
  run,
  address,
  backHref,
  onFullscreen,
  onExitFullscreen,
  shown,
  pinned,
  readOnly,
  refs,
  conversationFiles,
  chatOptionsHref,
}: {
  start: BlocksStart | undefined;
  facts: ServiceFacts | undefined;
  write: (layout: AssistantLayout) => void;
  adding?: { key: string; blocks: readonly string[] } | undefined;
  onAdded?: (() => void) | undefined;
  fullscreen: boolean;
  narrow: boolean;
  transfer: boolean;
  run: TryRun;
  address: string;
  backHref: string;
  onFullscreen: () => void;
  onExitFullscreen: () => void;
  shown: { current: AssistantLayout | undefined };
  pinned: readonly PinnedRef[];
  readOnly: boolean;
  refs?: ReactNode;
  conversationFiles?: ConversationFiles | undefined;
  chatOptionsHref?: string | undefined;
}) => {
  const [first] = useState(start);
  const pins = useRef(pinned);
  pins.current = pinned;
  const begin = useCallback(() => first, [first]);
  const kept = useRef<string | undefined>(undefined);
  // The layout the builder opened with is not a change; only what the person does is written.
  const keep = useCallback(
    (next: BlocksStart) => {
      const layout = storedLayout({ ...next, pinned: pins.current });
      shown.current = layout;
      const json = JSON.stringify(layout);
      const opened = kept.current === undefined;
      if (json === kept.current) return;
      kept.current = json;
      if (!opened) write(layout);
    },
    [write, shown],
  );
  const blocks = useBlocksState(begin, facts, keep);
  const added = useRef<string | undefined>(undefined);
  const { add } = blocks;
  useEffect(() => {
    if (!adding || added.current === adding.key) return;
    added.current = adding.key;
    add(adding.blocks.filter((id): id is BlockId => isBlockId(id)));
    onAdded?.();
  }, [adding, add, onAdded]);
  return fullscreen ? (
    <BlocksFullscreen
      state={blocks}
      run={run}
      address={address}
      backHref={backHref}
      onExit={onExitFullscreen}
      readOnly={readOnly}
    />
  ) : (
    <BlocksStep
      state={blocks}
      narrow={narrow}
      transfer={transfer}
      run={run}
      address={address}
      onFullscreen={onFullscreen}
      refs={refs}
      readOnly={readOnly}
      conversationFiles={conversationFiles}
      chatOptionsHref={chatOptionsHref}
    />
  );
};
