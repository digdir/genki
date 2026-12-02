// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThreadItem } from '../threads/types.js';
import { MoveThread } from './MoveThread.js';
import { ProjectForm } from './ProjectForm.js';
import { ProjectList, type ProjectListEntry } from './ProjectList.js';
import { ProjectPage } from './ProjectPage.js';
import { Projects } from './Projects.js';
import type { ProjectItem } from './types.js';

document.getAnimations ??= () => [];
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute('open', '');
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute('open');
};
afterEach(cleanup);

const now = Date.parse('2026-12-01T10:00:00Z');
const thread = (id: string, title: string, ago = 0): ThreadItem => ({
  id,
  title,
  updatedAt: now - ago,
});
const utredning: ProjectItem = {
  id: 'p1',
  name: 'Utredning: KI i staten',
  goal: 'Svar alltid med en punktliste på høyst fem punkter.',
};
const tildeling: ProjectItem = { id: 'p2', name: 'Tildelingsbrev 2025', goal: 'Svar kort.' };

describe('«Prosjekter» in the side panel', () => {
  it('is one link to the projects page, with no list of projects in the panel', () => {
    const onOpen = vi.fn();
    render(<Projects onOpen={onOpen} />);
    const link = screen.getByRole('button', { name: 'Prosjekter' });
    expect(link.getAttribute('aria-current')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    fireEvent.click(link);
    expect(onOpen).toHaveBeenCalled();
  });

  it('is marked as the page on the projects page, and as the place on a project’s own page', () => {
    const { rerender } = render(<Projects current="page" onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Prosjekter' }).getAttribute('aria-current')).toBe(
      'page',
    );
    rerender(<Projects current="true" onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Prosjekter' }).getAttribute('aria-current')).toBe(
      'true',
    );
  });
});

describe('the «Prosjekter» page', () => {
  const entries: ProjectListEntry[] = [
    { project: utredning, threads: 2, changedAt: now - 60_000 },
    { project: tildeling, threads: 1, changedAt: Date.parse('2026-11-26T12:00:00Z') },
    {
      project: { id: 'p3', name: 'Årsrapportanalyse', goal: 'Samme spørsmål som i fjor.' },
      threads: 0,
      changedAt: Date.parse('2025-03-04T12:00:00Z'),
    },
  ];

  it('has the heading, the lead and «Nytt prosjekt»', () => {
    const onNew = vi.fn();
    render(
      <ProjectList projects={entries} now={now} onOpenProject={() => {}} onNewProject={onNew} />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Prosjekter' })).toBeTruthy();
    expect(
      screen.getByText('Et prosjekt samler tråder som hører sammen, med et felles mål.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nytt prosjekt' }));
    expect(onNew).toHaveBeenCalled();
  });

  it('shows each project as a card with its name, its goal, how many threads and when it changed', () => {
    render(
      <ProjectList projects={entries} now={now} onOpenProject={() => {}} onNewProject={() => {}} />,
    );
    const cards = screen.getAllByRole('listitem');
    expect(cards).toHaveLength(3);
    const [first, second, third] = cards as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(first).getByRole('heading', { level: 2, name: utredning.name })).toBeTruthy();
    expect(within(first).getByText(utredning.goal)).toBeTruthy();
    expect(within(first).getByText('2 tråder · Endret i dag')).toBeTruthy();
    expect(within(second).getByText('1 tråd · Endret 26.11.2026')).toBeTruthy();
    expect(within(third).getByText('Ingen tråder · Endret 04.03.2025')).toBeTruthy();
  });

  it('leaves «Endret» out of a card when it does not know when the project changed', () => {
    render(
      <ProjectList
        projects={[{ project: tildeling, threads: 0, changedAt: 0 }]}
        now={now}
        onOpenProject={() => {}}
        onNewProject={() => {}}
      />,
    );
    expect(screen.getByText('Ingen tråder')).toBeTruthy();
    expect(screen.queryByText(/Endret/)).toBeNull();
  });

  it('opens a project from its card, a button, as a project has no address yet', () => {
    const onOpen = vi.fn();
    render(
      <ProjectList projects={entries} now={now} onOpenProject={onOpen} onNewProject={() => {}} />,
    );
    const open = screen.getByRole('button', { name: tildeling.name });
    expect(screen.queryByRole('link', { name: tildeling.name })).toBeNull();
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledWith(tildeling);
  });

  it('says so when there are no projects yet, and keeps «Nytt prosjekt»', () => {
    render(<ProjectList projects={[]} onOpenProject={() => {}} onNewProject={() => {}} />);
    expect(screen.getByText('Du har ingen prosjekter ennå.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Nytt prosjekt' })).toBeTruthy();
  });

  it('says it is loading, and offers «Prøv igjen» when the projects could not be read', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <ProjectList projects={undefined} onOpenProject={() => {}} onNewProject={() => {}} />,
    );
    expect(screen.getByLabelText('Henter prosjekter').getAttribute('aria-busy')).toBe('true');
    rerender(
      <ProjectList
        projects={undefined}
        failed
        onRetry={onRetry}
        onOpenProject={() => {}}
        onNewProject={() => {}}
      />,
    );
    expect(screen.getByText('Klarte ikke å hente prosjektene.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('the project form', () => {
  it('refuses an empty or too long name and goal before it saves', async () => {
    const onSubmit = vi.fn(async () => undefined);
    render(<ProjectForm onSubmit={onSubmit} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    expect(await screen.findByText('Prosjektet må ha et navn.')).toBeTruthy();
    expect(screen.getByText('Skriv hva målet med prosjektet er.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Navn på prosjektet'), {
      target: { value: 'x'.repeat(101) },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    expect(await screen.findByText('Navnet kan ha høyst 100 tegn.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('offers the newest threads in no project and moves the picked ones in', async () => {
    const onSubmit = vi.fn(async () => undefined);
    const threads = Array.from({ length: 7 }, (_, i) => thread(`t${i}`, `Tråd ${i}`, i));
    render(<ProjectForm threads={threads} onSubmit={onSubmit} onCancel={() => {}} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(5);
    expect(screen.getByText('Viser de 5 siste av 7 tråder')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Navn på prosjektet'), {
      target: { value: ' Utredning ' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar i punkter.' },
    });
    fireEvent.click(screen.getByLabelText('Tråd 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        name: 'Utredning',
        goal: 'Svar i punkter.',
        threads: ['t1'],
      }),
    );
  });

  it('«Endre» fills the form with the name and the goal and saves both', async () => {
    const onSubmit = vi.fn(async () => undefined);
    render(
      <ProjectForm
        project={utredning}
        threads={[thread('t1', 'Tråd 1')]}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Endre prosjektet' })).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect((screen.getByLabelText('Navn på prosjektet') as HTMLInputElement).value).toBe(
      utredning.name,
    );
    fireEvent.change(screen.getByLabelText('Navn på prosjektet'), {
      target: { value: 'Utredning 2027' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        name: 'Utredning 2027',
        goal: utredning.goal,
        threads: [],
      }),
    );
  });

  it('keeps what was written and says so when saving fails', async () => {
    render(
      <ProjectForm
        project={utredning}
        onSubmit={() => Promise.reject(new Error('503'))}
        onCancel={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lagre' }));
    expect(await screen.findByText('Klarte ikke å lagre prosjektet. Prøv igjen.')).toBeTruthy();
    expect((screen.getByLabelText('Navn på prosjektet') as HTMLInputElement).value).toBe(
      utredning.name,
    );
  });
});

describe('the project page', () => {
  it('shows the goal with «Endre», the threads in it, and «Start en tråd i prosjektet»', () => {
    const onEdit = vi.fn();
    const onNewThread = vi.fn();
    render(
      <ProjectPage
        project={utredning}
        threads={[thread('t1', 'Hindre for KI i årsrapportene')]}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onNewThread={onNewThread}
        onEdit={onEdit}
        onDelete={async () => {}}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: utredning.name })).toBeTruthy();
    expect(screen.getByText(utredning.goal)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tråder i prosjektet, 1' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Hindre for KI i årsrapportene' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Endre' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start en tråd i prosjektet' }));
    expect(onEdit).toHaveBeenCalled();
    expect(onNewThread).toHaveBeenCalled();
  });

  it('says how many threads go back to «Tråder» before it deletes the project', async () => {
    const onDelete = vi.fn(async () => undefined);
    render(
      <ProjectPage
        project={utredning}
        threads={[thread('t1', 'En'), thread('t2', 'To')]}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onNewThread={() => {}}
        onEdit={() => {}}
        onDelete={onDelete}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Slett prosjektet' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain(
      'De 2 trådene i prosjektet går tilbake til «Tråder» og svarer uten målet fra neste spørsmål.',
    );
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Slett prosjektet' }));
    expect(onDelete).toHaveBeenCalled();
  });
});

describe('«Legg i prosjekt»', () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: /prosjekt/ }));

  it('lists the projects and «Nytt prosjekt», and no «Ingen prosjekt» for a thread in none', () => {
    const onMove = vi.fn();
    render(
      <MoveThread projects={[utredning, tildeling]} onMove={onMove} onNewProject={() => {}} />,
    );
    open();
    expect(screen.getByText('Flytt tråden til')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ingen prosjekt', hidden: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: tildeling.name, hidden: true }));
    expect(onMove).toHaveBeenCalledWith('p2');
  });

  it('offers «Ingen prosjekt» for a thread in a project, and leaves that project out', () => {
    const onMove = vi.fn();
    render(
      <MoveThread
        projects={[utredning, tildeling]}
        currentProjectId="p1"
        onMove={onMove}
        onNewProject={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: `I prosjektet «${utredning.name}»` })).toBeTruthy();
    open();
    expect(screen.queryByRole('button', { name: utredning.name, hidden: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ingen prosjekt', hidden: true }));
    expect(onMove).toHaveBeenCalledWith(null);
  });
});
