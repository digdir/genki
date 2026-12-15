// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { InLocale } from '@genai/i18n/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OwnDocument } from '../documents/Documents.js';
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
  it('lists the reader’s projects under «Prosjekter», with «Nytt prosjekt» last, and opens what is clicked', () => {
    const onOpen = vi.fn();
    const onOpenProject = vi.fn();
    const onNewProject = vi.fn();
    render(
      <Projects
        onOpen={onOpen}
        projects={[utredning, tildeling]}
        onOpenProject={onOpenProject}
        onNewProject={onNewProject}
      />,
    );
    const link = screen.getByRole('button', { name: 'Prosjekter' });
    expect(link.getAttribute('aria-current')).toBeNull();
    const items = within(screen.getByRole('list', { name: 'Prosjekter' })).getAllByRole('button');
    expect(items.map((item) => item.textContent)).toEqual([
      utredning.name,
      tildeling.name,
      'Nytt prosjekt',
    ]);
    fireEvent.click(link);
    fireEvent.click(screen.getByRole('button', { name: tildeling.name }));
    fireEvent.click(screen.getByRole('button', { name: 'Nytt prosjekt' }));
    expect(onOpen).toHaveBeenCalled();
    expect(onOpenProject).toHaveBeenCalledWith(tildeling);
    expect(onNewProject).toHaveBeenCalled();
  });

  it('names «Prosjekter» once for a screen reader: on the link and its list, with no region of its own', () => {
    render(<Projects onOpen={() => {}} projects={[utredning]} onOpenProject={() => {}} />);
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByRole('list', { name: 'Prosjekter' })).toBeTruthy();
  });

  it('is one link to the projects page while the host gives no projects', () => {
    render(<Projects onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Prosjekter' })).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('marks «Prosjekter» on the projects page, and the project or «Nytt prosjekt» where the reader is', () => {
    const props = {
      onOpen: () => {},
      projects: [utredning],
      onOpenProject: () => {},
      onNewProject: () => {},
    };
    const current = (name: string) =>
      screen.getByRole('button', { name }).getAttribute('aria-current');
    const { rerender } = render(<Projects {...props} current="page" />);
    expect(current('Prosjekter')).toBe('page');
    expect(current(utredning.name)).toBeNull();
    rerender(<Projects {...props} currentProjectId="p1" />);
    expect(current('Prosjekter')).toBeNull();
    expect(current(utredning.name)).toBe('page');
    rerender(<Projects {...props} newCurrent />);
    expect(current('Nytt prosjekt')).toBe('page');
    expect(current(utredning.name)).toBeNull();
  });
});

