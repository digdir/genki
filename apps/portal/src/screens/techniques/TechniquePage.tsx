import {
  Alert,
  Button,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useState } from 'react';
import { usePortalFormat } from '../../format';
import { useAsync } from '../../hooks';
import {
  copyTechnique,
  ownerName,
  techniqueById,
  techniqueVersions,
  usedBy,
  useTechniqueState,
  type Technique,
  type TechniqueState,
} from './store';
import { TechniqueActions } from './TechniqueActions';
import { AdvancedIds } from './AdvancedIds';
import type { ScreenProps } from '../../screen';
import { servicePath } from '../service/sections';
import { TriggerOutput } from './TechniqueChooser';
import { TechniqueEditor } from './TechniqueEditor';
import { useTx, type Tx } from './text';
import './techniques.css';
import { techniqueHref } from './logic';

const originText = (origin: string | undefined, store: TechniqueState, x: Tx) => {
  if (!origin) return undefined;
  const m = /^(\w+)\/([^@]+)@(\d+)$/.exec(origin);
  if (!m) return origin;
  const from = techniqueById(store, m[2] ?? '');
  return x.t(m[1] === 'digdir' ? 'tech.basedOnDigdir' : 'tech.basedOnOwn', {
    name: x.d(from?.name ?? m[2]),
    version: m[3] ?? '',
  });
};

export const CopyDialog = ({
  from,
  service,
  onClose,
}: {
  from: Technique;
  service?: string | undefined;
  onClose: () => void;
}) => {
  const x = useTx();
  const { t, d } = x;
  const store = useTechniqueState();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const forName = service ? d(store.serviceNames[service] ?? service) : undefined;
  const fallback = t('tech.copyName', { name: d(from.name) });
  const [name, setName] = useState(
    forName ? t('tech.copyNameFor', { name: d(from.name), service: forName }) : fallback,
  );
  return (
    <Dialog open modal closeButton={false} onClose={onClose} aria-labelledby="tq-copy-h">
      <div className="stack-sm">
        <Heading level={2} data-size="xs" id="tq-copy-h">
          {t('tech.copyTitle', { name: d(from.name) })}
        </Heading>
        <Paragraph data-size="sm">
          {t('tech.copyLine', { name: d(from.name), version: from.version })}
          {forName ? ` ${t('tech.copySwitch', { service: forName })}` : ''}
        </Paragraph>
        <Textfield
          data-size="sm"
          label={t('tech.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {failed ? (
          <Alert data-color="danger" data-size="sm">
            {t('tech.saveFailed')}
          </Alert>
        ) : null}
        <div className="tq-actions">
          <Button
            data-size="sm"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setFailed(false);
              copyTechnique(
                from.id,
                name.trim() || fallback,
                t('tech.copyReason', { name: d(from.name), version: from.version }),
                service,
              ).then(
                (copy) => {
                  onClose();
                  if (copy) window.location.hash = techniqueHref(copy.id, service);
                },
                () => {
                  setBusy(false);
                  setFailed(true);
                },
              );
            }}
          >
            {t('tech.copy')}
          </Button>
          <Button variant="tertiary" data-size="sm" onClick={onClose}>
            {t('tech.cancel')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
};

