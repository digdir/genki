import { Heading, Paragraph } from '@digdir/designsystemet-react';
import { LocaleProvider, useLocale } from '@genai/i18n/react';
import { lookStylesheet, type BuiltInLooks } from '@genai/ui-blocks';
import {
  appPreviewOf,
  browserStorage,
  inOwnRealm,
  useLogOnly,
  useNotice,
  type AppPreview,
  type AppPreviewBridge,
  type AssistantProfile,
} from '@genai/ui-assembly';
import { StrictMode, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { chosenScheme, HostAssistant, profileMenu } from './App';
import { inLanguage, showTheme, type HostTheme } from './host';
import { useT } from './i18n';
import type { Look } from './looks';
import { previewBase } from './preview-base';

export { previewBase };

/** The bridge the preview build draws from, or why it draws nothing; the host's own build reads none. */
export const previewStart = (
  base: string,
  view: Window,
): AppPreviewBridge | 'refused' | undefined =>
  base === previewBase ? (appPreviewOf(view) ?? 'refused') : undefined;

const sentNowhere = () => undefined;

/** The look editions a preview is given, with the stylesheet genki would serve for them made here. */
const drawnLook = (blocks: BuiltInLooks, doc: Document): Look => {
  const css = lookStylesheet(blocks);
  if (!css) return { blocks };
  const style = doc.createElement('style');
  style.dataset.genkiLook = '';
  style.textContent = css;
  return { blocks, sheet: style };
};

const themeOf = (theme: AppPreview['theme']): HostTheme => ({
  css: null,
  colorScheme: theme?.colorScheme ?? 'auto',
  shell: theme?.shell,
  decorations: theme?.decorations,
});

const PreviewPane = ({ bridge, preview }: { bridge: AppPreviewBridge; preview: AppPreview }) => {
  const t = useT();
  const { locale } = useLocale();
  const theme = useMemo(() => themeOf(preview.theme), [preview.theme]);
  const css = preview.theme?.css;
  const scheme = theme.colorScheme;
  useEffect(
    () => showTheme({ css: null, colorScheme: scheme }, document, chosenScheme(), css),
    [scheme, css],
  );
  const host = useMemo(
    () => ({
      service: preview.service,
      tenant: preview.tenant,
      theme,
      languages: [preview.language],
    }),
    [preview.service, preview.tenant, theme, preview.language],
  );
  const look = useMemo(
    () => (preview.looks ? drawnLook(preview.looks, document) : undefined),
    [preview.looks],
  );
  const api = useMemo(() => inOwnRealm(preview.api, bridge.errors), [preview.api, bridge]);
  const projects = useMemo(
    () => preview.projects && inOwnRealm(preview.projects, bridge.errors),
    [preview.projects, bridge],
  );
  const layout = useMemo(() => inLanguage(preview.layout, locale), [preview.layout, locale]);
  const [say, notice] = useNotice();
  const { onFeedback } = useLogOnly(say, sentNowhere);
  const profile = useMemo<AssistantProfile>(
    () => ({
      signedInAs: preview.person || t('host.signedIn'),
      menu: profileMenu({ menu: [] }, locale),
    }),
    [preview.person, locale, t],
  );
  const storage = useMemo(
    () => browserStorage(`genki.preview.${preview.tenant}/${preview.service}.`),
    [preview.tenant, preview.service],
  );
  // The thread the frame had on screen before it loaded again.
  const [openThread] = useState(bridge.thread);
  return (
    <>
      <div className="ah-assistant">
        <HostAssistant
          host={host}
          look={look}
          api={api}
          layout={layout}
          refBlocks={preview.refBlocks}
          profile={profile}
          storage={storage}
          onNotice={say}
          onFeedback={onFeedback}
          projects={projects}
          projectGoalInAnswers={false}
          mainId="main"
          mainLabel={t('host.previewMain')}
          onThreadChange={bridge.threadChanged}
          openThread={openThread}
        />
      </div>
      {notice}
    </>
  );
};

/** The service's app as its preview in the portal draws it, from the draft the portal's bridge gives. */
export const PreviewApp = ({ bridge }: { bridge: AppPreviewBridge }) => {
  const preview = useSyncExternalStore(bridge.subscribe, bridge.current);
  return (
    <LocaleProvider preference={preview.language}>
      <PreviewPane bridge={bridge} preview={preview} />
    </LocaleProvider>
  );
};

/** The preview build opened at the top level, or framed by a page of another origin. */
export const PreviewRefused = () => {
  const t = useT();
  return (
    <main className="ah-main" id="main">
      <Heading level={1} data-size="md">
        {t('host.previewOnlyFramed')}
      </Heading>
      <Paragraph>{t('host.previewOnlyFramedDetail')}</Paragraph>
    </main>
  );
};

/** Draws the preview build in `container`, and says so; the host's own build draws itself. */
export const drawPreview = (container: Element, base: string, view: Window): boolean => {
  const preview = previewStart(base, view);
  if (!preview) return false;
  const drawn = createRoot(container);
  // A frame that loads again leaves the portal's bridge, which would otherwise still call it.
  view.addEventListener('pagehide', (event) => {
    if (!event.persisted) drawn.unmount();
  });
  drawn.render(
    <StrictMode>
      {preview === 'refused' ? (
        <LocaleProvider detected={view.navigator.languages}>
          <PreviewRefused />
        </LocaleProvider>
      ) : (
        <PreviewApp bridge={preview} />
      )}
    </StrictMode>,
  );
  return true;
};
