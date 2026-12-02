// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RefBlockPayload } from '@genai/contracts/blocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlockHostContext } from './block-events.js';
import { DeclarativeBlock } from './declarative-block.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const payload = (events: RefBlockPayload['events']): RefBlockPayload => ({
  ref: '991825827/kort@1',
  tier: 'declarative',
  publisher: '991825827',
  title: { nb: 'Kort' },
  zones: ['main'],
  events,
  states: ['filled'],
  reads: ['question.text'],
  texts: { nb: { again: 'Spør igjen', done: 'Lagret' } },
  template: {
    version: 1,
    root: {
      type: 'stack',
      children: [
        {
          type: 'button',
          text: { t: 'again' },
          event: { name: 'ask', question: { bind: 'question.text' } },
        },
        { type: 'button', text: { t: 'done' }, event: { name: 'notify', text: { t: 'done' } } },
      ],
    },
  },
});

const draw = (events: RefBlockPayload['events']) => {
  const onEvent = vi.fn();
  render(
    <BlockHostContext.Provider value={{ locale: 'nb', onEvent }}>
      <DeclarativeBlock
        payload={payload(events)}
        data={{ question: { text: 'Hva er klarspråk?' } }}
        state="filled"
      />
    </BlockHostContext.Provider>,
  );
  return onEvent;
};

describe('a declarative block in the host', () => {
  it('drops an event the block does not declare', () => {
    const onEvent = draw(['notify']);

    fireEvent.click(screen.getByRole('button', { name: 'Spør igjen' }));

    expect(onEvent).not.toHaveBeenCalled();
  });

  it('sends a declared event to the host', () => {
    const onEvent = draw(['ask']);

    fireEvent.click(screen.getByRole('button', { name: 'Spør igjen' }));

    expect(onEvent).toHaveBeenCalledWith({ name: 'ask', question: 'Hva er klarspråk?' });
  });

  it('shows a notify in a status line of its own, never sent to the host', () => {
    const onEvent = draw(['notify']);

    fireEvent.click(screen.getByRole('button', { name: 'Lagret' }));

    expect(screen.getByRole('status').textContent).toBe('Lagret');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('copies the text of a copy event to the clipboard and says so, never sending it to the host', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const onEvent = vi.fn();
    render(
      <BlockHostContext.Provider value={{ locale: 'nb', onEvent }}>
        <DeclarativeBlock
          payload={{
            ...payload(['copy']),
            texts: { nb: { copy: 'Kopier', done: 'Kopiert' } },
            template: {
              version: 1,
              root: {
                type: 'button',
                text: { t: 'copy' },
                event: {
                  name: 'copy',
                  text: { bind: 'question.text' },
                  format: 'markdown',
                  done: { t: 'done' },
                },
              },
            },
          }}
          data={{ question: { text: '**Hva** er klarspråk?' } }}
          state="filled"
        />
      </BlockHostContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Kopier' }));

    expect(writeText).toHaveBeenCalledWith('**Hva** er klarspråk?');
    expect(await screen.findByText('Kopiert')).toBeTruthy();
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('uses a prop default for a prop max when the placement sets nothing, and a setting over it', () => {
    const counted: RefBlockPayload = {
      ...payload([]),
      reads: ['sources.title'],
      props: { type: 'object', properties: { count: { type: 'number', default: 3 } } },
      template: {
        version: 1,
        root: {
          type: 'each',
          of: 'sources',
          as: 's',
          max: { prop: 'count' },
          children: [{ type: 'paragraph', text: { bind: 's.title' } }],
        },
      },
    };
    const sources = Array.from({ length: 12 }, (_, i) => ({
      index: i + 1,
      title: `Kilde ${i + 1}`,
    }));
    const drawn = (settings?: Record<string, string>) => {
      cleanup();
      render(
        <BlockHostContext.Provider value={{ locale: 'nb', onEvent: vi.fn() }}>
          <DeclarativeBlock
            payload={counted}
            data={{ sources }}
            state="filled"
            {...(settings ? { settings } : {})}
          />
        </BlockHostContext.Provider>,
      );
      return screen.queryAllByText(/^Kilde \d+$/).length;
    };
    expect(drawn()).toBe(3);
    expect(drawn({ count: '5' })).toBe(5);
  });

  it('draws a placement’s slot fill in place of the slot’s default', () => {
    const slotted: RefBlockPayload = {
      ...payload([]),
      texts: { nb: { mine: 'Fra tjenesten', theirs: 'Standard' } },
      template: {
        version: 1,
        slots: { footer: { allow: ['tag'], default: [{ type: 'tag', text: { t: 'theirs' } }] } },
        root: { type: 'stack', children: [{ type: 'slot', name: 'footer' }] },
      },
    };
    const drawn = (slots?: Record<string, unknown[]>) => {
      cleanup();
      render(
        <BlockHostContext.Provider value={{ locale: 'nb', onEvent: vi.fn() }}>
          <DeclarativeBlock
            payload={slotted}
            data={{}}
            state="filled"
            {...(slots ? { slots: slots as never } : {})}
          />
        </BlockHostContext.Provider>,
      );
      return screen.queryByText('Fra tjenesten')
        ? 'mine'
        : screen.queryByText('Standard')
          ? 'theirs'
          : 'none';
    };
    expect(drawn()).toBe('theirs');
    expect(drawn({ footer: [{ type: 'tag', text: { t: 'mine' } }] })).toBe('mine');
    expect(drawn({ header: [{ type: 'tag', text: { t: 'mine' } }] })).toBe('theirs');
  });
});
