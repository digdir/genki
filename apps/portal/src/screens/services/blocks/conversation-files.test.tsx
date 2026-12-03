// @vitest-environment jsdom
// Chat's «Filer i samtalen» switch (#1170 Q6): the definition's `spec.uploads.conversation`,
// offered where the service's strategy searches, so a file too long to read whole can be searched.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { defaultLayout } from '@genai/ui-blocks/builder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withConversationFiles } from '../../../data/service-form';
import { BlocksPanel, conversationFilesOf } from './BlocksPanel';
import { useBlocksState } from './BlocksStep';

afterEach(cleanup);

const draft = (strategy: string, spec: Record<string, unknown> = {}) => ({
  metadata: { id: 'svarhjelp', name: 'Svarhjelp' },
  spec: { strategy: { id: strategy }, exposure: { chat: true }, ...spec },
});

const Harness = ({
  definition,
  onChange,
}: {
  definition: Record<string, unknown>;
  onChange: (on: boolean) => void;
}) => {
  const blocks = useBlocksState(() => ({ layout: defaultLayout }));
  return (
    <BlocksPanel
      state={blocks.state}
      onChange={blocks.change}
      conversationFiles={conversationFilesOf(definition, onChange)}
    />
  );
};

const filesSwitch = () => {
  if (!document.querySelector('.blocks-options[open]'))
    fireEvent.click(screen.getByText('Valg for Samtale'));
  return screen.queryByRole('switch', { name: /Filer i samtalen/ });
};

describe('Chat’s conversation files switch', () => {
  it('the builder offers the conversation switch only where the strategy searches', () => {
    for (const strategy of ['agent-loop', 'rag-single-shot', 'step-flow']) {
      render(<Harness definition={draft(strategy)} onChange={() => {}} />);
      expect(filesSwitch(), strategy).not.toBeNull();
      cleanup();
    }
    render(<Harness definition={draft('single-call')} onChange={() => {}} />);
    expect(filesSwitch()).toBeNull();
    expect(screen.getByText(/Filer i samtalen: .*kan ikke søke i filer/)).toBeTruthy();
  });

  it('writes the switch to the definition, and reads an old runtimeDocuments as on', () => {
    const changed = vi.fn();
    render(
      <Harness
        definition={draft('agent-loop', { knowledge: { runtimeDocuments: true } })}
        onChange={changed}
      />,
    );
    const toggle = filesSwitch() as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(changed).toHaveBeenCalledWith(false);
  });
});

describe('the definition the switch writes', () => {
  it('turns files on as uploads.conversation, keeping what else uploads says', () => {
    const spec = { uploads: { kept: true, keptTurns: 'visible' as const } };
    expect(withConversationFiles(spec, true)).toEqual({
      uploads: { kept: true, keptTurns: 'visible', conversation: true },
    });
  });

  it('turns an old definition’s runtimeDocuments off too, so files can be switched off', () => {
    const spec = { knowledge: { datasets: [], runtimeDocuments: true } };
    expect(withConversationFiles(spec, false)).toEqual({
      uploads: { conversation: false },
      knowledge: { datasets: [], runtimeDocuments: false },
    });
  });
});
