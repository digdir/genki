import {
  Button,
  Chip,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Switch,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { ArrowRightIcon, PlusIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useFlag, useTechniquesPrototype } from '../../flags';
import { Icon } from '../../components/Icon';
import { Loading } from '../../states';
import {
  creatables,
  kinds,
  useCatalogueV4State,
  type CatItem,
  type Creatable,
  type Kind,
  type Owner,
} from '../../mock/catalogue-v4';
import { useTechniqueState } from '../techniques/store';
import type { ScreenProps } from '../../screen';
import type { DatasetDetailView } from '../../api/datasets';
import type { Entry } from '../catalogue/entries';
import { StepDialog } from '../techniques/StepForm';
import { TechniqueChooser } from '../techniques/TechniqueChooser';
import { useTx, type Tx } from '../techniques/text';
import {
  copyItem,
  createDraft,
  KindIcon,
  MoreMenu,
  OwnerTag,
  PrimaryAction,
  StatusTag,
  statusOf,
} from './actions';
import { AddToolDialog } from './AddTool';
import { Detail } from './Detail';
import { buildItems, itemHref } from './items';
import { UsePanel } from './UsePanel';
import { ForService, NewServiceDialog } from './ServiceStart';
import { CatalogueEnvContext, useCatalogueEnv, type CatalogueEnv } from './env';
import './catalogue-v4.css';

const goals = ['knowledge', 'tool', 'technique', 'model', 'rule', 'design'] as const;
const ownerChoices = ['all', 'own', 'digdir', 'other'] as const;
type OwnerChoice = (typeof ownerChoices)[number];
const viewKey = 'genki.catalogue.view';
const createsOf: Partial<Record<Kind, Creatable[]>> = {
  technique: ['technique', 'step'],
  knowledge: ['knowledge'],
  tool: ['tool'],
  model: ['model'],
  rule: ['rule'],
  design: ['design'],
  instruction: ['instruction'],
  testset: ['testset'],
};

const realKinds: Kind[] = ['model', 'tool', 'knowledge', 'instruction', 'rule'];
type Goal = (typeof goals)[number];
const realGoals: readonly Goal[] = ['knowledge', 'tool', 'model', 'rule', 'design'];
const realCreate: Partial<Record<Creatable, string>> = {
  knowledge: '#/datasets/new',
  tool: '#/building-blocks/new',
  instruction: '#/skills',
};

export const kindsFor = (proto: boolean, techniques = false): Kind[] =>
  proto ? kinds : techniques ? ['technique', ...realKinds] : realKinds;
export const creatablesFor = (proto: boolean, techniques = false): Creatable[] =>
  proto ? creatables : creatables.filter((c) => realCreate[c] || (techniques && c === 'technique'));
const goalsFor = (env: CatalogueEnv): readonly Goal[] =>
  env.proto
    ? goals
    : [
        ...(env.techniques ? (['technique'] as const) : []),
        ...realGoals.filter((g) => g !== 'design' || env.studio),
      ];
const goalHref = (env: CatalogueEnv, g: Kind) =>
  !env.proto && g === 'design' ? '#/design' : queryOf({ goal: g });

const ownerOrder: Record<Owner, number> = { own: 0, digdir: 1, other: 2 };
const sortItems = (a: CatItem, b: CatItem) =>
  ownerOrder[a.owner] - ownerOrder[b.owner] || b.usedIn.length - a.usedIn.length;

const matches = (i: CatItem, q: string, x: Tx) => {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${i.name} ${x.d(i.name)} ${i.line} ${x.d(i.line)} ${i.id}`.toLowerCase();
  return words.every((w) => text.includes(w));
};

const recommendedOf = (items: CatItem[], kind: Kind) =>
  new Set(
    items
      .filter(
        (i) =>
          i.kind === kind && i.owner === 'digdir' && !i.blocked && !i.gated && i.sub !== 'step',
      )
      .sort((a, b) => b.usedIn.length - a.usedIn.length)
      .slice(0, 2)
      .map((i) => i.key),
  );

const queryOf = (p: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v) q.set(k, v);
  const s = q.toString();
  return `#/building-blocks${s ? `?${s}` : ''}`;
};

const Card = ({
  item,
  items,
  x,
  onUse,
}: {
  item: CatItem;
  items: CatItem[];
  x: Tx;
  onUse: (i: CatItem) => void;
}) => {
  const { t, d } = x;
  const { proto } = useCatalogueEnv();
  const status = statusOf(items, item);
  return (
    <li className="c4-card" data-own={item.owner === 'own' || undefined}>
      <div className="c4-card-head">
        <KindIcon item={item} />
        <h3 className="c4-card-name">
          <a href={itemHref(item)}>{d(item.name)}</a>
        </h3>
      </div>
      <p className="c4-card-line">{d(item.line)}</p>
      <div className="c4-card-foot">
        <OwnerTag item={item} x={x} />
        <span className="c4-muted">{t('cat4.usedInCount', { count: item.usedIn.length })}</span>
        <StatusTag status={status} x={x} />
        <span className="c4-card-actions">
          <PrimaryAction item={item} x={x} onUse={onUse} />
          <MoreMenu
            label={t('cat4.more', { name: d(item.name) })}
            items={[
              { label: t('cat4.open'), onClick: () => (window.location.hash = itemHref(item)) },
              ...(proto
                ? [
                    {
                      label: t('cat4.copy'),
                      onClick: () =>
                        void copyItem(item, x).then((href) => {
                          if (href) window.location.hash = href;
                        }),
                    },
                  ]
                : []),
              ...(item.owner === 'own' && (proto || Object.keys(item.schema ?? {}).length)
                ? [
                    {
                      label: t('cat4.edit'),
                      onClick: () => (window.location.hash = `${itemHref(item)}?edit=1`),
                    },
                  ]
                : []),
            ]}
          />
        </span>
      </div>
    </li>
  );
};

type Pickable = Creatable | 'service';
type Creating = Pickable | 'pick' | undefined;

const CreateFlows = ({
  creating,
  setCreating,
  tenantName,
  x,
}: {
  creating: Creating;
  setCreating: (c: Creating) => void;
  tenantName: string;
  x: Tx;
}) => {
  const { t } = x;
  const { proto, techniques } = useCatalogueEnv();
  const choices: Pickable[] = [
    ...(techniques && !proto ? (['service'] as const) : []),
    ...creatablesFor(proto, techniques),
  ];
  const [pick, setPick] = useState<Pickable>(choices[0] ?? 'knowledge');
  if (creating === 'pick')
    return (
      <Dialog
        open
        modal
        closeButton={t('cat4.close')}
        onClose={() => setCreating(undefined)}
        className="c4-new"
        aria-labelledby="c4-new-h"
      >
        <div className="stack-sm">
          <Heading level={2} data-size="xs" id="c4-new-h">
            {t('cat4.whatToMake')}
          </Heading>
          <fieldset className="tq-kinds">
            <legend className="visually-hidden">{t('cat4.whatToMake')}</legend>
            {choices.map((c) => (
              <label key={c} className="tq-kind" data-picked={pick === c || undefined}>
                <input
                  type="radio"
                  name="c4-new"
                  className="visually-hidden"
                  checked={pick === c}
                  onChange={() => setPick(c)}
                />
                <strong>{t(`cat4.new_${c}`)}</strong>
                <span>{t(`cat4.newLine_${c}`)}</span>
              </label>
            ))}
          </fieldset>
          <div className="c4-actions">
            <Button data-size="sm" onClick={() => setCreating(pick)}>
              {t('cat4.next')}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={() => setCreating(undefined)}>
              {t('cat4.cancel')}
            </Button>
          </div>
        </div>
      </Dialog>
    );
  if (creating === 'service')
    return <NewServiceDialog x={x} onClose={() => setCreating(undefined)} />;
  if (creating === 'technique')
    return (
      <TechniqueChooser mode="new" tenantName={tenantName} onClose={() => setCreating(undefined)} />
    );
  if (creating === 'step')
    return (
      <StepDialog
        onClose={() => setCreating(undefined)}
        onSaved={(made) => {
          setCreating(undefined);
          window.location.hash = itemHref({ route: 'stepdef', id: made.id });
        }}
      />
    );
  if (creating === 'tool') return <AddToolDialog onClose={() => setCreating(undefined)} />;
  return null;
};

const SearchBox = ({ q, onQ, label }: { q: string; onQ: (q: string) => void; label: string }) => {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (q) ref.current?.focus();
  }, []);
  return (
    <form role="search" className="c4-search" onSubmit={(e) => e.preventDefault()}>
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <input
        ref={ref}
        id={id}
        className="ds-input"
        type="search"
        placeholder={label}
        value={q}
        onChange={(e) => onQ(e.target.value)}
      />
    </form>
  );
};

