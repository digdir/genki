import {
  Alert,
  Button,
  Card,
  Field,
  Heading,
  Input,
  Label,
  Paragraph,
  Select,
  Switch,
  Tag,
  Textarea,
  Textfield,
  ToggleGroup,
  ValidationMessage,
} from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { useEffect, useId, useMemo, useState } from 'react';
import type {
  ColorScheme,
  ContrastPair,
  EffectiveTheme,
  ShellSizeName,
  ThemeColorName,
  OrganisationTheme,
  ThemeEntry,
  ThemeLayer,
} from '../../api/themes';
import { BusyButton } from '../../components/BusyButton';
import { useAsync } from '../../hooks';
import { useT, type PlainKey, type T } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { ErrorState, Loading } from '../../states';
import { ApiError } from '../../api/error';
import { openOrStartDraft } from '../../components/playground/startDraft';
import { contrastLevel } from './contrast';
import { servicePath } from '../service/sections';
import { Crumbs, Toast } from './parts';
import { Problems } from './Problems';
import './theme.css';

const colorNames: readonly ThemeColorName[] = ['accent', 'neutral', 'brand1', 'brand2', 'brand3'];
const radii = [0, 2, 4, 6, 8, 12, 16, 24];
const schemes: readonly ColorScheme[] = ['light', 'dark', 'auto'];
const hex = /^#[0-9a-fA-F]{6}$/;

const shellNames: ShellSizeName[] = [
  'primaryWidth',
  'secondaryWidth',
  'mainMinWidth',
  'mainMaxWidth',
];
const shellDefaults: Record<ShellSizeName, number> = {
  primaryWidth: 252,
  secondaryWidth: 482,
  mainMinWidth: 640,
  mainMaxWidth: 800,
};

const levelColor = { passed: 'success', largeOnly: 'warning', notText: 'danger' } as const;

const merged = (below: EffectiveTheme, own: ThemeLayer): EffectiveTheme => ({
  colors: Object.fromEntries(
    colorNames.map((n) => [n, (own.colors?.[n] ?? below.colors[n]).toUpperCase()]),
  ) as Record<ThemeColorName, string>,
  borderRadius: own.borderRadius ?? below.borderRadius,
  typography: { fontFamily: own.typography?.fontFamily ?? below.typography.fontFamily },
  colorScheme: own.colorScheme ?? below.colorScheme,
  shell: { ...below.shell, ...own.shell },
});

const clean = (own: ThemeLayer): ThemeLayer => ({
  ...(own.colors && Object.keys(own.colors).length > 0 ? { colors: own.colors } : {}),
  ...(own.borderRadius === undefined ? {} : { borderRadius: own.borderRadius }),
  ...(own.typography?.fontFamily ? { typography: own.typography } : {}),
  ...(own.colorScheme ? { colorScheme: own.colorScheme } : {}),
  ...(own.shell && Object.keys(own.shell).length > 0 ? { shell: own.shell } : {}),
  ...(own.decorations?.christmas ? { decorations: own.decorations } : {}),
});

const changedFields = (before: ThemeLayer, after: ThemeLayer, t: T) => [
  ...colorNames
    .filter((n) => before.colors?.[n] !== after.colors?.[n])
    .map((n) => t(`theme.${n}` as PlainKey)),
  ...(before.borderRadius === after.borderRadius ? [] : [t('theme.radius')]),
  ...(before.typography?.fontFamily === after.typography?.fontFamily ? [] : [t('theme.font')]),
  ...(before.colorScheme === after.colorScheme ? [] : [t('theme.scheme')]),
  ...shellNames
    .filter((n) => before.shell?.[n] !== after.shell?.[n])
    .map((n) => t(`theme.${n}` as PlainKey)),
  ...(JSON.stringify(before.decorations) === JSON.stringify(after.decorations)
    ? []
    : [t('theme.christmas')]),
];

const shownPairs = (pairs: ContrastPair[], scheme: ColorScheme) =>
  pairs.filter((p) =>
    scheme === 'dark'
      ? p.scheme === 'dark'
      : p.scheme === 'light' || (scheme === 'auto' && p.required && !p.ok),
  );

