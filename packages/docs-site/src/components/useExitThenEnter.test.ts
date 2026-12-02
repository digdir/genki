// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useExitThenEnter } from './useExitThenEnter';

afterEach(() => {
  vi.useRealTimers();
});

const swap = () =>
  renderHook(({ k, v }) => useExitThenEnter(k, v, 250), {
    initialProps: { k: 'a', v: 'A' },
  });

describe('useExitThenEnter', () => {
  it('keeps the old value while it leaves, then shows the new one', () => {
    vi.useFakeTimers();
    const { result, rerender } = swap();
    rerender({ k: 'b', v: 'B' });
    expect(result.current).toEqual({ key: 'a', value: 'A', leaving: true });
    act(() => vi.advanceTimersByTime(249));
    expect(result.current.value).toBe('A');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toEqual({ key: 'b', value: 'B', leaving: false });
  });

  it('shows the latest value for the same key without leaving', () => {
    const { result, rerender } = swap();
    rerender({ k: 'a', v: 'A2' });
    expect(result.current).toEqual({ key: 'a', value: 'A2', leaving: false });
  });

  it('keeps the latest value of the old key while it leaves', () => {
    vi.useFakeTimers();
    const { result, rerender } = swap();
    rerender({ k: 'a', v: 'A2' });
    rerender({ k: 'b', v: 'B' });
    expect(result.current).toEqual({ key: 'a', value: 'A2', leaving: true });
  });

  it('waits for the last key when keys change while leaving', () => {
    vi.useFakeTimers();
    const { result, rerender } = swap();
    rerender({ k: 'b', v: 'B' });
    act(() => vi.advanceTimersByTime(200));
    rerender({ k: 'c', v: 'C' });
    act(() => vi.advanceTimersByTime(200));
    expect(result.current.value).toBe('A');
    act(() => vi.advanceTimersByTime(50));
    expect(result.current).toEqual({ key: 'c', value: 'C', leaving: false });
  });
});
