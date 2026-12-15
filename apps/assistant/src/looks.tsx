import { BuiltInTextScope, type BuiltInLooks } from '@genai/ui-blocks';
import { useEffect, type ReactNode } from 'react';

export interface InterfaceLooks {
  css?: string | null | undefined;
  blocks?: BuiltInLooks | undefined;
}

/** The look editions' words, and their variables' stylesheet, which is in the page while the look is drawn. */
export interface Look {
  blocks: BuiltInLooks;
  sheet?: HTMLElement | undefined;
}

export const lookStylesheet = (css: string | null | undefined) =>
  css && /^\/v1\/looks\/[0-9a-f]{64}\.css$/.test(css) ? `/api${css}` : undefined;

const loaded = (doc: Document, href: string) =>
  new Promise<HTMLLinkElement>((resolve) => {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.dataset.genkiLook = '';
    link.onload = link.onerror = () => resolve(link);
    link.href = href;
    doc.head.append(link);
  });

/** The look editions the interface names, once their stylesheet from genki has loaded. */
export const loadLook = async (looks: InterfaceLooks, doc: Document): Promise<Look> => {
  const href = lookStylesheet(looks.css);
  return { blocks: looks.blocks ?? {}, sheet: href ? await loaded(doc, href) : undefined };
};

/** Gives the assistant its look editions: their words around it, their stylesheet in the page's head. */
export const LookScope = ({ look, children }: { look: Look | undefined; children: ReactNode }) => {
  const sheet = look?.sheet;
  useEffect(() => {
    if (!sheet) return;
    sheet.ownerDocument.head.append(sheet);
    return () => sheet.remove();
  }, [sheet]);
  return <BuiltInTextScope looks={look?.blocks}>{children}</BuiltInTextScope>;
};