interface Saved {
  entry: string;
  text: string;
  service?: { id: string; name: string };
}

export const Theme = (props: ScreenProps) => {
  const t = useT();
  const [state, retry] = useAsync(
    (signal) => props.api.themes.list(props.tenant, signal),
    [props.api, props.tenant],
  );
  const asked = props.route.query.get('service');
  const [selected, setSelected] = useState(asked ? `service/${asked}` : 'organisation');
  const [saved, setSaved] = useState<Saved>();
  if (state.status === 'loading') return <Loading label={t('theme.loading')} />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={retry} />;
  const entries = state.data;
  const entry = entries.find((e) => e.id === selected) ?? entries[1] ?? entries[0];
  if (!entry) return null;
  const noServiceLayer = !!asked && selected === `service/${asked}` && entry.id !== selected;
  return (
    <>
      {noServiceLayer ? (
        <Alert data-color="info" data-size="sm">
          {t('theme.noServiceLayer')}
        </Alert>
      ) : null}
      <ThemeEditor
        key={`${entry.id}:${JSON.stringify(entry.own)}`}
        {...props}
        entries={entries}
        entry={entry}
        onSelect={(id) => {
          setSaved(undefined);
          setSelected(id);
        }}
        onStart={() => setSaved(undefined)}
        onSaved={(next) => {
          setSaved(next);
          retry();
        }}
        saved={saved?.entry === entry.id ? saved : undefined}
      />
    </>
  );
};

