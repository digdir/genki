import { Button, Details, Heading, Paragraph, Tag } from '@digdir/designsystemet-react';
import { useLocale } from '@genai/i18n/react';
import { useState, type ReactNode } from 'react';
import type { BlockVersion } from '../../api/building-blocks';
import { useAsync } from '../../hooks';
import { useT, type PlainKey, type T } from '../../i18n';
import type { ScreenProps } from '../../screen';
import { useRights } from '../../Shell';
import { EmptyState } from '../../states';
import type { Residency } from '../../types';
import type { JsonSchema } from '../../data/step-blocks';
import { BuildingBlocks } from '../BuildingBlocks';
import { stepFlowHref } from '../buildingblocks/block-types';
import type { CatalogueData } from './CatalogueV3';
import { originText, usableInService } from './CatalogueOverview';
import { entryHref, filtersFromQuery, groupNames, queryOf, type Entry } from './entries';
import { NewServiceFromRecipe } from './NewServiceFromRecipe';
import { OptionsTable } from './options';
import type { RailState } from './Rail';
import { TypeTile } from './TypeTile';

const locationKeys: Record<Residency, PlainKey> = {
  norway: 'catalogue.dataNorway',
  eu: 'catalogue.dataEu',
  global: 'catalogue.dataGlobal',
};

const kindNames: Record<Entry['kind'], PlainKey> = {
  recipe: 'catalogue.kindRecipe',
  step: 'catalogue.kindStep',
  model: 'catalogue.kindModel',
  tool: 'catalogue.kindTool',
  dataset: 'catalogue.kindDataset',
  search_engine: 'catalogue.kindSearchEngine',
  skill: 'catalogue.kindSkill',
  guardrail: 'catalogue.kindGuardrail',
  judge: 'catalogue.kindJudge',
  extension_point: 'catalogue.kindStep',
  step_flow: 'catalogue.kindRecipe',
  shared_service: 'catalogue.kindTool',
};

type Localized = { nb?: string; en?: string };

const labelOf = (schema: unknown, locale: 'nb' | 'en', fallback: string) => {
  const label = (schema as { 'x-label'?: Localized } | undefined)?.['x-label'];
  return label?.[locale] ?? fallback;
};

const Facts = ({ entry }: { entry: Entry }) => {
  const t = useT();
  const rows: [string, ReactNode][] = [[t('catalogue.factType'), t(kindNames[entry.kind])]];
  rows.push([t('catalogue.factFrom'), entry.originName]);
  const location = entry.item?.dataLocation;
  if (location) rows.push([t('catalogue.factData'), t(locationKeys[location])]);
  const hosts = (entry.item?.permissions ?? []).filter((p) => p.type === 'network');
  if (hosts.length) rows.push([t('catalogue.factReaches'), hosts.map((h) => h.value).join(', ')]);
  if (entry.steps) rows.push([t('catalogue.factSteps'), String(entry.steps.length)]);
  return (
    <section className="cat-facts" aria-labelledby="cat-facts-h">
      <Heading level={2} data-size="2xs" id="cat-facts-h">
        {t('catalogue.facts')}
      </Heading>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <Details className="cat-facts-more">
        <Details.Summary>{t('catalogue.advanced')}</Details.Summary>
        <Details.Content>
          <dl>
            <div>
              <dt>{t('catalogue.factId')}</dt>
              <dd>
                <code>{entry.id}</code>
              </dd>
            </div>
            {entry.version ? (
              <div>
                <dt>{t('catalogue.factVersion')}</dt>
                <dd>{entry.version}</dd>
              </div>
            ) : null}
          </dl>
          {entry.item ? (
            <a className="cat-facts-advanced" href={`${entryHref(entry)}?advanced=1`}>
              {t('catalogue.technicalView')} ›
            </a>
          ) : null}
        </Details.Content>
      </Details>
    </section>
  );
};

const useValueText = () => {
  const t = useT();
  return (value: unknown) =>
    typeof value === 'boolean'
      ? t(value ? 'catalogue.valueYes' : 'catalogue.valueNo')
      : (typeof value === 'string' && value !== '') || typeof value === 'number'
        ? String(value)
        : undefined;
};

