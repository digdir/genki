// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { defaultLayout } from '@genai/ui-blocks/builder';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withKeptDocuments } from '../../../data/service-form';
import { BlocksPanel, conversationFilesOf, type KeptDocumentsChange } from './BlocksPanel';
import { useBlocksState } from './BlocksStep';

afterEach(cleanup);

const draft = (strategy: string, uploads?: Record<string, unknown>) => ({
  metadata: { id: 'svarhjelp', name: 'Svarhjelp' },
  spec: { strategy: { id: strategy }, exposure: { chat: true }, ...(uploads ? { uploads } : {}) },
});

const Harness = ({
  definition,
  onKept = () => {},
}: {
  definition: Record<string, unknown>;
  onKept?: (next: KeptDocumentsChange) => void;
}) => {
  const blocks = useBlocksState(() => ({ layout: defaultLayout }));
  return (
    <BlocksPanel
      state={blocks.state}
      onChange={blocks.change}
      conversationFiles={conversationFilesOf(definition, () => {}, onKept)}
    />
  );
};

const chatOptions = () => {
  const summary = screen.getByText('Valg for Samtale');
  if (!summary.closest('details')?.open) fireEvent.click(summary);
  return summary.closest('details') as HTMLElement;
};

const switchNamed = (name: RegExp) => within(chatOptions()).queryByRole('switch', { name });
const own = () => switchNamed(/Brukernes egne dokumenter/) as HTMLInputElement | null;
const inProjects = () => switchNamed(/Dokumenter i prosjekter/) as HTMLInputElement | null;

describe('the switches for documents a person keeps, in Utforming (#1374)', () => {
  it('Utforming shows both switches only for agent-loop, rag-single-shot and step-flow', () => {
    for (const strategy of ['agent-loop', 'rag-single-shot', 'step-flow']) {
      render(<Harness definition={draft(strategy)} />);
      expect(own(), strategy).not.toBeNull();
      expect(inProjects(), strategy).not.toBeNull();
      cleanup();
    }
  });

  it('Utforming shows both off with a reason for single-call and remote-agent', () => {
    for (const strategy of ['single-call', 'remote-agent']) {
      render(<Harness definition={draft(strategy, { kept: true })} />);
      expect(own(), strategy).toBeNull();
      expect(inProjects(), strategy).toBeNull();
      expect(
        within(chatOptions()).getByText(/Brukernes egne dokumenter og Dokumenter i prosjekter: Av/),
      ).toBeTruthy();
      cleanup();
    }
  });

  it('reads both switches from the draft, and a draft without uploads.kept shows them off', () => {
    render(<Harness definition={draft('agent-loop', { kept: true, projectDocuments: false })} />);
    expect(own()?.checked).toBe(true);
    expect(inProjects()?.checked).toBe(false);
    cleanup();

    render(<Harness definition={draft('agent-loop', { kept: true })} />);
    expect(inProjects()?.checked, 'without projectDocuments it follows kept').toBe(true);
    cleanup();

    render(<Harness definition={draft('agent-loop')} />);
    expect(own()?.checked).toBe(false);
    expect(inProjects()?.checked).toBe(false);
  });

  it('either switch writes both fields and never keptTurns, in Utforming', () => {
    const kept = vi.fn();
    render(<Harness definition={draft('agent-loop', { kept: true })} onKept={kept} />);
    fireEvent.click(inProjects() as HTMLInputElement);
    expect(kept).toHaveBeenLastCalledWith({ own: true, projects: false });
    fireEvent.click(own() as HTMLInputElement);
    expect(kept).toHaveBeenLastCalledWith({ own: false, projects: true });
  });

  it('Prosjekter’s help names «Dokumenter i prosjekter» while project documents are off', () => {
    const projectsHelp = () =>
      screen.getByRole('switch', { name: /^Prosjekter/ }).closest('.ds-field') ??
      screen.getByRole('switch', { name: /^Prosjekter/ }).parentElement?.parentElement;
    render(<Harness definition={draft('agent-loop', { kept: true, projectDocuments: false })} />);
    expect(projectsHelp()?.textContent).toMatch(/«Dokumenter i prosjekter»/);
    cleanup();

    render(<Harness definition={draft('agent-loop', { kept: false, projectDocuments: true })} />);
    expect(projectsHelp()?.textContent).not.toMatch(/«Dokumenter i prosjekter»/);
  });

  it("Prosjekter's help does not name the switch where the technique does not search", () => {
    for (const strategy of ['single-call', 'remote-agent']) {
      render(<Harness definition={draft(strategy)} />);
      const projects = screen.getByRole('switch', { name: /^Prosjekter/ });
      const help = projects.closest('.ds-field') ?? projects.parentElement?.parentElement;
      expect(help?.textContent, strategy).not.toMatch(/«Dokumenter i prosjekter»/);
      cleanup();
    }
  });
});

describe('the definition the switches write', () => {
  it('writes uploads.kept and uploads.projectDocuments, keeping what else uploads says', () => {
    const spec = { uploads: { conversation: true, keptTurns: 'visible' as const } };
    expect(withKeptDocuments(spec, { own: true, projects: false })).toEqual({
      uploads: { conversation: true, keptTurns: 'visible', kept: true, projectDocuments: false },
    });
    expect(withKeptDocuments({}, { own: false, projects: true })).toEqual({
      uploads: { kept: false, projectDocuments: true },
    });
  });
});
