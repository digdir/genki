import {
  Alert,
  Button,
  Checkbox,
  Field,
  Heading,
  Input,
  Label,
  Switch,
  Tag,
} from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { useId } from 'react';
import { useT, type PlainKey } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { useAsync } from '../../hooks';
import { useRights } from '../../Shell';
import { servicePath } from '../service/sections';
import { pickableServices } from './test-edition';
import type { CatalogueData } from './CatalogueV3';
import {
  countsByGroup,
  entryHref,
  filtersFromQuery,
  groupNames,
  groups,
  matches,
  origins,
  queryOf,
  rowsAbove,
  tagTexts,
  type Entry,
  type Filters,
  type Group,
  type Origin,
} from './entries';
import { TypeTile } from './TypeTile';

const originNames: Record<Origin, PlainKey> = {
  digdir: 'catalogue.fromDigdir',
  own: 'catalogue.fromUs',
  other: 'catalogue.fromOthers',
};

const sectionTitles: Partial<Record<Group, PlainKey>> = { recipe: 'catalogue.startFromRecipe' };

export const usableInService = (e: Entry) =>
  ['recipe', 'model', 'tool', 'dataset', 'skill'].includes(e.kind) && e.tag !== 'notAllowed';

export const originText = (t: ReturnType<typeof useT>, e: Entry) =>
  e.origin === 'own' ? t('catalogue.byUs') : t('catalogue.by', { name: e.originName });

const EntryTag = ({ entry }: { entry: Entry }) => {
  const t = useT();
  if (entry.recommended)
    return (
      <Tag data-size="sm" data-color="success">
        {t('catalogue.recommended')}
      </Tag>
    );
  if (entry.tag)
    return (
      <Tag data-size="sm" data-color={tagTexts[entry.tag].color}>
        {t(tagTexts[entry.tag].label)}
      </Tag>
    );
  if (entry.usedBy.length > 0)
    return (
      <Tag data-size="sm" data-color="neutral">
        {t('catalogue.usedIn', { count: entry.usedBy.length })}
      </Tag>
    );
  return null;
};

const UseButton = ({
  entry,
  onUse,
  service,
}: {
  entry: Entry;
  onUse: (e: Entry) => void;
  service: string | undefined;
}) => {
  const t = useT();
  if (!usableInService(entry)) return null;
  if (service && entry.recipe)
    return (
      <Button
        variant="secondary"
        data-size="sm"
        aria-label={t('catalogue.chooseLabel', { name: entry.name })}
        onClick={() => onUse(entry)}
      >
        {t('catalogue.choose')}
      </Button>
    );
  return (
    <Button
      variant="secondary"
      data-size="sm"
      aria-label={t('catalogue.useLabel', { name: entry.name })}
      onClick={() => onUse(entry)}
    >
      {entry.kind === 'recipe' ? t('catalogue.use') : t('catalogue.useInService')}
    </Button>
  );
};

const Card = ({
  entry,
  onUse,
  service,
}: {
  entry: Entry;
  onUse: (e: Entry) => void;
  service: string | undefined;
}) => {
  const t = useT();
  return (
    <li
      className={
        entry.origin === 'own' && entry.kind === 'recipe' ? 'cat-card cat-card-own' : 'cat-card'
      }
    >
      <div className="cat-card-top">
        <TypeTile group={entry.group} />
        <EntryTag entry={entry} />
      </div>
      <h3 className="cat-card-name">
        <a href={entryHref(entry, entry.recipe ? service : undefined)}>{entry.name}</a>
      </h3>
      <p className="cat-card-line">{entry.line}</p>
      {entry.steps?.length ? <p className="cat-steps">{entry.steps.join(' · ')}</p> : null}
      <div className="cat-card-foot">
        <span className="cat-meta">{originText(t, entry)}</span>
        <UseButton entry={entry} onUse={onUse} service={service} />
      </div>
    </li>
  );
};