const Phases = ({ entry, data }: { entry: Entry; data: CatalogueData }) => {
  const t = useT();
  const { locale } = useLocale();
  const valueText = useValueText();
  const recipeSteps = entry.recipe?.steps ?? [];
  return (
    <ol className="cat-phases">
      {recipeSteps.map((s, i) => {
        const ref = typeof s.block === 'string' ? s.block : undefined;
        const block = data.steps.find((b) => b.ref === ref);
        const set = (s.params ?? {}) as Record<string, unknown>;
        const choices = Object.entries(block?.params.properties ?? {}).flatMap(([key, schema]) => {
          const value = valueText(set[key]);
          return value === undefined ? [] : [`${labelOf(schema, locale, key)}: ${value}`];
        });
        return (
          <li key={String(s.id ?? i)}>
            <Details>
              <Details.Summary>
                <span className="cat-phase-number">{i + 1}</span>
                {block?.title[locale] ?? entry.steps?.[i]}
              </Details.Summary>
              <Details.Content>
                <dl className="cat-phase-facts">
                  {block ? (
                    <div>
                      <dt>{t('catalogue.whatItDoes')}</dt>
                      <dd>{block.summary[locale]}</dd>
                    </div>
                  ) : null}
                  {choices.length ? (
                    <div>
                      <dt>{t('catalogue.phaseChoices')}</dt>
                      <dd>{choices.join(' · ')}</dd>
                    </div>
                  ) : null}
                  {block ? (
                    <div>
                      <dt>{t('catalogue.phaseStep')}</dt>
                      <dd>
                        <a href={entryHref({ kind: 'step', id: block.ref })}>
                          {t('catalogue.phaseOpenStep', { name: block.title[locale] })}
                        </a>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </Details.Content>
            </Details>
          </li>
        );
      })}
    </ol>
  );
};

const About = ({ entry, data }: { entry: Entry; data: CatalogueData }) => {
  const t = useT();
  const { locale } = useLocale();
  return (
    <div className="cat-about">
      <section className="stack-xs">
        <Heading level={2} data-size="xs">
          {t('catalogue.whatItDoes')}
        </Heading>
        <Paragraph>
          {entry.recipe?.summary[locale] ?? entry.step?.summary[locale] ?? entry.item?.description}
        </Paragraph>
        {entry.item?.policyBlock ? (
          <Paragraph data-size="sm">{entry.item.policyBlock.text}</Paragraph>
        ) : null}
      </section>
      {entry.item?.capabilities.length ? (
        <section className="stack-xs">
          <Heading level={2} data-size="xs">
            {t('catalogue.canDo')}
          </Heading>
          <ul>
            {entry.item.capabilities.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {entry.recipe?.steps.length ? (
        <section className="stack-xs">
          <Heading level={2} data-size="xs">
            {t('catalogue.howItWorks')}
          </Heading>
          <Phases entry={entry} data={data} />
        </section>
      ) : null}
      {entry.recipe ? (
        <section className="stack-xs">
          <Heading level={2} data-size="xs">
            {t('catalogue.recipeSettings')}
          </Heading>
          <OptionsTable
            schema={entry.recipe.settings as JsonSchema}
            caption={t('catalogue.recipeSettings')}
            where={t('catalogue.settingsWhere')}
            empty={t('catalogue.noSettings')}
          />
        </section>
      ) : null}
      {entry.step ? (
        <section className="stack-xs">
          <Heading level={2} data-size="xs">
            {t('catalogue.choices')}
          </Heading>
          <OptionsTable
            schema={entry.step.params}
            caption={t('catalogue.choices')}
            where={t('catalogue.optionsWhere')}
            empty={t('catalogue.noChoices')}
          />
        </section>
      ) : null}
    </div>
  );
};

const ServiceLinks = ({ services }: { services: Entry['usedBy'] }) => (
  <ul className="cat-used">
    {services.map((s) => (
      <li key={s.id}>
        <a href={`#/services/${encodeURIComponent(s.id)}/setup`}>{s.name}</a>
      </li>
    ))}
  </ul>
);

const InRecipes = ({
  entry,
  data,
  onAdd,
}: {
  entry: Entry;
  data: CatalogueData;
  onAdd: () => void;
}) => {
  const t = useT();
  const recipes = recipesUsing(entry, data);
  const services = [...new Map(recipes.flatMap((r) => r.usedBy).map((s) => [s.id, s])).values()];
  return (
    <section className="stack-xs" id="cat-in-recipes">
      <Heading level={2} data-size="2xs">
        {t('catalogue.inRecipes')}
      </Heading>
      {recipes.length ? (
        <>
          <ul className="cat-used">
            {recipes.map((r) => (
              <li key={r.id}>
                <a href={entryHref(r)}>{r.name}</a>
              </li>
            ))}
          </ul>
          {services.length ? (
            <>
              <Paragraph data-size="sm" className="cat-meta">
                {t('catalogue.viaServices')}
              </Paragraph>
              <ServiceLinks services={services} />
            </>
          ) : null}
        </>
      ) : (
        <div className="cat-empty">
          <Paragraph data-size="sm">{t('catalogue.inNoRecipes')}</Paragraph>
          <Button variant="secondary" data-size="sm" onClick={onAdd}>
            {t('catalogue.useInRecipe')}
          </Button>
        </div>
      )}
    </section>
  );
};

const InServices = ({ entry, onUse }: { entry: Entry; onUse: (() => void) | undefined }) => {
  const t = useT();
  return (
    <section className="stack-xs">
      <Heading level={2} data-size="2xs">
        {t('catalogue.usedInTitle', { count: entry.usedBy.length })}
      </Heading>
      {entry.usedBy.length ? (
        <ServiceLinks services={entry.usedBy} />
      ) : (
        <div className="cat-empty">
          <Paragraph data-size="sm">{t('catalogue.usedInNone')}</Paragraph>
          {onUse ? (
            <Button variant="secondary" data-size="sm" onClick={onUse}>
              {t('catalogue.useInService')}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
};

const recipesUsing = (entry: Entry, data: CatalogueData) =>
  data.entries.filter((e) => e.recipe?.steps.some((s) => s.block === entry.id));

const Editions = ({
  api,
  tenant,
  entry,
}: Pick<ScreenProps, 'api' | 'tenant'> & { entry: Entry }) => {
  const t = useT();
  const kind = entry.kind === 'recipe' ? 'step_flow' : entry.kind;
  const [state] = useAsync(
    (signal) =>
      kind === 'step'
        ? Promise.resolve<BlockVersion[]>([])
        : api.buildingBlocks
            .versions(tenant, { kind, id: entry.id }, signal)
            .catch((): BlockVersion[] => []),
    [api, tenant, kind, entry.id],
  );
  const versions =
    state.status === 'ready' ? state.data.filter((v) => v.source === 'publisher') : [];
  if (versions.length === 0) return null;
  return (
    <section className="stack-xs">
      <Heading level={2} data-size="2xs">
        {t('catalogue.editionsTitle')}
      </Heading>
      <ul className="cat-used">
        {[...versions].reverse().map((v) => (
          <li key={v.version}>
            <strong>{t('catalogue.edition', { version: v.version })}</strong>
            {v.at ? <span className="cat-meta"> {v.at.slice(0, 10)}</span> : null}
            {v.reason ? <span className="cat-meta"> · {v.reason}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
};

const editHref = (entry: Entry) => {
  if (entry.origin !== 'own') return undefined;
  if (entry.recipe) return stepFlowHref(entry.id);
  return entry.item ? `${entryHref(entry)}?advanced=1` : undefined;
};

const ownership = (t: T, entry: Entry) => {
  if (entry.origin === 'own') return t('catalogue.ownEditable');
  if (entry.step) return t('catalogue.readOnlyStep');
  if (entry.recipe) return t('catalogue.readOnlyRecipe');
  return t('catalogue.readOnly');
};

export const EntryDetail = (
  props: ScreenProps & {
    entry: Entry | undefined;
    data: CatalogueData;
    advanced: boolean;
    onUse: (e: Entry, existing?: boolean) => void;
    onRail: (state: RailState) => void;
  },
) => {
  const { api, tenant, entry, data, advanced, onUse, onRail, route } = props;
  const t = useT();
  const { has } = useRights();
  const [starting, setStarting] = useState(false);
  if (!entry)
    return (
      <div className="stack">
        <a href="#/building-blocks">{t('catalogue.title')}</a>
        <EmptyState title={t('catalogue.notFound')} />
      </div>
    );
  if (advanced && entry.item) return <BuildingBlocks {...props} />;
  const filters = filtersFromQuery(route.query);
  const forService = entry.recipe ? filters.service : undefined;
  const back = queryOf({ ...filters, group: entry.group });
  const canWrite = has('manage-services');
  const usable = usableInService(entry);
  const edit = editHref(entry);
  const addStep = () => onRail({ kind: 'addStep', entry });
  return (
    <div className="cat-detail">
      <div className="cat-detail-head">
        <TypeTile group={entry.group} />
        <div className="cat-detail-title">
          <nav aria-label={t('components.breadcrumbs')} className="cat-crumbs">
            <a href="#/building-blocks">{t('catalogue.title')}</a> ›{' '}
            <a href={back}>{t(groupNames[entry.group])}</a>
          </nav>
          <div className="cat-detail-name">
            <Heading level={1} data-size="md">
              {entry.name}
            </Heading>
            {entry.recommended ? (
              <Tag data-size="sm" data-color="success">
                {t('catalogue.recommended')}
              </Tag>
            ) : null}
          </div>
        </div>
        <div className="cat-detail-actions">
          {forService ? (
            <Button onClick={() => onUse(entry, true)}>{t('catalogue.chooseForService')}</Button>
          ) : (
            <>
              {entry.step ? <Button onClick={addStep}>{t('catalogue.useInRecipe')}</Button> : null}
              {entry.recipe && canWrite ? (
                <Button onClick={() => setStarting(true)}>{t('catalogue.newFromRecipe')}</Button>
              ) : null}
              {usable ? (
                <Button
                  variant={entry.recipe ? 'secondary' : 'primary'}
                  onClick={() => onUse(entry, true)}
                >
                  {t('catalogue.useInService')}
                </Button>
              ) : null}
              {entry.recipe && entry.origin !== 'own' && canWrite ? (
                <Button variant="secondary" onClick={() => onRail({ kind: 'copy', entry })}>
                  {t('catalogue.makeCopy')}
                </Button>
              ) : null}
              {edit && canWrite ? (
                <Button asChild variant="secondary">
                  <a href={edit}>{t('catalogue.edit')}</a>
                </Button>
              ) : null}
              {entry.kind === 'model' && entry.tag !== 'notAllowed' ? (
                <Button asChild variant="tertiary">
                  <a href="#/playground">{t('catalogue.tryInPlayground')}</a>
                </Button>
              ) : null}
            </>
          )}
        </div>
      </div>
      <Paragraph className="cat-lead">
        {originText(t, entry)}. {ownership(t, entry)}
      </Paragraph>
      {starting && entry.recipe ? (
        <NewServiceFromRecipe
          api={api}
          tenant={tenant}
          recipe={entry.recipe}
          name={entry.name}
          onCancel={() => setStarting(false)}
        />
      ) : null}
      <div className="cat-detail-body">
        <div className="cat-detail-main">
          <About entry={entry} data={data} />
        </div>
        <aside className="cat-detail-side" aria-label={t('catalogue.aboutSide')}>
          <Facts entry={entry} />
          {entry.step ? (
            <InRecipes entry={entry} data={data} onAdd={addStep} />
          ) : (
            <>
              <InServices
                entry={entry}
                onUse={usable && !forService ? () => onUse(entry, true) : undefined}
              />
              <Editions api={api} tenant={tenant} entry={entry} />
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
