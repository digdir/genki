import { useEffect, useMemo, useState } from 'react';
import type { EvalRun } from '../../api/quality';
import { Link, Paragraph } from '@digdir/designsystemet-react';
import { Fragment } from 'react';
import { asServiceDefinition } from '../../data/service-definition';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { useStrategySchema } from '../service/strategy-schema';
import { withPromptFiles } from '../services/SetupTab';
import { draftChanges, type DraftChange } from '../services/setup-diff';
import { ServiceV3Provider, useServiceV3 } from './context';
import { v3Changes } from './design-changes';
import { tagOf } from './log-changes';
import { areaMatches, resetArea, type Recommendation, type SetupArea } from './recommended';
import {
  RecommendedSetup,
  useFillFromRecipe,
  useRecommendationFrom,
  useRecommendationSources,
} from './recommended-setup';
import { AboutSection, HowSection, NeighbourRows } from './setup-how';
import { BigEditor, InstructionsSection } from './setup-instructions';
import { ModelSection } from './setup-model';
import { useModelName } from './setup-models';
import {
  ComparedEdition,
  focusSection,
  NoticeContext,
  OpenRowContext,
  stillApplies,
  undoOf,
  type SectionMarker,
  type SetupNotice,
} from './setup-parts';
import { RulesSection, SourcesSection } from './setup-sources';
import { V3Layout, V3Section } from './layout';
import './setup.css';
import { requirementsHref } from './quality-requirements';
import { setupAreaOf, v3Href } from './tabs';

const sectionOf: Record<SetupArea, string> = {
  model: 'omrade-model',
  rules: 'omrade-guards',
  how: 'omrade-how',
};

const noRuns: EvalRun[] = [];

const keptNotices = new Map<string, SetupNotice>();
export const forgetSetupNotices = () => keptNotices.clear();

const changedSection = (c: DraftChange): string | undefined => {
  const tag = tagOf(c);
  if (tag === 'model') return 'omrade-model';
  if (tag === 'instructions') return 'omrade-instructions';
  if (tag === 'sourceRule') return 'omrade-guards';
  if (tag === 'interface') return 'interface';
  if (tag === 'sources' || c.area === 'tools') return 'omrade-sources';
  if (c.area === 'how' || c.topic === 'strategy') return 'omrade-how';
  if (c.area === 'purpose') return 'omrade-purpose';
  return undefined;
};

const tunedAreas = new Set(['model', 'guards', 'how']);

const wantsCardLayout = () =>
  new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('oppsett') === 'a';

