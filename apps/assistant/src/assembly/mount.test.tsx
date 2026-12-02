// @vitest-environment jsdom
import { act, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as assembly from './index';
import { kaOptions, kaProxy } from './ka-options.test-utils';
import { mountAssistant, startScheme } from './mount';

document.getAnimations ??= () => [];

const memory = (entries: Record<string, string> = {}) => {
  const kept = new Map(Object.entries(entries));
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
};

let element: HTMLElement;
beforeEach(() => {
  element = document.createElement('div');
  document.body.append(element);
  localStorage.clear();
  delete document.documentElement.dataset.colorScheme;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}')),
  );
});
afterEach(() => {
  element.remove();
  vi.unstubAllGlobals();
});

describe('the assembly module', () => {
  it('exports contract 1 and mountAssistant, and nothing else', () => {
    expect(Object.keys(assembly).sort()).toEqual(['contract', 'mountAssistant']);
    expect(assembly.contract).toBe(1);
    expect(typeof assembly.mountAssistant).toBe('function');
  });
});

describe('mountAssistant, with the options Kunnskapsassistenten sends', () => {
  it('draws the assistant in the element, asks genki only through the host’s fetch, and unmount removes it', async () => {
    const proxy = kaProxy();
    let mounted: { unmount(): void } | undefined;
    act(() => {
      mounted = mountAssistant(element, kaOptions(proxy));
    });
    await waitFor(() => expect(within(element).getAllByRole('textbox').length).toBeGreaterThan(0));
    await waitFor(() => expect(proxy).toHaveBeenCalled());
    for (const [url] of proxy.mock.calls) expect(String(url)).toMatch(/^\/api\/next\/genki\//);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    act(() => mounted?.unmount());
    expect(element.childElementCount).toBe(0);
  });

  it('keeps the person’s choices under the host’s prefix', async () => {
    const options = kaOptions(kaProxy());
    act(() => {
      mountAssistant(element, options);
    });
    await waitFor(() => expect(localStorage.getItem('ka-next.colorScheme')).toBe('dark'));
    expect(localStorage.getItem('ka-next.colorSchemeChosen')).toBe('no');
  });

  it('draws the host’s menu entry with the icon its name stands for', async () => {
    act(() => {
      mountAssistant(element, kaOptions(kaProxy()));
    });
    await waitFor(() => expect(element.querySelector('.uib-shell-profile-menu')).not.toBeNull());
    const menu = element.querySelector<HTMLElement>('.uib-shell-profile-menu') as HTMLElement;
    const entry = within(menu).getByRole('link', { name: 'Om prosjektet', hidden: true });
    expect(entry.querySelector('svg')).not.toBeNull();
  });

  it('reports a crash to onError and draws the crash page in the element', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const options = kaOptions(kaProxy());
    Object.defineProperty(options, 'layout', {
      get: () => {
        throw new Error('broken layout');
      },
    });
    act(() => {
      mountAssistant(element, options);
    });
    await waitFor(() => expect(options.onError).toHaveBeenCalled());
    expect(String(vi.mocked(options.onError).mock.calls[0]?.[0])).toContain('broken layout');
    expect(within(element).getByRole('heading', { level: 1 })).toBeTruthy();
  });
});

describe('mountAssistant, the language', () => {
  const sendButton = (name: string) => () => within(element).getByRole('button', { name });

  it('stays bokmål without a language option', async () => {
    act(() => {
      mountAssistant(element, kaOptions(kaProxy()));
    });
    await waitFor(() => expect(sendButton('Send spørsmålet')()).toBeTruthy());
  });

  it('draws English when mounted with language en', async () => {
    act(() => {
      mountAssistant(element, { ...kaOptions(kaProxy()), language: 'en' });
    });
    await waitFor(() => expect(sendButton('Send the question')()).toBeTruthy());
    expect(within(element).queryByRole('button', { name: 'Send spørsmålet' })).toBeNull();
  });

  it('leaves the page’s lang alone and puts the language on its own element', async () => {
    document.documentElement.lang = 'sv';
    let mounted: ReturnType<typeof mountAssistant> | undefined;
    act(() => {
      mounted = mountAssistant(element, { ...kaOptions(kaProxy()), language: 'en' });
    });
    await waitFor(() => expect(sendButton('Send the question')()).toBeTruthy());
    expect(document.documentElement.lang).toBe('sv');
    expect(element.lang).toBe('en');
    act(() => mounted?.setLanguage('nb'));
    await waitFor(() => expect(sendButton('Send spørsmålet')()).toBeTruthy());
    expect(document.documentElement.lang).toBe('sv');
    expect(element.lang).toBe('nb');
    document.documentElement.lang = '';
  });

  it('switches to bokmål with setLanguage, without mounting again', async () => {
    let mounted: ReturnType<typeof mountAssistant> | undefined;
    act(() => {
      mounted = mountAssistant(element, { ...kaOptions(kaProxy()), language: 'en' });
    });
    await waitFor(() => expect(sendButton('Send the question')()).toBeTruthy());
    const textbox = within(element).getAllByRole('textbox')[0];
    act(() => mounted?.setLanguage('nb'));
    await waitFor(() => expect(sendButton('Send spørsmålet')()).toBeTruthy());
    expect(within(element).getAllByRole('textbox')[0]).toBe(textbox);
  });
});

describe('the colour scheme the assembly starts with', () => {
  const theme = { css: `/v1/themes/${'1'.repeat(64)}.css`, colorScheme: 'dark' as const };

  it('is the theme’s when the person chose none', () => {
    expect(startScheme('k', theme, () => memory())).toBe('dark');
    expect(startScheme('k', theme, () => memory({ k: 'auto', kChosen: 'no' }))).toBe('dark');
    expect(startScheme('k', theme, () => memory({ k: 'light', kChosen: 'no' }))).toBe('dark');
  });

  it('is the person’s own once they chose one in «Innstillinger»', () => {
    expect(startScheme('k', theme, () => memory({ k: 'light', kChosen: 'yes' }))).toBe('light');
    expect(startScheme('k', theme, () => memory({ k: 'auto', kChosen: 'yes' }))).toBe('auto');
  });

  it('takes a light or dark choice stored before the assembly as chosen', () => {
    const stored = memory({ k: 'light' });
    expect(startScheme('k', theme, () => stored)).toBe('light');
    expect(stored.getItem('kChosen')).toBe('yes');
    const unset = memory({ k: 'auto' });
    expect(startScheme('k', theme, () => unset)).toBe('dark');
    expect(unset.getItem('kChosen')).toBe('no');
  });

  it('is the theme’s where the browser refuses its storage', () => {
    const refused = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    expect(startScheme('k', theme, refused)).toBe('dark');
  });

  it('leaves the page’s scheme alone with Digdir’s default theme', () => {
    expect(startScheme('k', null, () => memory())).toBeUndefined();
  });
});