const Front = ({
  items,
  x,
  onUse,
  onCreate,
}: {
  items: CatItem[];
  x: Tx;
  onUse: (i: CatItem) => void;
  onCreate: () => void;
}) => {
  const { t } = x;
  const env = useCatalogueEnv();
  const shownGoals = goalsFor(env);
  const most = [...items]
    .filter((i) => i.usedIn.length && i.sub !== 'step')
    .sort((a, b) => b.usedIn.length - a.usedIn.length || ownerOrder[a.owner] - ownerOrder[b.owner])
    .slice(0, 4);
  return (
    <div className="c4-stack">
      <div className="c4-top">
        <Heading level={1} data-size="lg">
          {t('cat4.title')}
        </Heading>
        <SearchBox
          q=""
          label={t('cat4.searchAll')}
          onQ={(q) => window.location.replace(queryOf({ view: 'all', q }))}
        />
        <Button data-size="sm" onClick={onCreate}>
          <Icon icon={PlusIcon} size={18} /> {t('cat4.newButton')}
        </Button>
      </div>
      <section aria-labelledby="c4-goals-h" className="stack-sm">
        <Heading level={2} data-size="sm" id="c4-goals-h">
          {t('cat4.whatToDo')}
        </Heading>
        <ul className="c4-goals" data-count={shownGoals.length}>
          {shownGoals.map((g) => (
            <li key={g}>
              <a className="c4-goal" href={goalHref(env, g)}>
                <KindIcon item={{ kind: g }} size={24} />
                <span>
                  <strong>{t(`cat4.goal_${g}`)}</strong>
                  <span className="c4-muted">{t(`cat4.goalLine_${g}`)}</span>
                </span>
                <Icon icon={ArrowRightIcon} size={20} />
              </a>
            </li>
          ))}
        </ul>
      </section>
      {most.length ? (
        <section aria-labelledby="c4-most-h" className="stack-sm">
          <Heading level={2} data-size="xs" id="c4-most-h">
            {t('cat4.mostUsed')}
          </Heading>
          <ul className="c4-grid">
            {most.map((i) => (
              <Card key={i.key} item={i} items={items} x={x} onUse={onUse} />
            ))}
          </ul>
        </section>
      ) : null}
      <Paragraph>
        <Link href={queryOf({ view: 'all' })}>{t('cat4.seeAll')}</Link>
      </Paragraph>
    </div>
  );
};

