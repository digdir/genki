import { Alert, Button, Heading, Link, Paragraph } from '@digdir/designsystemet-react';
import { useMemo, useState } from 'react';
import { navigate, useNarrow } from '../../hooks';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { needsRight, useRights } from '../../Shell';
import { BlocksFullscreen, BlocksStep, useBlocksState } from '../services/blocks/BlocksStep';
import { storedLayout } from '../services/blocks/layoutStore';
import { newDraftId } from '../services/draft-id';
import { handOver, serviceFromPlayground } from '../services/handover';
import '../playground.css';

export const frontendPath = '/playground/frontend';

export const PlaygroundFrontend = ({ api, tenant, route, live }: ScreenProps) => {
  const t = useT();
  const narrow = useNarrow();
  const canCreate = useRights().has('manage-services');
  const fullscreen = route.segments[1] === 'preview';
  const blocks = useBlocksState();
  const run = useMemo(() => ({ api, tenant }), [api, tenant]);
  const address = t('playground.frontendAddress');
  const [making, setMaking] = useState<'busy' | 'failed'>();
  const makeService = async () => {
    if (making === 'busy' || !canCreate) return;
    setMaking('busy');
    try {
      const template = await api.definitionTemplate(tenant, 'Service');
      const id = newDraftId();
      const made = serviceFromPlayground({
        template,
        tenant,
        draft: id,
        name: t('playground.newServiceName'),
        layout: storedLayout({
          layout: blocks.layout,
          ...(blocks.state.held ? { held: blocks.state.held } : {}),
        }),
        tried: undefined,
      });
      await api.quality.saveDraft(
        tenant,
        id,
        { definition: made.definition, files: made.files, revision: 0 },
        t('playground.newServiceReason'),
      );
      handOver(id, made.handover);
      navigate(`/services/${encodeURIComponent(id)}/setup`);
    } catch {
      setMaking('failed');
    }
  };
  if (fullscreen)
    return (
      <BlocksFullscreen
        state={blocks}
        run={run}
        address={address}
        backHref={`#${frontendPath}`}
        onExit={() => navigate(frontendPath)}
      />
    );
  return (
    <div className="playground-page">
      <div className="playground-frontend">
        <Link href="#/playground" data-size="sm">
          {t('shell.navPlayground')}
        </Link>
        <div className="page-head">
          <div className="page-head-text">
            <Heading level={1} data-size="lg">
              {t('playground.tabFrontend')}
            </Heading>
            <Paragraph className="lead">{t('playground.frontendLead')}</Paragraph>
          </div>
          {live ? (
            <span className="playground-make">
              <Button
                data-size="sm"
                aria-disabled={canCreate && making !== 'busy' ? undefined : true}
                onClick={() => void makeService()}
              >
                {t('playground.makeService')}
              </Button>
              {canCreate ? null : (
                <span className="playground-subtle">{needsRight('manage-services', t)}</span>
              )}
            </span>
          ) : null}
        </div>
        {making === 'failed' ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            {t('playground.makeServiceFailed')}
          </Alert>
        ) : null}
        <BlocksStep
          state={blocks}
          narrow={narrow}
          run={run}
          address={address}
          onFullscreen={() => navigate('/playground/preview')}
        />
      </div>
    </div>
  );
};
