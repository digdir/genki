import {
  Button,
  Details,
  Heading,
  Link,
  Paragraph,
  Switch,
  Textarea,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { useContext, useRef, useState, type ReactNode } from 'react';
import type { ServiceDefinition } from '../../data/service-definition';
import { flowOf } from '../../data/service-form';
import {
  languageInstructionsOf,
  languagesOf,
  perLanguageInstructions,
  sharedInstructionsOf,
  withLanguageInstruction,
  withSharedInstructions,
  type AnswerLanguage,
} from '../../data/service-languages';
import { defaultInstructionsOf } from '../../data/strategies';
import { useT, type T } from '../../i18n';
import { lineDiff } from '../quality/diff';
import { DiffLines } from '../quality/DiffLines';
import { defaultInstructions, promptFileOf } from '../services/SetupTab';
import {
  LanguageInstructionPanel,
  languageName,
  useInheritedHouseStyle,
} from '../services/LanguageInstructionTabs';
import { useServiceV3 } from './context';
import { useRecipeLine } from './recipe-line';
import { stepName, useStepBlocks } from './setup-how';
import { useFlow } from './step-composer';
import type { Step } from '../../data/stepflows';
import { ComparedEdition, SetupSection, useOtherEdition } from './setup-parts';
import { v3Href, v3Published } from './tabs';

export interface OutlineHeading {
  title: string;
  line: number;
}

export const headingsOf = (text: string): OutlineHeading[] =>
  text.split('\n').flatMap((line, i) => {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    return m?.[1] ? [{ title: m[1], line: i }] : [];
  });

export const withToday = (text: string, now: Date) =>
  text.replaceAll(
    '{date}',
    new Intl.DateTimeFormat('nb-NO', {
      timeZone: 'Europe/Oslo',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(now),
  );

const instructionFile = /\.(txt|md)$/i;

export const LoadFromFile = ({
  current,
  onLoad,
}: {
  current: string;
  onLoad: (text: string) => void;
}) => {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ name: string; text: string }>();
  const [undo, setUndo] = useState<{ before: string; loaded: string }>();
  const load = (text: string) => {
    setUndo({ before: current, loaded: text });
    setPending(undefined);
    onLoad(text);
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        accept=".txt,.md,text/plain,text/markdown"
        hidden
        aria-label={t('v3Setup.loadFromFile')}
        data-testid="instructions-file"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file || !instructionFile.test(file.name)) return;
          const text = await file.text();
          if (current.trim()) setPending({ name: file.name, text });
          else load(text);
        }}
      />
      {pending ? (
        <>
          <Button
            variant="secondary"
            data-size="sm"
            aria-label={t('v3Setup.loadFromFileReplaceLabel', { name: pending.name })}
            onClick={() => load(pending.text)}
          >
            {t('v3Setup.loadFromFileReplace')}
          </Button>
          <Button
            variant="tertiary"
            data-size="sm"
            className="v3-setup-instr-action"
            onClick={() => setPending(undefined)}
          >
            {t('v3Setup.loadFromFileCancel')}
          </Button>
        </>
      ) : undo && undo.loaded === current ? (
        <Button
          variant="tertiary"
          data-size="sm"
          className="v3-setup-instr-action"
          onClick={() => {
            onLoad(undo.before);
            setUndo(undefined);
          }}
        >
          {t('v3Setup.undo')}
        </Button>
      ) : (
        <Button
          variant="tertiary"
          data-size="sm"
          className="v3-setup-instr-action"
          onClick={() => input.current?.click()}
        >
          {t('v3Setup.loadFromFile')}
        </Button>
      )}
    </>
  );
};

export const changedLines = (before: string | undefined, text: string) => {
  const lines =
    before === undefined || before === text
      ? []
      : lineDiff(before, text).filter(([, line]) => line.trim() !== '');
  return {
    added: lines.filter(([op]) => op === 'add').length,
    removed: lines.filter(([op]) => op === 'remove').length,
  };
};

const linesText = (t: T, { added, removed }: { added: number; removed: number }) =>
  [
    added ? t('v3Setup.linesAdded', { count: added }) : '',
    removed ? t('v3Setup.linesRemoved', { count: removed }) : '',
  ]
    .filter(Boolean)
    .join(', ');

export const linesChangedText = (t: T, lines: { added: number; removed: number }) => {
  const text = linesText(t, lines);
  return text ? t('v3Setup.sinceInUse', { changes: text }) : undefined;
};

