import { Alert, Button, Dialog, Heading, Link, Paragraph } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useId, useState } from 'react';
import type { ToolConnectionView } from '../../api/blocks';
import type { CatalogItem } from '../../api/building-blocks';
import { ReasonField, reasonProblem } from '../../components/ReasonField';
import { useAsync } from '../../hooks';
import type { CatItem } from '../../mock/catalogue-v4';
import { refusalOf } from '../../states';
import { blockCall } from '../buildingblocks/BlockDetail';
import { ApiCallButton, useBlockRights } from '../buildingblocks/common';
import { SyncButton, ToolConnectionSections } from '../buildingblocks/ToolConnection';
import type { Tx } from '../techniques/text';
import { useCatalogueEnv } from './env';

type SyncMessage = { ok: boolean; text: string };

export interface RealBlock {
  block?: CatalogItem | undefined;
  connection?: ToolConnectionView | undefined;
  ownTool: boolean;
  canChange: boolean;
  syncMessage: SyncMessage | null;
  onSynced: (message: SyncMessage) => void;
  reload: () => void;
}

export const useRealBlock = (item: CatItem): RealBlock => {
  const env = useCatalogueEnv();
  const rights = useBlockRights();
  const ref = env.proto ? undefined : item.ref;
  const ownTool = ref?.kind === 'tool' && item.owner === 'own';
  const [syncMessage, setSyncMessage] = useState<SyncMessage | null>(null);
  const [state, reload] = useAsync(
    async (signal) => {
      if (!ref) return undefined;
      const [block, connection] = await Promise.all([
        env.api.buildingBlocks.get(env.tenant, ref, signal),
        ownTool
          ? env.api.blocks
              .toolConnections(env.tenant, signal)
              .then((list) => list.find((c) => c.id === ref.id))
              .catch(() => undefined)
          : undefined,
      ]);
      return { block, connection };
    },
    [env.api, env.tenant, ref?.kind, ref?.id, ownTool, item.version],
  );
  const data = state.status === 'ready' ? state.data : undefined;
  return {
    block: data?.block,
    connection: data?.connection,
    ownTool,
    canChange: !!ref && rights.canChange(ref.kind),
    syncMessage,
    onSynced: (message) => {
      setSyncMessage(message);
      reload();
    },
    reload,
  };
};

export const BlockHeadActions = ({ real, x }: { real: RealBlock; x: Tx }) => {
  const env = useCatalogueEnv();
  const { block } = real;
  if (!block || !real.canChange) return null;
  return (
    <>
      {real.ownTool ? (
        <SyncButton
          api={env.api}
          tenant={env.tenant}
          connection={block}
          onSynced={real.onSynced}
          size="sm"
        />
      ) : null}
      <ApiCallButton call={() => blockCall(x.t, env.api, env.tenant, block)} />
    </>
  );
};

export const ToolConnectionCard = ({ real, x }: { real: RealBlock; x: Tx }) => {
  const env = useCatalogueEnv();
  const f = useFormat();
  const { block, connection } = real;
  if (!real.ownTool || !block) return null;
  const failed = connection?.lastSync && !connection.lastSync.ok ? connection.lastSync : undefined;
  return (
    <div className="c4-card2 c4-tool-card">
      <div className="c4-card2-body">
        {failed ? (
          <Alert data-color="danger" data-size="sm">
            <strong>
              {x.t('blockTool.failedHeading', { name: block.name, at: f.dateTime(failed.at) })}
            </strong>{' '}
            {failed.message ?? ''}
          </Alert>
        ) : null}
        <ToolConnectionSections
          api={env.api}
          tenant={env.tenant}
          item={block}
          connection={connection}
          canChange={real.canChange}
          syncMessage={real.syncMessage}
          onSaved={real.reload}
        />
      </div>
    </div>
  );
};

export const TestSetList = ({ block, item, x }: { block: CatalogItem; item: CatItem; x: Tx }) => (
  <ul className="c4-rail-list">
    {block.scores.map((s) => (
      <li key={`${s.service}|${s.testSet}`}>
        <Link href={`#/services/${encodeURIComponent(s.service)}/quality`}>
          {x.d(item.usedIn.find((u) => u.id === s.service)?.name ?? s.service)}
        </Link>
        <span className="c4-muted">
          {s.testSet} · {x.t('blocks.scoreOf100', { score: s.score })}
        </span>
      </li>
    ))}
  </ul>
);

export const RequestApproval = ({
  item,
  x,
  onClose,
  onSent,
}: {
  item: CatItem;
  x: Tx;
  onClose: () => void;
  onSent: () => void;
}) => {
  const env = useCatalogueEnv();
  const headingId = useId();
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const send = async () => {
    setTried(true);
    if (reasonProblem(reason, x.t) || !item.ref) return;
    setBusy(true);
    setProblem('');
    try {
      await env.api.buildingBlocks.requestApproval(env.tenant, item.ref, reason.trim());
      onSent();
    } catch (error) {
      setProblem(refusalOf(error, x.t) ?? x.t('cat4.actionFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      modal
      closeButton={x.t('cat4.close')}
      onClose={onClose}
      aria-labelledby={headingId}
    >
      <div className="c4-col">
        <Heading level={2} data-size="xs" id={headingId}>
          {x.t('blocks.requestTitle', { name: x.d(item.name) })}
        </Heading>
        <ReasonField value={reason} onChange={setReason} showError={tried} />
        {problem ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            <Paragraph data-size="sm">{problem}</Paragraph>
          </Alert>
        ) : null}
        <div className="c4-actions">
          <Button data-size="sm" aria-busy={busy} onClick={() => void send()}>
            {x.t('blocks.sendRequest')}
          </Button>
          <Button variant="tertiary" data-size="sm" onClick={onClose}>
            {x.t('cat4.cancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
