import {
  Alert,
  Button,
  Field,
  Heading,
  Label,
  Link,
  Paragraph,
  Select,
} from '@digdir/designsystemet-react';
import { XMarkIcon } from '@navikt/aksel-icons';
import { useState } from 'react';
import { Icon } from '../../components/Icon';
import { addUse, serviceHref, undoUse, useOf, type CatItem } from '../../mock/catalogue-v4';
import {
  assign,
  assignmentFor,
  boundTechnique,
  restoreAssignment,
  techniqueById,
  useTechniqueState,
} from '../techniques/store';
import { navigate, useAsync } from '../../hooks';
import { useTx } from '../techniques/text';
import { needsRight, useRights } from '../../Shell';
import { pickableServices, testEditionSpec } from '../catalogue/test-edition';
import { servicePath } from '../service/sections';
import { useCatalogueEnv } from './env';
import { serviceList } from './items';
import { bindTechnique, ownTechnique } from './technique-service';

const areaOf: Record<string, string> = {
  technique: 'omrade-how',
  model: 'omrade-model',
  tool: 'omrade-tools',
  knowledge: 'omrade-sources',
  instruction: 'omrade-instructions',
  rule: 'omrade-rules',
  design: 'omrade-design',
  testset: 'omrade-how',
};

const UsePanelReal = ({ item, onClose }: { item: CatItem; onClose: () => void }) => {
  const { t, d } = useTx();
  const env = useCatalogueEnv();
  const [list] = useAsync(
    async (signal) => (await env.api.services(env.tenant, signal)).data,
    [env.api, env.tenant],
  );
  const services = list.status === 'ready' ? list.data : [];
  const [picked, setPicked] = useState('');
  const service = picked || services[0]?.id || '';
  const serviceName = services.find((s) => s.id === service)?.name ?? service;
  return (
    <aside className="c4-panel" aria-labelledby="c4-panel-h">
      <div className="c4-panel-head">
        <Heading level={2} data-size="xs" id="c4-panel-h">
          {t('cat4.useTitle', { name: d(item.name) })}
        </Heading>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={t('cat4.close')}
          onClick={onClose}
        >
          <Icon icon={XMarkIcon} size={20} />
        </Button>
      </div>
      <Field data-size="sm">
        <Label>{t('cat4.service')}</Label>
        <Select value={service} onChange={(e) => setPicked(e.target.value)}>
          {services.map((s) => (
            <Select.Option key={s.id} value={s.id}>
              {s.name}
            </Select.Option>
          ))}
        </Select>
      </Field>
      <Paragraph data-size="sm" className="c4-muted">
        {t('cat4.addInSetup', { service: serviceName })}
      </Paragraph>
      {service ? (
        <Link href={serviceHref(service, areaOf[item.kind] ?? 'omrade-how')}>
          {t('cat4.openSetup')}
        </Link>
      ) : null}
    </aside>
  );
};

