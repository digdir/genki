export const demoTemplates = ['title', 'screen', 'board', 'code', 'close'] as const;
export type DemoTemplate = (typeof demoTemplates)[number];

export const sceneTemplates = [...demoTemplates, 'diagram'] as const;
export type SceneTemplate = (typeof sceneTemplates)[number];

export const boardMarks = ['done', 'now', 'next'] as const;
export type BoardMark = (typeof boardMarks)[number];

export const colorSchemes = ['light', 'dark'] as const;
export type ColorScheme = (typeof colorSchemes)[number];

export type SceneItem = string | { text: string; cue?: string };

export interface TitleScene {
  template: 'title';
  title?: string;
  logo?: boolean;
  subtitle?: string;
  centre?: string;
  items?: SceneItem[];
  base?: string;
  reveal?: boolean;
}

export interface Series {
  n: number;
  of: number;
}

export interface ScreenScene {
  template: 'screen';
  title: string;
  question?: string;
  series?: Series;
}

export interface BoardColumn {
  title: string;
  mark: BoardMark;
  items: SceneItem[];
}

export interface BoardScene {
  template: 'board';
  title: string;
  columns: BoardColumn[];
}

export interface CodeScene {
  template: 'code';
  eyebrow?: string;
  title: string;
  text?: string;
  definition: string;
  lines?: number;
}

export interface CloseScene {
  template: 'close';
  question?: string;
  action?: string;
  address: string;
}

export type DemoScene = TitleScene | ScreenScene | BoardScene | CodeScene | CloseScene;

export interface DiagramScene {
  template: 'diagram';
  title?: string;
  centre: string;
  parts: SceneItem[];
  groups?: SceneItem[];
}

export type FilmScene = DemoScene | DiagramScene;

export const filmStyles = ['digdir', 'walkthrough'] as const;
export type FilmStyle = (typeof filmStyles)[number];

export const demoDensities = ['default', 'large'] as const;
export type DemoDensity = (typeof demoDensities)[number];

export const demoBriefMaxChars = 12_000;
export const demoMaxMinutes = 5;
export const demoMaxSteps = 50;
export const demoStepsPerMinute = 8;

export const demoStepsFor = (minutes: number) =>
  Math.min(demoMaxSteps, Math.round(minutes * demoStepsPerMinute));

export interface FilmPalette {
  accentBase: string;
  accentTextDefault: string;
  accentTextSubtle: string;
  accentBackgroundTinted: string;
  accentSurfaceTinted: string;
  accentBorderSubtle: string;
  neutralTextDefault: string;
  neutralTextSubtle: string;
  neutralBorderSubtle: string;
  neutralBackgroundDefault: string;
  darkAccentBackgroundDefault: string;
  darkAccentBackgroundTinted: string;
  darkAccentSurfaceTinted: string;
  darkAccentBorderSubtle: string;
  darkAccentTextDefault: string;
  darkAccentTextSubtle: string;
  darkAccentBase: string;
  darkNeutralBackgroundDefault: string;
  brand1Base: string;
  brand2Base: string;
  brand3Base: string;
  ring: string;
  glow: string;
}

export const filmPalettes: Record<FilmStyle, FilmPalette> = {
  digdir: {
    accentBase: '#0062BA',
    accentTextDefault: '#002c54',
    accentTextSubtle: '#005db1',
    accentBackgroundTinted: '#eef4fa',
    accentSurfaceTinted: '#ddeaf6',
    accentBorderSubtle: '#99c0e3',
    neutralTextDefault: '#1f2c3d',
    neutralTextSubtle: '#545e6b',
    neutralBorderSubtle: '#b8bcc1',
    neutralBackgroundDefault: '#ffffff',
    darkAccentBackgroundDefault: '#0c1927',
    darkAccentBackgroundTinted: '#102033',
    darkAccentSurfaceTinted: '#172f4b',
    darkAccentBorderSubtle: '#285182',
    darkAccentTextDefault: '#e7edf4',
    darkAccentTextSubtle: '#8eaacb',
    darkAccentBase: '#4c91cf',
    darkNeutralBackgroundDefault: '#13181f',
    brand1Base: '#F45F63',
    brand2Base: '#E5AA20',
    brand3Base: '#1E98F5',
    ring: '#F45F63',
    glow: '#0062BA',
  },
  walkthrough: {
    accentBase: '#541321',
    accentTextDefault: '#541321',
    accentTextSubtle: '#A24D83',
    accentBackgroundTinted: '#F8F3EE',
    accentSurfaceTinted: '#F0E7DE',
    accentBorderSubtle: '#E3D7CC',
    neutralTextDefault: '#3A1A20',
    neutralTextSubtle: '#8A6A70',
    neutralBorderSubtle: '#E3D7CC',
    neutralBackgroundDefault: '#ffffff',
    darkAccentBackgroundDefault: '#2A0D13',
    darkAccentBackgroundTinted: '#541321',
    darkAccentSurfaceTinted: '#6A2433',
    darkAccentBorderSubtle: '#8A3A4A',
    darkAccentTextDefault: '#F8F3EE',
    darkAccentTextSubtle: '#F3C9CB',
    darkAccentBase: '#F5898D',
    darkNeutralBackgroundDefault: '#2E1117',
    brand1Base: '#F5898D',
    brand2Base: '#E0767B',
    brand3Base: '#F5898D',
    ring: '#F5898D',
    glow: '#A24D83',
  },
};

