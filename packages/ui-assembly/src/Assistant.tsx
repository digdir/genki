// Draws an assistant from a layout: each catalogue block's members in its zone of the shell,
// linked through the channels `useAssistant` keeps. The arrangement inside each zone follows
// kunnskapsassistenten, as the UI blocks preview draws it; what the preview never drew follows
// the design's board 3: Filter in the main column as a strip with «Endre», Chat or Fremgangsmåte
// in the secondary panel, Dokumentvisning in either, and the secondary panel's tool rule.
import { Alert, Button, Details, Heading, Paragraph, SkipLink } from '@digdir/designsystemet-react';
import {
  AnswerActions,
  Approach,
  BuiltInLookScope,
  Composer,
  ComposerDisclaimer,
  Conversation,
  CorpusChoice,
  CorpusLine,
  Documents,
  DocumentsInScope,
  EmptyState,
  ErrorState,
  Filter,
  FilterBasis,
  FilterRead,
  keptAccept,
  limitText,
  OwnDocuments,
  MoveThread,
  NotFoundState,
  Projects,
  SettingsLinks,
  SettingsMenu,
  Shell,
  ShellProfile,
  ShellTools,
  Notes,
  SignedIn,
  Sources,
  Suggestions,
  Threads,
  Tooltip,
  Welcome,
  answerCopy,
  experimentsOn,
  fieldValueLabels,
  generalRowsOf,
  isEmptySelection,
  isSettingsPageId,
  narrowing,
  sameSelection,
  settingsPageIds,
  type AnswerCopied,
  type BlockId,
  type AnswerFeedbackStatus,
  type ConversationAnswer,
  type NoteExcerpt,
  type SettingsPageId,
  type ShellPanel,
  type ShellProfileProps,
  type ShellTool,
  type SourceDocument,
  type SourceSelection,
  type SourceTarget,
  type SourcesAnswerStatus,
} from '@genai/ui-blocks';
import {
  ChristmasLights,
  ChristmasShown,
  christmasShown,
  Snow,
  type Decorations,
} from '@genai/ui-blocks/seasonal';
import type { BuiltInLooks } from '@genai/contracts/block-looks';
import type { TemplateSlotFills } from '@genai/contracts/block-template';
import { ArrowLeftIcon, FileTextIcon, PlusIcon } from '@navikt/aksel-icons';
import {
  lazy,
  startTransition,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { aboutYouProps, privacyMemoryProps } from './about-you.js';
import type { AnswerData } from './api.js';
import { ListedDocumentsInScope } from './documents-in-scope.js';
import { AfterAnswer } from './after-answer.js';
import { phrase, useT, type AssemblyTranslator } from './i18n.js';
import { PlanTurn } from './plan-turn.js';
import { stepsOf } from './procedure.js';
import { technicalDetailsFlag } from './profile.js';
import { blockData, blockState, type BlockContext } from './block-data.js';
import { BlockHostContext, type BlockHost } from './block-events.js';
import { BlockPlaceholder } from './block-placeholder.js';
import { RefBlock } from './ref-block.js';
import {
  blockRegistry,
  builtInOrder,
  refBlocksIn,
  unavailableIn,
  type RefBlocks,
} from './registry.js';
import { useAssistant, type AssistantOptions, type AssistantState } from './useAssistant.js';

const settingsPages = () => import('./settings-pages.js');
const Settings = lazy(async () => ({ default: (await settingsPages()).Settings }));
const SettingsAboutYou = lazy(async () => ({ default: (await settingsPages()).SettingsAboutYou }));
const SettingsBeta = lazy(async () => ({ default: (await settingsPages()).SettingsBeta }));
const SettingsGeneral = lazy(async () => ({ default: (await settingsPages()).SettingsGeneral }));
const SettingsPrivacy = lazy(async () => ({ default: (await settingsPages()).SettingsPrivacy }));
const documentViewModule = () => import('./document-view.js');
const DocumentView = lazy(async () => ({ default: (await documentViewModule()).DocumentView }));
// The project screens open on a click, so they load then and stay out of the first load.
const projectPages = () => import('./project-pages.js');
const ProjectForm = lazy(async () => ({ default: (await projectPages()).ProjectForm }));
const ProjectList = lazy(async () => ({ default: (await projectPages()).ProjectList }));
const ProjectPage = lazy(async () => ({ default: (await projectPages()).ProjectPage }));
const VariantPicker = lazy(() => import('./variant-picker.js'));

// The next look's field in a conversation is one line until the question grows (dev-chat-samtale).
const oneLineField = {
  '--genai-composer-field-min-block-size-floor': '0px',
  '--genai-composer-field-min-block-size': '0px',
} as CSSProperties;

// The cards frame's ground, the shell's, under the docked field: it fades into the card, not the
// page (the next look).
const cardGround = {
  '--genai-composer-sticky-background':
    'var(--genai-shell-card-background, var(--ds-color-neutral-surface-default))',
} as CSSProperties;

// The next look's «Kilder» heads are brand3's light blue, the board's (dev-kilder-hoyre), with the
// titles in the text's own grey, not in brand3's blue.
const sourcesTool = {
  '--genai-sources-head-color': 'var(--ds-color-neutral-text-default)',
  // As wide as the panel, also as the panel's only tool, where nothing stretches it.
  inlineSize: '100%',
} as CSSProperties;

// The next look's filter beside the threads: 312 wide, down to 280, a field's ticks in one column.
const oneColumnTicks = {
  '--genai-filter-checkboxes-columns': '1',
  inlineSize: '100%',
} as CSSProperties;

// The next look's threads and its settings menu: 252 wide, the board's 220 and a size-8 more so
// a title and a page's line fit; the threads at most 400 (kunnskapsassistenten#263, #264).
const nextSideWidth = 252;
const nextToolsWidth = 482;
const toolsFloor = 336;
// kunnskapsassistenten#263's 280 and a size-8 more, so the filter's fields have room.
const filterWidth = 312;
// Under its design width the card takes back from the filter first, so it docks where 280 did.
const filterFloor = 280;

export interface ShellSizes {
  primaryWidth?: number | undefined;
  secondaryWidth?: number | undefined;
  mainMinWidth?: number | undefined;
  mainMaxWidth?: number | undefined;
}

// The next look's footnote marks at 16 px (dev-kilder-hoyre), and the question a lighter grey.
const nextFootnotes = {
  '--genai-answer-footnote-size': 'var(--ds-size-4)',
  '--genai-conversation-question-background': 'var(--ds-color-neutral-background-tinted)',
} as CSSProperties;

// A plain main-button click is the host's; any other, for a new tab, is the browser's.
const plainClick = (event: MouseEvent<HTMLAnchorElement>) =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// The modifier to name; the shortcut takes both (kunnskapsassistenten's shortcutModifier.ts).
const modifier = () =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.userAgent) ? 'Cmd' : 'Ctrl';

export interface AssistantProps extends AssistantOptions {
  /** The `id` of `<main>`, the target of «Hopp til hovedinnhold». */
  mainId?: string | undefined;
  /** Names `<main>`, for a page that holds another `<main>` around the frame it is drawn in. */
  mainLabel?: string | undefined;
  /** Drawn in a host's preview this wide, on the host's page: no `h1` of its own (`Shell`). */
  frameWidth?: number | undefined;
  /** The pinned edition of each `block: ref`, from the interface's `blocks`. */
  refBlocks?: RefBlocks | undefined;
  shellSizes?: ShellSizes | undefined;
  decorations?: Decorations | undefined;
}

/** The assistant a layout describes, live against the service through `api`. */
export const Assistant = ({
  mainId,
  mainLabel,
  frameWidth,
  refBlocks,
  shellSizes,
  decorations,
  ...options
}: AssistantProps) => (
  <AssistantBody
    assistant={useAssistant(options)}
    mainId={mainId}
    mainLabel={mainLabel}
    frameWidth={frameWidth}
    refBlocks={refBlocks}
    host={options.tenant}
    shellSizes={shellSizes}
    decorations={decorations}
  />
);

/**
 * Under an answer, each of the conversation's files too long to read whole: «Søkte i …» once it was
 * searched, «… leses fortsatt» while it is still being read (#1170 Q9, Q16).
 */
const SearchedFiles = ({ a, turn }: { a: AssistantState; turn: ConversationAnswer }) => {
  const t = useT();
  const searched = a.turns.find((one) => one.id === turn.id)?.answer?.searched ?? [];
  if (searched.length === 0) return null;
  return (
    <div className="uia-searched-files">
      {searched.map((file) => (
        <Paragraph data-size="sm" key={`${file.state}-${file.name}`}>
          {file.state === 'searched'
            ? t('assembly.searchedFile', { name: file.name })
            : t('assembly.readingFile', { name: file.name })}
        </Paragraph>
      ))}
    </div>
  );
};

