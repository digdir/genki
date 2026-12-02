// @vitest-environment jsdom
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { kaOptions, kaProxy } from './ka-options.test-utils';
import { mountAssistant } from './mount';

const drawn = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('@genai/ui-assembly', async (original) => ({
  ...(await original<typeof import('@genai/ui-assembly')>()),
  Assistant: (props: Record<string, unknown>) => {
    drawn.push(props);
    return null;
  },
}));

beforeEach(() => {
  drawn.length = 0;
  document.body.innerHTML = '';
});

const mounted = (options: ReturnType<typeof kaOptions>) => {
  const element = document.createElement('div');
  document.body.append(element);
  act(() => {
    mountAssistant(element, options);
  });
  return drawn.at(-1) ?? {};
};

describe('the look editions a host gives mountAssistant', () => {
  it('draws the assistant with the interface’s looks, so their words and variables reach the blocks', () => {
    const blocks = { threads: { texts: { nb: { 'threads.heading': 'Samtaler' } } } };
    expect(mounted({ ...kaOptions(kaProxy()), looks: { css: null, blocks } }).looks).toBe(blocks);
  });

  it('draws it without looks when the host gives none, as contract 1 always did', () => {
    expect('looks' in mounted(kaOptions(kaProxy()))).toBe(false);
    expect('looks' in mounted({ ...kaOptions(kaProxy()), looks: null })).toBe(false);
  });
});