export const filmPaletteOf = (style: FilmStyle | undefined) => filmPalettes[style ?? 'digdir'];

export const definitionIdPattern = /^[a-z0-9][a-z0-9-]{0,59}$/;

export const demoPagePattern = /^\/(?![/\\])[^\s\\]{0,299}$/;

const isMap = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max;

const optionalText = (value: unknown, max: number) => value === undefined || text(value, max);

export const diagramText = 24;

const itemOk = (value: unknown, length = 80) =>
  text(value, length) ||
  (isMap(value) &&
    Object.keys(value).every((k) => k === 'text' || k === 'cue') &&
    text(value.text, length) &&
    optionalText(value.cue, 40));

const itemsOk = (value: unknown, max: number, length = 80) =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= max &&
  value.every((item) => itemOk(item, length));

const fields: Record<SceneTemplate, readonly string[]> = {
  title: ['title', 'logo', 'subtitle', 'centre', 'items', 'base', 'reveal'],
  screen: ['title', 'question', 'series'],
  board: ['title', 'columns'],
  code: ['eyebrow', 'title', 'text', 'definition', 'lines'],
  close: ['question', 'action', 'address'],
  diagram: ['title', 'centre', 'parts', 'groups'],
};

const seriesOk = (value: unknown) =>
  isMap(value) &&
  Object.keys(value).every((k) => k === 'n' || k === 'of') &&
  Number.isInteger(value.n) &&
  Number.isInteger(value.of) &&
  (value.n as number) >= 1 &&
  (value.of as number) >= (value.n as number) &&
  (value.of as number) <= 8;

const columnProblem = (value: unknown) =>
  isMap(value) &&
  Object.keys(value).every((k) => ['title', 'mark', 'items'].includes(k)) &&
  text(value.title, 60) &&
  (boardMarks as readonly unknown[]).includes(value.mark) &&
  itemsOk(value.items, 8)
    ? undefined
    : 'a board column has a title, a mark (done, now or next) and 1 to 8 items';

const recorderOnly = ['reveal', 'series'];

