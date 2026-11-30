import { lookProperties, lookTextLanguages, type BuiltInLooks } from '@genai/contracts/block-looks';
import { TextOverridesProvider, type TextOverrides } from '@genai/i18n/react';
import type { CSSProperties, ReactNode } from 'react';

export const lookTextsOf = (looks: BuiltInLooks | undefined) => {
  const texts: Record<string, Record<string, string>> = {};
  for (const look of Object.values(looks ?? {}))
    for (const language of lookTextLanguages)
      Object.assign((texts[language] ??= {}), look?.texts?.[language]);
  return texts as TextOverrides;
};

export const lookVariablesOf = (looks: BuiltInLooks | undefined) =>
  Object.assign(
    {},
    ...Object.values(looks ?? {}).map((look) => lookProperties(look?.variables)),
  ) as Record<string, string>;

interface ScopeProps {
  looks?: BuiltInLooks | undefined;
  children?: ReactNode;
}

export const BuiltInTextScope = ({ looks, children }: ScopeProps) => (
  <TextOverridesProvider texts={lookTextsOf(looks)}>{children}</TextOverridesProvider>
);

export const BuiltInLookScope = ({ looks, children }: ScopeProps) => {
  const variables = lookVariablesOf(looks);
  return (
    <BuiltInTextScope looks={looks}>
      {Object.keys(variables).length ? (
        <div data-genai-look="" style={{ display: 'contents', ...variables } as CSSProperties}>
          {children}
        </div>
      ) : (
        children
      )}
    </BuiltInTextScope>
  );
};
