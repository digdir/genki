import {
  BulletListIcon,
  ChatIcon,
  CodeIcon,
  CogIcon,
  ComponentIcon,
  FileSearchIcon,
  FileTextIcon,
  FunnelIcon,
  RobotIcon,
  TasklistIcon,
} from '@navikt/aksel-icons';
import { Field, Heading, Input, Label, Paragraph, ToggleGroup } from '@digdir/designsystemet-react';
import { blockZones, type BlockOrigin, type BlockSummary } from '@genai/contracts/blocks';
import { useLocale } from '@genai/i18n/react';
import { useId, useState, type ComponentType } from 'react';
import { lookOf, type ElementSummary } from '../../api/design';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { ErrorState, Loading } from '../../states';
import { StudioActions } from './StudioActions';
import { designPath, titleOf, zoneKey } from './naming';
import { NewElement } from './NewElement';

type Show = 'all' | BlockOrigin;

const icons: Record<string, ComponentType<{ 'aria-hidden'?: boolean }>> = {
  approach: RobotIcon,
  chat: ChatIcon,
  sources: FileSearchIcon,
  'document-view': FileTextIcon,
  filter: FunnelIcon,
  settings: CogIcon,
  threads: TasklistIcon,
};

const iconOf = (block: ElementSummary) =>
  block.tier === 'built-in'
    ? (icons[lookOf(block)] ?? BulletListIcon)
    : block.tier === 'code'
      ? CodeIcon
      : ComponentIcon;

export const mergeLooks = (list: readonly ElementSummary[], tenant: string) => {
  const looks = new Set(
    list.filter((b) => b.publisher === tenant && b.tier === 'built-in').map(lookOf),
  );
  return list
    .filter((b) => !(b.tier === 'built-in' && b.publisher !== tenant && looks.has(b.id)))
    .map((b) => ({ block: b, look: b.publisher === tenant && b.tier === 'built-in' }));
};

export const Catalogue = ({ api, tenant, creating }: ScreenProps & { creating?: boolean }) => {
  const t = useT();
  const { locale } = useLocale();
  const searchId = useId();
  const [q, setQ] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [state, retry] = useAsync((signal) => api.design.list(tenant, signal), [api, tenant]);
  const originName = (origin: BlockOrigin) =>
    origin === 'built-in'
      ? t('design.fromGenki')
      : origin === 'own'
        ? t('design.ourTag')
        : t('design.shared');
  const head = (
    <div className="design-head">
      <Heading level={1} data-size="lg">
        {t('design.title')}
      </Heading>
      <StudioActions />
    </div>
  );
  const sheet = creating ? <NewElement api={api} tenant={tenant} /> : null;
  if (state.status !== 'ready')
    return (
      <div className="design-page">
        {head}
        {state.status === 'loading' ? (
          <Loading label={t('design.loading')} shape="list" onRetry={retry} />
        ) : (
          <ErrorState error={state.error} onRetry={retry} />
        )}
        {sheet}
      </div>
    );
  const needle = q.trim().toLocaleLowerCase(locale);
  const words = (b: BlockSummary) =>
    [
      titleOf(b.title, locale),
      titleOf(b.summary, locale),
      b.publisherName,
      ...b.zones.map((z) => t(zoneKey[z])),
    ]
      .join(' ')
      .toLocaleLowerCase(locale);
  const cards = mergeLooks(state.data, tenant).filter(
    ({ block: b, look }) =>
      (show === 'all' || (look ? show === 'built-in' : b.origin === show)) &&
      (!needle || words(b).includes(needle)),
  );
  const meta = (b: BlockSummary, look: boolean) =>
    [
      look
        ? t('studio.metaLook', { version: b.latest.version })
        : b.origin === 'shared'
          ? t('design.sharedFrom', { org: b.publisherName })
          : originName(b.origin),
      ...(b.origin === 'own' && !look ? [t('design.version', { version: b.latest.version })] : []),
      b.usedBy ? t('studio.usedBy', { count: b.usedBy }) : t('design.notInUse'),
    ].join(' · ');
  const groups = blockZones
    .map((zone) => ({ zone, items: cards.filter((c) => (c.block.zones[0] ?? 'main') === zone) }))
    .filter((g) => g.items.length > 0);
  return (
    <div className="design-page">
      {head}
      <div className="design-tools">
        <ToggleGroup
          data-size="sm"
          variant="secondary"
          aria-label={t('design.show')}
          value={show}
          onChange={(v) => setShow(v as Show)}
        >
          <ToggleGroup.Item value="all">{t('design.showAll')}</ToggleGroup.Item>
          <ToggleGroup.Item value="own">{t('design.ours')}</ToggleGroup.Item>
          <ToggleGroup.Item value="built-in">{t('design.fromGenki')}</ToggleGroup.Item>
          <ToggleGroup.Item value="shared">{t('design.shared')}</ToggleGroup.Item>
        </ToggleGroup>
        <Field className="design-search">
          <Label htmlFor={searchId} className="visually-hidden">
            {t('design.searchLabel')}
          </Label>
          <Input
            id={searchId}
            type="search"
            value={q}
            placeholder={t('design.searchPlaceholder')}
            onChange={(e) => setQ(e.target.value)}
          />
        </Field>
      </div>
      {cards.length === 0 ? (
        <Paragraph className="design-empty">{t('studio.noneMatch')}</Paragraph>
      ) : (
        groups.map((g) => (
          <section
            key={g.zone}
            className="design-group stack-sm"
            aria-labelledby={`design-zone-${g.zone}`}
          >
            <Heading level={2} data-size="xs" id={`design-zone-${g.zone}`}>
              {t(zoneKey[g.zone])} <span className="meta">{g.items.length}</span>
            </Heading>
            <ul className="design-cards">
              {g.items.map(({ block: b, look }) => {
                const Icon = iconOf(b);
                return (
                  <li key={`${b.publisher}/${b.id}`}>
                    <a className="design-card" href={`#${designPath(b.publisher, b.id)}`}>
                      <span className="design-thumb">
                        <Icon aria-hidden />
                      </span>
                      <span className="design-card-body">
                        <strong>{titleOf(b.title, locale)}</strong>
                        <span className="meta">{meta(b, look)}</span>
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {sheet}
    </div>
  );
};