export const sceneProblem = (
  value: unknown,
  reader: 'api' | 'recorder' = 'api',
): string | undefined => {
  const templates: readonly string[] = reader === 'recorder' ? sceneTemplates : demoTemplates;
  if (!isMap(value) || !templates.includes(value.template as string))
    return `scene must have a template: ${templates.join(', ')}`;
  const template = value.template as SceneTemplate;
  const allowed = fields[template].filter(
    (k) => reader === 'recorder' || !recorderOnly.includes(k),
  );
  const extra = Object.keys(value).find((k) => k !== 'template' && !allowed.includes(k));
  if (extra) return `a ${template} scene takes only ${allowed.join(', ')}, not ${extra}`;
  switch (template) {
    case 'title':
      if (!optionalText(value.title, 80) || !optionalText(value.subtitle, 120))
        return 'a title scene has a title of at most 80 and a subtitle of at most 120 characters';
      if (value.logo !== undefined && typeof value.logo !== 'boolean')
        return 'logo must be true or false';
      if (!value.title && value.logo !== true) return 'a title scene has a title or the logo';
      if (!optionalText(value.centre, 40) || !optionalText(value.base, 120))
        return 'centre is at most 40 and base at most 120 characters';
      if (value.items !== undefined && !itemsOk(value.items, 6))
        return 'items lists 1 to 6 short texts, each optionally with the cue word that shows it';
      if (value.reveal !== undefined && typeof value.reveal !== 'boolean')
        return 'reveal must be true or false';
      if (value.reveal === true && value.logo !== true)
        return 'reveal wipes in the logo, so it needs logo: true';
      return undefined;
    case 'screen':
      if (value.series !== undefined && !seriesOk(value.series))
        return 'series is {n, of}: idea n of at most 8';
      return text(value.title, 80) && optionalText(value.question, 80)
        ? undefined
        : 'a screen scene has a title, and a question, of at most 80 characters';
    case 'diagram':
      if (!optionalText(value.title, 80) || !text(value.centre, diagramText))
        return `a diagram has a centre of at most ${diagramText} and a title of at most 80 characters`;
      if (!itemsOk(value.parts, 6, diagramText))
        return `a diagram has 1 to 6 parts around its centre, each of at most ${diagramText} characters`;
      return value.groups === undefined || itemsOk(value.groups, 6, diagramText)
        ? undefined
        : `a diagram has at most 6 groups that each build the same parts, each of at most ${diagramText} characters`;
    case 'board':
      if (!text(value.title, 80)) return 'a board has a title of at most 80 characters';
      if (!Array.isArray(value.columns) || value.columns.length < 1 || value.columns.length > 3)
        return 'a board has 1 to 3 columns';
      return value.columns.map(columnProblem).find(Boolean);
    case 'code':
      if (
        !text(value.title, 60) ||
        !optionalText(value.eyebrow, 60) ||
        !optionalText(value.text, 200)
      )
        return 'a code scene has a title of at most 60, an eyebrow of 60 and a text of 200 characters';
      if (typeof value.definition !== 'string' || !definitionIdPattern.test(value.definition))
        return 'definition names an example in packages/definitions/examples, like kunnskapsassistenten';
      return value.lines === undefined ||
        (Number.isInteger(value.lines) &&
          (value.lines as number) >= 3 &&
          (value.lines as number) <= 14)
        ? undefined
        : 'lines is 3 to 14';
    case 'close':
      return text(value.address, 60) &&
        optionalText(value.question, 80) &&
        optionalText(value.action, 40)
        ? undefined
        : 'a close has an address of at most 60, a question of 80 and an action of 40 characters';
  }
};

export const pageProblem = (value: unknown) =>
  typeof value === 'string' && demoPagePattern.test(value)
    ? undefined
    : 'page is a path on the demo app, like /#/developer/frontends';

export const sectionMusics = ['pulse', 'lift', 'silent'] as const;
export type SectionMusic = (typeof sectionMusics)[number];

export const stepEffects = ['click', 'pop', 'none'] as const;
export type StepEffect = (typeof stepEffects)[number];

export const cardEffects = ['whoosh', 'none'] as const;
export type CardEffect = (typeof cardEffects)[number];

export interface StepSound {
  chapter?: unknown;
  music?: unknown;
  effect?: unknown;
  cardEffect?: unknown;
}

export const stepSoundProblem = (step: StepSound) => {
  if (step.music !== undefined && !(sectionMusics as readonly unknown[]).includes(step.music))
    return `music must be one of ${sectionMusics.join(', ')}`;
  if (step.effect !== undefined && !(stepEffects as readonly unknown[]).includes(step.effect))
    return `effect must be one of ${stepEffects.join(', ')}`;
  if (
    step.cardEffect !== undefined &&
    !(cardEffects as readonly unknown[]).includes(step.cardEffect)
  )
    return `cardEffect must be one of ${cardEffects.join(', ')}`;
  if ((step.music !== undefined || step.cardEffect !== undefined) && step.chapter === undefined)
    return 'music and cardEffect belong on a step that starts a chapter';
  return undefined;
};

export const filmStyleProblem = (value: unknown) =>
  value === undefined || (filmStyles as readonly unknown[]).includes(value)
    ? undefined
    : `style must be one of ${filmStyles.join(', ')}`;

export const densityProblem = (value: unknown) =>
  value === undefined || (demoDensities as readonly unknown[]).includes(value)
    ? undefined
    : `density must be one of ${demoDensities.join(', ')}`;

export const itemText = (item: SceneItem) => (typeof item === 'string' ? item : item.text);

export const itemCue = (item: SceneItem) => (typeof item === 'string' ? undefined : item.cue);

export interface DemoClaim {
  text: string;
  source?: string | undefined;
}

export const claimProblem = (claim: DemoClaim): string | undefined =>
  claim.source?.trim() ? undefined : 'a claim needs a source';

export const claimsWithoutSource = (claims: readonly DemoClaim[] | undefined) =>
  (claims ?? []).flatMap((claim, i) => (claimProblem(claim) ? [i] : []));