interface InstructionSources {
  definition: ServiceDefinition;
  files: Record<string, string>;
  inUse: ServiceDefinition | undefined;
  inUseFiles: Record<string, string>;
}

const instructionTexts = ({ definition, files, inUse, inUseFiles }: InstructionSources) => {
  const ref = sharedInstructionsOf(definition.spec);
  const file = promptFileOf(ref, files);
  const text = file ? (files[file] ?? '') : ref;
  const inUseRef = inUse ? sharedInstructionsOf(inUse.spec) : undefined;
  const inUseFile = inUseRef ? promptFileOf(inUseRef, inUseFiles) : undefined;
  const before = inUseFile ? (inUseFiles[inUseFile] ?? '') : inUseRef;
  return { file, text, before };
};

export const instructionChangeSize = (t: T, sources: InstructionSources) => {
  const { text, before } = instructionTexts(sources);
  return linesText(t, changedLines(before, text)) || undefined;
};

const useInstructions = () => {
  const { definition, files, editFile, patch, inUse, inUseFiles } = useServiceV3();
  const { file, text, before } = instructionTexts({ definition, files, inUse, inUseFiles });
  const set = (next: string) =>
    file && next.trim()
      ? editFile(file, next)
      : patch((cur) => withSharedInstructions(cur.spec, next));
  return { text, before, set };
};

const Meta = ({ text: shown, before: other }: { text: string; before: string | undefined }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const inTest = useContext(ComparedEdition) === 'test';
  const { shown: compared } = useOtherEdition();
  const before = !compared ? undefined : inTest ? shown : other;
  const text = inTest ? (other ?? shown) : shown;
  const changed = linesText(t, changedLines(before, text));
  const lines = !changed
    ? undefined
    : inTest
      ? t('v3Setup.inTest', { changes: changed })
      : t('v3Setup.sinceInUse', { changes: changed });
  return (
    <>
      <span className="v3-setup-instr-meta">
        {lines ? (
          <Button
            variant="tertiary"
            data-size="sm"
            className="v3-setup-instr-action"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {lines}
          </Button>
        ) : null}
      </span>
      {lines && open && before !== undefined ? (
        <div className="v3-setup-instr-diff">
          <DiffLines title={t('v3Setup.showDiff')} before={before} after={text} />
        </div>
      ) : null}
    </>
  );
};

const usePanel = (own = false, part: 'all' | 'text' = 'text', labelHidden = false) => {
  const t = useT();
  const { api, tenant, definition, patch, readOnly } = useServiceV3();
  const inherited = useInheritedHouseStyle(api, tenant);
  return (l: AnswerLanguage, fullPrompt = false) => (
    <LanguageInstructionPanel
      key={l}
      definition={definition}
      patch={patch}
      language={l}
      inherited={inherited}
      readOnly={readOnly}
      readOnlyAsText
      houseStyleReadOnly
      fullPrompt={fullPrompt}
      part={part}
      {...(own
        ? {
            textLabel: t('v3Setup.instructionsOwnText'),
            textHelp: t('v3Setup.instructionsOwnDesc'),
            textLabelHidden: labelHidden,
            rows: 4,
          }
        : {})}
    />
  );
};

