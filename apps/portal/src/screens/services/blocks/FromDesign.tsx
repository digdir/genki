import {
  Button,
  Details,
  Field,
  Heading,
  Label,
  Paragraph,
  Select,
  Switch,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import type { AssistantLayout } from '@genai/ui-blocks/builder';
import {
  isRefBlockId,
  textSettingPrefix,
  type BlockSummary,
  type BlockZone,
  type RefBlockPayload,
} from '@genai/contracts/blocks';
import { useLocale } from '@genai/i18n/react';
import { useId, useState } from 'react';
import type { ApiClient } from '../../../api';
import { looksOf, type ElementLooks, type PinnedDraft } from '../../../api/design';
import { useAsync } from '../../../hooks';
import { useT } from '../../../i18n';
import { designPath, titleOf, versionName, zoneKey } from '../../design/naming';
import { Problems } from '../../design/Problems';
import { choicesOf, defaultsOf, labelOf, propsOf, type PropValue } from '../../design/props';
import type { PinnedRef } from './layoutStore';

const refPattern = /^(\d{9})\/([a-z0-9][a-z0-9-]{0,62})@([1-9]\d{0,8})$/;

/** `<publisher>/<id>@<version>` read apart, or nothing for anything else. */
export const parseRef = (ref: string) => {
  const found = refPattern.exec(ref);
  if (!found) return undefined;
  const [, publisher = '', id = '', version = ''] = found;
  return { publisher, id, version: Number(version) };
};

const keyOf = (target: { publisher: string; id: string }) => `${target.publisher}/${target.id}`;

/** The pinned editions, so the try view draws them as the hosted assistant would. */
export const usePinnedBlocks = (api: ApiClient, tenant: string, pinned: readonly PinnedRef[]) => {
  const refs = pinned.flatMap((p) => (p.placed.ref ? [p.placed.ref] : []));
  const key = refs.join('\n');
  const [state] = useAsync(
    async (signal) => {
      const found = await Promise.all(
        refs.map(async (ref) => {
          const target = parseRef(ref);
          if (!target) return undefined;
          const detail = await api.design
            .detail(tenant, target.publisher, target.id, target.version, signal)
            .catch(() => undefined);
          return detail?.edition.render ? ([ref, detail.edition.render] as const) : undefined;
        }),
      );
      return Object.fromEntries(found.filter((f) => f !== undefined)) as Record<
        string,
        RefBlockPayload
      >;
    },
    [api, tenant, key],
  );
  return state.status === 'ready' ? state.data : undefined;
};

const lookRefs = (layout: unknown) =>
  Object.values((layout as { zones?: Record<string, unknown[]> } | undefined)?.zones ?? {})
    .flat()
    .flatMap((placed) => {
      const { block, ref } = (placed ?? {}) as { block?: unknown; ref?: unknown };
      return typeof block === 'string' && !isRefBlockId(block) && typeof ref === 'string'
        ? [ref]
        : [];
    });

export const usePinnedLooks = (api: ApiClient, tenant: string, layout: unknown) => {
  const key = lookRefs(layout).join('\n');
  const [state] = useAsync(
    async (signal) => {
      const found = await Promise.all(
        (key ? key.split('\n') : []).map(async (ref) => {
          const target = parseRef(ref);
          if (!target) return {};
          const detail = await api.design
            .detail(tenant, target.publisher, target.id, target.version, signal)
            .catch(() => undefined);
          return detail ? looksOf(detail.edition.definition) : {};
        }),
      );
      return Object.assign({}, ...found) as ElementLooks;
    },
    [api, tenant, key],
  );
  return state.status === 'ready' && Object.keys(state.data).length > 0 ? state.data : undefined;
};

export interface PinActions {
  beforePin: (layout?: AssistantLayout) => Promise<void>;
  onPinned: (draft: PinnedDraft, pinned: boolean) => void;
  done: boolean;
  settingsOpen?: readonly string[] | undefined;
  toggleSettings?: ((key: string, open: boolean) => void) | undefined;
}

/** «Fra Utforming»: the organisation's own and shared design elements, pinned in the testutgave. */
export const FromLibrary = ({
  api,
  tenant,
  service,
  pinned,
  actions,
}: {
  api: ApiClient;
  tenant: string;
  service: string;
  pinned: readonly PinnedRef[];
  actions: PinActions;
}) => {
  const t = useT();
  const headingId = useId();
  const [list] = useAsync((signal) => api.design.list(tenant, signal), [api, tenant]);
  const blocks = list.status === 'ready' ? list.data.filter((b) => b.tier !== 'built-in') : [];
  const theme = (
    <Paragraph data-size="sm">
      <a href={`#/design/theme?service=${encodeURIComponent(service)}`}>
        {t('design.serviceTheme')}
      </a>
    </Paragraph>
  );
  if (blocks.length === 0) return theme;
  return (
    <section className="ref-blocks" aria-labelledby={headingId}>
      <Heading level={2} data-size="2xs" id={headingId}>
        {t('design.fromLibrary')}
      </Heading>
      <div className="ref-blocks-list stack-sm">
        {blocks.map((block) => (
          <RefBlockRow
            key={keyOf(block)}
            api={api}
            tenant={tenant}
            service={service}
            block={block}
            pin={pinned.find((p) => {
              const target = p.placed.ref ? parseRef(p.placed.ref) : undefined;
              return target && keyOf(target) === keyOf(block);
            })}
            actions={actions}
          />
        ))}
      </div>
      {theme}
      {actions.done ? (
        <Paragraph role="status" data-size="sm" className="ref-blocks-done">
          {t('design.pinned')}
        </Paragraph>
      ) : null}
    </section>
  );
};

const RefBlockRow = ({
  api,
  tenant,
  service,
  block,
  pin,
  actions,
}: {
  api: ApiClient;
  tenant: string;
  service: string;
  block: BlockSummary;
  pin: PinnedRef | undefined;
  actions: PinActions;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const ids = useId();
  const [detail] = useAsync(
    (signal) => api.design.detail(tenant, block.publisher, block.id, undefined, signal),
    [api, tenant, block.publisher, block.id, block.latest.version],
  );
  const editions = detail.status === 'ready' ? detail.data.editions : [block.latest];
  const [version, setVersion] = useState(block.latest.version);
  const [zone, setZone] = useState<BlockZone>(block.zones[0] ?? 'main');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const name = titleOf(block.title, locale);
  const target = { publisher: block.publisher, id: block.id };
  const pinnedVersion = pin?.placed.ref ? parseRef(pin.placed.ref)?.version : undefined;
  const newest = block.latest.version;

  const act = async (work: () => Promise<PinnedDraft>, pinned: boolean) => {
    setBusy(true);
    setError(undefined);
    try {
      await actions.beforePin();
      actions.onPinned(await work(), pinned);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const latestDefinition = detail.status === 'ready' ? detail.data.edition.definition : undefined;
  const keptFor = (v: number) => {
    const set = pin?.placed.settings;
    if (!set || !latestDefinition || v !== newest) return {};
    const known = new Set([
      ...Object.keys(propsOf(latestDefinition)),
      ...Object.keys(textsOf(latestDefinition)).map((key) => `${textSettingPrefix}${key}`),
    ]);
    return { settings: Object.fromEntries(Object.entries(set).filter(([key]) => known.has(key))) };
  };
  const pinAt = (v: number, z?: BlockZone) =>
    act(
      () =>
        api.design.pin(
          tenant,
          service,
          target,
          { version: v, ...(z ? { zone: z } : {}), ...(pin ? keptFor(v) : {}) },
          t('design.pinReason', { name, version: versionName(t, v) }),
        ),
      true,
    );
  const takeOut = () =>
    act(
      () => api.design.unpin(tenant, service, target, t('design.takeOutReason', { name })),
      false,
    );
  const saveSettings = (v: number, settings: Record<string, boolean | string>) =>
    act(
      () =>
        api.design.pin(
          tenant,
          service,
          target,
          { version: v, settings },
          t('design.settingsReason', { name }),
        ),
      true,
    );

  return (
    <div className="ref-block-row">
      <div className="ref-block-name">
        <a href={`#${designPath(block.publisher, block.id)}`}>{name}</a>
        <Tag data-size="sm" data-color="neutral">
          {t(
            block.tier === 'code'
              ? 'design.withCode'
              : block.tier === 'declarative'
                ? 'design.withoutCode'
                : 'design.fromGenki',
          )}
        </Tag>
        {block.origin === 'shared' ? (
          <span className="ref-block-publisher">{block.publisherName}</span>
        ) : null}
      </div>
      {pin && pinnedVersion !== undefined ? (
        <div className="ref-block-actions">
          <span>
            {t('design.pinnedAt', {
              version: versionName(t, pinnedVersion),
              zone: t(zoneKey[pin.zone]),
            })}
          </span>
          {pinnedVersion < newest ? (
            <>
              <span className="ref-block-newer">
                {t('design.newer', { version: versionName(t, newest) })}
              </span>
              <Button
                variant="secondary"
                data-size="sm"
                aria-disabled={busy || undefined}
                aria-label={`${t('design.useIt')}, ${name}`}
                onClick={() => !busy && void pinAt(newest)}
              >
                {t('design.useIt')}
              </Button>
            </>
          ) : null}
          <Button
            variant="tertiary"
            data-size="sm"
            className="ref-block-out"
            aria-disabled={busy || undefined}
            aria-label={`${t('design.takeOut')}, ${name}`}
            onClick={() => !busy && void takeOut()}
          >
            {t('design.takeOut')}
          </Button>
        </div>
      ) : (
        <div className="ref-block-actions">
          <Field data-size="sm">
            <Label htmlFor={`${ids}-edition`}>{t('design.colEdition')}</Label>
            <Select
              id={`${ids}-edition`}
              value={String(version)}
              onChange={(e) => setVersion(Number(e.target.value))}
            >
              {[...editions].reverse().map((e) => (
                <Select.Option key={e.version} value={String(e.version)}>
                  {versionName(t, e.version)}
                </Select.Option>
              ))}
            </Select>
          </Field>
          <Field data-size="sm">
            <Label htmlFor={`${ids}-zone`}>{t('design.zone')}</Label>
            <Select
              id={`${ids}-zone`}
              value={zone}
              onChange={(e) => setZone(e.target.value as BlockZone)}
            >
              {block.zones.map((z) => (
                <Select.Option key={z} value={z}>
                  {t(zoneKey[z])}
                </Select.Option>
              ))}
            </Select>
          </Field>
          <Button
            data-size="sm"
            aria-disabled={busy || undefined}
            aria-label={`${t('design.pin')}, ${name}`}
            onClick={() => !busy && void pinAt(version, zone)}
          >
            {t('design.pin')}
          </Button>
        </div>
      )}
      {pin && pinnedVersion !== undefined ? (
        <PinSettings
          key={pinnedVersion}
          open={actions.settingsOpen ? actions.settingsOpen.includes(keyOf(target)) : undefined}
          onToggle={(isOpen) => actions.toggleSettings?.(keyOf(target), isOpen)}
          api={api}
          tenant={tenant}
          target={target}
          version={pinnedVersion}
          settings={pin.placed.settings ?? {}}
          busy={busy}
          onSave={(settings) => void saveSettings(pinnedVersion, settings)}
        />
      ) : null}
      {error ? <Problems error={error} /> : null}
    </div>
  );
};

const textsOf = (definition: Record<string, unknown>): Record<string, string> =>
  (definition as { spec?: { texts?: { nb?: Record<string, string> } } }).spec?.texts?.nb ?? {};

const PinSettings = ({
  api,
  tenant,
  target,
  version,
  settings,
  busy,
  onSave,
  open,
  onToggle,
}: {
  open: boolean | undefined;
  onToggle: (open: boolean) => void;
  api: ApiClient;
  tenant: string;
  target: { publisher: string; id: string };
  version: number;
  settings: Readonly<Record<string, boolean | string>>;
  busy: boolean;
  onSave: (settings: Record<string, boolean | string>) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const ids = useId();
  const [detail] = useAsync(
    (signal) => api.design.detail(tenant, target.publisher, target.id, version, signal),
    [api, tenant, target.publisher, target.id, version],
  );
  const [values, setValues] = useState<Record<string, PropValue>>({});
  const [ownOpen, setOwnOpen] = useState(false);
  if (detail.status !== 'ready') return null;
  const definition = detail.data.edition.definition;
  const props = propsOf(definition);
  const texts = textsOf(definition);
  const defaults: Record<string, PropValue> = {
    ...Object.fromEntries(
      Object.entries(props).map(([key, schema]) => [
        key,
        typeof schema.default === 'number'
          ? String(schema.default)
          : (defaultsOf({ [key]: schema })[key] ?? ''),
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(texts).map(([key, text]) => [`${textSettingPrefix}${key}`, text]),
    ),
  };
  const keys = Object.keys(defaults);
  if (keys.length === 0) return null;
  const valueOf = (key: string) => values[key] ?? settings[key] ?? defaults[key] ?? '';
  const set = (key: string, value: PropValue) => setValues((now) => ({ ...now, [key]: value }));
  const save = () =>
    onSave(
      Object.fromEntries(
        keys.flatMap((key) => {
          const value = valueOf(key);
          const kept = typeof value === 'string' ? value.trim() : value;
          return kept === defaults[key] || kept === '' ? [] : [[key, kept]];
        }),
      ),
    );
  const field = (key: string) => {
    const id = `${ids}-${key}`;
    const value = valueOf(key);
    if (key.startsWith(textSettingPrefix)) {
      const text = defaults[key];
      return (
        <Textfield
          key={key}
          data-size="sm"
          label={String(text).slice(0, 60)}
          value={String(value)}
          onChange={(e) => set(key, e.target.value)}
        />
      );
    }
    const schema = props[key] ?? {};
    const label = labelOf(key, schema, locale);
    if (schema.type === 'boolean')
      return (
        <Switch
          key={key}
          data-size="sm"
          label={label}
          checked={value === true}
          onChange={() => set(key, value !== true)}
        />
      );
    const choices = choicesOf(schema);
    if (choices)
      return (
        <Field key={key} data-size="sm">
          <Label htmlFor={id}>{label}</Label>
          <Select id={id} value={String(value)} onChange={(e) => set(key, e.target.value)}>
            {choices.map((choice) => (
              <Select.Option key={choice} value={choice}>
                {labelOf(key, schema, locale, choice)}
              </Select.Option>
            ))}
          </Select>
        </Field>
      );
    return (
      <Textfield
        key={key}
        data-size="sm"
        label={label}
        value={String(value)}
        onChange={(e) => set(key, e.target.value)}
      />
    );
  };
  return (
    <Details
      data-color="neutral"
      open={open ?? ownOpen}
      onToggle={(e: Event) => {
        const now = (e.currentTarget as HTMLDetailsElement).open;
        setOwnOpen(now);
        onToggle(now);
      }}
    >
      <Details.Summary>{t('design.elementSettings')}</Details.Summary>
      <Details.Content className="stack-sm">
        {keys.map(field)}
        <div>
          <Button
            variant="secondary"
            data-size="sm"
            aria-disabled={busy || undefined}
            onClick={() => !busy && save()}
          >
            {t('design.saveSettings')}
          </Button>
        </div>
      </Details.Content>
    </Details>
  );
};