const saveFile = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// No time at the end of the row: the answer's time said little and crowded the actions.
const sourcesStatus = (answer: AnswerData | undefined): SourcesAnswerStatus => {
  if (!answer) return 'unasked';
  if (answer.plan) return 'plan';
  if (answer.status === 'streaming' && answer.checking && !answer.sources?.length)
    return 'checking';
  return answer.status;
};

const AnswerRow = ({
  a,
  turn,
  search,
}: {
  a: AssistantState;
  turn: ConversationAnswer;
  search: ReactNode;
}) => {
  const t = useT();
  const [copied, setCopied] = useState<AnswerCopied>();
  const [status, setStatus] = useState<AnswerFeedbackStatus>();
  const copy = async (text: string, done: AnswerCopied) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(done);
    } catch {
      setCopied({ kind: 'failed' });
    }
  };
  const copying = a.option('chat', 'copy');
  const feedback = a.option('chat', 'feedback') && !!a.onFeedback;
  const stored = a.turns.find((one) => one.id === turn.id)?.answer;
  const runId =
    turn.status === 'complete' && !turn.noAnswer && !turn.plan ? stored?.runId : undefined;
  const { saveAnswer, downloadAnswer } = a;
  const thread = a.threadRows?.find((row) => row.id === a.currentId);
  const projects = [...(a.projectList ?? [])].sort(
    (x, y) => Number(y.id === thread?.projectId) - Number(x.id === thread?.projectId),
  );
  return (
    <AnswerActions
      {...(runId && saveAnswer
        ? {
            saveProjects: projects,
            onSaveToProject: (project: string) => {
              const name = projects.find((p) => p.id === project)?.name ?? '';
              saveAnswer(project, runId).then(
                () => setCopied({ kind: 'saved', project: name }),
                () => setCopied({ kind: 'saveFailed' }),
              );
            },
          }
        : {})}
      {...(runId && downloadAnswer
        ? {
            onDownload: (format: 'docx' | 'pdf') => {
              downloadAnswer(runId, format).then(
                ({ blob, name }) => saveFile(blob, name),
                () => setCopied({ kind: 'saveFailed' }),
              );
            },
          }
        : {})}
      {...(copying
        ? {
            // The words as drawn, without footnotes or the reference list.
            onCopyAnswer: () => {
              const { text } = answerCopy(turn.text, {
                sources: turn.sources,
                markers: turn.markers,
                list: false,
              });
              void copy(text, { kind: 'answer' });
            },
            // The answer's markdown, its footnotes numbered as drawn, and a line per reference.
            onCopyWithSources: () => {
              const { text, sources } = answerCopy(turn.text, {
                sources: turn.sources,
                markers: turn.markers,
                locale: t.locale,
                documentFootnotes: a.look === 'next',
                numberEachFootnote: a.look === 'next',
                format: 'markdown',
              });
              void copy(text, { kind: 'answer', sources });
            },
            // A link that opens the thread: only where the thread is in the address.
            ...(a.urlThreads && a.currentId
              ? {
                  onCopyLink: () =>
                    void copy(new URL(a.hrefOf(a.currentId), location.href).href, {
                      kind: 'link',
                    }),
                }
              : {}),
          }
        : {})}
      copied={copied}
      feedback={feedback}
      onFeedback={(given) => {
        setStatus('sending');
        const runId = a.turns.find((one) => one.id === turn.id)?.answer?.runId;
        void Promise.resolve(
          a.onFeedback?.({
            answerId: turn.id,
            ...(runId ? { runId } : {}),
            rating: given.rating,
            reasons: given.reasons,
            comment: given.comment,
          }),
        ).then(
          () => setStatus('sent'),
          () => setStatus('failed'),
        );
      }}
      feedbackStatus={status}
      {...(a.assistantName ? { serviceName: a.assistantName } : {})}
      feedbackForm={a.look === 'next' ? 'dialog' : 'inline'}
      actions={search}
    />
  );
};

/**
 * «Fremgangsmåte» for one turn asked here, at the reader's level. Stored turns carry no steps.
 * `card` stands over the answer, `compact` beside the tool, and `tool` has every detail.
 */
