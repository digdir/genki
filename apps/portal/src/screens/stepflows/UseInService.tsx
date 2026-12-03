import { Alert, Button, Dialog, Heading, Paragraph } from '@digdir/designsystemet-react';
import { useState } from 'react';
import { ApiError, type ApiClient } from '../../api';
import {
  applySpec,
  asServiceDefinition,
  forTenant,
  type SpecEdit,
} from '../../data/service-definition';
import { withFlow } from '../../data/service-form';
import type { Flow } from '../../data/stepflows';
import { strategyFor } from '../../data/strategies';
import { useFlag } from '../../flags';
import { useAsync } from '../../hooks';
import { useT, type T } from '../../i18n';
import { needsRight, useRights } from '../../Shell';
import { SearchField } from './fields';
import { allSteps, analyse, flowName } from './model';

type FlowToUse = Pick<Flow, 'id' | 'version' | 'name'> &
  Partial<Pick<Flow, 'steps' | 'input' | 'desc' | 'changed' | 'usedBy'>>;

const flowErrors = (flow: FlowToUse, t: T) => {
  if (!flow.steps) return 0;
  const full: Flow = {
    desc: '',
    changed: '',
    usedBy: [],
    input: [],
    ...flow,
    steps: flow.steps,
  };
  const subflows = new Set(
    allSteps(full.steps)
      .filter((s) => s.kind === 'sub')
      .map((s) => s.id),
  );
  return [...analyse(full, { [full.id]: full }, {}, t).errors]
    .filter(([id]) => !subflows.has(id))
    .reduce((n, [, list]) => n + list.length, 0);
};

export const writeServiceDraft = async (
  api: ApiClient,
  tenant: string,
  service: string,
  edit: SpecEdit,
  reason: string,
) => {
  const [found, opened] = await Promise.all([
    api.getDefinition(tenant, 'Service', service).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return undefined;
      throw error;
    }),
    api.quality.openDraft(tenant, service, reason),
  ]);
  const current = opened ?? found?.latest;
  if (!current) throw new ApiError(404, undefined);
  const definition = asServiceDefinition(current.definition);
  const changed = forTenant(applySpec(definition, edit), {
    tenant,
    id: service,
    version: (found?.latest.version ?? 0) + 1,
  });
  return api.quality.saveDraft(
    tenant,
    service,
    {
      definition: changed as unknown as Record<string, unknown>,
      files: current.files ?? {},
      revision: opened?.revision ?? 0,
    },
    reason,
  );
};

export const pinFlowInService = (
  api: ApiClient,
  tenant: string,
  service: string,
  ref: string,
  reason: string,
) => writeServiceDraft(api, tenant, service, (d) => withFlow(d.spec, ref), reason);

export const UseInService = ({
  api,
  tenant,
  flow,
  service = '',
  checking = false,
  onClose,
}: {
  api: ApiClient;
  tenant: string;
  flow: FlowToUse;
  service?: string;
  checking?: boolean;
  onClose: () => void;
}) => {
  const t = useT();
  const v3 = useFlag('serviceV3');
  const canSave = useRights().has('manage-services');
  const [services] = useAsync(
    async (signal) =>
      (await api.services(tenant, signal)).data
        .filter((s) => s.lifecycle !== 'archived' && (v3 || s.latestVersion !== null))
        .map((s) => ({
          value: s.id,
          name: s.name || s.id,
          label:
            s.latestVersion === null
              ? t('stepflows.useUnpublished', { name: s.name || s.id })
              : s.name || s.id,
          published: s.latestVersion !== null,
        })),
    [api, tenant, v3],
  );
  const [chosen, setChosen] = useState(service);
  const errors = v3 ? flowErrors(flow, t) : 0;
  const picked =
    services.status === 'ready' ? services.data.find((s) => s.value === chosen) : undefined;
  const [way] = useAsync(
    async (signal) => {
      if (!v3 || !picked) return undefined;
      const draft = await api.quality.draft(tenant, picked.value, signal);
      const definition =
        draft?.definition ??
        (picked.published
          ? (await api.getDefinition(tenant, 'Service', picked.value, signal)).latest.definition
          : undefined);
      if (!definition) return undefined;
      const id = asServiceDefinition(definition).spec.strategy.id;
      return id === 'step-flow' ? undefined : (strategyFor(id, t)?.name ?? id);
    },
    [api, tenant, v3, picked?.value, picked?.published, t],
  );
  const from = way.status === 'ready' ? way.data : undefined;
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ id: string; name: string }>();
  const name = flowName(flow, t);
  const ref = `${flow.id}@${flow.version}`;
  const options = services.status === 'ready' ? services.data : [];

  const pin = async () => {
    if (saving || checking || !canSave || errors > 0) return;
    const service = options.find((o) => o.value === chosen);
    if (!service) {
      setError(t('stepflows.useServiceRequired'));
      return;
    }
    setSaving(true);
    try {
      await pinFlowInService(
        api,
        tenant,
        service.value,
        ref,
        t('stepflows.useReason', { flow: ref }),
      );
      setDone({ id: service.value, name: service.name });
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 409
          ? t('stepflows.useConflict')
          : t('stepflows.useFailed'),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open modal closeButton={false} onClose={onClose} aria-labelledby="use-in-service-h">
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="use-in-service-h">
          {t('stepflows.useTitle', { name })}
        </Heading>
        {done ? (
          <Alert data-color="success" data-size="sm">
            <Paragraph data-size="sm">
              {t('stepflows.useDone', { flow: ref, service: done.name })}
            </Paragraph>
            <a href={`#/services/${encodeURIComponent(done.id)}`}>
              {t('stepflows.useOpenService', { service: done.name })}
            </a>
          </Alert>
        ) : (
          <>
            <Paragraph data-size="sm">{t('stepflows.useLead', { flow: ref })}</Paragraph>
            <SearchField
              id="use-in-service"
              label={t('stepflows.useService')}
              clearLabel={t('stepflows.useClear')}
              description={
                services.status === 'loading'
                  ? t('stepflows.useLoading')
                  : options.length === 0
                    ? t('stepflows.useNoServices')
                    : t('stepflows.useHelp')
              }
              value={chosen}
              options={options}
              {...(error ? { error } : {})}
              onChange={(id) => {
                setChosen(id);
                setError('');
              }}
            />
            {from ? (
              <Alert data-color="warning" data-size="sm">
                {t('stepflows.useWayChange', { from })}
              </Alert>
            ) : null}
            {errors > 0 ? (
              <Alert data-color="danger" data-size="sm">
                {t('stepflows.useHasErrors', { count: errors })}
              </Alert>
            ) : null}
            {canSave ? null : <p className="meta">{needsRight('manage-services', t)}</p>}
          </>
        )}
        <div className="actions">
          {done ? null : (
            <Button
              aria-disabled={saving || checking || !canSave || errors > 0 || undefined}
              onClick={() => void pin()}
            >
              {t('stepflows.usePin')}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            {t('stepflows.close')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