export const TechniquePage = ({ route, tenantName, api, tenant }: ScreenProps) => {
  const x = useTx();
  const { t, d } = x;
  const format = usePortalFormat();
  const [, , id] = route.segments;
  const service = route.query.get('service') || undefined;
  const store = useTechniqueState({ api, tenant, locale: x.en ? 'en' : 'nb' });
  const technique = id ? techniqueById(store, decodeURIComponent(id)) : undefined;
  const [versionList] = useAsync(
    async () =>
      technique && !store.prototype ? techniqueVersions(technique.id, technique.owner) : undefined,
    [technique?.id, technique?.version, store.prototype],
  );
  const [copying, setCopying] = useState(false);
  const [preset, setPreset] = useState<string>();
  if (!technique && (store.status === 'loading' || store.status === 'idle'))
    return (
      <div className="tq-page">
        <Paragraph data-size="sm">{t('tech.loading')}</Paragraph>
      </div>
    );
  if (!technique)
    return (
      <div className="tq-page">
        <Heading level={1} data-size="md">
          {t('tech.notFound')}
        </Heading>
        <Link href="#/building-blocks?type=technique">{t('tech.toCatalogue')}</Link>
      </div>
    );
  const digdir = technique.owner === 'digdir';
  const users = usedBy(store, technique.id);
  const forName = service ? d(store.serviceNames[service] ?? service) : undefined;
  const versions =
    versionList.status === 'ready' && versionList.data
      ? versionList.data.map((v) => ({
          version: v.version,
          at: v.at,
          by: v.by ? format.actor(v.by) : 'Digdir',
          reason: v.reason,
        }))
      : technique.versions;
  const assigned = service ? store.assignments[service] : undefined;
  const presetFor = preset ?? (assigned?.technique === technique.id ? assigned.preset : undefined);
  const origin = originText(technique.origin, store, x);
  const header = (
    <>
      {service ? (
        <Paragraph data-size="sm">
          <Link href={`#${servicePath(service, 'setup')}`}>
            {t('tech.backTo', { name: forName ?? '' })}
          </Link>
        </Paragraph>
      ) : (
        <Paragraph data-size="sm">
          <Link href="#/building-blocks?type=technique">{t('tech.catalogue')}</Link> /{' '}
          {t('tech.title')}
        </Paragraph>
      )}
      <div className="tq-page-head">
        <div className="stack-sm">
          <Heading level={1} data-size="md">
            {d(technique.name)}
          </Heading>
          <Paragraph data-size="sm">{d(technique.line)}</Paragraph>
          <span className="tq-page-meta">
            <span>{ownerName(technique.owner, tenantName)}</span>
            <span>
              {technique.version
                ? t('tech.version', { version: technique.version })
                : t('tech.draft')}
            </span>
            {origin ? <span>{origin}</span> : null}
            <Tag data-size="sm" data-color={users.direct.length ? 'success' : 'neutral'}>
              {users.direct.length ? t('tech.inUse') : t('tech.notInUse')}
            </Tag>
            {digdir ? (
              <Tag data-size="sm" data-color="neutral">
                {t('tech.readOnly')}
              </Tag>
            ) : null}
          </span>
          <span className="tq-page-meta">
            <span>{t('tech.startsWith', { trigger: t(`tech.trigger_${technique.trigger}`) })}</span>
            <span>{t('tech.gives', { output: t(`tech.output_${technique.output}`) })}</span>
          </span>
          <AdvancedIds
            rows={[
              [t('tech.factId'), technique.id],
              [t('tech.factOrigin'), technique.origin],
            ]}
          />
        </div>
        <div className="tq-actions">
          <Button variant="secondary" data-size="sm" onClick={() => setCopying(true)}>
            {t('tech.copy')}
          </Button>
          <TechniqueActions
            technique={technique}
            versions={versions}
            inUse={users.direct.length > 0}
          />
        </div>
      </div>
      {digdir && service ? (
        <Alert data-color="info" data-size="sm">
          <Paragraph data-size="sm">
            {t('tech.digdirNotice', { name: d(technique.name), service: forName ?? '' })}
          </Paragraph>
          <Button data-size="sm" onClick={() => setCopying(true)}>
            {t('tech.copyForService')}
          </Button>
        </Alert>
      ) : null}
    </>
  );
  return (
    <div className="tq-page">
      <TechniqueEditor
        key={technique.id}
        technique={technique}
        mode={digdir ? 'view' : 'edit'}
        {...(presetFor ? { preset: presetFor } : {})}
        onPreset={setPreset}
        framed
        header={header}
      />
      <div className="tq-page-foot">
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.usedByTitle')}
          </Heading>
          {users.direct.length || users.via.length ? (
            <ul className="tq-list">
              {users.direct.map((u) => (
                <li key={u.id}>
                  <Link href={`#${servicePath(u.id, 'setup')}`}>{d(u.name)}</Link>
                </li>
              ))}
              {users.via.map((u) => (
                <li key={u.id}>
                  <Link href={techniqueHref(u.id)}>{d(u.name)}</Link> ({t('tech.partTag')})
                </li>
              ))}
            </ul>
          ) : (
            <Paragraph data-size="sm">{t('tech.noServices')}</Paragraph>
          )}
        </section>
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.versions')}
          </Heading>
          {versions.length ? (
            <ul className="tq-list">
              {[...versions].reverse().map((v) => (
                <li key={v.version}>
                  {t('tech.versionLine', {
                    version: v.version,
                    date: x.date(v.at),
                    by: v.by,
                    reason: d(v.reason),
                  })}
                </li>
              ))}
            </ul>
          ) : (
            <Paragraph data-size="sm">{t('tech.notSaved')}</Paragraph>
          )}
        </section>
        <section className="stack-sm">
          <Heading level={2} data-size="2xs">
            {t('tech.testSet')}
          </Heading>
          <Paragraph data-size="sm">
            {technique.testCases
              ? t('tech.testSetLine', { set: technique.testSet, count: technique.testCases })
              : technique.testSet || t('tech.noTestSet')}
          </Paragraph>
          <TriggerOutput t={technique} x={x} />
        </section>
      </div>
      {copying ? (
        <CopyDialog from={technique} service={service} onClose={() => setCopying(false)} />
      ) : null}
    </div>
  );
};
