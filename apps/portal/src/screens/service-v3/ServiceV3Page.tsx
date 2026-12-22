import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ownInstructionsOf } from '../../data/service-languages';
import { navigate, useAsync } from '../../hooks';
import { useT } from '../../i18n';
import { usePortalFormat } from '../../format';
import type { Edition } from '../service/sections';
import { changeText, type ChangeNames } from '../services/setup-change-text';
import type { DraftChange } from '../services/setup-diff';
import { AdvancedV3 } from './AdvancedV3';
import { AskPane } from './AskPane';
import { askSectionOf, type AskSection } from './ask-section';
import {
  ServiceV3Provider,
  type RailControls,
  type RailPane,
  type ServiceV3Value,
} from './context';
import {
  EditionSwitch,
  ServiceV3Frame,
  ServiceV3Header,
  ServiceV3Tabs,
  type FrameStatus,
} from './Frame';
import { AssistantLauncher, markLauncherIntroSeen } from './launcher';
import { LogV3 } from './LogV3';
import { nextStepOf, useNextStepLabel, useTried } from './next-step';
import { OverviewV3 } from './OverviewV3';
import { PublishV3 } from './PublishV3';
import { gateName } from './quality-gates';
import type { PublishSetup } from './publish-setup';
import { QualityV3 } from './QualityV3';
import { RecipeSaveDialog } from './recipe-save';
import { Rail } from './Rail';
import { RunDrawer } from './RunDrawer';
import { instructionChangeSize } from './setup-instructions';
import { SetupV3 } from './SetupV3';
import { requirementsHref } from './quality-requirements';
import { TryPane } from './TryPane';
import { setupAnchor, v3Href, v3Path, v3Published, v3ShownTab, type V3AdvancedItem } from './tabs';
import './v3.css';

export type ServiceV3Base = Omit<ServiceV3Value, 'rail' | 'highlight' | 'highlighted'>;

const useGateNames = (base: ServiceV3Base): ChangeNames => {
  const { t, f } = usePortalFormat();
  const { api, tenant, live, changeNames } = base;
  const wanted = base.changes.some((c) => c.topic === 'gate');
  const [gates] = useAsync(
    async (signal) =>
      live && wanted
        ? (await api.configList(`/tenants/${encodeURIComponent(tenant)}/gates`, signal)).data
        : [],
    [api, tenant, live, wanted],
  );
  const found = gates.status === 'ready' ? gates.data : [];
  return {
    ...changeNames,
    gate: (id) => {
      const gate = found.find((g) => g.id === id);
      return gate ? gateName(t, f, gate) : id;
    },
  };
};

const setupSections = new Set(['purpose', 'sources', 'model', 'tools', 'how']);

export const changeHref = (id: string, c: DraftChange) =>
  c.topic === 'gate'
    ? requirementsHref(id, 'test')
    : c.area === 'quality'
      ? v3Href(id, 'quality')
      : c.topic === 'design' || c.topic === 'files' || c.subject === 'uploads'
        ? v3Href(id, 'interface')
        : c.topic === 'purpose' || c.topic === 'audience'
          ? v3Href(id, 'setup', 'test', '/publish')
          : c.topic === 'languages'
            ? v3Href(id, 'setup', 'test', `/${setupAnchor('purpose')}`)
            : c.topic === 'examples'
              ? v3Href(id, 'advanced', 'test', '/instructions')
              : c.topic === 'memory'
                ? v3Href(id, 'advanced', 'test', '/memory')
                : c.area === 'input' || c.area === 'result'
                  ? v3Href(id, 'setup', 'test', `/${setupAnchor('how')}`)
                  : c.area === 'risk'
                    ? v3Href(id, 'advanced', 'test', '/access')
                    : c.topic === 'instructions'
                      ? v3Href(id, 'setup', 'test', '/instructions')
                      : c.topic === 'guard' && c.subject === 'language'
                        ? v3Href(id, 'setup', 'test', '/language')
                        : c.topic === 'sourceRule' || c.area === 'guards'
                          ? v3Href(id, 'advanced', 'test', '/config')
                          : setupSections.has(c.area)
                            ? v3Href(id, 'setup', 'test', `/${setupAnchor(c.area)}`)
                            : c.area === 'other'
                              ? v3Href(id, 'setup')
                              : v3Href(id, 'advanced', 'test', `/${c.area}`);

export const openedFromLink = (tab: string, detail: string | undefined) =>
  tab === 'log' && detail && detail !== 'changes'
    ? { run: detail, try: false }
    : tab === 'setup' && detail === 'try'
      ? { run: undefined, try: true }
      : undefined;

const railChoices = new WeakMap<object, Map<string, boolean>>();

