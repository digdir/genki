import type { Locale } from '@genai/i18n';
import type { RefBlockPayload, ShellSizes } from '@genai/ui-assembly';
import type { AssistantLayout } from '@genai/ui-blocks/builder';
import type { Decorations } from '@genai/ui-blocks/seasonal';
import { loadLook, type InterfaceLooks, type Look } from './looks.js';

export type Text = string | { nb: string; en: string };

export type MenuItem = { label: Text; page: string } | { label: Text; href: string };

export interface HostView {
  hostname: string;
  tenant: string;
  service: string;
  environment: string;
  name: Text;
  login: {
    issuer: string | null;
    clientId: string;
    audience: string;
    altinnResource: string | null;
  };
  languages?: Locale[];
  theme?: HostTheme | null;
  icon?: string | null;
  menu: MenuItem[];
  pages: { id: string; title: Text }[];
}

export interface Page {
  id: string;
  title: Text;
  body: Text;
}

export const showIcon = (icon: string | null | undefined) => {
  if (!icon?.startsWith('data:image/')) return;
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (link) link.href = icon;
};

export interface HostTheme {
  css: string | null;
  colorScheme: 'light' | 'dark' | 'auto';
  shell?: ShellSizes | undefined;
  decorations?: Decorations | undefined;
}

export const themeStylesheet = (css: string) =>
  /^\/v1\/themes\/[0-9a-f]{64}\.css$/.test(css) ? `/api${css}` : undefined;

/** The theme on the page's `:root`: genki's stylesheet for it, or in a preview the stylesheet itself (`text`). */
export const showTheme = (
  theme: HostTheme | null | undefined,
  doc: Document,
  chosenScheme: string | null,
  text?: string,
) => {
  const href = theme?.css ? themeStylesheet(theme.css) : undefined;
  const linked = doc.querySelector<HTMLLinkElement>('link[data-genki-theme]');
  if (!href) {
    linked?.remove();
  } else if (linked?.getAttribute('href') !== href) {
    const link = linked ?? doc.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.genkiTheme = '';
    link.href = href;
    if (!linked) doc.head.append(link);
  }
  const written = doc.querySelector<HTMLStyleElement>('style[data-genki-theme]');
  if (href || !text) {
    written?.remove();
  } else if (written?.textContent !== text) {
    const style = written ?? doc.createElement('style');
    style.dataset.genkiTheme = '';
    style.textContent = text;
    if (!written) doc.head.append(style);
  }
  if (chosenScheme) return;
  doc.documentElement.dataset.colorScheme = theme?.colorScheme ?? 'auto';
};

export const choosesLanguage = (view: Pick<HostView, 'languages'>) =>
  (view.languages ?? []).length !== 1;

export const languageOf = (view: HostView, preference: Locale | null, locale: Locale): Locale => {
  const languages = view.languages ?? [];
  if (preference && (languages.length === 0 || languages.includes(preference))) return preference;
  return languages[0] ?? locale;
};

export const textIn = (text: Text, locale: Locale) =>
  typeof text === 'string' ? text : text[locale === 'en' ? 'en' : 'nb'];

/** The menu's rule for a link: https without credentials, or a plain mailto address. */
export const isPageLink = (href: string) => {
  if (href.startsWith('mailto:')) return /^mailto:[^\s/?#@]+@[^\s/?#@]+$/.test(href);
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
};

const isTexts = (value: object): value is { nb: string; en: string } =>
  Object.keys(value).length === 2 &&
  typeof (value as { nb?: unknown }).nb === 'string' &&
  typeof (value as { en?: unknown }).en === 'string';

/** The value with every `{ nb, en }` text in the reader's language. */
export const inLanguage = <T>(value: T, locale: Locale): T => {
  if (Array.isArray(value)) return value.map((v: unknown) => inLanguage(v, locale)) as T;
  if (typeof value !== 'object' || value === null) return value;
  if (isTexts(value)) return textIn(value, locale) as T;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [key, inLanguage(v, locale)]),
  ) as T;
};

/** The hostname the page is served on; locally `VITE_GENKI_HOST` stands in for it. */
export const hostnameOf = (url: URL, stand: string | undefined) => stand || url.hostname;

