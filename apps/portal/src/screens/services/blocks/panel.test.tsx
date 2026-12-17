// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  blocksIn,
  defaultLayout,
  factsFromDefinition,
  fromTemplate,
  listedTemplateIds,
  optionOfferOf,
  zones,
  type ServiceFacts,
} from '@genai/ui-blocks/builder';
import { afterEach, describe, expect, it } from 'vitest';
import { BlocksPanel } from './BlocksPanel';
import { useBlocksState } from './BlocksStep';
import { draftStart } from './layoutStore';
import { draftChannels } from './channels';
import { blocksUi as enBlocks } from '../../../i18n/en/build-blocksUi';
import { blocksUi as nbBlocks } from '../../../i18n/nb/build-blocksUi';
import { TemplatesPanel } from './TemplatesPanel';

afterEach(cleanup);

// Every built block on, in its default zone.
const everyBlock = () => ({ layout: defaultLayout });

const Harness = ({ facts }: { facts?: ServiceFacts | undefined }) => {
  const blocks = useBlocksState(everyBlock, facts);
  return (
    <>
      <BlocksPanel state={blocks.state} facts={blocks.facts} onChange={blocks.change} />
      <output aria-label="Tegnes">
        {zones.flatMap((zone) => blocksIn(blocks.layout, zone)).join(' ')}
      </output>
    </>
  );
};

