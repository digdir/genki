import {
  Alert,
  Button,
  Dialog,
  Heading,
  Link,
  Paragraph,
  Radio,
  Tag,
  Textfield,
} from '@digdir/designsystemet-react';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { SettingValue } from '../../api/building-blocks';
import {
  adoptUpdate,
  patch,
  removeItem,
  rollback,
  saveEdit,
  type CatItem,
  type Sharing,
  type Version,
} from '../../mock/catalogue-v4';
import {
  adoptOrigin,
  removeStepDef,
  removeTechnique,
  rollbackTechnique,
  stepDefById,
  techniqueById,
  useTechniqueState,
} from '../techniques/store';
import { StepDefBody } from '../techniques/StepDefPage';
import { StepDialog } from '../techniques/StepForm';
import { TechniqueEditor } from '../techniques/TechniqueEditor';
import { useTx, type Tx } from '../techniques/text';
import { copyItem, KindIcon, MoreMenu, PrimaryAction, StatusTag, statusOf } from './actions';
import { useBlockRights } from '../buildingblocks/common';
import { BlockHeadActions, TestSetList, ToolConnectionCard, useRealBlock } from './Block';
import {
  CollectionEditor,
  CollectionLicence,
  DeleteCollection,
  useEditsCollection,
} from './Collection';
import { EditSection, protoSave, type SaveSection } from './Editable';
import { useCatalogueEnv, type CatalogueEnv } from './env';
import { withExtras } from '../../mock/catalogue-v4-fakes';
import { opsOf, sectionsFor, snapshotOf, variablesIn, type Field } from './fields';
import { itemHref, resolveUpdate } from './items';
import { runsOf } from '../../mock/catalogue-v4-fakes';
import { DocsArea, ModelTry, OpsTable, RunsProto } from './Lead';
import { DocsReal, ModelTryReal, RunsReal, useRealVersions } from './Real';
import { when } from './when';

const leadSpecials = new Set(['docs', 'ops', 'text', 'cases', 'sources']);

const settingOf = (item: CatItem, key: string) => item.settings.find((s) => s.key === key)?.value;

const factsOf = (item: CatItem, x: Tx, proto: boolean, steps: number | undefined): string[] => {
  const { t, d } = x;
  const used = item.usedIn.length
    ? t('cat4.factUsed', { count: item.usedIn.length })
    : t('cat4.notInUse').replace(/\.$/, '');
  const version = t('cat4.versionShort', { version: item.version });
  const lastRun =
    item.kind !== 'knowledge'
      ? undefined
      : proto
        ? runsOf(item)[0]?.at
        : (item.dataset?.lastRunAt ?? undefined);
  switch (item.kind) {
    case 'knowledge':
      return [
        t('cat4.documentsCount', {
          count: Math.max(item.dataset?.documents ?? 0, item.docs?.length ?? 0),
        }),
        ...(lastRun ? [t('cat4.factLastRead', { date: when(lastRun, x) })] : []),
        used,
        version,
      ];
    case 'tool':
      return proto
        ? [t('cat4.factOps', { count: opsOf(item).length }), used, version]
        : [used, version];
    case 'model':
      return proto
        ? [
            d(settingOf(item, 'where') ?? 'Norge'),
            t('cat4.factPrice', { price: settingOf(item, 'priceOut') ?? '0.06' }),
            used,
            version,
          ]
        : [used, version];
    case 'instruction':
      return proto
        ? [
            t('cat4.factVars', { count: variablesIn(settingOf(item, 'text') ?? '').length }),
            used,
            version,
          ]
        : [used, version];
    case 'testset':
      return [t('cat4.factCases', { count: item.cases?.length ?? 0 }), used, version];
    case 'technique':
      return [...(steps ? [t('cat4.factSteps', { count: steps })] : []), used, version];
    case 'rule':
      return proto
        ? [d(settingOf(item, 'when') ?? ''), used, version].filter(Boolean)
        : [used, version];
    default:
      return [used, version];
  }
};

const valueFor = (fl: Field, type: string | undefined): SettingValue | null => {
  if (fl.value.trim() === '') return null;
  if (type === 'boolean') return fl.value === 'Ja' || fl.value === 'true';
  if (type === 'number' || type === 'integer') return Number(fl.value);
  return fl.value;
};