const Rows = ({ entries, onUse }: { entries: Entry[]; onUse: (e: Entry) => void }) => {
  const t = useT();
  const { locale } = useLocale();
  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name, locale));
  const marked = entries.some((e) => e.tag || e.usedBy.length > 0);
  const usable = entries.some(usableInService);
  return (
    <table className="cat-rows">
      <thead>
        <tr>
          <th scope="col">
            <span className="visually-hidden">{t('catalogue.colType')}</span>
          </th>
          <th scope="col">{t('catalogue.colName')}</th>
          <th scope="col">{t('catalogue.colWhat')}</th>
          <th scope="col">{t('catalogue.colFrom')}</th>
          {marked ? <th scope="col">{t('catalogue.colMark')}</th> : null}
          {usable ? (
            <th scope="col">
              <span className="visually-hidden">{t('catalogue.colAction')}</span>
            </th>
          ) : null}
        </tr>
      </thead>
      <tbody>
        {sorted.map((e) => (
          <tr key={`${e.kind}:${e.id}`}>
            <td>
              <TypeTile group={e.group} small />
            </td>
            <td>
              <a className="cat-row-name" href={entryHref(e)}>
                {e.name}
              </a>
            </td>
            <td>{e.line}</td>
            <td className="cat-meta">{originText(t, e)}</td>
            {marked ? (
              <td>
                <EntryTag entry={e} />
              </td>
            ) : null}
            {usable ? (
              <td className="cat-row-action">
                {usableInService(e) ? (
                  <Button
                    variant="tertiary"
                    data-size="sm"
                    aria-label={t('catalogue.useLabel', { name: e.name })}
                    onClick={() => onUse(e)}
                  >
                    {e.kind === 'recipe' ? t('catalogue.use') : t('catalogue.useInService')}
                  </Button>
                ) : null}
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
};

const Section = ({
  group,
  entries,
  limit,
  filters,
  onUse,
}: {
  group: Group;
  entries: Entry[];
  limit?: number;
  filters: Filters;
  onUse: (e: Entry) => void;
}) => {
  const t = useT();
  const id = useId();
  const { has } = useRights();
  const shown = limit ? entries.slice(0, limit) : entries;
  return (
    <section aria-labelledby={id} className="cat-section">
      <div className="cat-section-head">
        <Heading level={2} data-size="sm" id={id}>
          {t(sectionTitles[group] ?? groupNames[group])}
        </Heading>
        <div className="cat-section-links">
          {group === 'recipe' && has('manage-services') ? (
            <a href="#/building-blocks/technique/new">{t('catalogue.saveAsRecipe')}</a>
          ) : null}
          {group === 'tool' && has('register-building-blocks') ? (
            <a href="#/building-blocks/new">{t('catalogue.connectTool')}</a>
          ) : null}
          {limit && entries.length > limit ? (
            <a href={queryOf({ ...filters, group })}>
              {t('catalogue.allOf', {
                count: entries.length,
                type: t(groupNames[group]).toLowerCase(),
              })}
            </a>
          ) : null}
        </div>
      </div>
      {!limit && entries.length > rowsAbove ? (
        <Rows entries={shown} onUse={onUse} />
      ) : (
        <ul className="cat-grid">
          {shown.map((e) => (
            <Card key={`${e.kind}:${e.id}`} entry={e} onUse={onUse} service={filters.service} />
          ))}
        </ul>
      )}
    </section>
  );
};

const homes: { href: string; label: PlainKey }[] = [
  { href: '#/developer/step-flows', label: 'catalogue.homeFlows' },
  { href: '#/datasets', label: 'catalogue.homeDatasets' },
  { href: '#/shared-services', label: 'catalogue.homeShared' },
  { href: '#/developer/hooks', label: 'catalogue.homeHooks' },
];

const OwnPlaces = () => {
  const t = useT();
  const id = useId();
  return (
    <section aria-labelledby={id} className="cat-homes">
      <Heading level={2} data-size="2xs" id={id}>
        {t('catalogue.ownPlaces')}
      </Heading>
      <ul>
        {homes.map((h) => (
          <li key={h.href}>
            <a href={h.href}>{t(h.label)}</a>
          </li>
        ))}
      </ul>
    </section>
  );
};

const ChoosingFor = ({
  api,
  tenant,
  service,
}: Pick<ScreenProps, 'api' | 'tenant'> & { service: string }) => {
  const t = useT();
  const [services] = useAsync((signal) => pickableServices(api, tenant, signal), [api, tenant]);
  const name =
    (services.status === 'ready' ? services.data.find((s) => s.id === service)?.name : undefined) ??
    service;
  return (
    <Alert data-color="info" data-size="sm" className="cat-choosing">
      {t('catalogue.choosingFor', { service: name })}{' '}
      <a href={`#${servicePath(service, 'setup')}`}>{t('catalogue.backToService')}</a>
    </Alert>
  );
};

export const CatalogueOverview = ({
  api,
  tenant,
  route,
  data,
  refreshing,
  onUse,
}: ScreenProps & { data: CatalogueData; refreshing: boolean; onUse: (e: Entry) => void }) => {
  const t = useT();
  const searchId = useId();
  const filters = filtersFromQuery(route.query);
  const set = (next: Partial<Filters>) => window.location.replace(queryOf({ ...filters, ...next }));
  const counts = countsByGroup(data.entries, filters);
  const total = groups.reduce((n, g) => n + counts[g], 0);
  const hits = data.entries.filter(
    (e) => matches(e, filters) && (!filters.group || e.group === filters.group),
  );
  const shownGroups = filters.group ? [filters.group] : groups.filter((g) => counts[g] > 0);
  const browsing = !filters.group && !filters.q.trim() && !filters.service;
  const toggleOrigin = (o: Origin) =>
    set({
      from: filters.from.includes(o)
        ? filters.from.filter((x) => x !== o)
        : origins.filter((x) => x === o || filters.from.includes(x)),
    });

  return (
    <div className="cat-overview" aria-busy={refreshing || undefined}>
      <div className="cat-head">
        <Heading level={1} data-size="lg">
          {t('catalogue.title')}
        </Heading>
        <form role="search" className="cat-search" onSubmit={(e) => e.preventDefault()}>
          <Field>
            <Label htmlFor={searchId} className="visually-hidden">
              {t('catalogue.search')}
            </Label>
            <Input
              id={searchId}
              type="search"
              placeholder={t('catalogue.search')}
              value={filters.q}
              onChange={(e) => set({ q: e.target.value })}
            />
          </Field>
        </form>
      </div>
      <div className="cat-filters">
        <div className="cat-chips" role="group" aria-label={t('catalogue.types')}>
          <button
            type="button"
            className="cat-chip"
            aria-pressed={!filters.group}
            onClick={() => set({ group: undefined })}
          >
            {t('catalogue.all')} <span className="cat-chip-count">{total}</span>
          </button>
          {groups.map((g) => (
            <button
              key={g}
              type="button"
              className="cat-chip"
              aria-pressed={filters.group === g}
              onClick={() => set({ group: filters.group === g ? undefined : g })}
            >
              {t(groupNames[g])} <span className="cat-chip-count">{counts[g]}</span>
            </button>
          ))}
        </div>
        <div className="cat-from">
          <fieldset className="cat-origin">
            <legend>{t('catalogue.from')}</legend>
            {origins.map((o) => (
              <Checkbox
                key={o}
                data-size="sm"
                label={t(originNames[o])}
                checked={filters.from.includes(o)}
                onChange={() => toggleOrigin(o)}
              />
            ))}
          </fieldset>
          <Switch
            data-size="sm"
            label={t('catalogue.onlyOurs')}
            checked={filters.mine}
            onChange={() => set({ mine: !filters.mine })}
          />
        </div>
      </div>
      {filters.service ? <ChoosingFor api={api} tenant={tenant} service={filters.service} /> : null}
      {data.partial ? <p className="cat-meta">{t('catalogue.partial')}</p> : null}
      <p className="visually-hidden" aria-live="polite">
        {t('catalogue.hits', { count: hits.length })}
      </p>
      {hits.length === 0 ? (
        <div className="cat-empty">
          <p>{t('catalogue.noHits')}</p>
          <Button
            variant="secondary"
            data-size="sm"
            onClick={() => window.location.replace('#/building-blocks')}
          >
            {t('catalogue.reset')}
          </Button>
        </div>
      ) : (
        shownGroups.map((g) => {
          const entries = hits.filter((e) => e.group === g);
          if (entries.length === 0) return null;
          return (
            <Section
              key={g}
              group={g}
              entries={entries}
              {...(browsing ? { limit: 4 } : {})}
              filters={filters}
              onUse={onUse}
            />
          );
        })
      )}
      {browsing ? <OwnPlaces /> : null}
    </div>
  );
};