describe('the projects page, «Prosjektene dine»', () => {
  const entries: ProjectListEntry[] = [
    { project: utredning, threads: 2, changedAt: now - 60_000 },
    { project: tildeling, threads: 1, changedAt: Date.parse('2026-11-26T12:00:00Z') },
    {
      project: { id: 'p3', name: 'Årsrapportanalyse', goal: 'Samme spørsmål som i fjor.' },
      threads: 0,
      changedAt: Date.parse('2025-03-04T12:00:00Z'),
    },
  ];

  it('has the heading, the lead, «Nytt prosjekt», and a last card that makes a project', () => {
    const onNew = vi.fn();
    render(
      <ProjectList projects={entries} now={now} onOpenProject={() => {}} onNewProject={onNew} />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Prosjektene dine' })).toBeTruthy();
    expect(
      screen.getByText('Samle tråder som hører sammen. Alle tråder i et prosjekt deler målet.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Nytt prosjekt' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: /^Nytt prosjekt\s*Eller flytt en tråd inn i et prosjekt$/,
      }),
    );
    expect(onNew).toHaveBeenCalledTimes(2);
  });

  it('shows each project as a card with its name, its goal, how many threads and when it was last used', () => {
    render(
      <ProjectList projects={entries} now={now} onOpenProject={() => {}} onNewProject={() => {}} />,
    );
    const cards = screen.getAllByRole('listitem');
    expect(cards).toHaveLength(4);
    const [first, second, third] = cards as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(first).getByRole('heading', { level: 2, name: utredning.name })).toBeTruthy();
    expect(within(first).getByText(utredning.goal)).toBeTruthy();
    expect(within(first).getByText(/^2 tråder\s*Sist brukt i dag$/)).toBeTruthy();
    expect(within(second).getByText(/^1 tråd\s*Sist brukt 26\.11\.2026$/)).toBeTruthy();
    expect(within(third).getByText(/^Ingen tråder\s*Sist brukt 04\.03\.2025$/)).toBeTruthy();
  });

  it('leaves «Sist brukt» out of a card when it does not know when the project was used', () => {
    render(
      <ProjectList
        projects={[{ project: tildeling, threads: 0, changedAt: 0 }]}
        now={now}
        onOpenProject={() => {}}
        onNewProject={() => {}}
      />,
    );
    expect(screen.getByText('Ingen tråder')).toBeTruthy();
    expect(screen.queryByText(/Sist brukt/)).toBeNull();
  });

  it("a project card counts the project's documents", () => {
    render(
      <ProjectList
        projects={[
          { project: { ...utredning, documents: 2 }, threads: 4, changedAt: 0 },
          { project: { ...tildeling, documents: 1 }, threads: 0, changedAt: 0 },
          {
            project: { id: 'p3', name: 'Tom', goal: 'Ingen.', documents: 0 },
            threads: 1,
            changedAt: 0,
          },
          { project: { id: 'p4', name: 'Uten', goal: 'Ingen.' }, threads: 2, changedAt: 0 },
        ]}
        now={now}
        onOpenProject={() => {}}
        onNewProject={() => {}}
      />,
    );
    const [first, second, third, fourth] = screen.getAllByRole('listitem') as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    expect(within(first).getByText('4 tråder · 2 dokumenter')).toBeTruthy();
    expect(within(second).getByText('Ingen tråder · 1 dokument')).toBeTruthy();
    expect(within(third).getByText('1 tråd')).toBeTruthy();
    expect(within(fourth).getByText('2 tråder')).toBeTruthy();
    expect(within(third).queryByText(/dokument/u)).toBeNull();
    expect(within(fourth).queryByText(/dokument/u)).toBeNull();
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

  it('counts the characters left in the goal only from 500 left, and says how much to cut when over', () => {
    const { container } = render(
      <ProjectForm onSubmit={async () => undefined} onCancel={() => {}} />,
    );
    const goal = screen.getByLabelText('Hva er målet med prosjektet?');
    // Designsystemet's <ds-field> writes the text from these templates in the browser.
    const counter = () => container.querySelector('[data-field="counter"]');
    fireEvent.change(goal, { target: { value: 'x'.repeat(3499) } });
    expect(counter()).toBeNull();
    fireEvent.change(goal, { target: { value: 'x'.repeat(3500) } });
    expect(counter()?.getAttribute('data-limit')).toBe('4000');
    expect(counter()?.getAttribute('data-under')).toBe('%d tegn igjen');
    expect(counter()?.getAttribute('data-over')).toBe(
      'Målet er for langt. Kort det ned med %d tegn.',
    );
  });

  it('counts the goal in English with the number on its own, so one is never «1 characters»', () => {
    const { container } = render(
      <InLocale locale="en">
        <ProjectForm onSubmit={async () => undefined} onCancel={() => {}} />
      </InLocale>,
    );
    fireEvent.change(screen.getByLabelText('What is the goal of the project?'), {
      target: { value: 'x'.repeat(3999) },
    });
    // Designsystemet puts the number where %d stands and has no plural forms.
    const counter = container.querySelector('[data-field="counter"]');
    expect(counter?.getAttribute('data-under')).toBe('Characters left: %d');
    expect(counter?.getAttribute('data-over')).toBe('The goal is too long. Characters to cut: %d.');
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
        files: [],
      }),
    );
  });

  it('offers «Egne dokumenter» with the limit it is given, and gives the picked files with the project', async () => {
    const onSubmit = vi.fn(async () => undefined);
    render(
      <ProjectForm
        documents={{ maxBytes: 20 * 1024 * 1024 }}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Egne dokumenter' })).toBeTruthy();
    expect(
      screen.getByText('Dokumentene blir kilder i alle trådene i prosjektet. Bare du ser dem.'),
    ).toBeTruthy();
    expect(screen.getByText('PDF, Word, HTML eller tekst. Inntil 20 MB per fil.')).toBeTruthy();
    expect(screen.getByText('Velg filer')).toBeTruthy();
    expect(screen.queryByText('Ny')).toBeNull();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const notat = new File(['a'], 'Notat.pdf', { type: 'application/pdf' });
    const tall = new File(['b'], 'Tall.docx');
    const stor = new File(['c'], 'Stor.pdf', { type: 'application/pdf' });
    Object.defineProperty(stor, 'size', { value: 21 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [notat, tall, stor] } });
    expect(await screen.findByText('Notat.pdf')).toBeTruthy();
    expect(await screen.findByText('Filen er større enn 20 MB.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Fjern Tall.docx' }));
    fireEvent.change(screen.getByLabelText('Navn på prosjektet'), {
      target: { value: 'Utredning' },
    });
    fireEvent.change(screen.getByLabelText(/Hva er målet med prosjektet/), {
      target: { value: 'Svar i punkter.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Opprett prosjekt' }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith({
        name: 'Utredning',
        goal: 'Svar i punkter.',
        threads: [],
        files: [notat],
      }),
    );
  });

  it('offers no «Egne dokumenter» without document limits, nor when a project is changed', () => {
    const { rerender } = render(<ProjectForm onSubmit={async () => {}} onCancel={() => {}} />);
    expect(screen.queryByText(/Egne dokumenter/u)).toBeNull();
    rerender(
      <ProjectForm
        project={utredning}
        documents={{ maxBytes: 10 * 1024 * 1024 }}
        onSubmit={async () => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByText(/Egne dokumenter/u)).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
  });

  it('asks «Hva skal du jobbe med?» and shows an example goal', () => {
    render(<ProjectForm onSubmit={async () => {}} onCancel={() => {}} />);
    expect(screen.getByRole('heading', { name: 'Hva skal du jobbe med?' })).toBeTruthy();
    expect(
      screen.getByLabelText(/Hva er målet med prosjektet/).getAttribute('placeholder'),
    ).toMatch(/^For eksempel: /);
  });

  it('dates each offered thread, finds older ones by search, and counts the picked ones', () => {
    const threads = [
      thread('t0', 'Hindre for KI i årsrapportene', 60_000),
      thread('t1', 'Retningslinjer for generativ KI', 24 * 3_600_000),
      ...Array.from({ length: 4 }, (_, i) =>
        thread(`t${i + 2}`, `Tråd ${i + 2}`, (i + 3) * 24 * 3_600_000),
      ),
      thread('t9', 'Nkoms ressursbruk 2020–2023', 30 * 24 * 3_600_000),
    ];
    render(
      <ProjectForm threads={threads} now={now} onSubmit={async () => {}} onCancel={() => {}} />,
    );
    const first = screen.getByRole('checkbox', { name: 'Hindre for KI i årsrapportene' });
    expect(first.closest('.ds-field')?.textContent).toContain('I dag');
    expect(
      screen.getByRole('checkbox', { name: 'Retningslinjer for generativ KI' }).closest('.ds-field')
        ?.textContent,
    ).toContain('I går');
    expect(screen.queryByRole('checkbox', { name: 'Nkoms ressursbruk 2020–2023' })).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Søk i trådene dine' }), {
      target: { value: 'nkom' },
    });
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Nkoms ressursbruk 2020–2023' }));
    expect(screen.getByText('1 tråd valgt')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Søk i trådene dine' }), {
      target: { value: 'finnes ikke' },
    });
    expect(screen.getByText('Ingen tråder passer søket.')).toBeTruthy();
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
        files: [],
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
  it('shows the goal with «Endre», and each thread in it with when it changed', () => {
    const onEdit = vi.fn();
    render(
      <ProjectPage
        project={utredning}
        threads={[
          thread('t1', 'Hindre for KI i årsrapportene', 60_000),
          thread('t2', 'Retningslinjer for generativ KI', 24 * 3_600_000),
          thread('t3', 'Tall på gevinster', 9 * 24 * 3_600_000),
        ]}
        now={now}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={() => {}}
        onEdit={onEdit}
        onDelete={async () => {}}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: utredning.name })).toBeTruthy();
    expect(screen.getByText(utredning.goal)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Tråder i prosjektet, 3' })).toBeTruthy();
    const rows = within(screen.getByRole('list', { name: 'Tråder i prosjektet, 3' }))
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(rows).toEqual([
      'Hindre for KI i årsrapportene I dag',
      'Retningslinjer for generativ KI I går',
      'Tall på gevinster 22.11.2026',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Endre' }));
    expect(onEdit).toHaveBeenCalled();
  });

  it("lists the project's own documents between the goal and the threads, each with its state", async () => {
    const rows: OwnDocument[] = [
      { id: 'd1', name: 'Notat.pdf', type: 'PDF', size: 400_000, status: 'reading' },
      { id: 'd2', name: 'Tall.docx', type: 'Word', size: 1_200_000, status: 'ready' },
      {
        id: 'd3',
        name: 'Skann.pdf',
        type: 'PDF',
        size: 2_000_000,
        status: 'failed',
        error: 'no-text',
      },
    ];
    const onUpload = vi.fn(async () => {});
    const onRemove = vi.fn();
    render(
      <ProjectPage
        project={utredning}
        threads={[]}
        documents={{ items: rows, maxBytes: 10 * 1024 * 1024, onUpload, onRemove }}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={() => {}}
        onEdit={() => {}}
        onDelete={async () => {}}
      />,
    );
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Målet med prosjektet',
      'Egne dokumenter, 3',
      'Tråder i prosjektet, 0',
    ]);
    expect(
      screen.getByText('Dokumentene blir kilder i alle trådene i prosjektet. Bare du ser dem.'),
    ).toBeTruthy();
    expect(screen.getByText('PDF, Word, HTML eller tekst. Inntil 10 MB per fil.')).toBeTruthy();
    expect(screen.getByText('Last opp')).toBeTruthy();
    expect(screen.getByText('PDF · 400 kB · Leses')).toBeTruthy();
    expect(screen.getByText('Word · 1,2 MB · Klar')).toBeTruthy();
    expect(screen.getByText('Fant ingen tekst i filen.')).toBeTruthy();
    const file = new File(['a'], 'Mer.pdf', { type: 'application/pdf' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [file] },
    });
    await waitFor(() => expect(onUpload).toHaveBeenCalledWith(file));
    fireEvent.click(screen.getByRole('button', { name: 'Fjern Tall.docx' }));
    expect(onRemove).toHaveBeenCalledWith('d2');
  });

  it('shows no «Egne dokumenter» on the page without documents', () => {
    render(
      <ProjectPage
        project={utredning}
        threads={[]}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={() => {}}
        onEdit={() => {}}
        onDelete={async () => {}}
      />,
    );
    expect(screen.queryByText(/Egne dokumenter/u)).toBeNull();
  });

  it('says «I går» for the day before also on the nights after the clocks change', () => {
    const rowsAt = (at: string, threads: [string, string][]) => {
      cleanup();
      render(
        <ProjectPage
          project={utredning}
          threads={threads.map(([id, when]) => ({ id, title: id, updatedAt: Date.parse(when) }))}
          now={Date.parse(at)}
          threadHref={(t) => `/?t=${t.id}`}
          onOpenThread={() => {}}
          onAsk={() => {}}
          onEdit={() => {}}
          onDelete={async () => {}}
        />,
      );
      return screen.getAllByRole('link').map((link) => link.textContent);
    };
    // 00:30 in Oslo on 29 March 2027, the night after the 23-hour day.
    expect(rowsAt('2027-03-28T22:30:00Z', [['spring', '2027-03-28T10:00:00Z']])).toEqual([
      'spring I går',
    ]);
    // 23:30 in Oslo on 31 October 2027, the 25-hour day.
    expect(rowsAt('2027-10-31T22:30:00Z', [['autumn', '2027-10-30T10:00:00Z']])).toEqual([
      'autumn I går',
    ]);
  });

  it('asks what is written in its field in a new thread in the project', () => {
    const onAsk = vi.fn();
    render(
      <ProjectPage
        project={utredning}
        threads={[]}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={onAsk}
        onEdit={() => {}}
        onDelete={async () => {}}
      />,
    );
    const field = screen.getByRole('textbox', { name: 'Start en tråd i prosjektet' });
    expect(field.getAttribute('placeholder')).toBe('Start en tråd i prosjektet …');
    fireEvent.change(field, { target: { value: 'Hva er fristen?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send/ }));
    expect(onAsk).toHaveBeenCalledWith('Hva er fristen?');
  });

  it('leaves the project’s name to the host when the host shows it as the page’s title', () => {
    render(
      <ProjectPage
        project={utredning}
        threads={[]}
        showTitle={false}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={() => {}}
        onEdit={() => {}}
        onDelete={async () => {}}
      />,
    );
    expect(screen.queryByRole('heading', { name: utredning.name })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Målet med prosjektet' })).toBeTruthy();
  });

  it('says how many threads go back to «Tråder» before it deletes the project', async () => {
    const onDelete = vi.fn(async () => undefined);
    render(
      <ProjectPage
        project={utredning}
        threads={[thread('t1', 'En'), thread('t2', 'To')]}
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={() => {}}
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
  it('says new threads get the goal and the documents, and that a delete takes the documents too, where the project has documents', async () => {
    const rows: OwnDocument[] = [
      { id: 'd1', name: 'Notat.pdf', type: 'PDF', size: 400_000, status: 'ready' },
      { id: 'd2', name: 'Tall.docx', type: 'Word', size: 1_200_000, status: 'ready' },
    ];
    render(
      <ProjectPage
        project={utredning}
        threads={[thread('t1', 'En')]}
        documents={{ items: rows, maxBytes: 1, onUpload: () => {}, onRemove: () => {} }}
        created
        threadHref={(t) => `/?t=${t.id}`}
        onOpenThread={() => {}}
        onAsk={() => {}}
        onEdit={() => {}}
        onDelete={async () => {}}
      />,
    );
    expect(
      screen.getByText(
        'Prosjektet er opprettet. Nye tråder du starter her, får med seg målet og dokumentene.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Slett prosjektet' }));
    expect(screen.getByRole('dialog').textContent).toContain(
      'De 2 dokumentene i prosjektet blir slettet.',
    );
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

  it('says the thread gets the project’s documents too, where projects have documents', () => {
    render(
      <MoveThread projects={[utredning]} documents onMove={() => {}} onNewProject={() => {}} />,
    );
    open();
    expect(
      screen.getByText('Tråden får målet og dokumentene i prosjektet fra neste spørsmål.'),
    ).toBeTruthy();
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