const descriptionOf = (element: HTMLElement) =>
  (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();

/** The blocks the layout draws, whatever the panel shows as chosen. */
const drawn = () => (screen.getByRole('status', { name: 'Tegnes' }).textContent ?? '').split(' ');

const switchIn = (group: string, name: string | RegExp) =>
  within(screen.getByRole('group', { name: group })).getByRole('switch', {
    name,
  }) as HTMLInputElement;

// An invented draft that answers in a chat and searches nothing.
const plainChat = factsFromDefinition(
  {
    metadata: { id: 'svarhjelp', name: 'Svarhjelp' },
    spec: { output: { kind: 'answer' }, exposure: { chat: true } },
  },
  { channels: draftChannels },
);

describe('a service draft', () => {
  it('offers «Tilbakemelding» under each answer, as the hosted page draws it', () => {
    expect(optionOfferOf('chat', 'feedback', plainChat)).toMatchObject({
      offered: true,
      unmet: [],
    });
  });
});

describe('the building blocks per panel', () => {
  it('moves Chat to the right panel when it is turned on there', () => {
    render(<Harness />);
    expect(switchIn('Midten', 'Samtale').checked).toBe(true);
    expect(switchIn('Høyre panel', 'Samtale').disabled).toBe(false);
    fireEvent.click(switchIn('Høyre panel', 'Samtale'));
    expect(switchIn('Høyre panel', 'Samtale').checked).toBe(true);
    expect(switchIn('Midten', 'Samtale').checked).toBe(false);
  });

  it('offers Notater in the right panel, to turn on and off like any built block', () => {
    render(<Harness />);
    expect(switchIn('Høyre panel', 'Notater').disabled).toBe(false);
    expect(switchIn('Høyre panel', 'Notater').checked).toBe(true);
    fireEvent.click(switchIn('Høyre panel', 'Notater'));
    expect(switchIn('Høyre panel', 'Notater').checked).toBe(false);
    expect(switchIn('Venstre panel', 'Tidligere samtaler').disabled).toBe(false);
  });

  it('puts Prosjekter first in Venstre, above Tidligere samtaler, and lets it be turned on', () => {
    render(<Harness />);
    const left = within(screen.getByRole('group', { name: 'Venstre panel' })).getAllByRole(
      'switch',
    );
    expect(left[0]).toBe(switchIn('Venstre panel', 'Prosjekter'));
    expect(left[1]).toBe(switchIn('Venstre panel', 'Tidligere samtaler'));
    expect(switchIn('Venstre panel', 'Prosjekter').disabled).toBe(false);
  });

  it('keeps a chosen block the draft cannot back as chosen, says why it waits, and does not draw it', () => {
    render(<Harness facts={plainChat} />);
    const filter = switchIn('Venstre panel', 'Filter');
    expect(filter.checked).toBe(true);
    expect(filter.disabled).toBe(false);
    expect(descriptionOf(filter)).toBe(
      'Valgt, men vises ikke ennå. Dokumentsamlingen har ingen felt å filtrere på. Det kommer når tjenesten har det den trenger.',
    );
    // Not chosen in the content, where it may also stand: only why it cannot be.
    expect(descriptionOf(switchIn('Midten', 'Filter'))).toBe(
      'Dokumentsamlingen har ingen felt å filtrere på.',
    );
    expect(switchIn('Høyre panel', 'Kilder').checked).toBe(true);
    expect(drawn()).not.toContain('filter');
    expect(drawn()).not.toContain('sources');
    expect(drawn()).toContain('chat');
  });

  it('lets go of a waiting block turned off, which then stays off and says only why it cannot be on', () => {
    const { rerender } = render(<Harness facts={plainChat} />);
    fireEvent.click(switchIn('Venstre panel', 'Filter'));
    const filter = switchIn('Venstre panel', 'Filter');
    expect(filter.checked).toBe(false);
    expect(filter.disabled).toBe(true);
    expect(descriptionOf(filter)).toBe('Dokumentsamlingen har ingen felt å filtrere på.');
    rerender(<Harness facts={withDataset} />);
    expect(switchIn('Venstre panel', 'Filter').checked).toBe(false);
    expect(drawn()).not.toContain('filter');
    expect(drawn()).toContain('sources');
  });
});

describe('the options on a block', () => {
  it('draws the options of a block that is on under «Valg for …», and keeps what is changed', () => {
    render(<Harness />);
    fireEvent.click(screen.getByText('Valg for Samtale'));
    const suggestions = screen.getByRole('switch', { name: /Forslag til spørsmål/ });
    expect((suggestions as HTMLInputElement).checked).toBe(true);
    fireEvent.click(suggestions);
    expect(
      (screen.getByRole('switch', { name: /Forslag til spørsmål/ }) as HTMLInputElement).checked,
    ).toBe(false);
  });

  it('offers Dokumentvisning with its own switch, and «PDF-visning (beta)» under its options, on until turned off', () => {
    render(<Harness />);
    const view = switchIn('Høyre panel', 'Dokumentvisning');
    expect(view.checked).toBe(true);
    fireEvent.click(screen.getByText('Valg for Dokumentvisning'));
    const whole = screen.getByRole('switch', { name: /PDF-visning \(beta\)/ });
    expect((whole as HTMLInputElement).checked).toBe(true);
    expect(descriptionOf(whole)).toContain('Av: dokumentvisningen viser bare utdragene');
    fireEvent.click(whole);
    expect((screen.getByRole('switch', { name: /PDF-visning/ }) as HTMLInputElement).checked).toBe(
      false,
    );
    fireEvent.click(view);
    expect(drawn()).not.toContain('document-view');
  });

  it('draws «Tilbakemelding» with its switch, and no files switch where nothing writes the definition', () => {
    render(<Harness facts={plainChat} />);
    fireEvent.click(screen.getByText('Valg for Samtale'));
    expect(screen.queryByRole('switch', { name: /Filer i samtalen/ })).toBeNull();
    expect(screen.getByRole('switch', { name: /Tilbakemelding/ })).toBeTruthy();
  });
});

// The same draft once it searches a dataset whose own fields can narrow it.
const withDataset = factsFromDefinition(
  {
    metadata: { id: 'svarhjelp', name: 'Svarhjelp', tenant: 'eksempel' },
    spec: {
      output: { kind: 'answer' },
      exposure: { chat: true },
      knowledge: { datasets: [{ dataset: 'eksempel/veiledere' }] },
    },
  },
  { channels: draftChannels, filtersOf: () => [{ field: 'tema', kinds: ['multiselect'] }] },
);

const WithTemplates = ({
  facts,
  start,
}: {
  facts?: ServiceFacts | undefined;
  start?: typeof everyBlock;
}) => {
  const blocks = useBlocksState(start, facts);
  return (
    <>
      <TemplatesPanel current={blocks.template} onPick={blocks.pick} />
      <BlocksPanel state={blocks.state} facts={blocks.facts} onChange={blocks.change} />
    </>
  );
};

describe('the blocks a draft cannot back yet', () => {
  it('holds them, and puts them back where they stood once the draft can back them', () => {
    const { rerender } = render(<Harness facts={plainChat} />);
    expect(drawn()).not.toContain('filter');
    rerender(<Harness facts={withDataset} />);
    expect(switchIn('Venstre panel', 'Filter').checked).toBe(true);
    expect(switchIn('Høyre panel', 'Kilder').checked).toBe(true);
    expect(drawn()).toEqual(expect.arrayContaining(['filter', 'sources']));
  });
});

describe('the templates', () => {
  it('start from Kunnskapsassistenten, the next look, when no layout is kept', () => {
    render(<WithTemplates />);
    expect(
      screen.getAllByRole('button', { pressed: true }).map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Bruk Kunnskapsassistenten']);
  });

  it('list one Kunnskapsassistenten, the one genki runs, and leave the previous look out', () => {
    render(<WithTemplates />);
    const names = screen
      .getAllByRole('button', { name: /^Bruk / })
      .map((b) => b.getAttribute('aria-label'));
    expect(names.filter((name) => name?.includes('Kunnskapsassistenten'))).toEqual([
      'Bruk Kunnskapsassistenten',
    ]);
    expect(listedTemplateIds).toContain('knowledge-assistant-next');
    expect(listedTemplateIds).not.toContain('knowledge-assistant');
  });

  it('open a layout stored from the Kunnskapsassistenten left out of the list with its own blocks', () => {
    const stored = fromTemplate('knowledge-assistant').layout;
    const start = draftStart(stored);
    if (start === 'foreign' || start === undefined)
      throw new Error('the stored layout did not load');
    expect(start.template).toBe('knowledge-assistant');
    expect(start.layout).toEqual(stored);
    const Stored = () => {
      const blocks = useBlocksState(() => start);
      return (
        <>
          <TemplatesPanel current={blocks.template} onPick={blocks.pick} />
          <output aria-label="Tegnes">{JSON.stringify(blocks.layout)}</output>
        </>
      );
    };
    render(<Stored />);
    expect(screen.queryAllByRole('button', { pressed: true })).toEqual([]);
    expect(JSON.parse(screen.getByRole('status', { name: 'Tegnes' }).textContent ?? '')).toEqual(
      stored,
    );
  });

  it('draw each template’s picture with the panels and blocks its layout has, as the preview places them', () => {
    const { container } = render(<WithTemplates />);
    const pictures = [...container.querySelectorAll<HTMLElement>('.blocks-stamp')];
    expect(pictures.map((p) => p.dataset.template)).toEqual([...listedTemplateIds]);
    for (const picture of pictures) {
      const { layout } = fromTemplate(
        picture.dataset.template as (typeof listedTemplateIds)[number],
      );
      const drawn = Object.fromEntries(
        [...picture.querySelectorAll<HTMLElement>('.blocks-stamp-panel')].map((panel) => [
          panel.dataset.zone,
          [...panel.children].map((bar) => (bar as HTMLElement).dataset.block),
        ]),
      );
      const expected = Object.fromEntries(
        zones
          .filter((zone) => blocksIn(layout, zone).length > 0)
          .map((zone) => [zone, blocksIn(layout, zone)]),
      );
      expect(drawn, picture.dataset.template).toEqual(expected);
    }
  });

  it('draw no two templates with the same picture', () => {
    const { container } = render(<WithTemplates />);
    // What an owner sees: which panels are drawn, how many bars each has, and which sit at the foot.
    const shapes = [...container.querySelectorAll<HTMLElement>('.blocks-stamp')].map((picture) =>
      JSON.stringify(
        [...picture.querySelectorAll<HTMLElement>('.blocks-stamp-panel')].map((panel) => [
          panel.dataset.zone,
          [...panel.children].map((bar) => (bar as HTMLElement).dataset.bottom),
        ]),
      ),
    );
    expect(shapes).toHaveLength(listedTemplateIds.length);
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it('draw dashed what a draft cannot back yet, so the rest of each picture is what picking it draws', () => {
    const Picked = () => {
      const blocks = useBlocksState(undefined, plainChat);
      return (
        <>
          <TemplatesPanel current={blocks.template} onPick={blocks.pick} facts={blocks.facts} />
          <output aria-label="Tegnes">
            {JSON.stringify(zones.map((zone) => blocksIn(blocks.layout, zone)))}
          </output>
        </>
      );
    };
    render(<Picked />);
    screen.getByText(String(nbBlocks.builderBlocks.templatesHeld));
    let dashed = 0;
    const count = screen.getAllByRole('button', { name: /^Bruk / }).length;
    expect(count).toBe(listedTemplateIds.length);
    for (let i = 0; i < count; i++) {
      const button = screen.getAllByRole('button', { name: /^Bruk / })[i] as HTMLElement;
      fireEvent.click(button);
      const picture = button.querySelector('.blocks-stamp') as HTMLElement;
      const solid = zones.map((zone) =>
        [
          ...picture.querySelectorAll<HTMLElement>(
            `.blocks-stamp-panel[data-zone='${zone}'] > span:not([data-held])`,
          ),
        ].map((bar) => bar.dataset.block),
      );
      expect(solid, picture.dataset.template).toEqual(
        JSON.parse(screen.getByRole('status', { name: 'Tegnes' }).textContent ?? ''),
      );
      for (const panel of picture.querySelectorAll<HTMLElement>('.blocks-stamp-panel'))
        expect(
          panel.dataset.held === 'true',
          `${picture.dataset.template} ${panel.dataset.zone}`,
        ).toBe([...panel.children].every((bar) => (bar as HTMLElement).dataset.held === 'true'));
      dashed += picture.querySelectorAll('[data-held]').length;
    }
    expect(dashed).toBeGreaterThan(0);
  });

  it('draw nothing dashed, and say nothing of it, when the draft can back every block', () => {
    const { container } = render(<WithTemplates />);
    expect(container.querySelectorAll('[data-held]')).toHaveLength(0);
    expect(screen.queryByText(String(nbBlocks.builderBlocks.templatesHeld))).toBeNull();
  });

  it('say what a structure is and what picking one replaces, in two sentences at most', () => {
    const sentences = (text: string) => text.split(/[.!?](?:\s|$)/).filter((part) => part.trim());
    render(<WithTemplates />);
    screen.getByText(String(nbBlocks.builderBlocks.templatesIntro));
    for (const intro of [nbBlocks, enBlocks].map((ui) => String(ui.builderBlocks.templatesIntro)))
      expect(sentences(intro).length, intro).toBeLessThanOrEqual(2);
  });

  it('start from the kept layout and no template when one is kept', () => {
    render(<WithTemplates start={everyBlock} />);
    expect(screen.queryAllByRole('button', { pressed: true })).toEqual([]);
    expect(switchIn('Høyre panel', 'Kilder').checked).toBe(true);
  });

  it('take a template’s layout, and hold the blocks the draft cannot back until it can', () => {
    const { rerender } = render(<WithTemplates facts={plainChat} />);
    fireEvent.click(screen.getByRole('button', { name: 'Bruk Bare kilder' }));
    expect(
      screen.getByRole('button', { name: 'Bruk Bare kilder' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.getAllByText(/Valgt, men vises ikke ennå/).length).toBeGreaterThan(0);
    expect(switchIn('Midten', 'Samtale').checked).toBe(true);
    rerender(<WithTemplates facts={withDataset} />);
    expect(switchIn('Venstre panel', 'Filter').checked).toBe(true);
    expect(switchIn('Høyre panel', 'Kilder').checked).toBe(true);
    expect(switchIn('Midten', 'Fremgangsmåte').checked).toBe(false);
  });

  it('marks no block as coming in a template’s list, now that every block is built', () => {
    render(<WithTemplates />);
    const template = screen.getByRole('button', { name: 'Bruk Kunnskapsassistenten' });
    expect(within(template).queryAllByText('Kommer')).toEqual([]);
  });
});

describe('a block that may stand in both its zones', () => {
  it('stands in the content and the right panel when it is turned on in each, and in one when turned off there', () => {
    render(<Harness />);
    expect(switchIn('Midten', 'Fremgangsmåte').checked).toBe(true);
    expect(switchIn('Høyre panel', 'Fremgangsmåte').checked).toBe(false);
    fireEvent.click(switchIn('Høyre panel', 'Fremgangsmåte'));
    expect(switchIn('Midten', 'Fremgangsmåte').checked).toBe(true);
    expect(switchIn('Høyre panel', 'Fremgangsmåte').checked).toBe(true);
    fireEvent.click(switchIn('Midten', 'Fremgangsmåte'));
    expect(switchIn('Midten', 'Fremgangsmåte').checked).toBe(false);
    expect(switchIn('Høyre panel', 'Fremgangsmåte').checked).toBe(true);
  });

  it('draws one set of options for it, under its first zone', () => {
    render(<Harness />);
    fireEvent.click(switchIn('Høyre panel', 'Fremgangsmåte'));
    expect(screen.getAllByText('Valg for Fremgangsmåte')).toHaveLength(1);
  });
});
