// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnswerActions } from '../answer-actions/AnswerActions.js';
import { holdTooltipsClosing } from './Tooltip.js';

afterEach(cleanup);

// Designsystemet draws the tooltip of what has focus or the pointer as one popover per document.
const tooltip = () => document.querySelector<HTMLElement>('.ds-tooltip');
const shown = (element: Element | null) => element?.matches(':popover-open') ?? false;

const focusThumb = () => {
  render(<AnswerActions feedback onFeedback={() => {}} />);
  act(() => screen.getByRole('button', { name: 'Svaret var nyttig' }).focus());
  expect(tooltip()?.textContent).toBe('Svaret var nyttig');
  expect(shown(tooltip())).toBe(true);
};

describe('a tooltip', () => {
  it("closes a tooltip when focus leaves the frame's window", () => {
    focusThumb();
    // The page around a frame takes the focus: the frame's window, not its button, hears it.
    act(() => {
      window.dispatchEvent(new FocusEvent('blur'));
    });
    expect(shown(tooltip())).toBe(false);
  });

  it('closes a tooltip when the pointer leaves the page', () => {
    focusThumb();
    act(() => {
      fireEvent.mouseOut(document.body, { relatedTarget: null });
    });
    expect(shown(tooltip())).toBe(false);
  });

  it('does not show a tooltip the pointer was about to open once the pointer has left the page', () => {
    vi.useFakeTimers();
    try {
      render(<AnswerActions feedback onFeedback={() => {}} />);
      const thumb = screen.getByRole('button', { name: 'Svaret var ikke nyttig' });
      // Long after any tooltip closed, so the pointer's tooltip waits before it shows.
      vi.advanceTimersByTime(1000);
      fireEvent.mouseMove(thumb);
      expect(shown(tooltip())).toBe(false);
      fireEvent.mouseOut(thumb, { relatedTarget: null });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(shown(tooltip())).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the tooltip again when focus comes back to the same button', () => {
    focusThumb();
    act(() => {
      window.dispatchEvent(new FocusEvent('blur'));
    });
    // A window that has the focus again gives it back to the same button.
    act(() => {
      screen
        .getByRole('button', { name: 'Svaret var nyttig' })
        .dispatchEvent(new FocusEvent('focus'));
    });
    expect(shown(tooltip())).toBe(true);
  });

  it('stays open while the pointer moves within the page', () => {
    focusThumb();
    act(() => {
      fireEvent.mouseOut(screen.getByRole('button', { name: 'Svaret var nyttig' }), {
        relatedTarget: document.body,
      });
    });
    expect(shown(tooltip())).toBe(true);
  });

  it('leaves other popovers open when the window loses focus, as a menu the person opened', () => {
    focusThumb();
    const menu = document.createElement('div');
    menu.popover = 'manual';
    document.body.append(menu);
    menu.showPopover();
    act(() => {
      window.dispatchEvent(new FocusEvent('blur'));
    });
    expect(shown(menu)).toBe(true);
    expect(shown(tooltip())).toBe(false);
    menu.remove();
  });

  it('listens while any tooltip is drawn, and not after the last is gone', () => {
    const tip = document.createElement('div');
    tip.className = 'ds-tooltip';
    tip.popover = 'manual';
    document.body.append(tip);
    const blurred = () => {
      tip.showPopover();
      window.dispatchEvent(new FocusEvent('blur'));
      return !shown(tip);
    };
    const first = holdTooltipsClosing(window);
    const second = holdTooltipsClosing(window);
    first();
    first();
    expect(blurred()).toBe(true);
    second();
    expect(blurred()).toBe(false);
    tip.hidePopover();
    tip.remove();
  });
});