/** The texts per answer language, on Avansert → Instruksjoner. */
export const LanguageTexts = () => {
  const t = useT();
  const { definition, readOnly } = useServiceV3();
  const languages = languagesOf(definition.spec);
  const [chosen, setChosen] = useState<AnswerLanguage>();
  const language = chosen && languages.includes(chosen) ? chosen : (languages[0] ?? 'nb');
  const fixed = !!flowOf(definition.spec) || definition.spec.strategy.id === 'remote-agent';
  const recipe = useRecipeLine(definition.spec);
  const panel = usePanel(!!recipe, 'all');
  if (definition.spec.strategy.id === 'remote-agent')
    return <Paragraph data-size="sm">{t('v3Advanced.instructionsRemote')}</Paragraph>;
  if (readOnly)
    return (
      <div className="v3-setup-languages">
        {languages.map((l) => (
          <div key={l} className="stack-xs">
            {languages.length > 1 ? (
              <Heading level={3} data-size="2xs">
                {t(languageName(l))}
              </Heading>
            ) : null}
            {panel(l, !fixed)}
          </div>
        ))}
      </div>
    );
  return (
    <div className="v3-setup-languages">
      {languages.length > 1 ? (
        <ToggleGroup
          data-size="sm"
          aria-label={t('languageTabs.tabsLabel')}
          value={language}
          onChange={(v) => setChosen(v as AnswerLanguage)}
        >
          {languages.map((l) => (
            <ToggleGroup.Item key={l} value={l}>
              {t(languageName(l))}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup>
      ) : null}
      {panel(language, !fixed)}
    </div>
  );
};

/** The service's own text in its main language, where Oppsett has no other instructions to edit. */
const MainLanguageText = ({ foot }: { foot: (language: AnswerLanguage) => ReactNode }) => {
  const { definition } = useServiceV3();
  const language = languagesOf(definition.spec)[0] ?? 'nb';
  const panel = usePanel(true, 'text', true);
  return (
    <div className="v3-setup-languages v3-setup-own-text">
      {panel(language)}
      {foot(language)}
    </div>
  );
};

/** Historikk opens Logg, which a service only has once it is published. */
const useHistoryShown = () => v3Published(useServiceV3());

/** Whether a language has text of its own, kept on Avansert → Instruksjoner. */
const hasLanguageTexts = (definition: ServiceDefinition) =>
  Object.values(languageInstructionsOf(definition.spec)).some((text) => !!text?.trim());

/** Whether a language other than the main one has text of its own, which Oppsett does not show. */
const hasOtherLanguageTexts = (definition: ServiceDefinition) => {
  const main = languagesOf(definition.spec)[0] ?? 'nb';
  return Object.entries(languageInstructionsOf(definition.spec)).some(
    ([language, text]) => language !== main && !!text?.trim(),
  );
};

const builtInFor: Record<string, string> = {
  synthesize: 'rag-single-shot',
  agent: 'agent-loop',
};

const promptParams = ['instructions', 'generationPrompt', 'systemPrompt', 'system', 'prompt'];

interface InstructionStep {
  id: string;
  name: string;
  summary: string;
  dated: boolean;
  text: string;
}

const flatSteps = (steps: Step[]): Step[] =>
  steps.flatMap((step) =>
    step.kind === 'repeat' || step.kind === 'foreach'
      ? [step, ...flatSteps(step.steps)]
      : step.kind === 'branch'
        ? [step, ...step.cases.flatMap((c) => flatSteps(c.steps)), ...flatSteps(step.else)]
        : [step],
  );

const useInstructionSteps = (): InstructionStep[] => {
  const t = useT();
  const { definition } = useServiceV3();
  const locale = t.locale === 'en' ? 'en' : 'nb';
  const [flow] = useFlow(flowOf(definition.spec) || undefined);
  const steps = flow.status === 'ready' ? (flow.data?.flow.steps ?? []) : [];
  const blocks = useStepBlocks(steps.length > 0);
  return flatSteps(steps).flatMap((step) => {
    if (step.kind !== 'block') return [];
    const name = step.block.split('@')[0] ?? '';
    const schema = blocks.find((b) => b.name === name);
    const props = (schema?.params as { properties?: Record<string, unknown> } | undefined)
      ?.properties;
    const keys = promptParams.filter((k) => props?.[k] !== undefined);
    const agent = step.p.agent as { instructions?: unknown } | undefined;
    const literal = [...keys.map((k) => step.p[k]), agent?.instructions].find(
      (v): v is string => typeof v === 'string' && v.trim() !== '' && !v.includes('{{'),
    );
    const builtIn = builtInFor[name]
      ? defaultInstructionsOf(builtInFor[name], t.locale)?.text
      : undefined;
    if (!keys.length && !builtIn) return [];
    const raw = literal ?? builtIn ?? '';
    return [
      {
        id: step.id,
        name: stepName(step, blocks, locale),
        summary: schema?.summary[locale] ?? '',
        dated: raw.includes('{date}'),
        text: withToday(raw, new Date()),
      },
    ];
  });
};

const BuiltInText = ({ step }: { step: InstructionStep }) => {
  const t = useT();
  const [shown, setShown] = useState(false);
  const lines = [step.summary, step.dated ? t('v3Setup.instructionsBuiltInDate') : '']
    .filter(Boolean)
    .join(' ');
  return (
    <>
      {lines ? <Paragraph data-size="sm">{lines}</Paragraph> : null}
      <Button
        variant="tertiary"
        data-size="sm"
        className="v3-setup-instr-action"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
      >
        {t('v3Setup.instructionsBuiltInText')}
      </Button>
      {shown ? (
        <div className="v3-setup-instr v3-setup-instr-read" tabIndex={0}>
          {step.text}
        </div>
      ) : null}
    </>
  );
};

const OwnInstructions = () => {
  const t = useT();
  const historyShown = useHistoryShown();
  const { definition, inUse, routeId, edition, readOnly, patch } = useServiceV3();
  const steps = useInstructionSteps();
  return (
    <>
      <MainLanguageText
        foot={(language) => (
          <div className="v3-setup-instr-foot">
            <Meta
              text={languageInstructionsOf(definition.spec)[language] ?? ''}
              before={inUse ? (languageInstructionsOf(inUse.spec)[language] ?? '') : undefined}
            />
            <span className="v3-setup-instr-actions">
              {readOnly ? null : (
                <LoadFromFile
                  current={languageInstructionsOf(definition.spec)[language] ?? ''}
                  onLoad={(text) =>
                    patch((cur) => withLanguageInstruction(cur.spec, language, text || undefined))
                  }
                />
              )}
              {historyShown ? (
                <Button asChild variant="tertiary" data-size="sm" className="v3-setup-instr-action">
                  <a href={v3Href(routeId, 'log', edition, '/changes')}>{t('v3Setup.history')}</a>
                </Button>
              ) : null}
            </span>
          </div>
        )}
      />
      {steps.map((step) =>
        step.text ? (
          <Details
            key={step.id}
            data-size="sm"
            className="v3-setting-details v3-setup-instr-builtin"
          >
            <Details.Summary>
              {steps.length > 1
                ? t('v3Setup.instructionsBuiltInNamed', { name: step.name })
                : t('v3Setup.instructionsBuiltIn')}
            </Details.Summary>
            <Details.Content>
              <BuiltInText step={step} />
            </Details.Content>
          </Details>
        ) : null,
      )}
    </>
  );
};

export const InstructionsSection = ({ onBig }: { onBig: () => void }) => {
  const t = useT();
  const historyShown = useHistoryShown();
  const { definition, readOnly, routeId, edition } = useServiceV3();
  const { text, before, set } = useInstructions();
  const fixed = flowOf(definition.spec) || definition.spec.strategy.id === 'remote-agent';
  const recipe = useRecipeLine(definition.spec);
  const perLanguage = perLanguageInstructions(definition.spec);
  const byLanguage = definition.spec.strategy.id !== 'remote-agent';
  const note = !fixed
    ? undefined
    : recipe
      ? t('v3Setup.instructionsInSteps', { name: recipe.name })
      : defaultInstructions(t, definition.spec);
  return (
    <SetupSection
      id="omrade-instructions"
      title={t('v3Setup.instructionsTitle')}
      lead={t('v3Setup.instructionsLead')}
      question={t('v3Setup.instructionsAsk')}
      improve={
        recipe
          ? !!languageInstructionsOf(definition.spec)[
              languagesOf(definition.spec)[0] ?? 'nb'
            ]?.trim()
          : !fixed && !!text.trim()
      }
    >
      {recipe ? (
        <OwnInstructions />
      ) : note ? (
        <Paragraph data-size="sm">
          {note}
          {recipe && !readOnly ? (
            <>
              {' '}
              <Link href={v3Href(routeId, 'advanced', edition, '/how')}>
                {t('v3Setup.instructionsOwn')}
              </Link>
            </>
          ) : null}
        </Paragraph>
      ) : perLanguage ? (
        <Paragraph data-size="sm">{t('languageTabs.sharedUnused')}</Paragraph>
      ) : readOnly ? (
        <div className="v3-setup-instr v3-setup-instr-read" tabIndex={0}>
          {text}
        </div>
      ) : (
        <Textarea
          className="v3-setup-instr"
          aria-label={t('v3Setup.instructionsTitle')}
          rows={4}
          value={text}
          onChange={(e) => set(e.target.value)}
        />
      )}
      {note || perLanguage ? null : (
        <div className="v3-setup-instr-foot">
          <Meta text={text} before={before} />
          <span className="v3-setup-instr-actions">
            {readOnly ? null : (
              <>
                <LoadFromFile current={text} onLoad={set} />
                <Button
                  variant="tertiary"
                  data-size="sm"
                  className="v3-setup-instr-action"
                  onClick={onBig}
                >
                  {t('v3Setup.openEditor')}
                </Button>
              </>
            )}
            {historyShown ? (
              <Button asChild variant="tertiary" data-size="sm" className="v3-setup-instr-action">
                <a href={v3Href(routeId, 'log', edition, '/changes')}>{t('v3Setup.history')}</a>
              </Button>
            ) : null}
          </span>
        </div>
      )}
      {byLanguage &&
      (recipe ? hasOtherLanguageTexts(definition) : perLanguage || hasLanguageTexts(definition)) ? (
        <Paragraph data-size="sm">
          {t('v3Setup.languageTextsElsewhere')}{' '}
          <Link href={v3Href(routeId, 'advanced', edition, '/instructions')}>
            {t('v3Setup.languageTextsLink')}
          </Link>
        </Paragraph>
      ) : null}
    </SetupSection>
  );
};

export const BigEditor = ({ onClose }: { onClose: () => void }) => {
  const t = useT();
  const historyShown = useHistoryShown();
  const { definition, routeId, edition } = useServiceV3();
  const { text, before, set } = useInstructions();
  const [diff, setDiff] = useState(false);
  const [builtIn, setBuiltIn] = useState(false);
  const [at, setAt] = useState<number>();
  const area = useRef<HTMLTextAreaElement>(null);
  const outline = headingsOf(text);
  const found = defaultInstructionsOf(definition.spec.strategy.id, t.locale);
  const sections = found?.sections.length
    ? found.sections
    : found?.text
      ? [
          {
            id: 'text',
            title: t('v3Setup.builtInTitle'),
            reason: '',
            text: withToday(found.text, new Date()),
          },
        ]
      : [];
  const jump = (line: number) => {
    setAt(line);
    setDiff(false);
    setBuiltIn(false);
    requestAnimationFrame(() => {
      const el = area.current;
      if (!el) return;
      const height = parseFloat(getComputedStyle(el).lineHeight) || 20;
      el.scrollTop = line * height;
      const offset = text.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0);
      el.focus({ preventScroll: true });
      el.setSelectionRange(offset, offset);
    });
  };
  return (
    <section id="omrade-instructions" className="v3-setup-big" aria-labelledby="v3-setup-big-h">
      <div className="v3-setup-big-head">
        <Heading level={2} data-size="xs" id="v3-setup-big-h">
          {t('v3Setup.instructionsTitle')}
        </Heading>
        <span className="v3-setup-big-tools">
          {before !== undefined ? (
            <Switch
              data-size="sm"
              label={t('v3Setup.showDiff')}
              checked={diff}
              onChange={() => {
                setDiff((on) => !on);
                setBuiltIn(false);
              }}
            />
          ) : null}
          <Button variant="tertiary" data-size="sm" onClick={onClose}>
            {t('v3Setup.closeEditor')}
          </Button>
        </span>
      </div>
      <div className="v3-setup-big-body">
        <nav className="v3-setup-outline" aria-label={t('v3Setup.outline')}>
          <span className="v3-setup-outline-title">{t('v3Setup.outline')}</span>
          <ul>
            {outline.map((h) => (
              <li key={`${h.line}-${h.title}`}>
                <button
                  type="button"
                  aria-current={at === h.line && !builtIn ? 'true' : undefined}
                  onClick={() => jump(h.line)}
                >
                  {h.title}
                </button>
              </li>
            ))}
          </ul>
          {sections.length ? (
            <button
              type="button"
              className="v3-setup-outline-builtin"
              aria-pressed={builtIn}
              onClick={() => {
                setBuiltIn((on) => !on);
                setDiff(false);
              }}
            >
              {t('v3Setup.builtIn')}
            </button>
          ) : null}
        </nav>
        <div className="v3-setup-big-editor">
          {builtIn ? (
            <div className="v3-setup-builtin">
              {sections.map((s) => (
                <div key={s.id}>
                  <Heading level={3} data-size="2xs">
                    {s.title}
                  </Heading>
                  <div className="v3-setup-instr v3-setup-instr-read">{s.text}</div>
                </div>
              ))}
            </div>
          ) : diff && before !== undefined ? (
            <DiffLines title={t('v3Setup.showDiff')} before={before} after={text} />
          ) : (
            <Textarea
              ref={area}
              className="v3-setup-instr v3-setup-instr-big"
              aria-label={t('v3Setup.instructionsTitle')}
              value={text}
              onChange={(e) => set(e.target.value)}
            />
          )}
          <div className="v3-setup-instr-foot">
            <Meta text={text} before={before} />
            {historyShown ? (
              <Button asChild variant="tertiary" data-size="sm" className="v3-setup-instr-action">
                <a href={v3Href(routeId, 'log', edition, '/changes')}>{t('v3Setup.history')}</a>
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
};