export const realSave =
  (env: CatalogueEnv, item: CatItem): SaveSection | undefined =>
  async (_next, fields, reason) => {
    const ref = item.ref;
    if (!ref) return;
    const changed = Object.fromEntries(
      fields
        .filter((fl) => item.schema?.[fl.key] && !fl.readOnly)
        .filter((fl) => {
          const before = item.settings.find((s) => s.key === fl.key)?.value;
          const shown = before === 'true' ? 'Ja' : before === 'false' ? 'Nei' : before;
          return shown !== fl.value;
        })
        .map((fl) => [fl.key, valueFor(fl, item.schema?.[fl.key]?.type)]),
    );
    await env.api.buildingBlocks.saveSettings(env.tenant, ref, changed, reason);
    env.reload();
  };

const HistoryList = ({
  versions,
  canRollback,
  x,
  onRollback,
}: {
  versions: Version[];
  canRollback: boolean;
  x: Tx;
  onRollback: (v: Version) => void;
}) => (
  <ol className="c4-hist">
    {versions.map((v, i) => (
      <li key={`${v.version}-${i}`}>
        <span className="c4-hist-head">
          <strong>{x.t('cat4.versionShort', { version: v.version })}</strong>
          <span className="c4-muted">
            {[v.at ? x.date(v.at) : '', v.by].filter(Boolean).join(' · ')}
          </span>
        </span>
        {v.reason ? <span>{x.d(v.reason)}</span> : null}
        {canRollback && i > 0 ? (
          <Button variant="tertiary" data-size="sm" onClick={() => onRollback(v)}>
            {x.t('cat4.rollbackTo')}
          </Button>
        ) : null}
      </li>
    ))}
  </ol>
);

