import { BuiltInTextScope, type BuiltInLooks } from '@genai/ui-blocks';
import { useEffect, type ReactNode } from 'react';

export interface InterfaceLooks {
  css?: string | null | undefined;
  blocks?: BuiltInLooks | undefined;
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

/** The scope that gives the assistant its look editions, once their stylesheet has loaded. */
export const loadLook = async (looks: InterfaceLooks, doc: Document) => {
  const href = lookStylesheet(looks.css);
  const link = href ? await loaded(doc, href) : undefined;
  const blocks = looks.blocks ?? {};
  const LookScope = ({ children }: { children: ReactNode }) => {
    useEffect(() => {
      if (link) doc.head.append(link);
      return () => link?.remove();
    }, []);
    return <BuiltInTextScope looks={blocks}>{children}</BuiltInTextScope>;
  };
  return LookScope;
};
