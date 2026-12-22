// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  blockSpec,
  defaultLayout,
  settingsOf,
  type AssistantLayout,
  type BlockId,
} from '@genai/ui-blocks/builder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlocksPanel } from './BlocksPanel';
import { useBlocksState } from './BlocksStep';
import { BlockSettings } from './BlockSettings';

afterEach(cleanup);

const draft = (layout?: AssistantLayout) => ({
  metadata: { id: 'svarhjelp', name: 'Svarhjelp' },
  spec: {
    strategy: { id: 'rag-single-shot' },
    exposure: { chat: true },
    ...(layout ? { interface: { layout } } : {}),
  },
});

const Panel = ({ optionsHref }: { optionsHref?: (id: BlockId) => string }) => {
  const blocks = useBlocksState(() => ({ layout: defaultLayout }));
  return <BlocksPanel state={blocks.state} onChange={blocks.change} optionsHref={optionsHref} />;
};

const settings = (
  id: BlockId,
  definition: Record<string, unknown>,
  onLayout = vi.fn(),
  readOnly = false,
) =>
  render(
    <BlockSettings
      id={id}
      api={undefined}
      definition={definition}
      onLayout={onLayout}
      onConversationFiles={() => {}}
      onKeptDocuments={() => {}}
      readOnly={readOnly}
    />,
  );

const placed = (layout: AssistantLayout) => Object.values(layout.zones).flat();

describe('the options of the design elements, under Avansert', () => {
  it('Utforming links each placed block with options to Avansert instead of folding them under it', () => {
    render(<Panel optionsHref={(id) => `#/services/svarhjelp/advanced/${id}`} />);
    expect(screen.queryByText(/^Valg for /)).toBeNull();
    const withOptions = placed(defaultLayout).filter((p) => blockSpec(p.block).options.length > 0);
    expect(withOptions.length).toBeGreaterThan(0);
    const links = screen.getAllByRole('link', { name: /^Valgene for .* ligger under Avansert/ });
    expect(links.map((a) => a.getAttribute('href'))).toEqual(
      expect.arrayContaining(['#/services/svarhjelp/advanced/chat']),
    );
  });

  it('the builder without a service page keeps the options under the block', () => {
    render(<Panel />);
    expect(screen.getByText('Valg for Samtale')).toBeTruthy();
  });

  it('Avansert, Samtale shows the options and the switches for files and kept documents', () => {
    settings('chat', draft(defaultLayout));
    expect(screen.getByRole('switch', { name: /Tilbakemelding/ })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Filer i samtalen/ })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Brukernes egne dokumenter/ })).toBeTruthy();
  });

  it('a switch in Avansert writes the option into the layout the draft keeps', () => {
    const onLayout = vi.fn();
    settings('chat', draft(defaultLayout), onLayout);
    fireEvent.click(screen.getByRole('switch', { name: /Tilbakemelding/ }));
    const written = onLayout.mock.calls.at(-1)?.[0] as AssistantLayout;
    expect(placed(written).find((p) => p.block === 'chat')?.settings).toEqual({ feedback: true });
  });

  it('the options in Avansert cannot be changed when the service is read-only', () => {
    settings('chat', draft(defaultLayout), vi.fn(), true);
    const switches = screen.getAllByRole<HTMLInputElement>('switch');
    expect(switches.length).toBeGreaterThan(3);
    expect(switches.filter((s) => !s.disabled)).toEqual([]);
    cleanup();
    settings('approach', draft(defaultLayout), vi.fn(), true);
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: /Detaljnivå/ }).disabled).toBe(
      true,
    );
  });

  it('Avansert says a block is off when the layout does not have it', () => {
    const noChat: AssistantLayout = {
      ...defaultLayout,
      zones: {
        ...defaultLayout.zones,
        main: defaultLayout.zones.main.filter((p) => p.block !== 'chat'),
      },
    };
    settings('chat', draft(noChat));
    expect(screen.getByText(/Samtale er slått av under Utforming/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('Fremgangsmåte shows Detaljert unless the service chose otherwise', () => {
    expect(settingsOf(defaultLayout, 'approach').level).toBe('detailed');
  });
});