const found = async <T>(response: Response): Promise<T | undefined> => {
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`genki answered ${response.status}`);
  return (await response.json()) as T;
};

const redirectLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const redirectAddress = (answer: unknown, path: string): string | undefined => {
  const to = (answer as { redirectTo?: unknown } | undefined)?.redirectTo;
  if (typeof to !== 'string' || to.length > 253) return undefined;
  const labels = to.split('.');
  if (labels.length < 2 || !labels.every((l) => redirectLabel.test(l))) return undefined;
  const rest = path.startsWith('/') && !path.startsWith('//') ? path : '/';
  return `https://${to}${rest}`;
};

export const loadHost = async (fetcher: typeof fetch, hostname: string) =>
  found<HostView>(await fetcher(`/api/v1/hosts/${encodeURIComponent(hostname)}`));

export const loadPage = async (fetcher: typeof fetch, hostname: string, id: string) =>
  found<Page>(
    await fetcher(`/api/v1/hosts/${encodeURIComponent(hostname)}/pages/${encodeURIComponent(id)}`),
  );

export interface ShownInterface {
  layout: AssistantLayout;
  blocks: Record<string, RefBlockPayload>;
  look?: Look | undefined;
  /** «Dine dokumenter»: only where the service has `uploads.kept` and genki keeps them. */
  ownDocuments?: { maxBytes: number } | undefined;
  /** «Egne dokumenter» in projects: only where the service has project documents on (#1374). */
  projectDocuments?: { maxBytes: number } | undefined;
}

const limitOf = (given: unknown) => {
  const maxBytes = (given as { maxBytes?: unknown } | null | undefined)?.maxBytes;
  return typeof maxBytes === 'number' && maxBytes > 0 ? { maxBytes } : undefined;
};

/** The layout the service runs and its pinned blocks, read as the signed-in person through its first variant. */
export const loadLayout = async (
  fetcher: typeof fetch,
  service: string,
  credentials: Record<string, string>,
): Promise<ShownInterface | undefined> => {
  const headers = { ...credentials, accept: 'application/json' };
  const models = await found<{ data: { id: string }[] }>(
    await fetcher('/api/v1/models', { headers }),
  );
  const model = models?.data.find((m) => m.id.startsWith(`${service}__`))?.id;
  if (!model) return undefined;
  const shown = await found<{
    layout?: AssistantLayout;
    blocks?: Record<string, RefBlockPayload>;
    looks?: InterfaceLooks | null;
    ownDocuments?: unknown;
    projectDocuments?: unknown;
  }>(await fetcher(`/api/v1/models/${encodeURIComponent(model)}/interface`, { headers }));
  if (!shown?.layout) return undefined;
  const look = shown.looks ? await loadLook(shown.looks, document) : undefined;
  const ownDocuments = limitOf(shown.ownDocuments);
  const projectDocuments = limitOf(shown.projectDocuments);
  return {
    layout: shown.layout,
    blocks: shown.blocks ?? {},
    look,
    ...(ownDocuments ? { ownDocuments } : {}),
    ...(projectDocuments ? { projectDocuments } : {}),
  };
};

/**
 * Where the hosted app keeps a person's documents, each from its own key in the interface (#1374):
 * «Egne dokumenter» rides on the projects only with `projectDocuments`, and «Dine dokumenter» shows
 * only with `ownDocuments`, where the service keeps them (#1171).
 */
export const keptPlacesOf = <P extends object, D, K>(
  api: {
    projects: P;
    projectDocuments: (limit: { maxBytes: number }) => D;
    keptDocuments: (limit: { maxBytes: number }) => K;
  },
  shown: Pick<ShownInterface, 'ownDocuments' | 'projectDocuments'>,
): { projects: P | (P & { documents: D }); keptDocuments: K | undefined } => ({
  projects: shown.projectDocuments
    ? { ...api.projects, documents: api.projectDocuments(shown.projectDocuments) }
    : api.projects,
  keptDocuments: shown.ownDocuments ? api.keptDocuments(shown.ownDocuments) : undefined,
});
