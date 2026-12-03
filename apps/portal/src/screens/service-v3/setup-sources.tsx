import {
  Button,
  Heading,
  Paragraph,
  Search,
  Switch,
  Textfield,
} from '@digdir/designsystemet-react';
import { ChevronUpIcon, DatabaseIcon, PlusIcon, WrenchIcon } from '@navikt/aksel-icons';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../../components/Icon';
import { tools as builtInTools } from '../../data/services';
import {
  datasetsOf,
  filterText,
  guardOn,
  toolRefsOf,
  withDatasets,
  withGuard,
  withTool,
} from '../../data/service-form';
import type { ServiceSpec } from '../../data/service-definition';
import type { EffectiveSetting } from '../../types';
import { useT } from '../../i18n';
import { datasetName } from '../services/SetupTab';
import { useServiceV3, type ToolOption } from './context';
import { SetupRow, SetupSection, useOpenRow, type SectionMarker } from './setup-parts';

export const toolTitle = (tool: Pick<ToolOption, 'name' | 'description'>) =>
  tool.description || tool.name;

const Picker = () => {
  const t = useT();
  const { definition, datasets = [], tools = [], patch } = useServiceV3();
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [refocus, setRefocus] = useState<number>();
  const chosenSets = new Set(datasetsOf(definition.spec).map((d) => d.dataset));
  const chosenTools = new Set(toolRefsOf(definition.spec));
  const hit = (...texts: string[]) =>
    texts.some((text) => text.toLowerCase().includes(query.trim().toLowerCase()));
  const freeSets = datasets.filter((d) => !chosenSets.has(d.id));
  const freeTools = tools.filter((x) => !chosenTools.has(x.ref));
  const sets = freeSets.filter((d) => hit(d.name));
  const found = freeTools.filter((x) => hit(toolTitle(x), x.name));
  useEffect(() => {
    if (refocus === undefined) return;
    const buttons = box.current?.querySelectorAll<HTMLButtonElement>('.v3-setup-catalog-add');
    const next = buttons?.[Math.min(refocus, buttons.length - 1)];
    (next ?? box.current?.querySelector<HTMLInputElement>('input'))?.focus();
    setRefocus(undefined);
  }, [refocus]);
  let index = 0;
  const add = (name: string, onAdd: () => void) => {
    const at = index++;
    return (
      <Button
        variant="tertiary"
        data-size="sm"
        className="v3-setup-catalog-add"
        aria-label={t('v3Setup.addLabel', { name })}
        onClick={() => {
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
      ) : sets.length + found.length === 0 ? (
        <Paragraph data-size="sm">{t('v3Setup.noHits')}</Paragraph>
      ) : null}
      {sets.length ? (
        <Group title={t('v3Setup.groupKnowledge')}>
          {sets.map((d) => (
            <li key={d.id}>
              <Icon icon={DatabaseIcon} size={18} />
              <span className="v3-setup-catalog-name">
                <span>{d.name}</span>
                {typeof d.documents === 'number' ? (
                  <span className="v3-setup-row-meta">
                    {t('v3Setup.documents', { count: d.documents })}
                  </span>
                ) : null}
              </span>
              {add(d.name, () =>
                patch((cur) =>
                  withDatasets(cur.spec, [...datasetsOf(cur.spec), { dataset: d.id }]),
                ),
              )}
            </li>
          ))}
        </Group>
      ) : null}
      {found.length ? (
        <Group title={t('v3Setup.groupTools')}>
          {found.map((x) => (
            <li key={x.ref}>
              <Icon icon={WrenchIcon} size={18} />
              <span className="v3-setup-catalog-name">
                <span>{toolTitle(x)}</span>
                {x.description ? <span className="v3-setup-row-meta">{x.name}</span> : null}
              </span>
              {add(toolTitle(x), () => patch((cur) => withTool(cur.spec, x.ref, true)))}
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

export const SourcesSection = () => {
  const t = useT();
  const { definition, inUse, datasets, tools, patch, readOnly } = useServiceV3();
  const picker = useOpenRow('catalog');
  const refs = datasetsOf(definition.spec);
  const toolRefs = toolRefsOf(definition.spec);
  const toolOf = (ref: string) => tools?.find((x) => x.ref === ref);
  const builtIn = (ref: string) => builtInTools.find((x) => x.ref === ref);
  const builtInName = (ref: string) =>
    ref === 'rag@1' ? t('v3Setup.toolSearch') : builtIn(ref)?.name;
  const remove = (name: string, onRemove: () => void) => (
    <Button
      variant="tertiary"
      data-size="sm"
      aria-label={t('v3Setup.removeLabel', { name })}
      onClick={onRemove}
    >
      {t('v3Setup.remove')}
    </Button>
  );
  const namesOf = (spec: ServiceSpec) =>
    [
      ...datasetsOf(spec).map(
        (ref) => datasets?.find((d) => d.id === ref.dataset)?.name ?? datasetName(ref.dataset),
      ),
      ...toolRefsOf(spec).map((ref) => {
        const tool = toolOf(ref);
        return tool ? toolTitle(tool) : (builtInName(ref) ?? ref);
      }),
    ].join(', ') || t('v3Setup.nothing');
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
        {refs.length + toolRefs.length === 0 ? (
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
              action={remove(name, () => removeDataset(ref.dataset))}
            />
          );
        })}
        <div id="omrade-tools" className="v3-setup-rows">
          {toolRefs.length ? <RowsTitle>{t('v3Setup.groupTools')}</RowsTitle> : null}
          {toolRefs.map((ref) => {
            const tool = toolOf(ref);
            const name = tool ? toolTitle(tool) : (builtInName(ref) ?? ref);
            return (
              <SetupRow
                key={ref}
                rowKey={`tool-${ref}`}
                icon={WrenchIcon}
                label={name}
                meta={
                  tool
                    ? tool.description
                      ? tool.name
                      : undefined
                    : ref === 'rag@1'
                      ? t('v3Setup.toolSearchWhat')
                      : builtIn(ref)?.reach
                }
                action={remove(name, () => patch((cur) => withTool(cur.spec, ref, false)))}
              />
            );
          })}
        </div>
        {readOnly ? null : (
          <div className="v3-setup-add" data-open={picker.isOpen || undefined}>
            <button
              type="button"
              className="v3-setup-add-button"
              aria-expanded={picker.isOpen}
              onClick={picker.toggle}
            >
              <span className="v3-setup-tile">
                <Icon icon={picker.isOpen ? ChevronUpIcon : PlusIcon} size={18} />
              </span>
              {picker.isOpen ? t('v3Setup.hide') : t('v3Setup.addFromCatalog')}
            </button>
            {picker.isOpen ? <Picker /> : null}
          </div>
        )}
      </div>
    </SetupSection>
  );
};

const tree = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export const RulesSection = ({
  effective,
  schemaKeys,
  marker,
}: {
  effective: Record<string, EffectiveSetting> | undefined;
  schemaKeys: Set<string>;
  marker?: SectionMarker | undefined;
}) => {
  const t = useT();
  const { definition, inUse, patch } = useServiceV3();
  const s = definition.spec;
  const claims = guardOn(s, 'require-sources');
  const claimText = (spec: ServiceSpec) =>
    guardOn(spec, 'require-sources') ? t('v3Setup.claimOn') : t('v3Setup.claimOff');
  const shownText = (spec: ServiceSpec) =>
    (
      showLock
        ? effective?.['answers.showSources']?.value === true
        : spec.output.withSources === true
    )
      ? t('v3Setup.showOn')
      : t('v3Setup.showOff');
  const uncoveredText = (spec: ServiceSpec) => {
    const c = tree(spec.strategy.config);
    return typeof c.noAnswerText === 'string' && c.noAnswerText
      ? t('v3Setup.uncoveredFixed')
      : c.noToolCallRetry === true
        ? t('v3Setup.uncoveredRetry')
        : t('v3Setup.uncoveredSay');
  };
  const showLock = effective?.['answers.showSources']?.locked;
  const shown = showLock
    ? effective?.['answers.showSources']?.value === true
    : s.output.withSources === true;
  const config = tree(s.strategy.config);
  const retry = config.noToolCallRetry === true;
  const fixed = typeof config.noAnswerText === 'string' ? config.noAnswerText : '';
  const setConfig = (key: string, value: unknown) =>
    patch((cur) => {
      const rest = Object.fromEntries(
        Object.entries(cur.spec.strategy.config).filter(([k]) => k !== key),
      );
      return {
        strategy: {
          ...cur.spec.strategy,
          config: value === undefined ? rest : { ...rest, [key]: value },
        },
      };
    });
  const uncovered = schemaKeys.has('noToolCallRetry') || schemaKeys.has('noAnswerText');
  return (
    <SetupSection
      id="omrade-guards"
      title={t('v3Setup.rulesTitle')}
      lead={t('v3Setup.rulesLead')}
      question={t('v3Setup.rulesAsk')}
      marker={marker}
    >
      <div className="v3-setup-rows">
        {s.output.kind === 'fields' ? null : (
          <SetupRow
            rowKey="claims"
            label={t('v3Setup.claimRow')}
            value={claimText(s)}
            inUseValue={inUse ? claimText(inUse.spec) : undefined}
            meta={
              marker?.matches === false
                ? t('v3Setup.recommendedValue', { value: marker.target })
                : undefined
            }
            editor={
              <Switch
                aria-label={t('v3Setup.claimRow')}
                checked={claims}
                onChange={() => patch((cur) => withGuard(cur.spec, 'require-sources', !claims))}
              />
            }
          />
        )}
        {s.output.kind === 'answer' ? (
          <SetupRow
            rowKey="show-sources"
            label={t('v3Setup.showRow')}
            value={shownText(s)}
            inUseValue={inUse ? shownText(inUse.spec) : undefined}
            locked={!!showLock}
            editor={
              <Switch
                label={t('v3Setup.showSwitch')}
                checked={shown}
                onChange={() =>
                  patch((cur) => ({
                    output: {
                      ...cur.spec.output,
                      withSources: cur.spec.output.withSources !== true,
                    },
                  }))
                }
              />
            }
          />
        ) : null}
        {uncovered ? (
          <SetupRow
            rowKey="uncovered"
            label={t('v3Setup.uncoveredRow')}
            value={uncoveredText(s)}
            inUseValue={inUse ? uncoveredText(inUse.spec) : undefined}
            meta={fixed ? `«${fixed}»` : undefined}
            editor={
              <div className="v3-setup-editor-stack">
                {schemaKeys.has('noToolCallRetry') ? (
                  <Switch
                    label={t('v3Setup.retrySwitch')}
                    checked={retry}
                    onChange={() => setConfig('noToolCallRetry', retry ? undefined : true)}
                  />
                ) : null}
                {schemaKeys.has('noAnswerText') ? (
                  <Textfield
                    label={t('v3Setup.fixedText')}
                    value={fixed}
                    onChange={(e) => setConfig('noAnswerText', e.target.value || undefined)}
                  />
                ) : null}
              </div>
            }
          />
        ) : null}
      </div>
    </SetupSection>
  );
};