const approachOf = (
  a: AssistantState,
  turnId: string | undefined,
  t: AssemblyTranslator,
  place: 'card' | 'compact' | 'tool' = 'card',
) => {
  const turn = a.turns.find((one) => one.id === turnId);
  const approach = turn?.approach;
  if (!turn || !approach) return null;
  const busy = turn.answer?.status === 'streaming';
  const tool = place === 'tool';
  const steps = stepsOf(approach, busy, t.locale, tool);
  if (steps.length === 0) return null;
  // The next look's card and every tool say the filter (dev-filter-panel; «9 · Filtrering» B):
  // the totals and «filteret er endret» when folded, what the answer read from when open. Only for
  // a question asked here, since genki keeps no filter with a turn.
  const next = a.look === 'next';
  const asked = next || tool ? turn.scope?.selection : undefined;
  const before = a.turns
    .slice(0, a.turns.indexOf(turn))
    .reverse()
    .find((one) => one.answer && one.scope?.selection);
  const changed =
    asked && before?.scope?.selection ? !sameSelection(before.scope.selection, asked) : false;
  const count = turn.scope?.documents;
  const used = turn.answer?.sources?.length;
  // Beside the tool, the card says only how many documents the answer read from.
  const scope =
    asked && place !== 'compact' ? (
      <FilterRead selection={asked} fields={a.facets} count={count} />
    ) : asked && count !== undefined ? (
      <FilterRead selection={{}} count={count} />
    ) : undefined;
  // The next look's card is the dev boards': the filter the answer built on, then the process.
  const card = next && !tool;
  return (
    <>
      <Approach
        steps={steps}
        working={busy}
        startedAt={approach.startedAt}
        {...(approach.finishedAt ? { finishedAt: approach.finishedAt } : {})}
        {...(used === undefined || card ? {} : { used })}
        {...(card ? { variant: 'sections' as const } : next ? { variant: 'list' as const } : {})}
        {...(card && asked
          ? {
              filter: (
                <FilterBasis
                  selection={asked}
                  fields={a.facets}
                  count={count}
                  used={used}
                  previous={changed ? before?.scope?.selection : undefined}
                />
              ),
            }
          : {})}
        {...(changed && !card ? { note: t('filter.changed') } : {})}
        {...(scope && !card ? { scope } : {})}
      />
      {a.flags.has(technicalDetailsFlag) && place !== 'compact' ? (
        // The step frames as genki sent them, for those who turn on the trial «Tekniske detaljer».
        <Details data-size="sm">
          <Details.Summary>{t('assembly.technicalDetails')}</Details.Summary>
          <Details.Content>
            <ol className="uia-frames">
              {approach.frames.map((frame, i) => (
                <li key={i}>
                  <code>
                    {[
                      frame.event,
                      frame.stage,
                      frame.tool,
                      frame.iteration !== undefined ? `#${frame.iteration}` : '',
                      frame.label,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </code>
                </li>
              ))}
            </ol>
          </Details.Content>
        </Details>
      ) : null}
    </>
  );
};

interface AssistantViewProps {
  assistant: AssistantState;
  mainId?: string | undefined;
  mainLabel?: string | undefined;
  frameWidth?: number | undefined;
  refBlocks?: RefBlocks | undefined;
  host?: string | undefined;
  shellSizes?: ShellSizes | undefined;
  decorations?: Decorations | undefined;
}

export const AssistantView = ({
  looks,
  ...props
}: AssistantViewProps & { looks?: BuiltInLooks | undefined }) => (
  <BuiltInLookScope looks={looks}>
    <AssistantBody {...props} />
  </BuiltInLookScope>
);

const AssistantBody = (props: AssistantViewProps) => (
  <ChristmasShown.Provider value={christmasShown(props.decorations)}>
    <AssistantLayout {...props} />
  </ChristmasShown.Provider>
);

const AssistantLayout = ({
  assistant: a,
  mainId = 'main-content',
  mainLabel,
  frameWidth,
  refBlocks = {},
  host,
  shellSizes = {},
  decorations,
}: AssistantViewProps) => {
  const t = useT();
  const approachHeadingId = useId();
  const chatZone = a.where('chat');
  // Fremgangsmåte as the card in the main column, the tool in the secondary panel, or both.
  const approachCard = a.standsIn('approach', 'main');
  const approachTool = a.standsIn('approach', 'secondary');
  const cardPlace = approachTool ? 'compact' : 'card';
  const filterZone = a.where('filter');
  const threadsOn = a.has('threads');
  const sourcesOn = a.has('sources');
  const documentOn = a.has('document-view');
  useEffect(() => {
    if (documentOn) void documentViewModule();
  }, [documentOn]);
  const settingsOn = a.has('settings');
  const unavailable = {
    primary: unavailableIn(a.layout, 'primary', refBlocks),
    main: unavailableIn(a.layout, 'main', refBlocks),
    secondary: unavailableIn(a.layout, 'secondary', refBlocks),
  };
  const refs = {
    primary: refBlocksIn(a.layout, 'primary', refBlocks),
    main: refBlocksIn(a.layout, 'main', refBlocks),
    secondary: refBlocksIn(a.layout, 'secondary', refBlocks),
  };
  const blockContext: BlockContext = {
    serviceName: a.assistantName,
    locale: a.language === 'en' ? 'en' : 'nb',
    threadTitle: a.threadTitle,
    threads: a.threads,
    currentThread: a.currentId,
  };
  const latestTurn = a.turns.at(-1);
  const blockHost = (turn: AssistantState['turns'][number] | undefined): BlockHost => ({
    locale: blockContext.locale ?? 'nb',
    onEvent: (event) => {
      if (event.name === 'ask' && event.mode) a.offerMode(event.question, event.mode);
      else if (event.name === 'ask') a.send(event.question);
      else if (event.name === 'set-filter')
        a.setSelection({ ...a.selection, [event.field]: event.values });
      else if (event.name === 'open-page') window.location.assign(`/${event.page}`);
      else if (event.name === 'open-document' && turn) {
        if (sourcesOn) a.showSources(turn.id, { index: event.index }, event.index);
        else if (documentOn) a.openDocument(turn.id, { index: event.index }, 'answer');
      }
    },
  });
  const titleOf = (title: RefBlocks[string]['title']) =>
    (a.language === 'en' ? title.en : undefined) ?? title.nb ?? '';
  const refView = (
    zone: 'primary' | 'main' | 'secondary',
    { payload, placed }: ReturnType<typeof refBlocksIn>[number],
    turn: AssistantState['turns'][number] | undefined,
    key: string,
    level?: 2 | 3,
  ) => (
    <BlockHostContext.Provider key={key} value={blockHost(turn)}>
      <RefBlock
        payload={payload}
        data={blockData(zone, turn, blockContext)}
        state={blockState(turn)}
        settings={placed.settings as Record<string, boolean | string> | undefined}
        slots={placed.slots as TemplateSlotFills | undefined}
        level={level}
        locale={blockContext.locale}
        host={host}
        handlers={{
          onAsk: a.setDraft,
          onOpenDocument: (index) => {
            const target = turn ?? latestTurn;
            if (!target) return;
            if (sourcesOn) a.showSources(target.id, { index });
            else if (documentOn) a.openDocument(target.id, { index }, 'answer');
          },
        }}
      />
    </BlockHostContext.Provider>
  );
  const name = a.assistantName;
  // The dev boards' look, the layout's `next`: cards, every panel titled, the thread's title as
  // the `h1`, and the reader at the primary panel's foot with the profile menu.
  const next = a.look === 'next';
  // The reader's profile menu: always in the next look. In the classic one too when the host has
  // entries of its own for it, or signs out and there is no thread list to name the reader under.
  const readerMenu =
    next || !!a.profile?.menu?.extra?.length || (!threadsOn && !!a.profile?.signOut);
  // The document stands where the conversation was, with Dokumentvisning beside Chat in «Innhold».
  const chatHidden = a.documentOverChat && !!a.openDoc;

  /** A footnote, or a document under the answer: Kilder when it is there, else Dokumentvisning. */
  const follow = (
    turn: ConversationAnswer,
    target: SourceTarget,
    followed: NonNullable<AssistantState['lastFollowed']['current']>,
  ) => {
    a.lastFollowed.current = followed;
    if (sourcesOn)
      a.showSources(turn.id, target, 'citation' in followed ? followed.citation : undefined);
    else if (documentOn) a.openDocument(turn.id, target, 'answer');
  };

  // The primary panel holds Tråder and Filter as two views, as kunnskapsassistenten does, and a
  // first visit lands on the filter. The next look lands on «Tråder», as its boards draw it.
  const [primaryView, setPrimaryView] = useState<'threads' | 'filters'>(
    next ? 'threads' : 'filters',
  );
  const [switchedView, setSwitchedView] = useState(false);
  const [filterPin, setFilterPin] = useState<HTMLDivElement | null>(null);
  // The secondary panel's pinned region, where its tools' switcher stays while a tool scrolls. The
  // shell pads the panel's region as tall as it from the moment the panel opens, and hands its
  // tools that height as `--uib-shell-pinned-block-size`.
  const [toolsPin, setToolsPin] = useState<HTMLDivElement | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (switchedView && primaryView === 'filters') back.current?.focus();
  }, [switchedView, primaryView]);
  // The strip in the main column opens the filter under it with «Endre».
  const [stripOpen, setStripOpen] = useState(false);
  // The next look's «Innstillinger»: the page of it on screen, Generelt from the profile menu.
  const [settingsView, setSettingsView] = useState<SettingsPageId>('general');

  // kunnskapsassistenten's trials, where the profile offers them and the reader turned them on.
  const filtersBeside = a.flags.has('filters-right-panel') && filterZone === 'primary';
  // The next look draws the filter as its own panel beside the threads, in their card
  // (dev-filter-panel; «9 · Filtrering» A), not as a second view of the same panel.
  const filterPanel = next && threadsOn && filterZone === 'primary' && !filtersBeside;
  const sideWidth = shellSizes.primaryWidth ?? nextSideWidth;
  const threadsWidth = {
    width: sideWidth,
    minWidth: sideWidth,
    maxWidth: Math.max(400, sideWidth),
  };
  const sizedSide = next || shellSizes.primaryWidth !== undefined;
  const toolsWidth = shellSizes.secondaryWidth ?? (next ? nextToolsWidth : undefined);
  const mainSize = {
    ...(filterPanel ? { minWidth: 600 } : {}),
    ...(shellSizes.mainMinWidth === undefined ? {} : { minWidth: shellSizes.mainMinWidth }),
    ...(shellSizes.mainMaxWidth === undefined ? {} : { maxWidth: shellSizes.mainMaxWidth }),
  };
  const twoViews = threadsOn && filterZone === 'primary' && !filtersBeside && !filterPanel;

  const [atEnd, setAtEnd] = useState(true);
  const start = a.view === 'new' || (a.view === 'ready' && a.turns.length === 0);
  const lastAnswer = a.turns.at(-1)?.answer;

  // The skip link goes to the field's id, so it has a target (axe `region`). Read again only when
  // the field may be another: on the other page, in another zone, or back from a missing thread.
  const [fieldId, setFieldId] = useState<string>();
  const fieldShown = a.page === 'chat' && chatZone !== undefined && a.view !== 'notfound';
  useEffect(() => {
    const field = a.fieldRef.current;
    if (field && !field.id) field.id = 'composer-field';
    setFieldId(field?.id || undefined);
  }, [a.fieldRef, fieldShown, chatZone]);
  // When the answer is done, «Avbryt genereringen» turns back into a disabled send button; focus
  // that was on it goes to the field, not to the page. Focus the reader moved elsewhere stays.
  const wasWorking = useRef(false);
  useEffect(() => {
    const ended = wasWorking.current && !a.working;
    wasWorking.current = a.working;
    if (!ended) return;
    const lost = () => {
      const active = document.activeElement;
      return active === null || active === document.body || !active.isConnected;
    };
    if (lost()) a.fieldRef.current?.focus();
    requestAnimationFrame(() => {
      if (lost()) a.fieldRef.current?.focus();
    });
  }, [a.working, a.fieldRef]);

  // The page's one `h1`, the assistant's name, before everything else on it (WCAG 1.3.1, 2.4.6).
  // Chat alone in the main column draws it, as kunnskapsassistenten does; otherwise the column.
  // In the next look the `h1` is the thread's title, at the top of the main card (`mainTitle`).
  // In a host's preview the page and its `h1` are the host's.
  const framed = frameWidth !== undefined;
  const pageHeading = next || framed ? null : <h1 className="ds-sr-only">{name}</h1>;

  // ── Chat ──
  const chat = (inPanel: boolean, titled: boolean) => {
    let middle;
    if (a.view === 'notfound') {
      middle = (
        <NotFoundState
          homeHref={a.hrefOf()}
          onGoHome={() => a.leave(undefined)}
          title={t('assembly.threadNotFoundTitle')}
          description={t('assembly.threadNotFound')}
        />
      );
    } else if (a.view === 'error') {
      middle = (
        <ErrorState
          title={t('assembly.threadFailed')}
          message={
            a.viewError?.status === undefined
              ? t('assembly.unreached')
              : t('assembly.answeredWithStatus', { status: a.viewError.status })
          }
          onRetry={a.retryThread}
        />
      );
    } else if (start) {
      middle = (
        <div className="uia-greeting">
          <Welcome className="uia-welcome" />
          {a.view === 'ready' ? (
            <EmptyState
              title={t('assembly.emptyThreadTitle')}
              description={t('assembly.emptyThread')}
            />
          ) : null}
        </div>
      );
    } else {
      middle = (
        <Conversation
          turns={a.conversation}
          {...(a.ownDocuments ? { keepAttachment: a.ownDocuments.attachment } : {})}
          time={false}
          loading={a.view === 'loading'}
          onFetchAgain={a.fetchAgain}
          assistantName={name}
          answerColor="neutral"
          // The next look's answer has no card and no name; the question is a neutral grey.
          {...(next
            ? { answerVariant: 'plain' as const, answerLabel: false, questionColor: 'neutral' }
            : {})}
          // The next look names the thread once, in the main card's `h1`.
          {...(a.named && !next ? { title: a.named, titleRepeatsQuestion: a.repeatsQuestion } : {})}
          target={a.answerTarget}
          header={(turn) =>
            turn.kind === 'answer' && approachCard && chatZone === 'main'
              ? approachOf(a, turn.id, t, cardPlace)
              : null
          }
          {...(a.footnotes
            ? {
                onOpenCitation: (
                  turn: ConversationAnswer,
                  citation: number,
                  target: SourceTarget,
                ) => follow(turn, target, { turnId: turn.id, citation }),
                onOpenDocument: (turn: ConversationAnswer, source: SourceDocument) => {
                  const target = { documentId: source.documentId, index: source.index };
                  follow(turn, target, { turnId: turn.id, document: target });
                },
                sourcesUsed: true,
                ...(next
                  ? {
                      documentFootnotes: true,
                      numberEachFootnote: true,
                      ...(a.option('chat', 'copy')
                        ? {
                            onCopyReferences: (_turn: ConversationAnswer, markdown: string) =>
                              navigator.clipboard.writeText(markdown),
                          }
                        : {}),
                      ...(a.tool === 'sources' && a.active && a.shownFootnote !== undefined
                        ? { shownFootnote: { turnId: a.active.id, citation: a.shownFootnote } }
                        : {}),
                    }
                  : {}),
              }
            : {})}
          {...(a.notes
            ? {
                onAddToNote: (turn: ConversationAnswer, excerpt: NoteExcerpt) =>
                  a.notes?.add(turn.id, excerpt),
                onAskAbout: (_turn: ConversationAnswer, excerpt: NoteExcerpt) => {
                  a.setQuote(excerpt.text);
                  a.fieldRef.current?.focus();
                },
                noted: (turn: ConversationAnswer) => a.notes?.noted(turn.id),
                reveal: a.notes.reveal,
              }
            : {})}
          onRegenerate={(turn, question) => {
            const own = a.turns.find((t) => t.id === turn.id || `${t.id}-q` === question?.id);
            // The turn's own text: a started plan's message on screen is not what it sent.
            const asked = own?.question || question?.text;
            if (asked)
              a.send(asked, {
                replaces: own?.id ?? turn.id,
                ...own?.steering,
                ...(own?.quote ? { quote: own.quote } : {}),
              });
          }}
          onAtEndChange={setAtEnd}
          actions={(turn, parts) => (
            <>
              <PlanTurn a={a} turn={turn} />
              {turn.plan ? null : (
                <>
                  <SearchedFiles a={a} turn={turn} />
                  <AnswerRow a={a} turn={turn} search={parts.search} />
                  <AfterAnswer a={a} turn={turn} />
                </>
              )}
              {refs.main.length > 0 ? (
                <div className="uia-answer-blocks">
                  {refs.main.map((ref, i) =>
                    refView(
                      'main',
                      ref,
                      a.turns.find((one) => one.id === turn.id),
                      `ref-${turn.id}-${i}`,
                    ),
                  )}
                </div>
              ) : null}
            </>
          )}
        />
      );
    }
    const suggestions = a.option('chat', 'suggestions') ? (a.profile?.suggestions ?? []) : [];
    const followUps = a.option('chat', 'followUps') && !next ? a.profile?.followUps : undefined;
    const disclaimer = a.option('chat', 'disclaimer');
    return (
      <div
        className="uia-chat"
        data-start={start || undefined}
        data-in-panel={inPanel || undefined}
        // In the next look the docked field stands on the main card's ground, not the page's.
        style={
          next
            ? {
                ...nextFootnotes,
                ...(inPanel ? {} : cardGround),
                ...(start ? {} : oneLineField),
              }
            : undefined
        }
      >
        {titled ? pageHeading : null}
        {a.finished ? (
          <Alert data-color="success" data-size="sm" className="uia-finished">
            <Paragraph data-size="sm">
              {t('assembly.finished', { title: a.finished.title || t('threads.untitled') })}
            </Paragraph>
            <Button
              data-size="sm"
              variant="secondary"
              onClick={() => a.finished && a.leave(a.finished.id)}
            >
              {t('assembly.finishedOpen')}
            </Button>
            <Button data-size="sm" variant="tertiary" onClick={a.dismissFinished}>
              {t('assembly.finishedClose')}
            </Button>
          </Alert>
        ) : null}
        {middle}
        {a.serviceTrouble ? (
          // Without the service's facts the collection is unknown, so nothing can be asked.
          <ErrorState
            title={t('assembly.serviceFailedTitle')}
            // In the reader's language: the status genki answered with, never an error's own
            // words, which are the browser's or genki's («Failed to fetch»).
            message={
              a.modelsFailed
                ? a.modelsFailed.status === undefined
                  ? t('assembly.serviceFailed')
                  : t('assembly.serviceFailedStatus', { status: a.modelsFailed.status })
                : undefined
            }
            onRetry={a.retryModels}
            headingLevel={2}
          />
        ) : null}
        {a.view === 'notfound' ? null : (
          <Composer
            className="uia-composer"
            value={a.draft}
            onChange={a.setDraft}
            onSubmit={(question) => a.send(question, { fromField: true })}
            quote={a.quote ? { text: a.quote, onRemove: () => a.setQuote(undefined) } : undefined}
            working={a.working}
            onCancel={a.cancel}
            assistantName={name}
            showDisclaimer={disclaimer && !start}
            followUps={
              !a.working &&
              lastAnswer?.status === 'complete' &&
              !lastAnswer.noAnswer &&
              !lastAnswer.followUps?.length
                ? followUps
                : undefined
            }
            {...(atEnd || start || inPanel
              ? {}
              : {
                  onScrollToBottom: () => {
                    const main = document.getElementById(mainId);
                    main?.scrollTo({ top: main.scrollHeight, behavior: 'smooth' });
                  },
                })}
            actions={
              a.option('chat', 'variantPicker') ? (
                <Suspense fallback={null}>
                  {a.variants.length > 1 ? (
                    <VariantPicker variants={a.variants} value={a.model} onChange={a.setModel} />
                  ) : null}
                </Suspense>
              ) : undefined
            }
            // Docked, the field keeps the rest of the column clear of itself (WCAG 2.4.11) with a
            // scroll margin as tall as it, as kunnskapsassistenten does.
            sticky={!start && !inPanel}
            fieldRef={a.fieldRef}
            modes={a.modes.length ? a.modes : undefined}
            // «+» for files, only when the service takes them (#1170).
            attachments={a.attachments}
            // The dev-chat boards' field, named as they name it: on the start page the big field
            // with «+» and send under it (#1170 Q13), in a conversation one row with «+» and send.
            {...(next
              ? {
                  variant: start ? ('stacked' as const) : ('inline' as const),
                  label: start ? t('assembly.fieldStart') : t('assembly.fieldFollowUp'),
                  placeholder: start
                    ? t('assembly.fieldStartPlaceholder')
                    : t('assembly.fieldFollowUpPlaceholder'),
                }
              : {})}
          />
        )}
        {start ? (
          <>
            {suggestions.length > 0 ? (
              <div className="uia-suggestions">
                <Suggestions
                  suggestions={suggestions}
                  onPick={(question) => {
                    a.setDraft(question);
                    a.fieldRef.current?.focus();
                  }}
                />
              </div>
            ) : null}
            {disclaimer ? (
              <ComposerDisclaimer assistantName={name} className="uia-disclaimer" />
            ) : null}
          </>
        ) : null}
      </div>
    );
  };

  // ── «Dine dokumenter» (#1171): under the filter, above «Dokumentene som blir med», as the
  // Genki-design board dev-filter-ny-trad-sol3 draws it; at the primary panel's foot without a filter.
  const ownDocuments = (headingLevel: 3 | 4) =>
    a.ownDocuments ? (
      <OwnDocuments
        documents={a.ownDocuments.rows}
        onUpload={a.ownDocuments.upload}
        onRemove={a.ownDocuments.remove}
        accept={keptAccept}
        types={['PDF', 'Word', t('documents.ownText')]}
        maxBytes={a.ownDocuments.maxBytes}
        hint={t('documents.ownHint', { max: limitText(a.ownDocuments.maxBytes) })}
        showReady
        confirmRemove
        headingLevel={headingLevel}
      />
    ) : null;
  const ownInFilter = a.ownDocuments !== undefined && filterZone !== undefined;

  // ── Filter ──
  // In the strip, the corpus line stands over the filter already: the documents go without it.
  const filter = (
    pinIn: HTMLDivElement | null | undefined,
    headingLevel: 2 | 3,
    inStrip = false,
  ) => (
    <Filter
      {...(pinIn !== undefined ? { pinIn } : {})}
      // Years as periods and many chosen values as one chip: standard since 13.11, no longer trials.
      yearPeriods
      compactChips
      yearFields={(a.fields ?? [])
        .filter((field) => field.kind === 'year')
        .map((field) => field.id)}
      fields={a.facets}
      selection={a.selection}
      onChange={a.setSelection}
      failed={a.facetsFailed}
      onRetry={a.retryFacets}
      // In the next look the filter belongs to the thread and «filteret er endret» says a change
      // in the answer, so there is no note in the filter about a thread under way.
      thread={filterPanel ? undefined : a.currentId}
      {...(filterPanel ? { variant: 'panel' as const, title: false as const } : {})}
      newThreadHref={a.hrefOf()}
      onNewThread={(event) => {
        event.preventDefault();
        a.leave(undefined);
      }}
      headingLevel={headingLevel}
      head={
        a.corpusChoice && a.corpus ? (
          <CorpusChoice
            options={a.corpora.length > 0 ? a.corpora : [a.corpus]}
            value={a.corpus.key}
            onChange={a.chooseCorpus}
            resetsFilter={!isEmptySelection(a.selection)}
          />
        ) : undefined
      }
    >
      {ownInFilter ? ownDocuments((headingLevel + 1) as 3 | 4) : null}
      {a.option('filter', 'documents') ? (
        filterPanel ? (
          // «Dokumentene som blir med»: the count from the facets, and genki's list where it has one.
          a.documentsInScope ? (
            <ListedDocumentsInScope
              scope={a.documentsInScope}
              count={a.readFrom}
              total={a.collectionSize}
              corpus={a.corpus}
              headingLevel={(headingLevel + 1) as 3 | 4}
            />
          ) : (
            <DocumentsInScope
              count={a.readFrom}
              total={a.collectionSize}
              corpus={a.corpus}
              headingLevel={(headingLevel + 1) as 3 | 4}
            />
          )
        ) : (
          <Documents
            documents={a.documents}
            corpus={a.corpus}
            {...(inStrip ? {} : { corpusLine })}
            headingLevel={(headingLevel + 1) as 3 | 4}
          />
        )
      ) : null}
    </Filter>
  );
  const corpusProfile = a.corpusKey ? a.profile?.corpora?.[a.corpusKey] : undefined;
  const corpusLine = (
    <CorpusLine
      corpus={a.corpus}
      fields={a.baseFacets}
      typeField={corpusProfile?.typeField}
      typePlurals={corpusProfile?.typePlurals}
    />
  );
  // A field with every value it lists chosen narrows nothing, so the strip does not name it.
  const narrowed = narrowing(a.selection, a.facets);
  const narrowedTo = (a.facets ?? []).flatMap((field) =>
    fieldValueLabels(field, narrowed[field.id] ?? []),
  );
  // The design's strip over the conversation: what the thread reads from, and «Endre».
  const filterStrip = (
    <section className="uia-filter-strip" aria-label={t('builder.filter')}>
      <div className="uia-filter-strip-row">
        <div className="uia-filter-strip-text">
          {corpusLine}
          {narrowedTo.length > 0 ? (
            <Paragraph data-size="sm" className="uia-filter-strip-narrowed">
              {t('conversation.narrowed', { values: narrowedTo.join(' · ') })}
            </Paragraph>
          ) : null}
        </div>
        <Button
          variant="secondary"
          data-size="sm"
          aria-expanded={stripOpen}
          onClick={() => setStripOpen((open) => !open)}
        >
          {stripOpen ? t('assembly.stripClose') : t('assembly.stripChange')}
        </Button>
      </div>
      {stripOpen ? <div className="uia-filter-strip-body">{filter(undefined, 2, true)}</div> : null}
    </section>
  );

  // ── Threads ──
  // With «Prosjekter», a thread in a project is listed on its project's page only (#1172).
  const looseThreads = a.projectsOn ? a.threadRows?.filter((row) => !row.projectId) : a.threadRows;
  const onScreen = a.projectView;
  // P1 to P3: «Prosjekter» over the reader's projects and «Nytt prosjekt», the one on screen marked.
  const projectsLink = a.projectsOn ? (
    <Projects
      current={onScreen?.kind === 'list' ? 'page' : undefined}
      onOpen={() => a.showProjects()}
      projects={a.projectList ?? []}
      currentProjectId={
        onScreen?.kind === 'page' || onScreen?.kind === 'edit' ? onScreen.id : undefined
      }
      newCurrent={onScreen?.kind === 'new'}
      onOpenProject={(project) => a.showProject(project.id)}
      onNewProject={() => a.newProject()}
    />
  ) : undefined;
  const threadList = (
    <Threads
      threads={looseThreads}
      failed={a.threadsFailed}
      onRetry={a.reloadThreads}
      currentId={a.page === 'chat' ? a.currentId : undefined}
      threadHref={(thread) => a.hrefOf(thread.id)}
      onOpenThread={(thread) => a.leave(thread.id)}
      newThreadHref={a.hrefOf()}
      {...(projectsLink ? { shortcuts: projectsLink } : {})}
      onNewThread={() => {
        // The next look stays on «Tråder»: its filter is to get a panel of its own.
        if (twoViews && !next) {
          setPrimaryView('filters');
          setSwitchedView(false);
        }
        a.newThread();
      }}
      {...(a.renameThread ? { onRename: a.renameThread } : {})}
      {...(a.deleteThread ? { onDelete: a.deleteThread } : {})}
      // Under the panel's title «Tråder» in the next look, which has the reader in the panel's foot.
      {...(next ? { headingLevel: 3 as const } : {})}
      foot={
        a.profile?.signedInAs && !readerMenu ? (
          <SignedIn
            name={a.profile.signedInAs}
            {...(a.profile.signOut
              ? { signOutHref: a.profile.signOut.href, onSignOut: a.signOut }
              : {})}
          />
        ) : undefined
      }
      {...(twoViews && !next
        ? {
            onShowFilters: () => {
              setPrimaryView('filters');
              setSwitchedView(true);
            },
            focusShowFilters: switchedView,
          }
        : {})}
      // The dev-trader board's list in the next look: no search, and no way to the filter here.
      {...(next ? { variant: 'nav' as const, search: false } : {})}
    />
  );

  // ── The reader with its profile menu (`readerMenu`): the profile button at the primary panel's
  // foot, which opens the menu, «Innstillinger» first. Only with a name to show. ──
  const profile: ShellProfileProps | undefined =
    readerMenu && a.profile?.signedInAs
      ? {
          name: a.profile.signedInAs,
          organisation: a.profile.organisation,
          ...(settingsOn
            ? {
                settings: {
                  href: a.settingsHref,
                  onSelect: () => {
                    setSettingsView('general');
                    a.showSettings();
                  },
                },
              }
            : {}),
          ...a.profile.menu,
          ...(a.profile.signOut
            ? { signOut: { href: a.profile.signOut.href, onSignOut: a.signOut } }
            : {}),
        }
      : undefined;
  // Pinned, so the list scrolls above it and never runs under it (WCAG 2.4.11). Not on the rail.
  const profileFoot: Partial<ShellPanel> = profile
    ? { foot: <ShellProfile {...profile} />, footPinned: true }
    : {};

  const newThreadPlus = (
    <Tooltip content={t('threads.newThread')} placement="right">
      <Button asChild data-size="md" icon>
        <a
          aria-label={t('threads.newThread')}
          href={a.hrefOf()}
          onClick={(event) => {
            if (!plainClick(event)) return;
            event.preventDefault();
            a.newThread();
          }}
        >
          <PlusIcon aria-hidden />
        </a>
      </Button>
    </Tooltip>
  );

  // The folded panel holds only «Ny tråd» as a plus, beside «Vis tråder og filter».
  const newThreadRail = newThreadPlus;

  // ── Settings, from the primary panel's foot ──
  const foot =
    settingsOn && !profile ? (
      <SettingsLinks
        settingsHref={a.settingsHref}
        currentHref={a.page === 'settings' ? a.settingsHref : undefined}
        assistantName={name}
        onNavigate={() => a.showSettings()}
      />
    ) : undefined;
  // Pinned at the panel's foot, under the threads however few, as the next look's profile is.
  const footPart: Partial<ShellPanel> = foot ? { foot, footPinned: true } : {};

  // The next look's sizes: threads 252 (dev-navbar's 220 + 32), tools 482 (dev-kilder-hoyre at 1440).
  const nextPrimary: Partial<ShellPanel> = sizedSide
    ? { size: threadsWidth, ...profileFoot }
    : profileFoot;
  const threadsTitle = next ? { title: t('threads.heading') } : {};

  const threadsAndFilter = phrase(t, [t('threads.heading'), t('builder.filter')]);
  let primary: ShellPanel | undefined;
  if (twoViews) {
    primary =
      primaryView === 'threads'
        ? {
            label: threadsAndFilter,
            ...threadsTitle,
            children: threadList,
            ...footPart,
            ...nextPrimary,
          }
        : {
            label: threadsAndFilter,
            head: (
              <Button
                ref={back}
                variant="tertiary"
                data-color="neutral"
                onClick={() => {
                  setPrimaryView('threads');
                  setSwitchedView(true);
                }}
              >
                <ArrowLeftIcon aria-hidden />
                {t('threads.heading')}
              </Button>
            ),
            pinnedRef: setFilterPin,
            children: filter(filterPin, 2),
            ...footPart,
            ...nextPrimary,
          };
  } else if (threadsOn) {
    primary = {
      label: filterPanel ? threadsAndFilter : t('threads.heading'),
      ...threadsTitle,
      children: threadList,
      ...footPart,
      ...nextPrimary,
      ...(next ? { rail: newThreadRail } : {}),
      // The filter's own panel in the threads' card (dev-filter-panel); resizing changes the threads only.
      ...(filterPanel
        ? {
            size: {
              width: threadsWidth.width + filterWidth,
              minWidth: threadsWidth.minWidth + filterFloor,
              maxWidth: threadsWidth.maxWidth + filterWidth,
            },
            companion: {
              label: t('assembly.filterForThread'),
              title: t('builder.filter'),
              subtitle: t('filter.appliesNext'),
              width: filterWidth,
              minWidth: filterFloor,
              keepWidth: true,
              children: <div style={oneColumnTicks}>{filter(undefined, 2)}</div>,
            },
          }
        : {}),
    };
  } else if (filterZone === 'primary' && !filtersBeside) {
    primary = {
      label: t('builder.filter'),
      pinnedRef: setFilterPin,
      children: filter(filterPin, 2),
      ...footPart,
      ...nextPrimary,
    };
  } else if (foot) {
    primary = { label: t('shell.profileSettings'), foot, footPinned: true };
  } else if (profile) {
    primary = { label: t('shell.profileSettings'), ...nextPrimary };
  }
  if (a.ownDocuments && !ownInFilter) {
    const own = <div key="own-documents">{ownDocuments(3)}</div>;
    primary = primary
      ? {
          ...primary,
          children: (
            <>
              {primary.children}
              {own}
            </>
          ),
        }
      : { label: t('documents.own'), children: own };
  }
  if (unavailable.primary.length > 0 || refs.primary.length > 0) {
    const placeholders = [
      ...refs.primary.map((ref, i) => refView('primary', ref, latestTurn, `ref-${i}`)),
      ...unavailable.primary.map((ref, i) => (
        <BlockPlaceholder key={`unavailable-${i}`} blockRef={ref} />
      )),
    ];
    primary = primary
      ? {
          ...primary,
          children: (
            <>
              {primary.children}
              {placeholders}
            </>
          ),
        }
      : { label: t('assembly.unavailableBlock'), children: placeholders };
  }

  // ── The next look's «Innstillinger» (dev-innstillinger-1 to -4): the primary panel turns into
  // the settings menu, each page stands in the main card, and there is no secondary panel. ──
  const nextSettings = next && a.page === 'settings' && settingsOn;
  const experimentRows = a.experiments.map((experiment) => ({
    ...experiment,
    on: a.flags.has(experiment.id),
  }));
  const general = {
    ...(a.onLanguageChange
      ? { language: { value: a.language, onChange: a.onLanguageChange } }
      : {}),
    ...(a.onColorSchemeChange
      ? { colorScheme: { value: a.colorScheme, onChange: a.onColorSchemeChange } }
      : {}),
  };
  if (nextSettings)
    primary = {
      label: t('shell.profileSettings'),
      title: t('shell.profileSettings'),
      children: (
        <SettingsMenu
          pages={settingsPageIds.map((id) => ({
            id,
            ...(id === 'general' ? { rows: generalRowsOf(general) } : {}),
            ...(id === 'beta' ? { badge: experimentsOn(experimentRows) } : {}),
          }))}
          value={settingsView}
          onChange={(id) => {
            if (!isSettingsPageId(id)) return;
            // A page not drawn yet keeps the current one until its code has loaded.
            startTransition(() => setSettingsView(id));
            // On a phone the menu fills the shell: it closes on the reader's choice.
            a.showSettings();
          }}
          backHref={a.hrefOf(a.urlThreads ? a.currentId : undefined)}
          onBack={a.backToThreads}
        />
      ),
      ...footPart,
      ...nextPrimary,
      // The menu alone is as wide as the threads start; their card keeps its dragged width for the way back.
      size: { width: sideWidth, minWidth: sideWidth, maxWidth: sideWidth },
    };

  // ── The secondary panel's tools, in the catalogue's order ──
  // The next look's «Kilder» tool (dev-kilder-hoyre): its search and caption, the documents' light
  // blue heads with their titles in the text's grey, and no disclaimer, answer pager or ids, which
  // the board does not draw. The answer it shows follows the footnote or the latest answer.
  const sourcesBlock = (titled: boolean) => (
    <Sources
      color="neutral"
      {...(titled ? {} : { title: false })}
      sources={a.activeAnswer?.sources}
      answerStatus={sourcesStatus(a.activeAnswer)}
      citations={a.citations}
      loading={sourcesStatus(a.activeAnswer) === 'streaming' && !a.activeAnswer?.sources}
      corpus={a.corpus?.label}
      assistantName={name}
      target={a.sourceTarget}
      answerIndex={a.shownIndex}
      answerCount={a.answered.length}
      onShowUse={a.footnotes ? a.goToUse : undefined}
      onReturn={a.footnotes ? a.returnToAnswer : undefined}
      search={a.option('sources', 'search')}
      {...(next
        ? {
            variant: 'tool' as const,
            headerColor: 'brand3',
            disclaimer: false,
            foldUncited: true,
            footnote: a.shownFootnote,
            // A card opened in Kilder makes it the chosen tool, so its footnote is filled.
            onFootnoteChange: (footnote: number | undefined) => {
              a.setShownFootnote(footnote);
              if (footnote !== undefined) a.setTool('sources');
            },
            ...(documentOn
              ? {
                  onOpenDocument: ({ source, excerpt }: Required<SourceSelection>) => {
                    if (!a.active) return;
                    a.openDocument(
                      a.active.id,
                      { chunkId: excerpt.chunkId, documentId: source.documentId },
                      'sources',
                    );
                  },
                }
              : {}),
          }
        : {
            onAnswerChange: a.showAnswer,
            disclaimer: a.option('sources', 'disclaimer'),
            details: true,
          })}
      // The documents one under the panel's «Verktøy» in the next look, Kilder's own title unsaid.
      headingLevel={3}
      {...(documentOn
        ? {
            excerptActions: ({ source, excerpt }) => (
              <Button
                variant="tertiary"
                data-size="sm"
                onClick={() => {
                  if (!a.active) return;
                  a.openDocument(
                    a.active.id,
                    { chunkId: excerpt.chunkId, documentId: source.documentId },
                    'sources',
                  );
                }}
                // Named in one piece, the words seen and then which document: a hidden box after
                // the words would make a browser read a space before the comma.
                aria-label={`${t('documentView.show')}, ${source.title.trim() || t('sources.untitled')}`}
              >
                <FileTextIcon aria-hidden />
                {t('documentView.show')}
              </Button>
            ),
          }
        : {})}
    />
  );
  const sourcesView = (titled: boolean) =>
    next ? (
      <div className="uia-sources-tool" style={sourcesTool}>
        {sourcesBlock(titled)}
      </div>
    ) : (
      sourcesBlock(titled)
    );
  // Escape in the document is its way back, not also the close of a panel that fills the shell.
  const escapeStaysInDrawer = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !a.openDoc) return;
    if (event.target instanceof Element && event.target.closest('form')) return;
    event.preventDefault();
  };
  const documentView = (titled: boolean) => (
    <Suspense fallback={null}>
      <DocumentView
        color="neutral"
        {...(titled ? {} : { title: false })}
        sources={a.documentAnswer?.sources}
        target={a.openDoc?.target}
        file={a.documentFile}
        citations={a.documentCitations}
        answerIndex={a.documentIndex}
        answerCount={a.answered.length}
        onShowUse={a.footnotes ? a.showDocumentUse : undefined}
        onReturn={a.openDoc ? a.returnFromDocument : undefined}
        returnTo={a.openDoc?.returnTo}
        // Asked in the thread, where Chat is: without it there is nowhere to ask.
        onAsk={chatZone ? a.askAboutDocument : undefined}
        // Its hint names what opens a document here: «Vis i dokumentet» in Kilder, or else a
        // footnote, which goes to Kilder whenever Kilder is placed.
        opensFrom={sourcesOn ? 'sources' : 'answer'}
        corpus={a.corpus?.label}
        headingLevel={3}
      />
    </Suspense>
  );
  // Stored answers carry no steps, so a thread that has some says why none are shown.
  const approachSteps = approachOf(a, a.active?.id, t, cardPlace);
  const approachNote = (
    <Paragraph data-size="sm" className="uia-quiet">
      {a.working
        ? t('assembly.approachWaiting')
        : a.answered.length > 0
          ? t('assembly.approachNotKept')
          : t('assembly.approachEmpty')}
    </Paragraph>
  );
  // The tool is the detailed one, the next look's as the list of the dev-verktoy boards.
  const approachPanel = approachOf(a, a.active?.id, t, 'tool') ?? approachNote;
  // Each tool's icon, as the dev-verktoy boards draw it, in the switcher.
  const icon = (id: BlockId) => (next ? { icon: blockRegistry.get(id)?.icon } : {});
  // What each built-in block draws as a tool of the secondary panel, where it stands there.
  const toolContent: Partial<Record<BlockId, ReactNode>> = {
    ...(approachTool ? { approach: approachPanel } : {}),
    ...(chatZone === 'secondary' ? { chat: chat(true, false) } : {}),
    ...(sourcesOn ? { sources: sourcesView(false) } : {}),
    ...(a.notes
      ? {
          notes: (
            <Notes
              note={a.notes.note}
              onChange={a.notes.change}
              onOpenSource={documentOn ? a.notes.open : undefined}
              headingLevel={3}
            />
          ),
        }
      : {}),
    ...(a.documentZone === 'secondary'
      ? {
          'document-view': (
            <div
              onKeyDownCapture={escapeStaysInDrawer}
              // Dokumentvisning's jumps stay at the top while the document scrolls: under the
              // switcher the shell pins there, not behind it, at the height the shell measures.
              style={
                {
                  '--genai-document-view-jumps-inset': 'var(--uib-shell-pinned-block-size, 0px)',
                } as CSSProperties
              }
            >
              {documentView(false)}
            </div>
          ),
        }
      : {}),
  };
  const tools: ShellTool[] = [
    ...builtInOrder('secondary').flatMap((id) => {
      const content = toolContent[id];
      const block = blockRegistry.get(id);
      return content !== undefined && block
        ? [{ id, label: t(block.label), content, ...icon(id) }]
        : [];
    }),
    ...refs.secondary.map((ref, i) => ({
      id: `ref-${i}`,
      label: titleOf(ref.payload.title),
      content: refView('secondary', ref, latestTurn, `ref-${i}`),
      ...(next ? { icon: <FileTextIcon aria-hidden /> } : {}),
    })),
    ...unavailable.secondary.map((ref, i) => ({
      id: `unavailable-${i}`,
      label: t('assembly.unavailableBlock'),
      content: <BlockPlaceholder blockRef={ref} />,
      ...(next ? { icon: <FileTextIcon aria-hidden /> } : {}),
    })),
  ];
  // Kilder alone keeps its own heading, as kunnskapsassistenten draws it; the switcher names the
  // tools only when there is a choice, or for a tool with no heading of its own. In the next look
  // one tool's name is the panel's title (dev-verktoy-1), so the tool stands alone under it.
  const onlySources = !next && tools.length === 1 && tools[0]?.id === 'sources';
  const singleTool = next && tools.length === 1 ? tools[0] : undefined;
  const toolsView = onlySources ? (
    sourcesView(true)
  ) : singleTool ? (
    singleTool.content
  ) : tools.length > 0 ? (
    <ShellTools
      tools={tools}
      value={a.tool}
      onChange={a.setTool}
      pinIn={toolsPin}
      {...(next ? { headingLevel: 3 as const, variant: 'tinted' as const } : {})}
    />
  ) : null;
  // `filters-right-panel`: the filter over the tools, drawn first and named first, as
  // kunnskapsassistenten's withFiltersBesideSources.
  const secondary: ShellPanel | undefined =
    tools.length > 0 || filtersBeside
      ? {
          // Named after what is in it, as one phrase: «Filter og kilder», «Fremgangsmåte, kilder og
          // dokumentvisning».
          // The next look's card is «verktøypanelet», whatever it holds: «Skjul verktøypanelet».
          label:
            next && !filtersBeside
              ? t('assembly.toolsPanel')
              : phrase(t, [
                  ...(filtersBeside ? [t('builder.filter')] : []),
                  ...tools.map((tool) => tool.label),
                ]),
          ...(onlySources || singleTool || filtersBeside ? {} : { pinnedRef: setToolsPin }),
          children: filtersBeside ? (
            <>
              <section className="uia-stacked">{filter(undefined, 2)}</section>
              {toolsView ? <section className="uia-stacked">{toolsView}</section> : null}
            </>
          ) : (
            toolsView
          ),
          // Folded until it has something to show, as kunnskapsassistenten's Kilder; open from the
          // start when Chat stands here, or there would be nothing to ask in.
          ...(chatZone === 'secondary' ? { defaultCollapsed: false } : {}),
          // The next look titles the panel by how many tools it has: the tool's name for one
          // (dev-verktoy-1), else «Verktøy» with the switcher under it; 482 wide, as dev-kilder-hoyre.
          ...(next ? { title: singleTool ? singleTool.label : t('shell.tools') } : {}),
          ...(toolsWidth === undefined
            ? {}
            : { size: { width: toolsWidth, minWidth: Math.min(toolsWidth, toolsFloor) } }),
        }
      : undefined;

  // ── The main column ──
  const experiments = a.experiments;
  let main: ReactNode;
  if (nextSettings) {
    // Each page draws only what works here: the colour scheme the host keeps, the reader from the
    // sign-in, and the profile's trials. What genki cannot honour yet is not given, so not drawn.
    const feedback = a.profile?.menu?.feedback;
    // Under each page's rows, as the current look ends its one page.
    const settingsNote = a.profile?.settingsNote;
    main =
      settingsView === 'about-you' ? (
        <SettingsAboutYou
          {...aboutYouProps(a)}
          name={a.profile?.signedInAs}
          organisation={a.profile?.organisation}
        />
      ) : settingsView === 'beta' ? (
        <SettingsBeta
          experiments={experimentRows}
          onExperimentChange={a.setFlag}
          onAllOff={a.flagsOff}
          feedback={feedback}
          settingsNote={settingsNote}
        />
      ) : settingsView === 'privacy' ? (
        <SettingsPrivacy
          {...privacyMemoryProps(a, () => startTransition(() => setSettingsView('about-you')))}
        />
      ) : (
        <SettingsGeneral {...general} settingsNote={settingsNote} />
      );
  } else if (a.page === 'project' && a.projectView) {
    const view = a.projectView;
    const rows = a.threadRows ?? [];
    const threadsRead = a.threadRows !== undefined;
    const time = (at: string | number | Date) => Number(new Date(at));
    const inside = (id: string) =>
      rows
        .filter((row) => row.projectId === id)
        .sort((x, y) => time(y.updatedAt) - time(x.updatedAt));
    const shown =
      view.kind === 'page' || view.kind === 'edit'
        ? a.projectList?.find((p) => p.id === view.id)
        : undefined;
    if (view.kind === 'list') {
      // A card counts threads, so it waits for them. «Sist brukt»: the later of the edit and newest thread.
      main = (
        <ProjectList
          projects={(threadsRead ? a.projectList : undefined)?.map((project) => {
            const threads = inside(project.id);
            return {
              project,
              threads: threads.length,
              changedAt: Math.max(
                project.updatedAt ?? 0,
                ...threads.map((row) => time(row.updatedAt)),
              ),
            };
          })}
          failed={a.projectsFailed || (a.threadsFailed && !threadsRead)}
          onRetry={() => {
            if (a.projectsFailed) a.reloadProjects();
            if (!threadsRead) a.reloadThreads();
          }}
          onOpenProject={(project) => a.showProject(project.id)}
          onNewProject={() => a.newProject()}
          headingLevel={next || framed ? 2 : 1}
        />
      );
    } else
      main =
        view.kind === 'page' && shown ? (
          <ProjectPage
            project={shown}
            threads={inside(shown.id)}
            {...(a.projectDocuments
              ? {
                  documents: {
                    items: a.projectDocuments.rowsOf(shown.id),
                    count: a.projectDocuments.countOf(shown.id),
                    maxBytes: a.projectDocuments.maxBytes,
                    onUpload: (file: File) => a.projectDocuments?.upload(shown.id, file),
                    onRemove: (id: string) => void a.projectDocuments?.remove(shown.id, id),
                  },
                }
              : {})}
            created={view.created}
            threadHref={(thread) => a.hrefOf(thread.id)}
            onOpenThread={(thread) => a.leave(thread.id)}
            onAsk={(question) => a.askInProject(shown.id, question)}
            onEdit={() => a.editProject(shown.id)}
            onDelete={() => a.deleteProject(shown.id)}
            assistantName={name}
            goalInAnswers={a.projectGoalInAnswers}
            // The next look names the project in the top bar.
            showTitle={!next}
            headingLevel={framed ? 2 : 1}
          />
        ) : view.kind === 'page' ? null : (
          <ProjectForm
            key={view.kind === 'edit' ? view.id : 'new'}
            project={shown}
            threads={(looseThreads ?? [])
              .filter((row) => row.id !== (view.kind === 'new' ? view.thread : undefined))
              .toSorted((x, y) => time(y.updatedAt) - time(x.updatedAt))}
            {...(a.projectDocuments && view.kind === 'new'
              ? { documents: { maxBytes: a.projectDocuments.maxBytes } }
              : {})}
            onSubmit={a.saveProject}
            onCancel={a.cancelProject}
            headingLevel={next || framed ? 2 : 1}
          />
        );
  } else if (a.page === 'settings' && settingsOn) {
    main = (
      <Settings
        headingLevel={framed ? 2 : 1}
        colorScheme={a.colorScheme}
        onColorSchemeChange={(scheme) => a.onColorSchemeChange?.(scheme)}
        displayLevel={a.level}
        onDisplayLevelChange={a.setLevel}
        {...(experiments.length > 0
          ? {
              experiments: experiments.map((experiment) => ({
                ...experiment,
                on: a.flags.has(experiment.id),
              })),
              onExperimentChange: a.setFlag,
            }
          : {})}
        note={a.profile?.settingsNote}
      >
        {a.memory ? <SettingsAboutYou {...aboutYouProps(a)} headingLevel={framed ? 3 : 2} /> : null}
      </Settings>
    );
  } else {
    // Chat alone is the shell's child, as in kunnskapsassistenten, with no wrapper around it. With
    // Dokumentvisning beside it the wrapper stays, so opening a document moves nothing.
    const chatAlone =
      chatZone === 'main' &&
      filterZone !== 'main' &&
      a.documentZone !== 'main' &&
      unavailable.main.length === 0;
    // What each built-in block draws in the main column, where it stands there.
    const mainContent: Partial<Record<BlockId, ReactNode>> = {
      // Without Chat beside it, Fremgangsmåte has the column's head, as wide as the strip under
      // it. Its note is named by a heading, as the secondary panel's switcher names it there; the
      // steps name themselves on their own summary.
      ...(approachCard && chatZone !== 'main'
        ? {
            approach: approachSteps ? (
              <div key="approach" className="uia-main-approach">
                {approachSteps}
              </div>
            ) : (
              <section
                key="approach"
                className="uia-main-approach"
                aria-labelledby={approachHeadingId}
              >
                <Heading id={approachHeadingId} level={2} data-size="xs">
                  {t('builder.approach')}
                </Heading>
                {approachNote}
              </section>
            ),
          }
        : {}),
      ...(filterZone === 'main' ? { filter: <div key="filter">{filterStrip}</div> } : {}),
      ...(chatZone === 'main'
        ? {
            // Hidden, not gone, while a document stands in its place: the conversation keeps its
            // place and the field its text, and the way back finds the footnote.
            chat: (
              <div key="chat" className="uia-main-chat" hidden={chatHidden || undefined}>
                {chat(false, false)}
              </div>
            ),
          }
        : {}),
      // Beside Chat only while a document is open; without Chat, the document has the column.
      ...(a.documentZone === 'main' && (!a.documentOverChat || a.openDoc)
        ? {
            'document-view': (
              <div
                key="document-view"
                className="uia-main-document"
                onKeyDownCapture={escapeStaysInDrawer}
              >
                {documentView(true)}
              </div>
            ),
          }
        : {}),
    };
    const parts: ReactNode[] = builtInOrder('main').flatMap((id) =>
      mainContent[id] === undefined ? [] : [mainContent[id]],
    );
    parts.push(
      ...unavailable.main.map((ref, i) => (
        <BlockPlaceholder key={`unavailable-${i}`} blockRef={ref} level={2} />
      )),
    );
    if (!chatZone)
      parts.push(
        <EmptyState
          key="no-chat"
          title={t('assembly.noChatTitle')}
          description={t('assembly.noChat')}
        />,
      );
    // The main column cannot go, as a panel can: say it is empty rather than draw nothing.
    if (parts.length === 0)
      parts.push(
        <Paragraph key="empty" data-size="sm" className="uia-quiet">
          {t('assembly.emptyMain')}
        </Paragraph>,
      );
    main = chatAlone ? (
      chat(false, true)
    ) : (
      <div className="uia-main">
        {pageHeading}
        {parts}
      </div>
    );
  }

  const settingsPage = a.page === 'settings' && settingsOn;
  const projectPage = a.page === 'project';
  // The top bar's title on «Prosjekter»: the page, the project, or the form (P1, P2).
  const onProject = projectPage ? a.projectView : undefined;
  const projectTitle =
    onProject?.kind === 'list'
      ? t('projects.heading')
      : onProject?.kind === 'new'
        ? t('projects.newProject')
        : onProject?.kind === 'edit'
          ? t('projects.editHeading')
          : onProject?.kind === 'page'
            ? a.projectList?.find((p) => p.id === onProject.id)?.name
            : undefined;
  // P3: «Legg i prosjekt» over the conversation of a thread genki keeps.
  const thread = a.currentId ? a.threadRows?.find((row) => row.id === a.currentId) : undefined;
  const moveThread =
    a.projectsOn && a.page === 'chat' && thread ? (
      <MoveThread
        projects={a.projectList ?? []}
        currentProjectId={thread.projectId}
        documents={a.projectDocuments !== undefined}
        onMove={(project) => void a.moveThread(thread.id, project)}
        onNewProject={() => a.newProject(thread.id)}
      />
    ) : undefined;
  const christmas = christmasShown(decorations);
  return (
    <Shell
      {...(christmas ? { className: 'uib-christmas', ornament: <ChristmasLights /> } : {})}
      primary={primary}
      // P3: «Legg i prosjekt» on the title's line in the next look, over the conversation otherwise.
      {...(moveThread ? (next ? { mainActions: moveThread } : { mainPinned: moveThread }) : {})}
      secondary={nextSettings ? undefined : secondary}
      request={a.request}
      // The next look: cards, and the thread's title as the page's `h1` over the conversation.
      // «Innstillinger» keeps its own `h1` until it gets its own panels.
      {...(next
        ? {
            frame: 'cards' as const,
            mainTitle: settingsPage ? undefined : projectPage ? projectTitle : a.threadTitle,
          }
        : {})}
      // Beside the filter's panel the conversation is 624 wide at 1720 (dev-filter-panel), so both
      // panels stay open there.
      {...(Object.keys(mainSize).length > 0 ? { mainSize } : {})}
      mainId={mainId}
      mainLabel={mainLabel}
      frameWidth={frameWidth}
      initialLayout={a.shellLayout}
      onLayoutChange={a.onShellLayout}
      skipLinks={
        a.page === 'chat' && chatZone === 'main' && !chatHidden ? (
          <SkipLink
            href={`#${fieldId ?? 'composer-field'}`}
            onClick={(event) => {
              event.preventDefault();
              a.fieldRef.current?.focus();
            }}
          >
            {t('assembly.skipToField', { modifier: modifier() })}
          </SkipLink>
        ) : null
      }
    >
      {christmas && next && frameWidth === undefined ? <Snow /> : null}
      {settingsPage || projectPage ? (
        <Suspense fallback={<div aria-busy="true" />}>{main}</Suspense>
      ) : (
        main
      )}
    </Shell>
  );
};
