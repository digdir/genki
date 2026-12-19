// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { defaultLayout, type AssistantLayout } from '@genai/ui-blocks/builder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BlocksPanel } from './BlocksPanel';
import { useBlocksState } from './BlocksStep';
import { ChatOptions } from './ChatOptions';

afterEach(cleanup);

const draft = (layout?: AssistantLayout) => ({
  metadata: { id: 'svarhjelp', name: 'Svarhjelp' },
  spec: {
    strategy: { id: 'rag-single-shot' },
    exposure: { chat: true },
    ...(layout ? { interface: { layout } } : {}),
  },
});

const Panel = ({ chatOptionsHref }: { chatOptionsHref?: string }) => {
  const blocks = useBlocksState(() => ({ layout: defaultLayout }));
  return (
    <BlocksPanel state={blocks.state} onChange={blocks.change} chatOptionsHref={chatOptionsHref} />
  );
};

const options = (definition: Record<string, unknown>, onLayout = vi.fn()) =>
  render(
    <ChatOptions
      api={undefined}
      definition={definition}
      onLayout={onLayout}
      onConversationFiles={() => {}}
      onKeptDocuments={() => {}}
    />,
  );

describe("Samtale's options, under Avansert", () => {
  it('Utforming links to Avansert, Samtale instead of folding the options under Samtale', () => {
    render(<Panel chatOptionsHref="#/services/svarhjelp/advanced/chat" />);
    expect(screen.queryByText('Valg for Samtale')).toBeNull();
    const link = screen.getByRole('link', { name: /Valgene for Samtale ligger under Avansert/ });
    expect(link.getAttribute('href')).toBe('#/services/svarhjelp/advanced/chat');
  });

  it('the builder without a service page keeps the options under Samtale', () => {
    render(<Panel />);
    expect(screen.getByText('Valg for Samtale')).toBeTruthy();
  });

  it('Avansert, Samtale shows the options and the switches for files and kept documents', () => {
    options(draft(defaultLayout));
    expect(screen.getByRole('switch', { name: /Tilbakemelding/ })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Filer i samtalen/ })).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Brukernes egne dokumenter/ })).toBeTruthy();
  });

  it('a switch in Avansert, Samtale writes the option into the layout the draft keeps', () => {
    const onLayout = vi.fn();
    options(draft(defaultLayout), onLayout);
    fireEvent.click(screen.getByRole('switch', { name: /Tilbakemelding/ }));
    const written = onLayout.mock.calls.at(-1)?.[0] as AssistantLayout;
    const chat = Object.values(written.zones)
      .flat()
      .find((p) => p.block === 'chat');
    expect(chat?.settings).toEqual({ feedback: true });
  });

  it('Avansert, Samtale says Samtale is off when the layout has no Samtale', () => {
    const noChat: AssistantLayout = {
      ...defaultLayout,
      zones: {
        ...defaultLayout.zones,
        main: defaultLayout.zones.main.filter((p) => p.block !== 'chat'),
      },
    };
    options(draft(noChat));
    expect(screen.getByText(/Samtale er slått av under Utforming/)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});
