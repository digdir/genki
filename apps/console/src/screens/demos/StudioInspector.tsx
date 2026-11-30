import {
  Button,
  Details,
  Heading,
  Label,
  Paragraph,
  Select,
  Switch,
  Tag,
  Textarea,
  Textfield,
} from '@digdir/designsystemet-react';
import {
  demoTemplates,
  demoVoiceOf,
  filmPalettes,
  filmStyles,
  pageProblem,
  sceneProblem,
  type FilmScene,
  type FilmStyle,
  type SceneTemplate,
} from '@genai/contracts';
import { useFormat } from '@genai/i18n/react';
import { useId, type ReactNode } from 'react';
import type { DemoDetail, DemoRecording, DemoStep } from '../../api';
import { useT, type PlainKey } from '../../i18n';
import {
  chapterCardSeconds,
  type Chapter,
  type Scene,
  type SceneStep,
  type Timeline,
} from './film';
import { commandLine, describeCommand } from './commands';
import { clock, scoreOf, toneOf, type Edition } from './shared';
import { sceneKindLabel, type Selection } from './StudioTimeline';

const Section = ({ children }: { children: ReactNode }) => (
  <div className="insp-section">{children}</div>
);

const Facts = ({ rows }: { rows: [string, ReactNode][] }) => (
  <dl className="insp-facts">
    {rows.map(([k, v]) => (
      <div key={k}>
        <dt>{k}</dt>
        <dd>{v}</dd>
      </div>
    ))}
  </dl>
);

const Crumb = ({ onFilm, children }: { onFilm: () => void; children: ReactNode }) => {
  const t = useT();
  return (
    <div className="insp-row">
      <button type="button" className="insp-crumb" onClick={onFilm}>
        {t('studio.film')}
      </button>
      <span className="muted small" aria-hidden="true">
        /
      </span>
      {children}
    </div>
  );
};

export interface StudioClaim {
  i: number;
  text: string;
  source: string;
}

export const claimsOfLine = (claims: StudioClaim[], say: string) =>
  claims.filter((c) => c.text.trim() && say.toLowerCase().includes(c.text.trim().toLowerCase()));

const styleLabel = {
  digdir: 'studio.lookDigdir',
  walkthrough: 'studio.lookWalkthrough',
} as const;

export const styleName = (style: FilmStyle, t: ReturnType<typeof useT>) => t(styleLabel[style]);

export type StepSound = Pick<DemoStep, 'still' | 'music' | 'effect' | 'cardEffect'>;

export const soundOf = (step: DemoStep | undefined): StepSound => ({
  ...(step?.still ? { still: step.still } : {}),
  ...(step?.music ? { music: step.music } : {}),
  ...(step?.effect ? { effect: step.effect } : {}),
  ...(step?.cardEffect ? { cardEffect: step.cardEffect } : {}),
});

const withSound = <K extends keyof StepSound>(
  sound: StepSound,
  key: K,
  value: StepSound[K] | undefined,
): StepSound => soundOf({ say: '', ...sound, [key]: value });

const stepEffectLabels = [
  ['', 'studio.effectAuto'],
  ['click', 'studio.effectClick'],
  ['pop', 'studio.effectPop'],
  ['none', 'studio.effectNone'],
] as const;

const chapterMusicLabels = [
  ['', 'studio.musicAsFilm'],
  ['pulse', 'studio.musicPulse'],
  ['lift', 'studio.musicLift'],
  ['silent', 'studio.musicSilent'],
] as const;

const cardEffectLabels = [
  ['', 'studio.cardWhoosh'],
  ['none', 'studio.cardNone'],
] as const;

