import type { ReactNode } from 'react';
import type { ApiClient } from '../../../api';
import type { ColorScheme, Decorations, ShellSizes } from '../../../api/themes';
import { useAsync } from '../../../hooks';

export const previewScope = 'preview-theme';

const topLevelCommas = (prelude: string) => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < prelude.length; i += 1) {
    const c = prelude[i];
    if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') depth -= 1;
    else if (c === ',' && depth === 0) {
      parts.push(prelude.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, prelude.slice(start)];
};

const scopeSelector = (selector: string, scope: string) => {
  const s = selector.trim();
  if (s.startsWith(':root')) return [`.${scope}${s.slice(5)}`];
  if (/^[[:.]/.test(s)) return [`.${scope}${s}`, `.${scope} ${s}`];
  return [`.${scope} ${s}`];
};

export const scopeThemeCss = (stylesheet: string, scope = previewScope) => {
  const css = stylesheet.replace(/\/\*[\s\S]*?\*\//g, '');
  let out = '';
  let start = 0;
  const open: boolean[] = [];
  for (let i = 0; i < css.length; i += 1) {
    const c = css[i];
    if (c === '{') {
      const prelude = css.slice(start, i);
      const trimmed = prelude.trim();
      const atRule = trimmed.startsWith('@');
      const nested = open.some((style) => style);
      out +=
        atRule || nested || !trimmed
          ? `${prelude}{`
          : `${topLevelCommas(trimmed)
              .flatMap((s) => scopeSelector(s, scope))
              .join(', ')} {`;
      open.push(!atRule);
      start = i + 1;
    } else if (c === '}' || c === ';') {
      out += css.slice(start, i + 1);
      if (c === '}') open.pop();
      start = i + 1;
    }
  }
  return out + css.slice(start);
};

export interface PreviewTheme {
  css?: string | undefined;
  shell?: ShellSizes | undefined;
  colorScheme?: ColorScheme | undefined;
  decorations?: Decorations | undefined;
}

export const usePreviewTheme = (
  api: ApiClient,
  tenant: string,
  service: string | undefined,
  on: boolean,
  scoped = true,
): PreviewTheme | undefined => {
  const [state] = useAsync(
    async (signal): Promise<PreviewTheme | undefined> => {
      if (!on) return undefined;
      const entries = await api.themes.list(tenant, signal).catch(() => []);
      const entry =
        entries.find((e) => service && e.service === service) ??
        entries.find((e) => e.layer === 'organisation');
      if (!entry) return undefined;
      const css = entry.css
        ? await api.themes.stylesheet(entry.css, signal).catch(() => undefined)
        : undefined;
      return {
        css: css && scoped ? scopeThemeCss(css) : css,
        shell: entry.theme.shell,
        colorScheme: entry.theme.colorScheme,
        decorations: entry.theme.decorations,
      };
    },
    [api, tenant, service, on, scoped],
  );
  return state.status === 'ready' ? state.data : undefined;
};

export const ThemedPreview = ({
  theme,
  children,
}: {
  theme: PreviewTheme | undefined;
  children: ReactNode;
}) =>
  theme?.css ? (
    <div
      className={previewScope}
      style={{ display: 'contents' }}
      {...(theme.colorScheme ? { 'data-color-scheme': theme.colorScheme } : {})}
    >
      <style>{theme.css}</style>
      {children}
    </div>
  ) : (
    children
  );
