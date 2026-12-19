import { Paragraph } from '@digdir/designsystemet-react';
import {
  datasetsOfDefinition,
  factsFromDefinition,
  fromTemplate,
  zonesOf,
  type AssistantLayout,
  type BlockId,
  type BuilderState,
} from '@genai/ui-blocks/builder';
import { useMemo } from 'react';
import type { ApiClient } from '../../../api';
import { useFlag } from '../../../flags';
import { useT } from '../../../i18n';
import {
  blockLabel,
  BlockOptionsFields,
  conversationFilesOf,
  type KeptDocumentsChange,
} from './BlocksPanel';
import { draftChannels } from './channels';
import { useDatasetFilters } from './datasetFilters';
import { draftLayoutOf, draftStart, startTemplate, storedLayout } from './layoutStore';

/**
 * A design element's options on the service page's Avansert, which «Valg for …» held under its
 * switch in Utforming, written into the draft's layout (and for Samtale its definition) as there.
 */
export const BlockSettings = ({
  id,
  api,
  definition,
  onLayout,
  onConversationFiles,
  onKeptDocuments,
  readOnly = false,
}: {
  id: BlockId;
  api: ApiClient | undefined;
  /** The draft as the playground runs it. */
  definition: Record<string, unknown>;
  onLayout: (layout: AssistantLayout) => void;
  onConversationFiles: (on: boolean) => void;
  onKeptDocuments: (next: KeptDocumentsChange) => void;
  readOnly?: boolean;
}) => {
  const t = useT();
  const studio = useFlag('blockStudio');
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
  const start = draftStart(draftLayoutOf(definition), studio);
  if (start === 'foreign')
    return (
      <Paragraph data-size="sm" className="meta">
        {t('builderBlocks.foreignText')}
      </Paragraph>
    );
  const state: BuilderState = start
    ? { layout: start.layout, chosen: {}, ...(start.held ? { held: start.held } : {}) }
    : fromTemplate(startTemplate);
  if (zonesOf(state.layout, id).length === 0)
    return (
      <Paragraph data-size="sm" className="meta">
        {t('builderBlocks.blockOff', { block: t(blockLabel(id)) })}
      </Paragraph>
    );
  return (
    <div className="stack-sm">
      <BlockOptionsFields
        // Drawn again when the draft changes elsewhere, such as in Utforming or a reload.
        key={JSON.stringify(state.layout)}
        id={id}
        state={state}
        facts={facts}
        disabled={readOnly}
        onChange={(next) =>
          onLayout(
            storedLayout({
              layout: next.layout,
              ...(start?.template ? { template: start.template } : {}),
              ...(next.held?.length ? { held: next.held } : {}),
              ...(start?.pinned?.length ? { pinned: start.pinned } : {}),
            }),
          )
        }
        conversationFiles={conversationFilesOf(definition, onConversationFiles, onKeptDocuments)}
      />
    </div>
  );
};