const Goal = ({
  kind,
  items,
  x,
  onUse,
  onCreate,
}: {
  kind: Kind;
  items: CatItem[];
  x: Tx;
  onUse: (i: CatItem) => void;
  onCreate: (c: Creatable) => void;
}) => {
  const { t } = x;
  const { proto, techniques } = useCatalogueEnv();
  const all = items.filter((i) => i.kind === kind).sort(sortItems);
  const rec = recommendedOf(items, kind);
  const recItems = all.filter((i) => rec.has(i.key));
  const rest = all.filter((i) => !rec.has(i.key));
  return (
    <div className="c4-stack">
      <Paragraph data-size="sm">
        <Link href={queryOf({ view: 'start' })}>{t('cat4.title')}</Link>
      </Paragraph>
      <div className="c4-goal-head">
        <KindIcon item={{ kind }} size={28} />
        <Heading level={1} data-size="md">
          {t(`cat4.goal_${kind}` as 'cat4.goal_tool')}
        </Heading>
      </div>
      <div className="c4-actions">
        {(createsOf[kind] ?? [])
          .filter((c) => creatablesFor(proto, techniques).includes(c))
          .map((c, i) => (
            <Button key={c} variant={i === 0 ? 'primary' : 'secondary'} onClick={() => onCreate(c)}>
              <Icon icon={PlusIcon} size={18} /> {t(`cat4.new_${c}`)}
            </Button>
          ))}
      </div>
      {recItems.length ? (
        <section aria-labelledby="c4-rec-h" className="stack-sm">
          <Heading level={2} data-size="xs" id="c4-rec-h">
            {t('cat4.recommended')}
          </Heading>
          <ul className="c4-grid">
            {recItems.map((i) => (
              <Card key={i.key} item={i} items={items} x={x} onUse={onUse} />
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="c4-rest-h" className="stack-sm">
        <Heading level={2} data-size="xs" id="c4-rest-h">
          {recItems.length ? t('cat4.others') : t(`cat4.kind_${kind}`)}
        </Heading>
        {rest.length ? (
          <ul className="c4-grid">
            {rest.map((i) => (
              <Card key={i.key} item={i} items={items} x={x} onUse={onUse} />
            ))}
          </ul>
        ) : (
          <Paragraph data-size="sm">{t('cat4.empty')}</Paragraph>
        )}
      </section>
      <Paragraph data-size="sm">
        <Link href={queryOf({ view: 'all', type: kind })}>{t('cat4.seeAll')}</Link>
      </Paragraph>
    </div>
  );
};

const Browse = ({
  route,
  items,
  x,
  onUse,
  onCreate,
}: {
  route: ScreenProps['route'];
  items: CatItem[];
  x: Tx;
  onUse: (i: CatItem) => void;
  onCreate: (c: Creatable | 'pick') => void;
}) => {
  const { t } = x;
  const { proto, techniques } = useCatalogueEnv();
  const { service } = useCatalogueEnv();
  const shownKinds = kindsFor(proto, techniques);
  const rawType = route.query.get('type') === 'recipe' ? 'technique' : route.query.get('type');
  const type = (shownKinds as string[]).includes(rawType ?? '') ? (rawType as Kind) : undefined;
  const owner = (ownerChoices as readonly string[]).includes(route.query.get('owner') ?? '')
    ? (route.query.get('owner') as OwnerChoice)
    : 'all';
  const inUse = route.query.get('inuse') === '1';
  const rawSub = route.query.get('sub');
  const sub =
    type === 'technique' && rawSub === 'step'
      ? 'step'
      : type === 'tool' && rawSub === 'shared'
        ? 'shared'
        : undefined;
  const q = route.query.get('q') ?? '';
  const state = {
    view: 'all',
    type,
    owner: owner === 'all' ? undefined : owner,
    inuse: inUse ? '1' : undefined,
    sub,
    q: q || undefined,
    service,
  };
  const set = (p: Partial<typeof state>) => window.location.replace(queryOf({ ...state, ...p }));
  const shown = items
    .filter(
      (i) =>
        (owner === 'all' || i.owner === owner) &&
        (!inUse || i.usedIn.length > 0) &&
        matches(i, q, x),
    )
    .sort(sortItems);
  const countOf = (k: Kind) => shown.filter((i) => i.kind === k).length;
  const section = (k: Kind, limit?: number) => {
    const list = shown.filter(
      (i) =>
        i.kind === k &&
        (k === 'technique' ? (sub === 'step') === (i.sub === 'step') : true) &&
        (k === 'tool' ? (sub === 'shared') === (i.sub === 'shared') : true),
    );
    const cut = limit ? list.slice(0, limit) : list;
    return (
      <section key={k} className="c4-kind" aria-labelledby={`c4-k-${k}`}>
        <div className="c4-kind-head">
          <Heading level={2} data-size="xs" id={`c4-k-${k}`}>
            {t(`cat4.kind_${k}`)}
          </Heading>
          {limit && list.length > limit ? (
            <a href={queryOf({ ...state, type: k })}>{t('cat4.allOf', { count: list.length })}</a>
          ) : null}
          {(createsOf[k] ?? []).some((c) => creatablesFor(proto, techniques).includes(c)) ? (
            <Button
              variant="tertiary"
              data-size="sm"
              aria-label={t('cat4.newIn', { kind: t(`cat4.kind_${k}`) })}
              onClick={() =>
                onCreate(
                  createsOf[k]?.[k === 'technique' && sub === 'step' && type ? 1 : 0] ?? 'pick',
                )
              }
            >
              <Icon icon={PlusIcon} size={16} /> {t('cat4.newButton')}
            </Button>
          ) : null}
        </div>
        {cut.length ? (
          <ul className="c4-grid">
            {cut.map((i) => (
              <Card key={i.key} item={i} items={items} x={x} onUse={onUse} />
            ))}
          </ul>
        ) : (
          <p className="c4-muted c4-empty">{q.trim() ? t('cat4.noHits') : t('cat4.empty')}</p>
        )}
      </section>
    );
  };
  return (
    <div className="c4-col">
      <div className="c4-top">
        <Heading level={1} data-size="lg">
          {t('cat4.title')}
        </Heading>
        <SearchBox q={q} label={t('cat4.search')} onQ={(v) => set({ q: v || undefined })} />
        <Button data-size="sm" onClick={() => onCreate('pick')}>
          <Icon icon={PlusIcon} size={18} /> {t('cat4.newButton')}
        </Button>
      </div>
      <div className="c4-filters">
        <div className="c4-chips" role="group" aria-label={t('cat4.kinds')}>
          <button
            type="button"
            className="cat-chip"
            aria-pressed={!type}
            onClick={() => set({ type: undefined, sub: undefined })}
          >
            {t('cat4.all')} <span className="cat-chip-count">{shown.length}</span>
          </button>
          {shownKinds.map((k) => (
            <button
              key={k}
              type="button"
              className="cat-chip"
              aria-pressed={type === k}
              onClick={() => set({ type: type === k ? undefined : k, sub: undefined })}
            >
              {t(`cat4.kind_${k}`)} <span className="cat-chip-count">{countOf(k)}</span>
            </button>
          ))}
        </div>
        <div className="c4-owner">
          <div className="c4-chips" role="radiogroup" aria-label={t('cat4.owner')}>
            {ownerChoices.map((o) => (
              <Chip.Radio
                key={o}
                data-size="sm"
                name="c4-owner"
                checked={owner === o}
                onChange={() => set({ owner: o === 'all' ? undefined : o })}
              >
                {t(`cat4.owner_${o}`)}
              </Chip.Radio>
            ))}
          </div>
          <Switch
            data-size="sm"
            label={t('cat4.inUseOnly')}
            checked={inUse}
            onChange={() => set({ inuse: inUse ? undefined : '1' })}
          />
          <Link href={queryOf({ view: 'start' })}>{t('cat4.toStart')}</Link>
        </div>
        {type === 'technique' || type === 'tool' ? (
          <ToggleGroup
            data-size="sm"
            value={sub ?? 'main'}
            onChange={(v) => set({ sub: v === 'main' ? undefined : v })}
            aria-label={t(`cat4.kind_${type}`)}
          >
            <ToggleGroup.Item value="main">{t(`cat4.kind_${type}`)}</ToggleGroup.Item>
            <ToggleGroup.Item value={type === 'technique' ? 'step' : 'shared'}>
              {t(type === 'technique' ? 'cat4.sub_step' : 'cat4.sub_shared')}
            </ToggleGroup.Item>
          </ToggleGroup>
        ) : null}
      </div>
      {service && shownKinds.includes('technique') ? <ForService service={service} x={x} /> : null}
      {type ? section(type) : shownKinds.map((k) => section(k, 4))}
    </div>
  );
};

const knownRoutes = new Set([
  'shared',
  'technique',
  'stepdef',
  'step',
  'model',
  'tool',
  'knowledge',
  'instruction',
  'rule',
  'design',
  'testset',
]);

export const CatalogueV4 = (
  props: ScreenProps & {
    entries: Entry[] | undefined;
    datasets?: DatasetDetailView[] | undefined;
    onRetry: () => void;
  },
) => {
  const x = useTx();
  const { route, tenantName, entries } = props;
  const proto = useTechniquesPrototype();
  const techniques = useFlag('techniques');
  const studio = useFlag('blockStudio');
  const service = route.query.get('service') || undefined;
  const env = useMemo<CatalogueEnv>(
    () => ({
      api: props.api,
      tenant: props.tenant,
      tenantName,
      proto,
      techniques,
      studio,
      reload: props.onRetry,
      service,
    }),
    [props.api, props.tenant, tenantName, proto, techniques, studio, props.onRetry, service],
  );
  useCatalogueV4State();
  const store = useTechniqueState(
    techniques ? { api: props.api, tenant: props.tenant, locale: x.en ? 'en' : 'nb' } : undefined,
  );
  const [using, setUsing] = useState<CatItem>();
  const [creating, setCreatingRaw] = useState<Creating>();
  const setCreating = (c: Creating) => {
    if (c === 'service') return setCreatingRaw(c);
    const real = c && c !== 'pick' && !proto ? realCreate[c] : undefined;
    const keep = c === 'technique' && techniques;
    if (c && c !== 'pick' && !proto && !real && !keep) setCreatingRaw(undefined);
    else if (real) {
      setCreatingRaw(undefined);
      window.location.hash = real;
    } else if (c && c !== 'pick' && c !== 'technique' && c !== 'step' && c !== 'tool') {
      setCreatingRaw(undefined);
      window.location.hash = createDraft(c, x);
    } else setCreatingRaw(c);
  };
  const handled = useRef<string | undefined>(undefined);
  const [, kind, rawId] = route.segments;
  const view = route.query.get('view');
  const goal = route.query.get('goal') as Kind | null;
  const fresh = route.query.get('new');
  useEffect(() => {
    if (
      fresh &&
      handled.current !== fresh &&
      (creatablesFor(proto, techniques) as string[]).includes(fresh)
    ) {
      handled.current = fresh;
      setCreating(fresh as Creatable);
      window.location.replace(
        window.location.hash.replace(/([?&])new=[^&]*&?/, '$1').replace(/[?&]$/, ''),
      );
    }
  }, [fresh]);
  useEffect(() => {
    if (kind) return;
    if (view === 'all') localStorage.setItem(viewKey, 'all');
    if (view === 'start' || goal) localStorage.setItem(viewKey, 'start');
  }, [kind, view, goal]);
  if (!entries)
    return (
      <Loading label={x.t('cat4.title')} shape={kind ? 'detail' : 'list'} onRetry={props.onRetry} />
    );
  const items = buildItems(entries, store, tenantName, props.datasets, proto, techniques);
  const onUse = (i: CatItem) => setUsing(i);
  const id = rawId;

  let page;
  if (kind && id) {
    const item =
      items.find((i) => i.route === kind && i.id === id) ??
      items.find(
        (i) =>
          i.route === 'knowledge' &&
          kind === 'knowledge' &&
          i.settings.some((s) => s.key === 'id' && s.value === id),
      ) ??
      (knownRoutes.has(kind) ? undefined : items.find((i) => i.id === id));
    page = item ? (
      <Detail
        key={item.key}
        item={item}
        items={items}
        edit={route.query.get('edit') === '1'}
        service={route.query.get('service') ?? undefined}
        onUse={onUse}
      />
    ) : (
      <div className="stack-sm">
        <Heading level={1} data-size="md">
          {x.t('cat4.noHits')}
        </Heading>
        <Link href={queryOf({ view: 'all' })}>{x.t('cat4.seeAll')}</Link>
      </div>
    );
  } else if (goal && (goals as readonly string[]).includes(goal))
    page = <Goal kind={goal} items={items} x={x} onUse={onUse} onCreate={setCreating} />;
  else if (
    view === 'all' ||
    route.query.get('q') ||
    route.query.get('type') ||
    (view !== 'start' && localStorage.getItem(viewKey) === 'all')
  )
    page = <Browse route={route} items={items} x={x} onUse={onUse} onCreate={setCreating} />;
  else page = <Front items={items} x={x} onUse={onUse} onCreate={() => setCreating('pick')} />;

  return (
    <CatalogueEnvContext.Provider value={env}>
      <div className={using ? 'c4-page c4-page-with-panel' : 'c4-page'}>
        {page}
        {using ? (
          <UsePanel
            key={using.key}
            item={items.find((i) => i.key === using.key) ?? using}
            onClose={() => setUsing(undefined)}
          />
        ) : null}
        <CreateFlows creating={creating} setCreating={setCreating} tenantName={tenantName} x={x} />
      </div>
    </CatalogueEnvContext.Provider>
  );
};