const railChoiceFor = (api: object) => {
  const known = railChoices.get(api);
  if (known) return known;
  const fresh = new Map<string, boolean>();
  railChoices.set(api, fresh);
  return fresh;
};
const chosenEdition = new Map<string, Edition>();
export const forgetChosenEditions = () => chosenEdition.clear();

export const ServiceV3Page = ({
  base,
  name,
  notices,
  interfaceTab,
  legacyAdvanced,
  publish,
  more,
}: {
  base: ServiceV3Base;
  name: string;
  notices: ReactNode;
  interfaceTab: ReactNode;
  legacyAdvanced: (item: V3AdvancedItem) => ReactNode;
  publish: PublishSetup | undefined;
  more: ReactNode;
}) => {
  const t = useT();
  const { routeId, edition, changes, readOnly, canPublish, isNew } = base;
  const published = v3Published(base);
  const tab = v3ShownTab(base.tab, published);
  const railChoice = railChoiceFor(base.api);
  const [open, setRailOpen] = useState(() => railChoice.get(routeId) ?? false);
  const setOpen = useCallback(
    (next: boolean | ((now: boolean) => boolean)) =>
      setRailOpen((now) => {
        const value = typeof next === 'function' ? next(now) : next;
        railChoice.set(routeId, value);
        return value;
      }),
    [railChoice, routeId],
  );
  useEffect(() => {
    if (tab !== 'overview') chosenEdition.set(routeId, edition);
  }, [routeId, tab, edition]);
  const [pane, setPane] = useState<RailPane>('try');
  const [run, setRun] = useState<string>();
  const [comparing, setComparing] = useState(false);
  const [lastQuestion, setLastQuestion] = useState<string>();
  const [highlighted, setHighlighted] = useState('');
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [askTopic, setAskTopic] = useState<string>();
  const [askSection, setAskSection] = useState<AskSection>();
  const [askQuestion, setAskQuestion] = useState<string>();
  useEffect(() => () => clearTimeout(highlightTimer.current), []);
  const publishing = publish !== undefined;
  const tried = useTried(base, !published && !publishing);
  useEffect(() => {
    if (publishing) setRailOpen(false);
  }, [publishing]);
  const highlight = useCallback((field: string) => {
    setHighlighted(field);
    clearTimeout(highlightTimer.current);
    highlightTimer.current = setTimeout(() => setHighlighted(''), 1000);
  }, []);
  const focusPane = useRef(false);
  // Runs the focus effect also when the pane is already open on the same tab.
  const [focusAsked, setFocusAsked] = useState(0);
  const opener = useRef<HTMLElement | null>(null);
  const rememberOpener = useCallback(() => {
    const from = document.activeElement;
    // The page area (tabIndex -1) can hold focus too, but it opened nothing.
    if (!(from instanceof HTMLElement) || from.tabIndex < 0) return;
    // A control inside the panel is gone once it closes, so the one that opened it stays.
    if (!document.getElementById(`v3-rail-${routeId}`)?.contains(from)) opener.current = from;
  }, [routeId]);
  const show = useCallback(
    (next: RailPane, { focus = false }: { focus?: boolean } = {}) => {
      rememberOpener();
      if (focus) {
        focusPane.current = true;
        setFocusAsked((count) => count + 1);
      }
      setRun(undefined);
      setPane(next);
      setOpen(true);
    },
    [setOpen, rememberOpener],
  );
  const launcher = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open) markLauncherIntroSeen();
    if (wasOpen.current && !open) {
      const back = opener.current;
      opener.current = null;
      if (back?.isConnected) back.focus();
      else launcher.current?.focus();
    }
    if (open && focusPane.current)
      document
        .getElementById(`v3-rail-${routeId}`)
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.focus();
    focusPane.current = false;
    wasOpen.current = open;
  }, [open, pane, focusAsked, routeId]);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const clearAskTopic = useCallback(() => {
    setAskTopic(undefined);
    setAskSection(undefined);
    setAskQuestion(undefined);
  }, []);
  const startImprove = base.assistant.startImprove;
  const definitionRef = useRef(base.definition);
  definitionRef.current = base.definition;
  const rail: RailControls = useMemo(
    () => ({
      open,
      pane,
      show,
      close,
      toggle: () => setOpen((now) => !now),
      askAbout: (section, topic, question, improve) => {
        setAskTopic(topic);
        setAskSection(askSectionOf(section));
        setAskQuestion(improve ? undefined : question);
        show('ask');
        if (readOnly) return;
        if (improve) void startImprove(ownInstructionsOf(definitionRef.current.spec));
      },
      showRun: (taskId) => {
        rememberOpener();
        setRun(taskId);
        setOpen(true);
      },
      askTopic,
      askSection,
      clearAskTopic,
      askQuestion,
      run,
      closeRun: () => setRun(undefined),
      comparing,
      setComparing,
      lastQuestion,
      setLastQuestion,
    }),
    [
      open,
      setOpen,
      pane,
      show,
      rememberOpener,
      close,
      startImprove,
      readOnly,
      askTopic,
      askSection,
      clearAskTopic,
      askQuestion,
      run,
      comparing,
      lastQuestion,
    ],
  );
  const opened = openedFromLink(tab, base.detail);
  useEffect(() => {
    if (!opened) return;
    if (opened.run) rail.showRun(opened.run);
    else rail.show('try');
    window.location.replace(v3Href(routeId, tab, edition));
  }, [opened?.run, opened?.try]);
  const changeNames = useGateNames(base);
  const instructionSize = instructionChangeSize(t, base);
  const changeTexts = [
    ...new Set(
      changes.map((c) =>
        c.topic === 'instructions' && instructionSize
          ? t('v3Frame.changeSize', {
              change: changeText(t, c, changeNames),
              size: instructionSize,
            })
          : changeText(t, c, changeNames),
      ),
    ),
  ];
  const changeLinks = Object.fromEntries(
    changes.map((c) => [
      c.topic === 'instructions' && instructionSize
        ? t('v3Frame.changeSize', { change: changeText(t, c, changeNames), size: instructionSize })
        : changeText(t, c, changeNames),
      changeHref(base.routeId, c),
    ]),
  );
  const status: FrameStatus =
    edition === 'inUse'
      ? { text: t('v3Frame.statusInUse'), tone: 'read-only' }
      : changes.length
        ? {
            text: t('v3Frame.statusChanged', { count: changeTexts.length }),
            tone: 'changed',
            changes: changeTexts,
            changeLinks,
          }
        : isNew
          ? { text: t('v3Frame.statusNew'), tone: 'neutral' }
          : { text: t('v3Frame.statusPublished'), tone: 'published' };
  const value: ServiceV3Value = { ...base, tab, changeNames, rail, highlight, highlighted };
  const publishHref =
    canPublish && !readOnly ? `#${v3Path(routeId, 'setup', '/publish')}` : undefined;
  const nextStep = nextStepOf({ published: published || publishing, tried, publishHref });
  const nextLabel = useNextStepLabel();
  const main = publish ? (
    <PublishV3 setup={publish} />
  ) : tab === 'overview' ? (
    <OverviewV3 />
  ) : tab === 'setup' ? (
    <SetupV3 next={nextStep} />
  ) : tab === 'interface' ? (
    interfaceTab
  ) : tab === 'quality' ? (
    <QualityV3 />
  ) : tab === 'log' ? (
    <LogV3 />
  ) : (
    <AdvancedV3 legacy={legacyAdvanced} />
  );
  const switchable = !isNew && base.inUse !== undefined;
  return (
    <ServiceV3Provider value={value}>
      <RecipeSaveDialog />
      <ServiceV3Frame
        wide={tab === 'overview' || tab === 'interface' || tab === 'log' || tab === 'advanced'}
        header={
          <ServiceV3Header
            id={routeId}
            name={name}
            status={status}
            railOpen={open}
            onTry={() => (open ? close() : show('try'))}
            publishHref={publishHref}
            publishBlocked={
              canPublish && edition === 'inUse' ? t('v3Frame.publishFromTest') : undefined
            }
            publishPrimary={changes.length > 0 || isNew}
            next={
              !nextStep
                ? undefined
                : nextStep.kind === 'try'
                  ? { label: nextLabel(nextStep), onClick: () => show('try', { focus: true }) }
                  : { label: nextLabel(nextStep), href: nextStep.href }
            }
            more={more}
            compact
          />
        }
        tabs={
          <ServiceV3Tabs
            id={routeId}
            name={name}
            current={publish ? undefined : tab}
            edition={tab === 'overview' ? (chosenEdition.get(routeId) ?? 'test') : edition}
            aside={
              <EditionSwitch
                edition={edition}
                onEdition={
                  switchable && tab !== 'overview'
                    ? (next) => {
                        railChoice.set(routeId, open);
                        navigate(
                          `${v3Path(routeId, tab === 'log' ? 'setup' : tab, tab !== 'log' && base.detail && base.detail !== 'publish' ? `/${base.detail}` : '')}${next === 'inUse' ? '?edition=in-use' : ''}`,
                        );
                      }
                    : undefined
                }
              />
            }
          />
        }
        notices={notices}
        main={main}
        rail={
          <Rail
            id={routeId}
            open={open}
            pane={pane}
            onPane={show}
            onClose={close}
            tryPane={<TryPane />}
            askPane={<AskPane />}
            drawer={
              run ? <RunDrawer key={run} taskId={run} onClose={() => setRun(undefined)} /> : null
            }
          />
        }
      />
      {!open && !publish ? (
        <AssistantLauncher
          ref={launcher}
          onOpen={() => {
            clearAskTopic();
            show('try', { focus: true });
          }}
        />
      ) : null}
    </ServiceV3Provider>
  );
};
