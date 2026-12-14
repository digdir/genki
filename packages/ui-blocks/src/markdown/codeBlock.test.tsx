// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CODE_COPIED_MS } from './CodeBlock.js';
import { Markdown } from './Markdown.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const copy = { label: 'Kopier', done: 'Kopiert' };
const text = 'Før\n\n```\nMålet med prosjektet er å forberede etatsstyringen.\n\n  Steg 1\n```';

const clipboard = (writeText: (text: string) => Promise<void>) =>
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });

describe('code block copy', () => {
  it('copies the code block as written when its button is pressed', async () => {
    const writeText = vi.fn(async () => undefined);
    clipboard(writeText);
    render(<Markdown text={text} codeCopy={copy} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kopier' }));
    });
    expect(writeText).toHaveBeenCalledWith(
      'Målet med prosjektet er å forberede etatsstyringen.\n\n  Steg 1',
    );
  });

  it('says «Kopiert» after copying and offers to copy again later', async () => {
    vi.useFakeTimers();
    clipboard(async () => undefined);
    render(<Markdown text={text} codeCopy={copy} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kopier' }));
    });
    expect(screen.getByRole('button', { name: 'Kopiert' })).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(CODE_COPIED_MS);
    });
    expect(screen.getByRole('button', { name: 'Kopier' })).toBeTruthy();
  });

  it('keeps saying «Kopier» when the clipboard refuses', async () => {
    clipboard(async () => {
      throw new Error('denied');
    });
    render(<Markdown text={text} codeCopy={copy} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Kopier' }));
    });
    expect(screen.getByRole('button', { name: 'Kopier' })).toBeTruthy();
  });

  it('draws no copy button unless asked, so a quotation stays plain text', () => {
    const { container } = render(<Markdown text={text} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(container.querySelector('pre > code')?.textContent).toContain('Steg 1');
  });

  it('wraps a code block instead of scrolling it sideways', () => {
    const css = readFileSync(`${import.meta.dirname}/markdown.css`, 'utf8');
    const pre = /\.uib-markdown pre \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(pre).toContain('white-space: pre-wrap');
    expect(pre).not.toContain('overflow-x');
  });
});