const RailCard = ({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <section className="c4-rail-card" aria-label={title}>
    <div className="c4-rail-head">
      <h2 className="c4-rail-title">{title}</h2>
      {action}
    </div>
    {children}
  </section>
);

const accessText = (item: CatItem, x: Tx) =>
  item.sharing === 'selected' && item.sharedWith
    ? `${x.t('cat4.share_selected')}: ${item.sharedWith}`
    : x.t(`cat4.share_${item.sharing}`);

const AccessCard = ({ item, editable, x }: { item: CatItem; editable: boolean; x: Tx }) => {
  const { t } = x;
  const [draft, setDraft] = useState<{ sharing: Sharing; with: string } | undefined>();
  const [reason, setReason] = useState('');
  const save = () => {
    if (!draft) return;
    saveEdit(item, snapshotOf(item), reason.trim() || t('cat4.accessReason'));
    patch(item.key, { sharing: draft.sharing, sharedWith: draft.with });
    setDraft(undefined);
    setReason('');
  };
  return (
    <RailCard
      title={t('cat4.access')}
      action={
        editable && !draft ? (
          <Button
            variant="tertiary"
            data-size="sm"
            aria-label={t('cat4.editSection', { section: t('cat4.access') })}
            onClick={() => setDraft({ sharing: item.sharing, with: item.sharedWith ?? '' })}
          >
            {t('cat4.edit')}
          </Button>
        ) : null
      }
    >
      {draft ? (
        <fieldset className="c4-radios c4-col">
          <legend className="visually-hidden">{t('cat4.access')}</legend>
          {(['us', 'selected', 'all'] as Sharing[]).map((v) => (
            <Radio
              key={v}
              name={`c4-share-${item.key}`}
              value={v}
              data-size="sm"
              label={t(`cat4.share_${v}`)}
              checked={draft.sharing === v}
              onChange={() => setDraft({ ...draft, sharing: v })}
            />
          ))}
          {draft.sharing === 'selected' ? (
            <Textfield
              data-size="sm"
              label={t('cat4.sharedWith')}
              value={draft.with}
              onChange={(e) => setDraft({ ...draft, with: e.target.value })}
            />
          ) : null}
          <Textfield
            data-size="sm"
            label={t('cat4.editReason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="c4-actions">
            <Button
              data-size="sm"
              disabled={draft.sharing === item.sharing && draft.with === (item.sharedWith ?? '')}
              onClick={save}
            >
              {t('cat4.saveVersion')}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={() => setDraft(undefined)}>
              {t('cat4.cancel')}
            </Button>
          </div>
        </fieldset>
      ) : (
        <Paragraph data-size="sm">{accessText(item, x)}</Paragraph>
      )}
    </RailCard>
  );
};

export const Detail = ({
  item,
  items,
  edit,
  service,
  onUse,
}: {
  item: CatItem;
  items: CatItem[];
  edit: boolean;
  service?: string | undefined;
  onUse: (i: CatItem) => void;
}) => {
  const x = useTx();
  const { t, d } = x;
  const env = useCatalogueEnv();
  const proto = env.proto;
  const store = useTechniqueState();
  const own = item.owner === 'own';
  const full = proto ? withExtras(item) : item;
  const [stepEditing, setStepEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [allHistory, setAllHistory] = useState(false);
  const [failed, setFailed] = useState(false);
  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const setupRef = useRef<HTMLDivElement>(null);
  const status = statusOf(items, item);
  const update = resolveUpdate(items, item);
  const technique = proto && item.route === 'technique' ? techniqueById(store, item.id) : undefined;
  const stepDef = proto && item.route === 'stepdef' ? stepDefById(store, item.id) : undefined;
  const source = item.basedOn ? items.find((i) => i.key === item.basedOn?.key) : undefined;
  const specs = sectionsFor(full, proto);
  const blockRights = useBlockRights();
  const changesBlock = !!item.ref && blockRights.canChange(item.ref.kind);
  const versions = useRealVersions(item);
  const real = useRealBlock(item);
  const shownVersions = versions ? [...versions].reverse() : [];
  const save: SaveSection | undefined = proto
    ? own
      ? protoSave(item)
      : undefined
    : changesBlock
      ? realSave(env, item)
      : undefined;
  const editsCollection = useEditsCollection(item);
  const canDelete = own && !item.usedIn.length && (proto || editsCollection);
  const canTry = proto
    ? item.kind !== 'design'
    : item.kind === 'model' || item.kind === 'knowledge';
  const markDirty = useCallback(
    (id: string, on: boolean) => setDirty((v) => (!!v[id] === on ? v : { ...v, [id]: on })),
    [],
  );
  const markSettingsDirty = useCallback((on: boolean) => markDirty('settings', on), [markDirty]);
  const dirtyTitles = specs.filter((sp) => dirty[sp.id]).map((sp) => d(sp.title));
  const doRollback = (v: Version) => {
    const reason = t('cat4.rolledBack', { version: v.version });
    if (technique) void rollbackTechnique(item.id, v.version, reason).catch(() => setFailed(true));
    else rollback(item, v, reason);
  };

  const remove = async () => {
    setFailed(false);
    try {
      if (technique) await removeTechnique(item.id, t('cat4.deleteReason'));
      else if (stepDef) removeStepDef(item.id);
      else removeItem(item.key);
      window.location.hash = '#/building-blocks?view=all';
    } catch {
      setFailed(true);
    }
  };
  const adopt = async () => {
    const name = d(source?.name ?? item.basedOn?.name ?? item.name);
    const reason = t('cat4.adoptReason', { version: update ?? 0, name });
    setFailed(false);
    try {
      if (!proto && item.ref) {
        await env.api.buildingBlocks.adopt(env.tenant, item.ref, reason);
        env.reload();
      } else if (technique) await adoptOrigin(item.id, reason);
      else adoptUpdate(item, update ?? item.version, reason);
    } catch {
      setFailed(true);
    }
  };

  const more = [
    ...(proto
      ? [
          {
            label: t('cat4.copy'),
            onClick: () =>
              void copyItem(item, x, service).then(
                (href) => {
                  if (href) window.location.hash = href;
                },
                () => setFailed(true),
              ),
          },
        ]
      : []),
    ...(proto && own && (technique || stepDef || item.kind === 'design')
      ? [
          {
            label: item.kind === 'design' ? t('cat4.editInUtforming') : t('cat4.edit'),
            onClick: () => {
              if (item.kind === 'design') window.location.hash = '#/design';
              else if (stepDef) setStepEditing(true);
              else setupRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
            },
          },
        ]
      : []),
    ...(canDelete
      ? [{ label: t('cat4.delete'), onClick: () => setConfirmDelete(true), danger: true }]
      : []),
  ];

  const card = (sp: (typeof specs)[number]) => (
    <EditSection
      key={sp.id}
      spec={sp}
      item={full}
      x={x}
      onDirty={markDirty}
      onSave={save}
      startOpen={edit && !!save && sp.id === specs[0]?.id}
      editor={
        editsCollection && sp.id === 'settings'
          ? (close) => <CollectionEditor item={item} onDone={close} onDirty={markSettingsDirty} />
          : undefined
      }
    />
  );
  const ingestion = specs.find((sp) => sp.special === 'sources');
  const leadSpec = specs.find((sp) => sp.special === 'text' || sp.special === 'cases');
  const settingCards = specs.filter((sp) => !leadSpecials.has(sp.special ?? ''));

  return (
    <article className="c4-detail">
      <nav className="c4-crumbs" aria-label={t('cat4.title')}>
        <Link href="#/building-blocks?view=all">{t('cat4.title')}</Link>
        <span aria-hidden>/</span>
        <Link href={`#/building-blocks?view=all&type=${item.kind}`}>
          {t(`cat4.kind_${item.kind}`)}
        </Link>
      </nav>
      <header className="c4-dhead">
        <KindIcon item={item} size={28} />
        <div className="c4-dhead-main">
          <div className="c4-dhead-kicker">
            <span>{t(item.sub === 'step' ? 'cat4.sub_step' : `cat4.kindOne_${item.kind}`)}</span>
            <span aria-hidden>·</span>
            <Tag data-size="sm" data-color={own ? 'accent' : 'neutral'}>
              {own ? t('cat4.ownBadge') : item.ownerName}
            </Tag>
            <StatusTag status={status} x={x} />
          </div>
          <Heading level={1} data-size="md">
            {d(item.name)}
          </Heading>
          {item.line ? <Paragraph className="c4-dhead-line">{d(item.line)}</Paragraph> : null}
          <ul className="c4-facts-row">
            {factsOf(full, x, proto, technique?.steps.length).map((f) => (
              <li key={f}>{f}</li>
            ))}
            {item.basedOn ? (
              <li>
                {t('cat4.basedOn', { name: d(item.basedOn.name), version: item.basedOn.version })}
              </li>
            ) : null}
          </ul>
        </div>
        <div className="c4-dhead-actions">
          <PrimaryAction item={item} x={x} onUse={onUse} primary />
          {canTry ? (
            <Button
              variant="secondary"
              data-size="sm"
              onClick={() =>
                (window.location.hash = `#/playground?item=${encodeURIComponent(item.key)}`)
              }
            >
              {t('cat4.try')}
            </Button>
          ) : null}
          <BlockHeadActions real={real} x={x} />
          <MoreMenu label={t('cat4.more', { name: d(item.name) })} items={more} />
        </div>
      </header>

      {dirtyTitles.length ? (
        <Alert data-color="warning" data-size="sm" role="status">
          {t('cat4.unsaved', { sections: dirtyTitles.join(', ') })}
        </Alert>
      ) : null}
      {failed ? (
        <Alert data-color="danger" data-size="sm">
          {t('cat4.actionFailed')}
        </Alert>
      ) : null}
      {confirmDelete && editsCollection ? (
        <DeleteCollection item={item} onClose={() => setConfirmDelete(false)} />
      ) : confirmDelete ? (
        <Alert data-color="danger" data-size="sm">
          <Paragraph data-size="sm">{t('cat4.deleteConfirm', { name: d(item.name) })}</Paragraph>
          <div className="c4-actions">
            <Button data-color="danger" data-size="sm" onClick={() => void remove()}>
              {t('cat4.delete')}
            </Button>
            <Button variant="tertiary" data-size="sm" onClick={() => setConfirmDelete(false)}>
              {t('cat4.cancel')}
            </Button>
          </div>
        </Alert>
      ) : null}

      <div className="c4-layout">
        <div className="c4-main" ref={setupRef}>
          {technique ? (
            <TechniqueEditor
              key={technique.id}
              technique={technique}
              mode={own ? 'edit' : 'view'}
              title={t('cat4.outline')}
              framed
            />
          ) : null}
          {stepDef ? (
            <section className="c4-card2">
              <div className="c4-card2-head">
                <h2>{t('cat4.setup')}</h2>
              </div>
              <div className="c4-col">
                <StepDefBody def={stepDef} />
              </div>
            </section>
          ) : null}
          {item.kind === 'knowledge' ? (
            proto ? (
              <>
                <DocsArea item={full} own={own} x={x} />
                <div className="c4-pair">
                  <RunsProto item={full} own={own} x={x} />
                  {ingestion ? card(ingestion) : null}
                </div>
              </>
            ) : (
              <>
                <DocsReal item={item} own={own} x={x} />
                <RunsReal item={item} own={own} x={x} />
                <CollectionLicence item={item} />
              </>
            )
          ) : null}
          {item.kind === 'tool' && proto ? <OpsTable item={full} own={own} x={x} /> : null}
          <ToolConnectionCard real={real} x={x} />
          {item.kind === 'model' ? (
            proto ? (
              <ModelTry item={full} x={x} />
            ) : (
              <ModelTryReal item={item} x={x} />
            )
          ) : null}
          {item.kind === 'instruction' && !proto ? (
            <section className="c4-card2">
              <div className="c4-card2-head">
                <h2>{t('cat4.instructionText')}</h2>
                <Link href={`#/skills?id=${encodeURIComponent(item.id)}`}>
                  {t('cat4.openInstruction')}
                </Link>
              </div>
            </section>
          ) : null}
          {leadSpec ? card(leadSpec) : null}
          {technique || stepDef || !settingCards.length ? null : (
            <div className="c4-cards">{settingCards.map(card)}</div>
          )}
        </div>

        <aside className="c4-rail" aria-label={t('cat4.railLabel')}>
          {update ? (
            <RailCard title={t('cat4.status')}>
              <Paragraph data-size="sm">
                {t('cat4.status_update')}: {t('cat4.versionShort', { version: update })}
              </Paragraph>
              {(proto ? own : changesBlock) ? (
                <Button data-size="sm" variant="secondary" onClick={() => void adopt()}>
                  {t('cat4.adoptUpdate')}
                </Button>
              ) : null}
            </RailCard>
          ) : null}
          <RailCard title={t('cat4.usedIn')}>
            {item.usedIn.length ? (
              <ul className="c4-rail-list">
                {item.usedIn.map((u) => (
                  <li key={u.id}>
                    <Link href={u.href}>{d(u.name)}</Link>
                    <span className="c4-muted">{t(`cat4.usedAs_${item.kind}`)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <Paragraph data-size="sm" className="c4-muted">
                {t('cat4.notInUse')}
              </Paragraph>
            )}
          </RailCard>
          {shownVersions.length ? (
            <RailCard
              title={t('cat4.history')}
              action={
                shownVersions.length > 3 || (proto && own && shownVersions.length > 1) ? (
                  <Button variant="tertiary" data-size="sm" onClick={() => setAllHistory(true)}>
                    {t('cat4.seeHistory')}
                  </Button>
                ) : null
              }
            >
              <HistoryList
                versions={shownVersions.slice(0, 3)}
                canRollback={false}
                x={x}
                onRollback={doRollback}
              />
            </RailCard>
          ) : null}
          {real.block?.scores.length ? (
            <RailCard title={t('cat4.kind_testset')}>
              <TestSetList block={real.block} item={item} x={x} />
            </RailCard>
          ) : null}
          <AccessCard item={item} editable={proto && own} x={x} />
        </aside>
      </div>

      {allHistory ? (
        <Dialog
          open
          modal
          closeButton={t('cat4.close')}
          onClose={() => setAllHistory(false)}
          aria-labelledby="c4-hist-h"
        >
          <div className="c4-col">
            <Heading level={2} data-size="xs" id="c4-hist-h">
              {t('cat4.history')}
            </Heading>
            <HistoryList
              versions={shownVersions}
              canRollback={proto && own}
              x={x}
              onRollback={doRollback}
            />
          </div>
        </Dialog>
      ) : null}
      {stepEditing && stepDef ? (
        <StepDialog
          editing={stepDef}
          onClose={() => setStepEditing(false)}
          onSaved={() => setStepEditing(false)}
        />
      ) : null}
    </article>
  );
};

export { itemHref };