const ThemeEditor = ({
  api,
  tenant,
  tenantName,
  entries,
  entry,
  onSelect,
  onStart,
  onSaved,
  saved,
}: ScreenProps & {
  entries: ThemeEntry[];
  entry: ThemeEntry;
  onSelect: (id: string) => void;
  onStart: () => void;
  onSaved: (saved?: Saved) => void;
  saved?: Saved | undefined;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const ids = {
    color: useId(),
    radius: useId(),
    font: useId(),
    scheme: useId(),
    until: useId(),
    paste: useId(),
  };
  const fixed = entry.layer === 'default';
  const organisation = entries.find((e) => e.layer === 'organisation');
  const digdir = entries.find((e) => e.layer === 'default');
  const below = (entry.layer === 'service' ? organisation?.theme : digdir?.theme) ?? entry.theme;
  const start = useMemo(() => entry.own ?? {}, [entry.own]);
  const [own, setOwn] = useState<ThemeLayer>(start);
  const [typed, setTyped] = useState<Partial<Record<ThemeColorName, string>>>({});
  const [pairs, setPairs] = useState<ContrastPair[]>([]);
  const [pasted, setPasted] = useState('');
  const [pasteProblem, setPasteProblem] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const effective = merged(below, own);
  const layer = entry.layer === 'service' ? 'service' : 'organisation';
  const ownKey = JSON.stringify(clean(own));
  const dirty = ownKey !== JSON.stringify(clean(start));

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      api.themes
        .check(tenant, fixed ? {} : (JSON.parse(ownKey) as ThemeLayer), layer)
        .then((check) => live && setPairs(check.pairs))
        .catch(() => undefined);
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, tenant, ownKey, layer, fixed]);

  const nameOf = (e: ThemeEntry) =>
    e.layer === 'default' ? t('theme.digdir') : e.layer === 'organisation' ? tenantName : e.name;
  const changesOf = (layer: ThemeLayer | null) => {
    const colors = Object.keys(layer?.colors ?? {}).length;
    const rest = [
      layer?.borderRadius === undefined
        ? null
        : t('theme.radiusPart', { value: layer.borderRadius }),
      layer?.colorScheme === undefined
        ? null
        : t('theme.schemePart', { value: t(`theme.${layer.colorScheme}`).toLowerCase() }),
      layer?.shell && Object.keys(layer.shell).length > 0 ? t('theme.shellPart') : null,
      layer?.decorations?.christmas ? t('theme.christmasPart') : null,
    ].filter((part): part is string => part !== null);
    if (rest.length === 0)
      return colors === 1
        ? t('theme.oneColorChanged')
        : t('theme.colorsChanged', { count: colors });
    const count =
      colors === 0
        ? []
        : [colors === 1 ? t('theme.oneColor') : t('theme.colorsCount', { count: colors })];
    return [...count, ...rest].join(', ');
  };
  const summaryOf = (e: ThemeEntry) =>
    e.layer === 'default'
      ? t('theme.digdirNote')
      : e.changed > 0
        ? changesOf(e.own)
        : t('theme.inherits', {
            name: e.layer === 'service' ? tenantName : t('theme.digdir'),
          });

  const setColor = (name: ThemeColorName, value: string) => {
    setTyped((v) => ({ ...v, [name]: value }));
    if (!hex.test(value)) return;
    setOwn((current) => {
      const others = Object.entries(current.colors ?? {}).filter(([n]) => n !== name);
      const own = value.toUpperCase() === below.colors[name].toUpperCase();
      return {
        ...current,
        colors: Object.fromEntries(own ? others : [...others, [name, value.toUpperCase()]]),
      };
    });
  };
  const setShell = (name: ShellSizeName, value: string) =>
    setOwn((current) => {
      const others = Object.entries(current.shell ?? {}).filter(([n]) => n !== name);
      const pixels = Number.parseInt(value, 10);
      return {
        ...current,
        shell: Object.fromEntries(Number.isNaN(pixels) ? others : [...others, [name, pixels]]),
      };
    });
  const setOwnValue = <K extends 'borderRadius' | 'colorScheme'>(
    key: K,
    value: ThemeLayer[K],
    inherited: ThemeLayer[K],
  ) =>
    setOwn((current) => {
      const rest = Object.fromEntries(Object.entries(current).filter(([k]) => k !== key));
      return value === inherited ? rest : { ...rest, [key]: value };
    });

  const readPasted = async () => {
    let config: unknown;
    try {
      config = JSON.parse(pasted);
    } catch {
      setPasteProblem(t('theme.pasteInvalid'));
      return;
    }
    try {
      const { layer: read } = await api.themes.readConfig(tenant, config, layer);
      setPasteProblem(undefined);
      setTyped({});
      const colors = Object.fromEntries(
        Object.entries(read.colors ?? {}).filter(
          ([n, v]) => v.toUpperCase() !== below.colors[n as ThemeColorName].toUpperCase(),
        ),
      );
      setOwn((current) => ({
        ...current,
        colors,
        ...(read.borderRadius === undefined ? {} : { borderRadius: read.borderRadius }),
      }));
    } catch (e) {
      const message =
        e instanceof ApiError
          ? e.problem?.errors?.find((x) => x.path === 'config')?.message
          : undefined;
      if (message) setPasteProblem(message);
      else setError(e);
    }
  };

  const [promoting, setPromoting] = useState(false);
  const promote = async () => {
    setPromoting(true);
    setError(undefined);
    onStart();
    try {
      await api.themes.promoteOrganisation(tenant, t('theme.reasonPromote'), entry.version ?? 0);
      onSaved({ entry: entry.id, text: t('theme.promoted') });
    } catch (e) {
      setError(e);
    } finally {
      setPromoting(false);
    }
  };

  const [rollingBack, setRollingBack] = useState<number>();
  const rollback = async (version: number) => {
    setRollingBack(version);
    setError(undefined);
    onStart();
    try {
      await api.themes.rollbackOrganisation(
        tenant,
        version,
        t('theme.reasonRollback', { version }),
      );
      onSaved({ entry: entry.id, text: t('theme.rolledBack', { version }) });
    } catch (e) {
      setError(e);
    } finally {
      setRollingBack(undefined);
    }
  };

  const save = async () => {
    setBusy(true);
    setError(undefined);
    onStart();
    const next = clean(own);
    const fields = changedFields(clean(start), next, t).join(', ');
    try {
      if (entry.layer === 'organisation') {
        const reason = t('theme.reasonOrganisation', { fields });
        if (Object.keys(next).length === 0) await api.themes.removeOrganisation(tenant, reason);
        else await api.themes.saveOrganisation(tenant, next, reason, entry.version ?? 0);
        onSaved({ entry: entry.id, text: t('theme.saved') });
      } else if (entry.service) {
        const reason = t('theme.reasonService', { name: entry.name, fields });
        const draft = await openOrStartDraft(api, tenant, entry.service, reason).catch((e) => {
          throw e instanceof ApiError && (e.problem?.detail || e.problem?.title)
            ? e
            : new Error(t('theme.draftFailed'));
        });
        const definition = structuredClone(draft.definition) as {
          spec?: { interface?: Record<string, unknown> };
        };
        const shown = { ...definition.spec?.interface };
        if (Object.keys(next).length === 0) delete shown.theme;
        else shown.theme = next;
        await api.quality.saveDraft(
          tenant,
          entry.service,
          {
            definition: { ...definition, spec: { ...definition.spec, interface: shown } },
            files: draft.files,
            revision: draft.revision,
          },
          reason,
        );
        onSaved({
          entry: entry.id,
          text: t('theme.savedDraft'),
          service: { id: entry.service, name: entry.name },
        });
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const ratioText = (ratio: number) =>
    t('theme.ratio', {
      ratio: ratio.toLocaleString(locale === 'en' ? 'en-GB' : 'nb-NO', {
        maximumFractionDigits: 1,
      }),
    });
  const pairLabel = (p: ContrastPair) => {
    const color = t(`theme.${p.color}` as PlainKey);
    const label =
      p.pair === 'text-on-base'
        ? t('theme.pairText', { color: color.toLowerCase() })
        : t('theme.pairBase', { color });
    return p.scheme === 'dark' && effective.colorScheme !== 'dark'
      ? t('theme.pairDark', { pair: label })
      : label;
  };

  const group = (label: string, list: ThemeEntry[]) =>
    list.length > 0 ? (
      <div className="theme-layer-group">
        <span className="theme-layer-label">{label}</span>
        <ul className="theme-layers">
          {list.map((e) => (
            <li key={e.id}>
              <a
                href="#/design/theme"
                aria-current={e.id === entry.id ? 'page' : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  onSelect(e.id);
                }}
              >
                {nameOf(e)}
                <span>{summaryOf(e)}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <div className="design-page theme-page">
      <div className="stack-xs">
        <Crumbs
          items={[{ label: t('design.title'), href: '#/design' }, { label: t('theme.title') }]}
        />
        <div className="theme-head">
          <Heading level={1} data-size="lg">
            {t('theme.title')}
          </Heading>
          {fixed ? null : (
            <div className="theme-actions">
              <Button
                variant="secondary"
                disabled={!dirty}
                onClick={() => {
                  setOwn(start);
                  setTyped({});
                }}
              >
                {t('theme.discard')}
              </Button>
              <BusyButton
                busy={busy}
                busyLabel={t('theme.saving')}
                disabled={!dirty}
                onClick={() => void save()}
              >
                {t('theme.save')}
              </BusyButton>
              {entry.layer === 'organisation' && entry.pending && !dirty ? (
                <BusyButton
                  busy={promoting}
                  busyLabel={t('theme.promoting')}
                  onClick={() => void promote()}
                >
                  {t('theme.promote')}
                </BusyButton>
              ) : null}
            </div>
          )}
        </div>
      </div>
      {saved ? (
        <Toast>
          {saved.text}
          {saved.service ? (
            <>
              {' '}
              <a href={`#${servicePath(saved.service.id, 'setup', '/publish')}`}>
                {t('theme.toPublish', { name: saved.service.name })}
              </a>
            </>
          ) : null}
        </Toast>
      ) : null}
      {error ? <Problems error={error} /> : null}

      <div className="theme-body">
        <nav aria-label={t('theme.layers')} className="theme-nav">
          {group(
            t('theme.base'),
            entries.filter((e) => e.layer === 'default'),
          )}
          {group(
            t('theme.organisation'),
            entries.filter((e) => e.layer === 'organisation'),
          )}
          {group(
            t('theme.apps'),
            entries.filter((e) => e.layer === 'service'),
          )}
        </nav>

        <div className="theme-main">
          <Card data-color="neutral" className="theme-panel">
            <div className="theme-panel-head">
              <Heading level={2} data-size="xs">
                {nameOf(entry)}
              </Heading>
              {fixed ? null : (
                <Paragraph data-size="sm" className="meta">
                  {entry.layer === 'service'
                    ? t('theme.buildsOn', { name: tenantName })
                    : t('theme.buildsOnDigdir')}
                </Paragraph>
              )}
            </div>
            {colorNames.map((name) => (
              <div key={name} className="theme-color">
                <span
                  className="theme-swatch"
                  aria-hidden="true"
                  style={{ background: effective.colors[name] }}
                />
                <Field data-size="sm" className="theme-color-field">
                  <Label htmlFor={`${ids.color}-${name}`}>{t(`theme.${name}` as PlainKey)}</Label>
                  <Input
                    id={`${ids.color}-${name}`}
                    value={typed[name] ?? effective.colors[name]}
                    readOnly={fixed}
                    aria-invalid={typed[name] !== undefined && !hex.test(typed[name] ?? '')}
                    onChange={(e) => setColor(name, e.target.value.trim())}
                  />
                </Field>
                {fixed ? null : own.colors?.[name] ? (
                  <Tag data-color="info" data-size="sm">
                    {t('theme.changed')}
                  </Tag>
                ) : (
                  <Tag data-color="neutral" data-size="sm">
                    {t('theme.inherited')}
                  </Tag>
                )}
              </div>
            ))}
            <div className="theme-options">
              <Field data-size="sm">
                <Label htmlFor={ids.radius}>{t('theme.radius')}</Label>
                <Select
                  id={ids.radius}
                  disabled={fixed}
                  value={String(effective.borderRadius)}
                  onChange={(e) =>
                    setOwnValue('borderRadius', Number(e.target.value), below.borderRadius)
                  }
                >
                  {[...new Set([...radii, effective.borderRadius])]
                    .sort((a, b) => a - b)
                    .map((r) => (
                      <Select.Option key={r} value={String(r)}>
                        {t('theme.radiusValue', { value: r })}
                      </Select.Option>
                    ))}
                </Select>
              </Field>
              <Field data-size="sm">
                <Label htmlFor={ids.font}>{t('theme.font')}</Label>
                <Select id={ids.font} disabled={fixed} value="Inter" onChange={() => undefined}>
                  <Select.Option value="Inter">Inter</Select.Option>
                </Select>
              </Field>
              <Field data-size="sm">
                <Label id={ids.scheme}>{t('theme.scheme')}</Label>
                <ToggleGroup
                  variant="secondary"
                  aria-labelledby={ids.scheme}
                  value={effective.colorScheme}
                  onChange={(v) =>
                    fixed
                      ? undefined
                      : setOwnValue('colorScheme', v as ColorScheme, below.colorScheme)
                  }
                >
                  {schemes.map((s) => (
                    <ToggleGroup.Item key={s} value={s} disabled={fixed}>
                      {t(`theme.${s}` as PlainKey)}
                    </ToggleGroup.Item>
                  ))}
                </ToggleGroup>
              </Field>
            </div>
            {entry.layer === 'service' ? (
              <div className="theme-options">
                <Switch
                  data-size="sm"
                  label={t('theme.christmas')}
                  checked={own.decorations?.christmas === true}
                  onChange={(e) =>
                    setOwn((current) =>
                      e.target.checked
                        ? { ...current, decorations: { christmas: true } }
                        : Object.fromEntries(
                            Object.entries(current).filter(([key]) => key !== 'decorations'),
                          ),
                    )
                  }
                />
                {own.decorations?.christmas ? (
                  <Field data-size="sm">
                    <Label htmlFor={ids.until}>{t('theme.christmasUntil')}</Label>
                    <Input
                      id={ids.until}
                      type="date"
                      value={own.decorations.until ?? ''}
                      onChange={(e) =>
                        setOwn((current) => ({
                          ...current,
                          decorations: {
                            christmas: true,
                            ...(e.target.value ? { until: e.target.value } : {}),
                          },
                        }))
                      }
                    />
                  </Field>
                ) : null}
              </div>
            ) : null}
          </Card>

          <Card data-color="neutral" className="theme-panel">
            <Heading level={2} data-size="xs">
              {t('theme.shell')}
            </Heading>
            <div className="theme-options">
              {shellNames.map((name) => (
                <Textfield
                  key={name}
                  data-size="sm"
                  type="number"
                  label={t(`theme.${name}` as PlainKey)}
                  readOnly={fixed}
                  value={own.shell?.[name] === undefined ? '' : String(own.shell[name])}
                  placeholder={String(below.shell[name] ?? shellDefaults[name])}
                  onChange={(e) => setShell(name, e.target.value)}
                />
              ))}
            </div>
          </Card>

          <Card data-color="neutral" className="theme-panel">
            <div className="theme-panel-head">
              <Heading level={2} data-size="xs">
                {t('theme.contrast')}
              </Heading>
              {fixed ? null : (
                <Paragraph data-size="sm" className="meta">
                  {entry.layer === 'service'
                    ? t('theme.contrastAtPublish')
                    : t('theme.contrastAtSave')}
                </Paragraph>
              )}
            </div>
            <ul className="theme-pairs">
              {shownPairs(pairs, effective.colorScheme).map((p) => {
                const level = contrastLevel(p.ratio);
                return (
                  <li key={`${p.scheme}:${p.color}:${p.pair}`} className="theme-pair">
                    <span
                      className="theme-sample"
                      aria-hidden="true"
                      style={{ background: p.background, color: p.foreground }}
                    >
                      Aa
                    </span>
                    <span>{pairLabel(p)}</span>
                    <span>{ratioText(p.ratio)}</span>
                    <Tag data-color={levelColor[level]} data-size="sm">
                      {t(`theme.${level}`)}
                    </Tag>
                  </li>
                );
              })}
            </ul>
          </Card>
          {entry.layer === 'organisation' ? (
            <Editions
              api={api}
              tenant={tenant}
              version={entry.version}
              pending={entry.pending}
              rollingBack={rollingBack}
              onRollback={(v) => void rollback(v)}
            />
          ) : null}
          {fixed ? null : (
            <Card data-color="neutral" className="theme-panel">
              <Heading level={2} data-size="2xs">
                {t('theme.paste')}
              </Heading>
              <Field data-size="sm">
                <Label htmlFor={ids.paste}>{t('theme.pasteFrom')}</Label>
                <Textarea
                  id={ids.paste}
                  rows={7}
                  className="theme-paste"
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                />
                {pasteProblem ? <ValidationMessage>{pasteProblem}</ValidationMessage> : null}
              </Field>
              <Button
                variant="secondary"
                data-size="sm"
                className="theme-read"
                onClick={() => void readPasted()}
              >
                {t('theme.read')}
              </Button>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
};

const Editions = ({
  api,
  tenant,
  version,
  pending,
  rollingBack,
  onRollback,
}: Pick<ScreenProps, 'api' | 'tenant'> & {
  version: number | undefined;
  pending: boolean | undefined;
  rollingBack: number | undefined;
  onRollback: (version: number) => void;
}) => {
  const t = useT();
  const { locale } = useLocale();
  const [state] = useAsync(
    (signal): Promise<OrganisationTheme> => api.themes.organisation(tenant, signal),
    [api, tenant, version, pending, rollingBack],
  );
  if (state.status !== 'ready' || state.data.versions.length === 0) return null;
  const { versions } = state.data;
  return (
    <Card data-color="neutral" className="theme-panel">
      <Heading level={2} data-size="2xs">
        {t('theme.editions')}
      </Heading>
      <ul className="theme-editions">
        {[...versions].reverse().map((v) => (
          <li key={v.version}>
            <span>{t('theme.edition', { version: v.version })}</span>
            <span className="meta">
              {new Date(v.at).toLocaleDateString(locale === 'en' ? 'en-GB' : 'nb-NO')}
            </span>
            {v.version === state.data.version ? (
              <Tag data-size="sm">{t('theme.testEdition')}</Tag>
            ) : null}
            {v.inUse ? (
              <Tag data-color="success" data-size="sm">
                {t('theme.inUse')}
              </Tag>
            ) : (
              <BusyButton
                variant="tertiary"
                data-size="sm"
                busy={rollingBack === v.version}
                busyLabel={t('theme.rollingBack')}
                onClick={() => onRollback(v.version)}
              >
                {t('theme.rollback')}
              </BusyButton>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
};
