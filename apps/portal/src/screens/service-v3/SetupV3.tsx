import { useEffect, useMemo, useState } from 'react';
import type { EvalRun } from '../../api/quality';
import { asServiceDefinition } from '../../data/service-definition';
import { useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { useStrategySchema } from '../service/strategy-schema';
import { ServiceV3Provider, useServiceV3 } from './context';
import { areaMatches, resetArea, type Recommendation, type SetupArea } from './recommended';
import {
  RecommendedSetup,
  useFillFromRecipe,
  useRecommendationFrom,
  useRecommendationSources,
} from './recommended-setup';
import { AboutSection, HowSection } from './setup-how';
import { BigEditor, InstructionsSection } from './setup-instructions';
import { ModelSection } from './setup-model';
import { MoreSection } from './setup-more';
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
import { LanguageSetting } from './setup-language';
import { SourcesSection } from './setup-sources';
import { V3Layout } from './layout';
import './setup.css';
import { setupAreaOf } from './tabs';

const sectionOf: Record<SetupArea, string> = {
  model: 'omrade-model',
  rules: 'omrade-guards',
  how: 'omrade-how',
};

const noRuns: EvalRun[] = [];

const keptNotices = new Map<string, SetupNotice>();
export const forgetSetupNotices = () => keptNotices.clear();

const tunedAreas = new Set(['model', 'how']);

const wantsCardLayout = () =>
  new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('oppsett') === 'a';

export const SetupV3 = () => {
  const t = useT();
  const service = useServiceV3();
  const { api, tenant, id, isNew, live, detail, definition, patch, readOnly } = service;
  const { edition, routeId } = service;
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
  if (big)
    return (
      <div className="v3-setup v3-setup-wide">
        <BigEditor onClose={() => setBig(false)} />
      </div>
    );
  const page = (
    <NoticeContext.Provider value={{ notice, notify }}>
      <OpenRowContext.Provider value={{ open, setOpen }}>
        <V3Layout className="v3-setup">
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
          <AboutSection
            extra={
              <LanguageSetting mainLanguage={definition.spec.strategy.id !== 'remote-agent'} />
            }
          />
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
          {settingsShown ? <MoreSection catalog={catalog} /> : null}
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
