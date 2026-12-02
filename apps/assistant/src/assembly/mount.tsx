import { defaultLocale, type Locale } from '@genai/i18n';
import { LocaleProvider, useLocale } from '@genai/i18n/react';
import {
  Assistant,
  browserStorage,
  createGenkiApi,
  profileOf,
  useNotice,
  useStoredColorScheme,
  type AssistantFeedback,
  type AssistantProfile,
  type RefBlocks,
  type ThreadRow,
} from '@genai/ui-assembly';
import { CrashBoundary } from '@genai/ui-blocks';
import type { AssistantLayout } from '@genai/ui-blocks/builder';
import { BookIcon, ExternalLinkIcon, FileTextIcon } from '@navikt/aksel-icons';
import { StrictMode, useMemo, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { inLanguage } from '../host';

export const contract = 1;

export type MenuIcon = 'book' | 'file-text' | 'external-link';

const menuIcons: Record<MenuIcon, ComponentType<{ 'aria-hidden'?: boolean }>> = {
  book: BookIcon,
  'file-text': FileTextIcon,
  'external-link': ExternalLinkIcon,
};

export interface MenuEntry {
  id: string;
  label: string;
  href: string;
  onSelect?: (() => void) | undefined;
  icon?: MenuIcon | undefined;
}

type HostMenu = NonNullable<AssistantProfile['menu']>;

export type MountProfile = Omit<AssistantProfile, 'menu'> & {
  menu?: (Omit<HostMenu, 'extra'> & { extra?: readonly MenuEntry[] | undefined }) | undefined;
};

export type ColorScheme = 'light' | 'dark' | 'auto';

export interface MountLooks {
  css: string | null;
  blocks: Readonly<Record<string, unknown>>;
}

export interface MountOptions {
  baseUrl: string;
  fetch: typeof fetch;
  tenant: string;
  service: string;
  model: string;
  layout: Readonly<Record<string, unknown>>;
  blocks: Readonly<Record<string, unknown>>;
  theme: { css: string; colorScheme?: ColorScheme | undefined } | null;
  profile: MountProfile;
  looks?: MountLooks | null | undefined;
  language?: Locale | undefined;
  threadInUrl: true;
  paths: { home: string; settings: string };
  storagePrefix: string;
  colorSchemeKey: string;
  onThreadChange: (id: string | undefined) => void;
  onRename?: ((row: ThreadRow, title: string) => Promise<void>) | undefined;
  onDelete?: ((row: ThreadRow) => Promise<void>) | undefined;
  onFeedback?: ((feedback: AssistantFeedback) => Promise<void>) | undefined;
  onError: (error: unknown) => void;
}

export interface Mounted {
  setLanguage(language: Locale): void;
  unmount(): void;
}

const isScheme = (value: unknown): value is ColorScheme =>
  value === 'light' || value === 'dark' || value === 'auto';

const chosenKeyOf = (colorSchemeKey: string) => `${colorSchemeKey}Chosen`;

/** The person's own scheme when they chose one in «Innstillinger», else the theme's. */
export const startScheme = (
  colorSchemeKey: string,
  theme: MountOptions['theme'],
  storage: () => Pick<Storage, 'getItem' | 'setItem'>,
): ColorScheme | undefined => {
  try {
    const kept = storage();
    const stored = kept.getItem(colorSchemeKey);
    let chosen = kept.getItem(chosenKeyOf(colorSchemeKey));
    if (chosen === null) {
      chosen = stored === 'light' || stored === 'dark' ? 'yes' : 'no';
      kept.setItem(chosenKeyOf(colorSchemeKey), chosen);
    }
    if (chosen === 'yes' && isScheme(stored)) return stored;
  } catch {
    // Storage closed: the theme decides.
  }
  return theme?.colorScheme;
};

const markChosen = (colorSchemeKey: string) => {
  try {
    localStorage.setItem(chosenKeyOf(colorSchemeKey), 'yes');
  } catch {
    // A private window: the choice lasts for the page.
  }
};

const withIcons = (profile: MountProfile): AssistantProfile => {
  const { menu, ...rest } = profile;
  if (!menu) return rest;
  const { extra, ...entries } = menu;
  return {
    ...rest,
    menu: {
      ...entries,
      ...(extra
        ? {
            extra: extra.map(({ icon, ...entry }) => {
              const Icon = icon ? menuIcons[icon] : undefined;
              return Icon ? { ...entry, icon: <Icon aria-hidden /> } : entry;
            }),
          }
        : {}),
    },
  };
};

const MountedAssistant = ({ options }: { options: MountOptions }) => {
  const { locale } = useLocale();
  const [colorScheme, setColorScheme] = useStoredColorScheme(options.colorSchemeKey);
  const [say, notice] = useNotice();
  const storage = useMemo(() => browserStorage(options.storagePrefix), [options.storagePrefix]);
  const layout = useMemo(
    () => inLanguage(options.layout as unknown as AssistantLayout, locale),
    [options.layout, locale],
  );
  const profile = useMemo(() => withIcons(options.profile), [options.profile]);
  const api = useMemo(
    () =>
      createGenkiApi({
        baseUrl: options.baseUrl,
        tenant: options.tenant,
        profile: profileOf(layout, profile, locale),
        language: locale,
        fetch: options.fetch,
      }),
    [options.baseUrl, options.tenant, options.fetch, layout, profile, locale],
  );
  return (
    <>
      <Assistant
        {...(options.looks ? { looks: options.looks.blocks } : {})}
        api={api}
        layout={layout}
        refBlocks={options.blocks as RefBlocks}
        service={options.service}
        tenant={options.tenant}
        model={options.model}
        profile={profile}
        storage={storage}
        colorScheme={colorScheme}
        onColorSchemeChange={(scheme) => {
          markChosen(options.colorSchemeKey);
          setColorScheme(scheme);
        }}
        language={locale}
        onNotice={say}
        onThreadChange={options.onThreadChange}
        {...(options.onFeedback ? { onFeedback: options.onFeedback } : {})}
        {...(options.onRename ? { onRename: options.onRename } : {})}
        {...(options.onDelete ? { onDelete: options.onDelete } : {})}
        threadInUrl={options.threadInUrl}
        paths={options.paths}
      />
      {notice}
    </>
  );
};

export const mountAssistant = (element: HTMLElement, options: MountOptions): Mounted => {
  const scheme = startScheme(options.colorSchemeKey, options.theme, () => localStorage);
  if (scheme) document.documentElement.dataset.colorScheme = scheme;
  const root = createRoot(element);
  const draw = (language: Locale | undefined) => {
    element.lang = language ?? defaultLocale;
    root.render(
      <StrictMode>
        <LocaleProvider preference={language ?? null} documentLang={false}>
          <CrashBoundary onError={(error) => options.onError(error)}>
            <MountedAssistant options={options} />
          </CrashBoundary>
        </LocaleProvider>
      </StrictMode>,
    );
  };
  draw(options.language);
  return { setLanguage: draw, unmount: () => root.unmount() };
};
