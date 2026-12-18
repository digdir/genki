import { Alert, Button, Details, Heading, Paragraph, Search } from '@digdir/designsystemet-react';
import { ChevronUpIcon, DatabaseIcon, PlusIcon, WrenchIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { tools as builtInTools } from '../../data/services';
import {
  datasetsOf,
  filterText,
  toolRefsOf,
  withDatasets,
  withTool,
} from '../../data/service-form';
import type { ServiceSpec } from '../../data/service-definition';
import { usePortalFormat } from '../../format';
import { useT } from '../../i18n';
import { platformToolBlock } from '../../data/platform-tools';
import { datasetName, platformToolReason } from '../services/SetupTab';
import { findWord, matchesWords, queryWords } from '../../word-search';
import { needsDataset } from '../service/publish';
import { useServiceV3, type DatasetOption, type ToolOption } from './context';
import { SetupRow, SetupSection } from './setup-parts';

export const integrationGroups = (tools: ToolOption[]) => {
  const groups = new Map<string, ToolOption[]>();
  for (const tool of tools) {
    const key = tool.connection ?? tool.name.split('.')[0] ?? tool.name;
    groups.set(key, [...(groups.get(key) ?? []), tool]);
  }
  return [...groups.entries()].map(([name, list]) => ({ name, tools: list }));
};

const firstSets = 5;

const Marked = ({ text, query }: { text: string; query: string }) => {
  const spans = queryWords(query)
    .flatMap((w) => findWord(w, text) ?? [])
    .sort((a, b) => a.at - b.at);
  const parts: ReactNode[] = [];
  let from = 0;
  for (const { at, end } of spans) {
    if (at < from) continue;
    parts.push(text.slice(from, at), <mark key={at}>{text.slice(at, end)}</mark>);
    from = end;
  }
  return (
    <span>
      {parts}
      {text.slice(from)}
    </span>
  );
};

/** The Katalog list for one section: document collections, or tools. */
const Picker = ({ kind }: { kind: 'knowledge' | 'tools' }) => {
  const t = useT();
  const format = usePortalFormat();
  const { definition, datasets = [], tools = [], patch } = useServiceV3();
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = useState<number>();
  const pickerId = useId();
  const chosenSets = new Set(datasetsOf(definition.spec).map((d) => d.dataset));
  const chosenTools = new Set(toolRefsOf(definition.spec));
  const hit = (...texts: string[]) => matchesWords(query, texts.join('\n'));
  const freeSets = kind === 'knowledge' ? datasets.filter((d) => !chosenSets.has(d.id)) : [];
  // A platform tool the strategy cannot call is not offered (#669).
  const blockOf = (x: ToolOption) =>
    x.platform ? platformToolBlock(x.platform, definition.spec) : undefined;
  const freeTools =
    kind === 'tools'
      ? tools.filter((x) => !chosenTools.has(x.ref) && blockOf(x) !== 'strategy')
      : [];
  const searching = query.trim() !== '';
  const [allSets, setAllSets] = useState(false);
  const sets = freeSets.filter((d) =>
    hit(d.name, d.description ?? '', d.shared ? (d.owner?.name ?? '') : ''),
  );
  const shownSets = searching || allSets ? sets : sets.slice(0, firstSets);
  const found = searching
    ? freeTools.filter((x) => !x.platform && hit(x.name, x.connection ?? '', x.description ?? ''))
    : [];
  const foundPlatform = freeTools.filter((x) => x.platform && hit(x.name, x.description ?? ''));
  useEffect(() => {
    if (refocus === undefined) return;
    const buttons = box.current?.querySelectorAll<HTMLButtonElement>('.v3-setup-catalog-add');
    const next = buttons?.[Math.min(refocus, buttons.length - 1)];
    (next ?? box.current?.querySelector<HTMLInputElement>('input'))?.focus();
    setRefocus(undefined);
  }, [refocus]);
  const setMeta = (d: DatasetOption) =>
    [
      d.shared && d.owner?.name ? d.owner.name : '',
      typeof d.documents === 'number' ? t('v3Setup.documents', { count: d.documents }) : '',
      d.updatedAt ? t('v3Setup.catalogUpdated', { date: format.date(d.updatedAt) }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  let index = 0;
  const add = (name: string, onAdd: () => void, reasonId?: string) => {
    const at = index++;
    return (
      <Button
        variant="tertiary"
        data-size="sm"
        className="v3-setup-catalog-add"
        aria-label={t('v3Setup.addLabel', { name })}
        aria-disabled={reasonId ? true : undefined}
        aria-describedby={reasonId}
        onClick={() => {
          if (reasonId) return;
          onAdd();
          setRefocus(at);
        }}
      >
        {t('v3Setup.add')}
      </Button>
    );
  };
  return (
    <div className="v3-setup-catalog" ref={box}>
      <Search data-size="sm">
        <Search.Input
          aria-label={t('v3Setup.searchCatalog')}
          placeholder={t('v3Setup.searchCatalog')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Search.Clear onClick={() => setQuery('')} />
      </Search>
      {freeSets.length + freeTools.length === 0 ? (
        <Paragraph data-size="sm">{t('v3Setup.nothingToAdd')}</Paragraph>
      ) : sets.length + found.length + foundPlatform.length === 0 ? (
        <Paragraph data-size="sm">{t('v3Setup.noHits')}</Paragraph>
      ) : null}
      {sets.length ? (
        <>
          <Group title={t('v3Setup.groupKnowledge')}>
            {shownSets.map((d) => (
              <li key={d.id}>
                <Icon icon={DatabaseIcon} size={18} />
                <span className="v3-setup-catalog-name">
                  <Marked text={d.name} query={query} />
                  {d.description ? (
                    <span className="v3-setup-row-meta v3-setup-catalog-about">
                      <Marked text={d.description} query={query} />
                    </span>
                  ) : null}
                  {setMeta(d) ? <span className="v3-setup-row-meta">{setMeta(d)}</span> : null}
                </span>
                {add(d.name, () =>
                  patch((cur) =>
                    withDatasets(cur.spec, [...datasetsOf(cur.spec), { dataset: d.id }]),
                  ),
                )}
              </li>
            ))}
          </Group>
          {shownSets.length < sets.length ? (
            <Button
              variant="tertiary"
              data-size="sm"
              className="align-start"
              onClick={() => setAllSets(true)}
            >
              {t('v3Setup.showAllSets', { count: sets.length })}
            </Button>
          ) : null}
        </>
      ) : null}
      {foundPlatform.length ? (
        <Group title={t('v3Setup.groupPlatformTools')}>
          {foundPlatform.map((x) => {
            const reasonId = blockOf(x) === 'dataset' ? `${pickerId}-${x.ref}` : undefined;
            return (
              <li key={x.ref}>
                <Icon icon={WrenchIcon} size={18} />
                <span className="v3-setup-catalog-name">
                  <span>{x.name}</span>
                  <span className="v3-setup-row-meta" id={reasonId}>
                    {reasonId ? t('v3Setup.platformToolNeedsDataset') : x.description}
                  </span>
                </span>
                {add(x.name, () => patch((cur) => withTool(cur.spec, x.ref, true)), reasonId)}
              </li>
            );
          })}
        </Group>
      ) : null}
      {found.length ? (
        <Group title={t('v3Setup.groupTools')}>
          {integrationGroups(found).map((group) => (
            <li key={group.name} className="v3-setup-catalog-integration">
              <Details data-size="sm">
                <Details.Summary>
                  {t('v3Setup.integrationTools', { name: group.name, count: group.tools.length })}
                </Details.Summary>
                <Details.Content>
                  <ul className="v3-setup-catalog-list">
                    {group.tools.map((x) => (
                      <li key={x.ref}>
                        <Icon icon={WrenchIcon} size={18} />
                        <span className="v3-setup-catalog-name">
                          <span>{x.name}</span>
                        </span>
                        {add(x.name, () => patch((cur) => withTool(cur.spec, x.ref, true)))}
                      </li>
                    ))}
                  </ul>
                </Details.Content>
              </Details>
            </li>
          ))}
        </Group>
      ) : null}
    </div>
  );
};

const RowsTitle = ({ children }: { children: ReactNode }) => (
  <Heading level={3} data-size="2xs" className="v3-setup-group-title">
    {children}
  </Heading>
);

const Group = ({ title, children }: { title: string; children: ReactNode }) => {
  const id = useId();
  return (
    <div className="v3-setup-group">
      <span className="v3-setup-group-title" id={id}>
        {title}
      </span>
      <ul className="v3-setup-catalog-list" aria-labelledby={id}>
        {children}
      </ul>
    </div>
  );
};

const RemoveButton = ({ name, onRemove }: { name: string; onRemove: () => void }) => {
  const t = useT();
  return (
    <Button
      variant="tertiary"
      data-size="sm"
      aria-label={t('v3Setup.removeLabel', { name })}
      onClick={onRemove}
    >
      {t('v3Setup.remove')}
    </Button>
  );
};

/** «Legg til fra Katalog», with the section's Katalog list under it. */
const AddFromCatalog = ({
  kind,
  startOpen,
}: {
  kind: 'knowledge' | 'tools';
  startOpen: boolean;
}) => {
  const t = useT();
  const { readOnly } = useServiceV3();
  const [adding, setAdding] = useState(startOpen);
  if (readOnly) return null;
  return (
    <div className="v3-setup-add" data-open={adding || undefined}>
      <Button
        variant="tertiary"
        data-size="sm"
        aria-expanded={adding}
        onClick={() => setAdding(!adding)}
      >
        <Icon icon={adding ? ChevronUpIcon : PlusIcon} size={18} />
        {adding ? t('v3Setup.hide') : t('v3Setup.addFromCatalog')}
      </Button>
      {adding ? <Picker kind={kind} /> : null}
    </div>
  );
};

/** Kunnskap: the document collections the service answers from. */
export const SourcesSection = () => {
  const t = useT();
  const { definition, inUse, datasets, patch, readOnly, isNew, checkProblems } = useServiceV3();
  const [startOpen] = useState(() => isNew && datasetsOf(definition.spec).length === 0);
  const refs = datasetsOf(definition.spec);
  // The draft check says the technique searches: say so here, before «Publiser» refuses it.
  const needed = !readOnly && refs.length === 0 && checkProblems.some(needsDataset);
  const namesOf = (spec: ServiceSpec) =>
    datasetsOf(spec)
      .map((ref) => datasets?.find((d) => d.id === ref.dataset)?.name ?? datasetName(ref.dataset))
      .join(', ') || t('v3Setup.nothing');
  const inUseNote =
    inUse && namesOf(inUse.spec) !== namesOf(definition.spec) ? namesOf(inUse.spec) : undefined;
  const removeDataset = (id: string) =>
    patch((cur) =>
      withDatasets(
        cur.spec,
        datasetsOf(cur.spec).filter((d) => d.dataset !== id),
      ),
    );
  return (
    <SetupSection
      id="omrade-sources"
      title={t('v3Setup.sourcesTitle')}
      lead={t('v3Setup.sourcesLead')}
      question={t('v3Setup.sourcesAsk')}
      inUseNote={inUseNote}
    >
      <div className="v3-setup-rows">
        {needed ? (
          <Alert data-color="warning" data-size="sm">
            {t('v3Setup.sourcesNeeded')}
          </Alert>
        ) : null}
        {readOnly && refs.length === 0 ? (
          <Paragraph data-size="sm" className="v3-setup-meta">
            {t('v3Setup.noSources')}
          </Paragraph>
        ) : null}
        {refs.length ? <RowsTitle>{t('v3Setup.groupKnowledge')}</RowsTitle> : null}
        {refs.map((ref) => {
          const option = datasets?.find((d) => d.id === ref.dataset);
          const name = option?.name ?? datasetName(ref.dataset);
          const filters = filterText(ref.filters);
          return (
            <SetupRow
              key={ref.dataset}
              rowKey={`dataset-${ref.dataset}`}
              icon={DatabaseIcon}
              label={name}
              value={filters ? t('v3Setup.filters', { filters }) : undefined}
              meta={
                typeof option?.documents === 'number'
                  ? t('v3Setup.documents', { count: option.documents })
                  : undefined
              }
              action={<RemoveButton name={name} onRemove={() => removeDataset(ref.dataset)} />}
            />
          );
        })}
        <AddFromCatalog kind="knowledge" startOpen={startOpen} />
      </div>
    </SetupSection>
  );
};

/** Verktøy: the platform and integration tools the service may call while it answers. */
export const ToolsSection = () => {
  const t = useT();
  const { definition, inUse, tools, patch, readOnly, isNew } = useServiceV3();
  const [startOpen] = useState(() => isNew && toolRefsOf(definition.spec).length === 0);
  const toolRefs = toolRefsOf(definition.spec);
  const toolOf = (ref: string) => tools?.find((x) => x.ref === ref);
  const builtIn = (ref: string) => builtInTools.find((x) => x.ref === ref);
  const builtInName = (ref: string) =>
    ref === 'rag@1' ? t('v3Setup.toolSearch') : builtIn(ref)?.name;
  const nameOf = (ref: string) => {
    const tool = toolOf(ref);
    return tool ? tool.name : (builtInName(ref) ?? ref);
  };
  const namesOf = (spec: ServiceSpec) =>
    toolRefsOf(spec).map(nameOf).join(', ') || t('v3Setup.nothing');
  const inUseNote =
    inUse && namesOf(inUse.spec) !== namesOf(definition.spec) ? namesOf(inUse.spec) : undefined;
  return (
    <SetupSection
      id="omrade-tools"
      title={t('v3Setup.toolsTitle')}
      lead={t('v3Setup.toolsLead')}
      question={t('v3Setup.toolsAsk')}
      inUseNote={inUseNote}
    >
      <div className="v3-setup-rows">
        {readOnly && toolRefs.length === 0 ? (
          <Paragraph data-size="sm" className="v3-setup-meta">
            {t('v3Setup.noTools')}
          </Paragraph>
        ) : null}
        {toolRefs.map((ref) => {
          const tool = toolOf(ref);
          const name = nameOf(ref);
          return (
            <SetupRow
              key={ref}
              rowKey={`tool-${ref}`}
              icon={WrenchIcon}
              label={name}
              meta={
                tool
                  ? tool.platform
                    ? (platformToolReason(
                        platformToolBlock(tool.platform, definition.spec),
                        definition.spec,
                        t,
                        t('v3Setup.platformToolNeedsDataset'),
                      ) ?? tool.description)
                    : tool.connection
                  : ref === 'rag@1'
                    ? t('v3Setup.toolSearchWhat')
                    : builtIn(ref)?.reach
              }
              action={
                <RemoveButton
                  name={name}
                  onRemove={() => patch((cur) => withTool(cur.spec, ref, false))}
                />
              }
            />
          );
        })}
        <AddFromCatalog kind="tools" startOpen={startOpen} />
      </div>
    </SetupSection>
  );
};
