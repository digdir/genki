// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThreadItem } from '../threads/types.js';
import { MoveThread } from './MoveThread.js';
import { ProjectForm } from './ProjectForm.js';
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
  it('lists each project by name, marks the one on screen, and offers «Nytt prosjekt»', () => {
    const onOpen = vi.fn();
    const onNew = vi.fn();
    render(
      <Projects
        projects={[utredning, tildeling]}
        currentId="p2"
        onOpenProject={onOpen}
        onNewProject={onNew}
      />,
    );
    const list = screen.getByRole('region', { name: 'Prosjekter' });
    const rows = within(list)
      .getAllByRole('button')
      .filter((b) => b.classList.contains('uib-projects-project'));
    expect(rows.map((l) => l.textContent)).toEqual([utredning.name, tildeling.name]);
    expect(rows[1]?.getAttribute('aria-current')).toBe('page');
    fireEvent.click(rows[0] as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith(utredning);
    fireEvent.click(within(list).getByRole('button', { name: 'Nytt prosjekt' }));
    expect(onNew).toHaveBeenCalled();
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