export const SetupV3 = () => {
  const t = useT();
  const service = useServiceV3();
  const { api, tenant, id, isNew, live, detail, definition, patch, readOnly } = service;
  const { edition, changes, files, routeId } = service;
  const showsInUse = edition === 'inUse';
  const [draft] = useAsync(
    async (signal) =>
      live && !isNew && showsInUse
        ? api.quality.draft(tenant, id, signal).catch(() => undefined)
        : undefined,
    [api, tenant, id, live, isNew, showsInUse],
  );
  const testDraft = draft.status === 'ready' ? draft.data : undefined;
  const testEdition = useMemo(
    () => (testDraft ? asServiceDefinition(testDraft.definition) : undefined),
    [testDraft],
  );
  const editionChanges = useMemo(
    () =>
      !showsInUse
        ? changes
        : testEdition && testDraft
          ? v3Changes(
              draftChanges(
                withPromptFiles(definition, files),
                withPromptFiles(testEdition, testDraft.files),
              ),
              definition,
              testEdition,
            )
          : [],
    [showsInUse, changes, testEdition, testDraft, definition, files],
  );
  const modelName = useModelName();
  const [open, setOpen] = useState<string>();
  const [kept, setNotice] = useState(() => keptNotices.get(routeId));
  const notice = kept && stillApplies(kept, definition) ? kept : undefined;
  const [announced, setAnnounced] = useState('');
  const notify = (next: SetupNotice | undefined) => {
    if (next) keptNotices.set(routeId, next);
    else keptNotices.delete(routeId);
    setNotice(next);
    setAnnounced(next ? next.text : t('v3Setup.undone'));
  };
  const [big, setBig] = useState(false);
  const [catalog] = useAsync((signal) => api.models.catalog(signal), [api]);
  const [runs] = useAsync(
    async (signal) => (live && !isNew ? api.quality.runs(tenant, id, signal) : noRuns),
    [api, tenant, id, live, isNew],
  );
  const [effective] = useAsync(
    async (signal) =>
      live && !isNew ? api.effectiveSettings(tenant, id, signal).catch(() => undefined) : undefined,
    [api, tenant, id, live, isNew],
  );
  const { schema } = useStrategySchema(api, definition.spec.strategy.id);
  const area = setupAreaOf(detail?.split('/')[0]);
  const sources = useRecommendationSources();
  useFillFromRecipe(sources);
  const recommendation = useRecommendationFrom(sources);
  const cardLayout = wantsCardLayout();
  const [tuning, setTuning] = useState(() => !!area && tunedAreas.has(area));
  useEffect(() => {
    if (area && tunedAreas.has(area)) setTuning(true);
  }, [area]);
  const rec = recommendation.status === 'ready' ? recommendation.data : undefined;
  const settingsShown =
    !cardLayout ||
    tuning ||
    recommendation.status === 'error' ||
    (recommendation.status === 'ready' && !rec);
  useEffect(() => {
    if (!area || big) return;
    document.getElementById(`omrade-${area}`)?.scrollIntoView?.({ block: 'start' });
    focusSection(`omrade-${area}`);
  }, [area, big]);
  const picking = open === 'model';
  useEffect(() => {
    if (picking) document.getElementById('omrade-model')?.scrollIntoView?.({ block: 'start' });
  }, [picking]);
  const schemaKeys = new Set(Object.keys(schema?.properties ?? {}));
  const matches = rec && !cardLayout ? areaMatches(definition, rec) : {};
  const markerText = (key: SetupArea, of: Recommendation) =>
    key === 'model'
      ? { target: modelName(of.model.primary) }
      : key === 'rules'
        ? { target: t(of.requireSources ? 'v3Setup.claimOn' : 'v3Setup.claimOff') }
        : of.recommended
          ? { target: t('v3Setup.recipeTarget') }
          : {
              target: t('v3Setup.recipeTarget'),
              same: t('v3Setup.markRecipe'),
              changed: t('v3Setup.markRecipeChanged'),
            };
  const reset = (key: SetupArea, of: Recommendation, value: string) => {
    const edit = resetArea(of, key);
    const change = typeof edit === 'function' ? edit(definition) : edit;
    notify({
      section: sectionOf[key],
      text: t('v3Setup.resetDone', { value }),
      undo: undoOf(definition, change),
      after: change,
    });
    patch(change);
    focusSection(sectionOf[key]);
  };
  const markerFor = (key: SetupArea, of: Recommendation | undefined): SectionMarker | undefined => {
    if (!of || showsInUse || matches[key] === undefined) return undefined;
    const text = markerText(key, of);
    return { matches: matches[key], onReset: () => reset(key, of, text.target), ...text };
  };
  const changedAreas = (['model', 'rules', 'how'] as const).filter((key) => matches[key] === false);
  const sectionTitle: Record<string, string> = {
    'omrade-model': t('v3Setup.modelTitle'),
    'omrade-instructions': t('v3Setup.instructionsTitle'),
    'omrade-sources': t('v3Setup.sourcesTitle'),
    'omrade-guards': t('v3Setup.rulesTitle'),
    'omrade-how': t('v3Setup.howTitle'),
    'omrade-purpose': t('v3Setup.aboutTitle'),
    interface: t('v3Log.tagInterface'),
  };
  const testSections = [
    ...new Set(editionChanges.map(changedSection).filter((s) => s !== undefined)),
  ];
  const listed = showsInUse ? testSections : changedAreas.map((key) => sectionOf[key]);
  const gates = editionChanges.filter((c) => c.topic === 'gate').length;
  const sectionLink = (section: string) =>
    section === 'interface' ? (
      <Link href={v3Href(routeId, 'interface', edition)}>{sectionTitle[section]}</Link>
    ) : (
      <Link
        href={v3Href(routeId, 'setup', edition)}
        onClick={(e) => {
          e.preventDefault();
          focusSection(section);
        }}
      >
        {sectionTitle[section]}
      </Link>
    );
  const items = [
    ...listed.map((section) => <Fragment key={section}>{sectionLink(section)}</Fragment>),
    ...(showsInUse && gates
      ? [
          <Link key="gates" href={requirementsHref(routeId, edition)}>
            {t('v3Setup.summaryGates', { count: gates })}
          </Link>,
        ]
      : []),
  ];
  const firstLine = showsInUse
    ? items.length
      ? t('v3Setup.summaryTest')
      : undefined
    : rec && !cardLayout && Object.keys(matches).length
      ? changedAreas.length
        ? t('v3Setup.summaryChanged')
        : t('v3Setup.summaryAll')
      : undefined;
  const summary = firstLine ? (
    <Paragraph data-size="sm" className="v3-setup-summary">
      {firstLine}
      {items.map((item, i) => (
        <Fragment key={i}>
          {i ? ', ' : ' '}
          {item}
        </Fragment>
      ))}
    </Paragraph>
  ) : null;
  if (big)
    return (
      <div className="v3-setup v3-setup-wide">
        <BigEditor onClose={() => setBig(false)} />
      </div>
    );
  const order = [
    'omrade-purpose',
    'omrade-instructions',
    'omrade-sources',
    ...(settingsShown ? ['omrade-how'] : []),
    ...(settingsShown || picking ? ['omrade-model'] : []),
    ...(settingsShown ? ['omrade-guards'] : []),
  ];
  const side = (
    <>
      {summary ? (
        <V3Section title={t('v3Setup.sideStatus')} size="2xs">
          {summary}
        </V3Section>
      ) : null}
      <nav className="v3-setup-jump" aria-label={t('v3Setup.sideJump')}>
        <span className="v3-setup-jump-title">{t('v3Setup.sideJump')}</span>
        <ul>
          {order.map((section) => (
            <li key={section}>{sectionLink(section)}</li>
          ))}
        </ul>
      </nav>
      <NeighbourRows />
    </>
  );
  const page = (
    <NoticeContext.Provider value={{ notice, notify }}>
      <OpenRowContext.Provider value={{ open, setOpen }}>
        <V3Layout className="v3-setup" side={side} sideLabel={t('v3Setup.sideLabel')}>
          <div className="visually-hidden" aria-live="polite">
            {readOnly ? '' : announced}
          </div>
          {cardLayout && rec ? (
            <RecommendedSetup
              rec={rec}
              open={tuning}
              onToggle={() => setTuning(!tuning)}
              {...(tuning ? {} : { onSwitchModel: () => setOpen('model') })}
            />
          ) : null}
          <AboutSection />
          <InstructionsSection
            classic={cardLayout}
            onBig={() => {
              setBig(true);
              window.scrollTo?.({ top: 0 });
            }}
          />
          <SourcesSection />
          {settingsShown ? (
            <HowSection
              schema={schema}
              marker={markerFor('how', rec)}
              classic={cardLayout}
              recommended={rec?.recommended ?? false}
            />
          ) : null}
          {settingsShown || picking ? (
            <ModelSection
              catalog={catalog}
              runs={runs.status === 'ready' && Array.isArray(runs.data) ? runs.data : noRuns}
              marker={markerFor('model', rec)}
              classic={cardLayout}
            />
          ) : null}
          {settingsShown ? (
            <RulesSection
              effective={effective.status === 'ready' ? effective.data : undefined}
              schemaKeys={schemaKeys}
              marker={markerFor('rules', rec)}
            />
          ) : null}
        </V3Layout>
      </OpenRowContext.Provider>
    </NoticeContext.Provider>
  );
  return showsInUse && testEdition && testDraft ? (
    <ServiceV3Provider value={{ ...service, inUse: testEdition, inUseFiles: testDraft.files }}>
      <ComparedEdition.Provider value="test">{page}</ComparedEdition.Provider>
    </ServiceV3Provider>
  ) : (
    page
  );
};