const TechniquePanel = ({ item, onClose }: { item: CatItem; onClose: () => void }) => {
  const { t, d } = useTx();
  const env = useCatalogueEnv();
  const store = useTechniqueState();
  const canWrite = useRights().has('manage-services');
  const [list] = useAsync(
    (signal) => pickableServices(env.api, env.tenant, signal),
    [env.api, env.tenant],
  );
  const services = list.status === 'ready' ? list.data : [];
  const [picked, setPicked] = useState('');
  const service = env.service ?? (picked || services[0]?.id || '');
  const serviceName = services.find((s) => s.id === service)?.name ?? service;
  const [spec] = useAsync(
    (signal) =>
      service ? testEditionSpec(env.api, env.tenant, service, signal) : Promise.resolve(undefined),
    [env.api, env.tenant, service],
  );
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const technique = techniqueById(store, item.id);
  const bound = spec.status === 'ready' ? boundTechnique(store, spec.data?.strategy) : undefined;
  const current = bound ? techniqueById(store, bound.technique) : undefined;
  const already = current?.id === item.id;

  const apply = async () => {
    if (!technique || !service || busy || !canWrite) return;
    setBusy(true);
    setFailed(false);
    try {
      const own = await ownTechnique(
        technique,
        t('tech.copyNameFor', { name: d(technique.name), service: serviceName }),
        t('tech.copyReason', { name: d(technique.name), version: technique.version }),
      );
      await bindTechnique(
        env.api,
        env.tenant,
        service,
        own,
        t('cat4.bindReason', { name: d(technique.name) }),
      );
      navigate(servicePath(service, 'setup'));
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };

  return (
    <aside className="c4-panel" aria-labelledby="c4-panel-h">
      <div className="c4-panel-head">
        <Heading level={2} data-size="xs" id="c4-panel-h">
          {t('cat4.useTitle', { name: d(item.name) })}
        </Heading>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={t('cat4.close')}
          onClick={onClose}
        >
          <Icon icon={XMarkIcon} size={20} />
        </Button>
      </div>
      {env.service ? null : (
        <Field data-size="sm">
          <Label>{t('cat4.service')}</Label>
          <Select value={service} onChange={(e) => setPicked(e.target.value)}>
            {services.map((s) => (
              <Select.Option key={s.id} value={s.id}>
                {s.name}
              </Select.Option>
            ))}
          </Select>
        </Field>
      )}
      {already ? (
        <Paragraph data-size="sm">{t('cat4.alreadyUsed', { service: serviceName })}</Paragraph>
      ) : (
        <section className="c4-change" aria-label={t('cat4.changeTitle')}>
          <Heading level={3} data-size="2xs">
            {t('cat4.changeTitle')}
          </Heading>
          <ul>
            <li>{t('cat4.change_technique', { name: d(item.name) })}</li>
            {current ? (
              <li className="c4-muted">{t('cat4.before', { name: d(current.name) })}</li>
            ) : null}
          </ul>
          <Paragraph data-size="sm" className="c4-muted">
            {t('cat4.intoTestEdition', { service: serviceName })}
          </Paragraph>
        </section>
      )}
      {failed ? (
        <Alert data-color="danger" data-size="sm">
          {t('cat4.actionFailed')}
        </Alert>
      ) : null}
      {already ? (
        <Link href={`#${servicePath(service, 'setup')}`}>{t('cat4.openService')}</Link>
      ) : canWrite ? (
        <Button
          data-size="sm"
          disabled={!service || !technique || spec.status === 'loading'}
          aria-busy={busy || undefined}
          onClick={() => void apply()}
        >
          {t('cat4.apply')}
        </Button>
      ) : (
        <Paragraph data-size="sm" className="c4-muted">
          {needsRight('manage-services', t)}
        </Paragraph>
      )}
    </aside>
  );
};

export const UsePanel = (props: { item: CatItem; onClose: () => void }) => {
  const env = useCatalogueEnv();
  if (env.proto) return <UsePanelProto {...props} />;
  if (props.item.route === 'technique') return <TechniquePanel {...props} />;
  return <UsePanelReal {...props} />;
};

const UsePanelProto = ({ item, onClose }: { item: CatItem; onClose: () => void }) => {
  const x = useTx();
  const { t, d } = x;
  const store = useTechniqueState();
  const services = serviceList();
  const [service, setService] = useState(services[0]?.id ?? '');
  const [done, setDone] = useState<string>();
  const serviceName = services.find((s) => s.id === service)?.name ?? service;
  const current = techniqueById(store, store.assignments[service]?.technique ?? '');
  const already = item.usedIn.some((u) => u.id === service) && done !== service;
  const href = serviceHref(service, areaOf[item.kind] ?? 'omrade-how');
  const isTechnique = item.route === 'technique';
  const change =
    item.sub === 'step'
      ? t('cat4.change_step', { technique: d(current?.name ?? '') })
      : t(`cat4.change_${item.kind}`, { name: d(item.name) });

  const apply = () => {
    const before = isTechnique ? assignmentFor(service) : undefined;
    if (isTechnique) assign(service, item.id);
    addUse({ key: item.key, service, serviceName, href, before });
    setDone(service);
  };
  const undo = () => {
    if (isTechnique) restoreAssignment(service, useOf(item.key, service)?.before);
    undoUse(item.key, service);
    setDone(undefined);
  };

  return (
    <aside className="c4-panel" aria-labelledby="c4-panel-h">
      <div className="c4-panel-head">
        <Heading level={2} data-size="xs" id="c4-panel-h">
          {t('cat4.useTitle', { name: d(item.name) })}
        </Heading>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={t('cat4.close')}
          onClick={onClose}
        >
          <Icon icon={XMarkIcon} size={20} />
        </Button>
      </div>
      <Field data-size="sm">
        <Label>{t('cat4.service')}</Label>
        <Select
          value={service}
          onChange={(e) => {
            setService(e.target.value);
            setDone(undefined);
          }}
        >
          {services.map((s) => (
            <Select.Option key={s.id} value={s.id}>
              {s.name}
            </Select.Option>
          ))}
        </Select>
      </Field>
      {already ? (
        <Paragraph data-size="sm">{t('cat4.alreadyUsed', { service: serviceName })}</Paragraph>
      ) : (
        <section className="c4-change" aria-label={t('cat4.changeTitle')}>
          <Heading level={3} data-size="2xs">
            {t('cat4.changeTitle')}
          </Heading>
          <ul>
            <li>{change}</li>
            {isTechnique && current && current.id !== item.id ? (
              <li className="c4-muted">{t('cat4.before', { name: d(current.name) })}</li>
            ) : null}
          </ul>
          <Paragraph data-size="sm" className="c4-muted">
            {t('cat4.intoTestEdition', { service: serviceName })}
          </Paragraph>
        </section>
      )}
      {done === service ? (
        <Alert data-color="success" data-size="sm">
          <Paragraph data-size="sm">{t('cat4.applied', { service: serviceName })}</Paragraph>
          <div className="c4-actions">
            <Button variant="secondary" data-size="sm" onClick={undo}>
              {t('cat4.undo')}
            </Button>
            <Link href={href}>{t('cat4.openService')}</Link>
          </div>
        </Alert>
      ) : already ? null : (
        <Button data-size="sm" onClick={apply}>
          {t('cat4.apply')}
        </Button>
      )}
    </aside>
  );
};