const SoundSelect = <V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly (readonly [V | '', PlainKey])[];
  onChange: (value: V | undefined) => void;
}) => {
  const t = useT();
  const id = useId();
  return (
    <div className="insp-field">
      <Label htmlFor={id}>{label}</Label>
      <Select
        id={id}
        data-size="sm"
        value={value}
        onChange={(e) => onChange((e.target.value || undefined) as V | undefined)}
      >
        {options.map(([v, key]) => (
          <Select.Option key={v} value={v}>
            {t(key)}
          </Select.Option>
        ))}
      </Select>
    </div>
  );
};

export const FilmInspector = ({
  demo,
  meta,
  editions,
  shown,
  onShow,
  style,
  onStyle,
  voice,
  music,
  claims,
  onShowStep,
  spent,
  next,
}: {
  demo: DemoDetail;
  meta: string;
  editions: Edition[];
  shown: string | undefined;
  onShow: (recording: string) => void;
  style: FilmStyle;
  onStyle: (style: FilmStyle) => void;
  voice: string;
  music: string | undefined;
  claims: StudioClaim[];
  onShowStep: (step: number) => void;
  spent: { spent: number; cap: number } | undefined;
  next: string;
}) => {
  const t = useT();
  const f = useFormat();
  const recent = [...editions].reverse().slice(0, 4);
  const missing = claims.filter((c) => !c.source.trim());
  const firstMissing = missing
    .map((c) => demo.steps.findIndex((s) => claimsOfLine([c], s.say).length > 0) + 1)
    .find((n) => n > 0);
  return (
    <div className="insp">
      <Section>
        <Heading level={2} data-size="xs">
          {t('studio.film')}
        </Heading>
        <span className="muted small">{meta}</span>
      </Section>
      {recent.length ? (
        <Section>
          <Heading level={3} data-size="2xs">
            {t('studio.editions')}
          </Heading>
          <ul className="insp-editions">
            {recent.map((e) => (
              <li key={e.recording.id}>
                <span className="insp-edition">
                  <strong>{t('studio.edition', { n: e.n })}</strong>
                  <span className="muted xs">
                    {f.date(e.recording.finishedAt ?? e.recording.startedAt, 'medium')}
                  </span>
                </span>
                {e.recording.id === shown ? (
                  <Tag data-color="success" data-size="sm">
                    {t('studio.shown')}
                  </Tag>
                ) : (
                  <Button
                    variant="tertiary"
                    data-size="sm"
                    aria-label={t('studio.showEdition', { n: e.n })}
                    onClick={() => onShow(e.recording.id)}
                  >
                    {t('studio.show')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {editions.length > recent.length ? (
            <span className="muted xs">
              {t('studio.olderEditions', { count: editions.length - recent.length })}
            </span>
          ) : null}
        </Section>
      ) : null}
      <Section>
        <Heading level={3} data-size="2xs">
          {t('studio.look')}
        </Heading>
        <div className="insp-looks">
          {filmStyles.map((id) => (
            <button
              key={id}
              type="button"
              className={`insp-look is-${id}`}
              aria-pressed={style === id}
              onClick={() => onStyle(id)}
            >
              <span
                className="insp-look-frame"
                style={{ background: filmPalettes[id].accentBase }}
                aria-hidden="true"
              >
                <span />
              </span>
              <strong>{styleName(id, t)}</strong>
            </button>
          ))}
        </div>
      </Section>
      <Section>
        <div className="insp-row">
          <Heading level={3} data-size="2xs">
            {t('studio.voice')}
          </Heading>
          <span className="small insp-end">{voice}</span>
        </div>
        <span className="small">
          {t('studio.musicAndCaptions')}: {music ?? t('studio.noMusic')}
        </span>
        <div>
          <Button asChild variant="secondary" data-size="sm">
            <a href={soundHref(demo.id)}>{t('studio.voiceAndSound')}</a>
          </Button>
        </div>
      </Section>
      <Section>
        <Heading level={3} data-size="2xs">
          {t('studio.claims')}
        </Heading>
        {claims.length ? (
          <div className="insp-row">
            <span className="small">{t('studio.claimsCount', { count: claims.length })}</span>
            {missing.length ? (
              <Tag data-color="danger" data-size="sm">
                {t('studio.claimsWithoutSource', { count: missing.length })}
              </Tag>
            ) : (
              <Tag data-color="success" data-size="sm">
                {t('studio.claimsAllSourced')}
              </Tag>
            )}
          </div>
        ) : (
          <span className="small muted">{t('studio.claimsNone')}</span>
        )}
        {firstMissing ? (
          <div>
            <Button variant="secondary" data-size="sm" onClick={() => onShowStep(firstMissing)}>
              {t('studio.showStep', { n: firstMissing })}
            </Button>
          </div>
        ) : null}
      </Section>
      <Section>
        <Heading level={3} data-size="2xs">
          {t('studio.cost')}
        </Heading>
        <Facts
          rows={[
            [
              t('studio.spent'),
              spent
                ? t('studio.spentOfCap', { spent: f.decimal(spent.spent, 2), cap: spent.cap })
                : t('studio.spentNothing'),
            ],
            [t('studio.next'), next],
          ]}
        />
      </Section>
    </div>
  );
};

export const soundHref = (id: string) => `#/demos?demo=${encodeURIComponent(id)}&sound=1`;

type Look = SceneStep & { page?: string | undefined };

type SceneField = 'title' | 'subtitle' | 'question' | 'address' | 'definition';

const fieldsOf: Record<SceneTemplate, readonly SceneField[]> = {
  title: ['title', 'subtitle'],
  screen: ['title', 'question'],
  board: ['title'],
  code: ['title', 'definition'],
  close: ['question', 'address'],
  diagram: ['title'],
};

const fieldLabel = {
  title: 'studio.sceneFieldTitle',
  subtitle: 'studio.sceneFieldSubtitle',
  question: 'studio.sceneFieldQuestion',
  address: 'studio.sceneFieldAddress',
  definition: 'studio.sceneFieldDefinition',
} as const;

const keptFields: Record<SceneTemplate, readonly string[]> = {
  title: ['title', 'logo', 'subtitle', 'centre', 'items', 'base', 'reveal'],
  screen: ['title', 'question', 'series'],
  board: ['title', 'columns'],
  code: ['eyebrow', 'title', 'text', 'definition', 'lines'],
  close: ['question', 'action', 'address'],
  diagram: ['title', 'centre', 'parts', 'groups'],
};

export const asTemplate = (scene: FilmScene | undefined, template: SceneTemplate): FilmScene => {
  const from = (scene ?? {}) as Record<string, unknown>;
  const kept = Object.fromEntries(
    keptFields[template].filter((k) => from[k] !== undefined).map((k) => [k, from[k]]),
  );
  return { ...kept, template } as FilmScene;
};

const withField = (scene: FilmScene, field: SceneField, value: string): FilmScene =>
  Object.fromEntries([
    ...Object.entries(scene).filter(([k]) => k !== field),
    ...(value ? [[field, value]] : []),
  ]) as unknown as FilmScene;

const PageField = ({ value, onChange }: { value: string; onChange: (page: string) => void }) => {
  const t = useT();
  const bad = value.trim() !== '' && pageProblem(value.trim()) !== undefined;
  return (
    <Textfield
      data-size="sm"
      label={t('studio.page')}
      description={t('studio.pageHelp')}
      value={value}
      error={bad ? t('studio.pageInvalid') : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  );
};

const SceneEditor = ({
  scene,
  step,
  look,
  onScene,
  onPage,
}: {
  scene: FilmScene | undefined;
  step: number;
  look: Look | undefined;
  onScene: (step: number, scene: FilmScene) => void;
  onPage: (step: number, page: string) => void;
}) => {
  const t = useT();
  const templateId = useId();
  const template = scene?.template ?? 'screen';
  const shown = scene ?? asTemplate(undefined, 'screen');
  const problem = scene ? sceneProblem(scene, 'recorder') : undefined;
  const templates: readonly SceneTemplate[] =
    template === 'diagram' ? [...demoTemplates, 'diagram'] : demoTemplates;
  return (
    <>
      <div className="insp-field">
        <Label htmlFor={templateId}>{t('studio.template')}</Label>
        <Select
          id={templateId}
          data-size="sm"
          value={template}
          onChange={(e) => onScene(step, asTemplate(scene, e.target.value as SceneTemplate))}
        >
          {templates.map((k) => (
            <Select.Option key={k} value={k}>
              {t(sceneKindLabel[k])}
            </Select.Option>
          ))}
        </Select>
      </div>
      {template === 'screen' ? (
        <PageField value={look?.page ?? ''} onChange={(page) => onPage(step, page)} />
      ) : null}
      {fieldsOf[template].map((field) => (
        <Textfield
          key={field}
          data-size="sm"
          label={t(fieldLabel[field])}
          {...(field === 'definition' ? { description: t('studio.sceneDefinitionHelp') } : {})}
          value={String((shown as unknown as Record<string, unknown>)[field] ?? '')}
          onChange={(e) => onScene(step, withField(shown, field, e.target.value))}
        />
      ))}
      {template === 'board' ? (
        <Paragraph data-size="sm" className="muted">
          {t('studio.sceneBoardColumns')}
        </Paragraph>
      ) : null}
      {problem ? (
        <Paragraph data-size="sm" className="insp-problem" role="status">
          {t('studio.sceneInvalid')}
        </Paragraph>
      ) : null}
    </>
  );
};

export const StudioInspector = ({
  demo,
  recording,
  timeline,
  chapters,
  scenes,
  selection,
  says,
  onSay,
  looks,
  onScene,
  onPage,
  sounds,
  onSound,
  music,
  changedSince,
  onRetake,
  retakeLabel,
  retakeBusy = false,
  onSelect,
  claims,
  onClaimSource,
}: {
  demo: DemoDetail;
  recording: DemoRecording | undefined;
  timeline: Timeline | undefined;
  chapters: Chapter[];
  scenes: Scene[];
  selection: Selection;
  says: string[];
  onSay: (step: number, text: string) => void;
  looks: Look[];
  onScene: (step: number, scene: FilmScene) => void;
  onPage: (step: number, page: string) => void;
  sounds: StepSound[];
  onSound: (step: number, sound: StepSound) => void;
  music: string | undefined;
  changedSince: ReadonlySet<number>;
  onRetake: ((step: number) => void) | undefined;
  retakeLabel?: (step: number) => string;
  retakeBusy?: boolean;
  onSelect: (selection: Selection, at?: number) => void;
  claims: StudioClaim[];
  onClaimSource: (claim: number, source: string) => void;
}) => {
  const t = useT();
  const f = useFormat();
  const shownId = useId();
  const spokenId = useId();
  const span = (from: number, to: number) => t('studio.span', { from: clock(from), to: clock(to) });
  const toFilm = () => onSelect({ kind: 'film' });

  if (selection.kind === 'line') {
    const n = selection.step;
    const step = demo.steps[n - 1];
    if (!step) return null;
    const line = timeline?.lines.find((l) => l.step === n);
    const scene = scenes.find((s) => s.steps.includes(n));
    const score = scoreOf(recording, n);
    const provider = demoVoiceOf(demo.voice)?.provider;
    const spoken = provider ? step.spoken?.[provider] : undefined;
    const camera = timeline?.camera.find((c) => line && c.at >= line.from && c.at < line.to);
    const voice =
      demoVoiceOf(recording?.voice ?? demo.voice)?.name ?? recording?.voice ?? demo.voice;
    const mine = claimsOfLine(claims, says[n - 1] ?? '');
    const sound = sounds[n - 1] ?? {};
    const chapter = chapters.find((c) => c.steps.includes(n));
    return (
      <div className="insp">
        <Section>
          <Crumb onFilm={toFilm}>
            <Heading level={2} data-size="xs">
              {t('studio.lineHeading', { n })}
            </Heading>
            {scene ? (
              <Tag data-color="neutral" data-size="sm">
                {t(sceneKindLabel[scene.kind])}
              </Tag>
            ) : null}
            {score ? (
              <span className={`score is-${toneOf(score.score)}`}>{score.score}</span>
            ) : null}
            {line ? <span className="muted insp-end">{span(line.from, line.to)}</span> : null}
          </Crumb>
          {scene ? (
            <span className="muted small">
              {t('studio.sceneOf', {
                n: scene.n,
                name: scene.name || t(sceneKindLabel[scene.kind]),
              })}
            </span>
          ) : null}
          {changedSince.has(n) ? (
            <span className="script-changed">{t('studio.changedSince')}</span>
          ) : null}
          {onRetake ? (
            <div>
              <Button
                variant="secondary"
                data-size="sm"
                disabled={retakeBusy}
                onClick={() => onRetake(n)}
              >
                {retakeLabel?.(n) ?? t('studio.retake')}
              </Button>
            </div>
          ) : null}
        </Section>
        {mine.length ? (
          <Section>
            <div className="insp-row">
              <Heading level={3} data-size="2xs">
                {t('studio.claims')}
              </Heading>
              {mine.some((c) => !c.source.trim()) ? (
                <Tag data-color="danger" data-size="sm" className="insp-end">
                  {t('studio.missingSource')}
                </Tag>
              ) : null}
            </div>
            {mine.map((c) => (
              <div key={c.i} className={`insp-claim${c.source.trim() ? '' : ' is-missing'}`}>
                <span className="small">«{c.text}»</span>
                <Textfield
                  data-size="sm"
                  type="url"
                  label={t('studio.source')}
                  placeholder="https://"
                  value={c.source}
                  onChange={(e) => onClaimSource(c.i, e.target.value)}
                />
              </div>
            ))}
          </Section>
        ) : null}
        <Section>
          <div className="insp-field">
            <Label htmlFor={shownId}>{t('studio.shownText')}</Label>
            <Textarea
              id={shownId}
              rows={3}
              value={says[n - 1] ?? ''}
              onChange={(e) => onSay(n, e.target.value)}
            />
          </div>
          <div className="insp-field">
            <Label htmlFor={spokenId}>{t('studio.spokenText')}</Label>
            <Textarea
              id={spokenId}
              rows={2}
              value={spoken ?? ''}
              placeholder={t('studio.spokenSame')}
              readOnly
              aria-describedby={`${spokenId}-help`}
            />
            <span id={`${spokenId}-help`} className="muted xs">
              {t('studio.spokenHelp')}
            </span>
          </div>
          <PageField value={looks[n - 1]?.page ?? ''} onChange={(page) => onPage(n, page)} />
        </Section>
        <Section>
          <Switch
            data-size="sm"
            label={t('studio.still')}
            checked={sound.still === true}
            onChange={(e) => onSound(n, withSound(sound, 'still', e.target.checked || undefined))}
          />
          <SoundSelect
            label={t('studio.effect')}
            value={sound.effect ?? ''}
            options={stepEffectLabels}
            onChange={(effect) => onSound(n, withSound(sound, 'effect', effect))}
          />
        </Section>
        <Section>
          <Heading level={3} data-size="2xs">
            {t('studio.clicks')}
          </Heading>
          {step.do?.length ? (
            <>
              <ul className="insp-clicks">
                {step.do.map((c, i) => (
                  <li key={i}>{describeCommand(c, t)}</li>
                ))}
              </ul>
              <Details data-size="sm">
                <Details.Summary>{t('demos.advanced')}</Details.Summary>
                <Details.Content>
                  <pre className="insp-commands">{step.do.map(commandLine).join('\n')}</pre>
                </Details.Content>
              </Details>
            </>
          ) : (
            <span className="small muted">{t('studio.noClicks')}</span>
          )}
        </Section>
        {chapter ? (
          <Section>
            <div className="insp-row">
              <Heading level={3} data-size="2xs">
                {t('studio.chapter')}
              </Heading>
              <button
                type="button"
                className="insp-crumb insp-end"
                onClick={() => onSelect({ kind: 'chapter', n: chapter.n })}
              >
                {chapter.name}
              </button>
            </div>
          </Section>
        ) : null}
        <Section>
          <div className="insp-row">
            <Heading level={3} data-size="2xs">
              {t('studio.takes')}
            </Heading>
            <span className="muted small insp-end">{t('studio.voiceIs', { voice })}</span>
          </div>
          {score ? (
            <Facts
              rows={[
                [t('studio.takesRead'), String(score.takes)],
                [
                  t('studio.difference'),
                  <span key="d" className={`score is-${toneOf(score.score)}`}>
                    {score.score}
                  </span>,
                ],
                [t('studio.missing'), score.missing.join(', ') || t('studio.none')],
                [t('studio.extra'), score.extra.join(', ') || t('studio.none')],
                ...(score.keyTermsMissing.length
                  ? [[t('studio.keyTerms'), score.keyTermsMissing.join(', ')] as [string, string]]
                  : []),
                ...(score.wordsPerSecond !== undefined
                  ? [
                      [
                        t('studio.pace'),
                        t('studio.paceValue', { pace: f.decimal(score.wordsPerSecond, 1) }),
                      ] as [string, string],
                    ]
                  : []),
              ]}
            />
          ) : (
            <Paragraph data-size="sm" className="muted">
              {recording ? t('studio.noScore') : t('studio.notRecorded')}
            </Paragraph>
          )}
        </Section>
        <Section>
          <Heading level={3} data-size="2xs">
            {t('studio.focus')}
          </Heading>
          {camera ? (
            <Facts
              rows={[
                [t('studio.target'), camera.why ?? t('studio.wholePage')],
                ...(camera.word
                  ? [[t('studio.onWord'), `«${camera.word}»`] as [string, string]]
                  : []),
                [t('studio.zoomLevel'), `${f.decimal(camera.zoom, 1)}×`],
              ]}
            />
          ) : (
            <Paragraph data-size="sm" className="muted">
              {t('studio.noCamera')}
            </Paragraph>
          )}
        </Section>
      </div>
    );
  }

  if (selection.kind === 'scene') {
    const scene = scenes.find((s) => s.n === selection.n);
    if (!scene) return null;
    const chapter =
      scene.kind === 'chapter'
        ? chapters.find((c) => c.name === scene.name && Math.abs(c.from - scene.from) < 0.5)
        : chapters.find((c) => scene.steps.some((s) => c.steps.includes(s)));
    const first = scene.steps[0];
    return (
      <div className="insp">
        <Section>
          <Crumb onFilm={toFilm}>
            <Heading level={2} data-size="xs">
              {t('studio.sceneOf', {
                n: scene.n,
                name: scene.name || t(sceneKindLabel[scene.kind]),
              })}
            </Heading>
          </Crumb>
          <span className="muted small">
            {span(scene.from, scene.to)} · {t('studio.linesCount', { count: scene.steps.length })}
          </span>
        </Section>
        <Section>
          {first !== undefined ? (
            <SceneEditor
              scene={scene.scene}
              step={first}
              look={looks[first - 1]}
              onScene={onScene}
              onPage={onPage}
            />
          ) : (
            <>
              <Facts
                rows={[
                  [t('studio.template'), t(sceneKindLabel[scene.kind])],
                  ...(scene.kind === 'chapter'
                    ? [
                        [t('studio.length'), `${f.decimal(chapterCardSeconds, 1)} s`] as [
                          string,
                          string,
                        ],
                      ]
                    : []),
                ]}
              />
              {scene.kind === 'chapter' ? (
                <Paragraph data-size="sm" className="muted">
                  {t('studio.chapterCardText')}
                </Paragraph>
              ) : null}
            </>
          )}
        </Section>
        {chapter ? (
          <Section>
            <Heading level={3} data-size="2xs">
              {t('studio.chapter')}
            </Heading>
            <span className="small">
              {chapter.n}. {chapter.name}
            </span>
          </Section>
        ) : null}
      </div>
    );
  }

  if (selection.kind === 'chapter') {
    const chapter = chapters.find((c) => c.n === selection.n);
    if (!chapter) return null;
    const opening = chapter.steps[0];
    const sound = (opening !== undefined ? sounds[opening - 1] : undefined) ?? {};
    return (
      <div className="insp">
        <Section>
          <Crumb onFilm={toFilm}>
            <Heading level={2} data-size="xs">
              {t('studio.chapterHeading', { n: chapter.n })}
            </Heading>
          </Crumb>
          <span className="muted small">{span(chapter.from, chapter.to)}</span>
        </Section>
        <Section>
          <Facts
            rows={[
              [t('studio.name'), chapter.name],
              [t('studio.lines'), String(chapter.steps.length)],
            ]}
          />
          <div className="film-card-title is-small" aria-hidden="true">
            <small>{t('studio.chapterHeading', { n: chapter.n })}</small>
            <span>{chapter.name}</span>
          </div>
        </Section>
        {opening !== undefined ? (
          <Section>
            <SoundSelect
              label={t('studio.chapterMusic')}
              value={sound.music ?? ''}
              options={chapterMusicLabels}
              onChange={(music) => onSound(opening, withSound(sound, 'music', music))}
            />
            <SoundSelect
              label={t('studio.cardEffect')}
              value={sound.cardEffect === 'none' ? 'none' : ''}
              options={cardEffectLabels}
              onChange={(cardEffect) =>
                onSound(opening, withSound(sound, 'cardEffect', cardEffect))
              }
            />
          </Section>
        ) : null}
      </div>
    );
  }

  if (selection.kind === 'camera') {
    const camera = timeline?.camera[selection.i];
    if (!camera) return null;
    return (
      <div className="insp">
        <Section>
          <Crumb onFilm={toFilm}>
            <Heading level={2} data-size="xs">
              {t('studio.cameraAt', { time: clock(camera.at) })}
            </Heading>
          </Crumb>
          <span className="muted small">
            {camera.why
              ? t('studio.setByDirectorWhy', { why: camera.why })
              : t('studio.setByDirector')}
          </span>
        </Section>
        <Section>
          <Facts
            rows={[
              [t('studio.zoomLevel'), `${f.decimal(camera.zoom, 1)}×`],
              [t('studio.target'), camera.why ?? t('studio.wholePage')],
              ...(camera.word
                ? [[t('studio.onWord'), `«${camera.word}»`] as [string, string]]
                : []),
              [t('studio.lineOf'), t('studio.lineHeading', { n: camera.step })],
            ]}
          />
        </Section>
      </div>
    );
  }

  return (
    <div className="insp">
      <Section>
        <Crumb onFilm={toFilm}>
          <Heading level={2} data-size="xs">
            {t('studio.music')}
          </Heading>
        </Crumb>
        <span className="muted small">{t('studio.wholeFilm')}</span>
      </Section>
      <Section>
        <Facts
          rows={[
            [t('studio.track'), music ?? t('studio.noMusic')],
            ...(recording?.sound?.music !== undefined
              ? [
                  [t('studio.level'), `${f.decimal(recording.sound.music, 1)} LUFS`] as [
                    string,
                    string,
                  ],
                ]
              : []),
          ]}
        />
        <div>
          <Button asChild variant="secondary" data-size="sm">
            <a href={soundHref(demo.id)}>{t('studio.changeSound')}</a>
          </Button>
        </div>
      </Section>
    </div>
  );
};
