// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useT } from '../sources/i18n.js';
import { BuiltInLookScope, lookVariablesOf } from './BuiltInLookScope.js';

afterEach(cleanup);

const Words = () => {
  const t = useT();
  return (
    <>
      <h2>{t('sources.title')}</h2>
      <p>{t('sources.unaskedQuote', { corpus: 'Lovdata' })}</p>
    </>
  );
};

describe('a built-in block’s look edition', () => {
  it('sets each declared variable to its Designsystemet token around the blocks', () => {
    const { container } = render(
      <BuiltInLookScope
        looks={{
          sources: {
            variables: {
              '--genai-sources-gap': 'size.4',
              '--genai-sources-body-background': 'color.accent.surface-tinted',
            },
          },
        }}
      >
        <Words />
      </BuiltInLookScope>,
    );
    const scope = container.querySelector<HTMLElement>('[data-genai-look]');
    expect(scope?.style.getPropertyValue('--genai-sources-gap')).toBe('var(--ds-size-4)');
    expect(scope?.style.getPropertyValue('--genai-sources-body-background')).toBe(
      'var(--ds-color-accent-surface-tinted, var(--ds-color-surface-tinted))',
    );
    expect(scope?.style.display).toBe('contents');
  });

  it('draws only Designsystemet tokens on --genai- variables, never a raw value or another property', () => {
    const variables = lookVariablesOf({
      sources: {
        variables: {
          '--genai-sources-gap': '12px',
          '--genai-sources-body-background': 'red; background: url(x)',
          color: 'size.4',
          '--genai-sources-actions-gap': 'size.1',
        },
      },
    });
    expect(variables).toEqual({ '--genai-sources-actions-gap': 'var(--ds-size-1)' });
  });

  it('shows the edition’s own words in their language and keeps the rest', () => {
    render(
      <BuiltInLookScope
        looks={{ sources: { texts: { nb: { 'sources.unaskedQuote': 'Sitater fra {corpus}.' } } } }}
      >
        <Words />
      </BuiltInLookScope>,
    );
    expect(screen.getByRole('heading').textContent).toBe('Kilder');
    expect(screen.getByText('Sitater fra Lovdata.')).toBeTruthy();
  });

  it('draws the blocks as before without a look', () => {
    const { container } = render(
      <BuiltInLookScope looks={{}}>
        <Words />
      </BuiltInLookScope>,
    );
    expect(container.querySelector('[data-genai-look]')).toBeNull();
  });
});
