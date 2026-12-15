// @vitest-environment jsdom
// «Dokumentene som blir med» (dev-filter-panel; «9 · Filtrering», choice 7): the count always, the
// documents only where the host has them.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DocumentsInScope, type DocumentInScope } from './Documents.js';

document.getAnimations ??= () => [];
afterEach(cleanup);

const kudos = { key: 'kudos', label: 'Kudos' };
const documents: DocumentInScope[] = [
  {
    id: '1',
    title: 'Evaluering av KI-piloter i staten',
    type: 'Evaluering',
    organisation: 'Digitaliseringsdirektoratet',
    year: 2024,
    pages: 52,
    included: true,
  },
  {
    id: '2',
    title: 'Tilsyn med automatiserte vedtak',
    type: 'Tilsynsrapport',
    organisation: 'Datatilsynet',
    year: 2023,
    pages: 41,
    included: false,
  },
];
const summary = () => document.querySelector('.uib-documents-scope-summary')?.textContent;

describe('DocumentsInScope', () => {
  it('says how many of the collection’s documents the next question reads from', () => {
    render(<DocumentsInScope count={8781} total={45778} corpus={kudos} />);
    expect(screen.getByRole('region', { name: 'Dokumentene som blir med' })).toBeTruthy();
    expect(summary()).toBe('Assistenten leser fra 8 781 av 45 778 dokumenter i Kudos');
  });

  it('says a new count politely, in a live region there from the first render so the first count is not said', () => {
    const { rerender } = render(<DocumentsInScope count={60} total={45778} corpus={kudos} />);
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('Assistenten leser fra 60 av 45 778 dokumenter i Kudos');
    rerender(<DocumentsInScope count={59} total={45778} corpus={kudos} />);
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe('Assistenten leser fra 59 av 45 778 dokumenter i Kudos');
  });

  it('draws no list, no search and no ticks without the host’s documents', () => {
    render(<DocumentsInScope count={8781} total={45778} corpus={kudos} />);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText(/Fjern haken/)).toBeNull();
  });

  it('is not drawn with neither a count nor documents', () => {
    const { container } = render(<DocumentsInScope corpus={kudos} />);
    expect(container.textContent).toBe('');
  });

  it('folds with «Skjul», and opens again with «Vis»', () => {
    render(<DocumentsInScope count={8781} total={45778} corpus={kudos} />);
    const toggle = screen.getByRole('button', { name: /Dokumentene som blir med/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toContain('Skjul');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('Vis');
  });

  it('lists the host’s documents with their type, organisation, year and pages, each a tick', () => {
    const changed: [string, boolean][] = [];
    render(
      <DocumentsInScope
        count={8781}
        corpus={kudos}
        documents={documents}
        onIncludedChange={(id, included) => changed.push([id, included])}
      />,
    );
    const first = screen.getByRole('checkbox', { name: /Evaluering av KI-piloter/ });
    expect(first.closest('.uib-documents-scope-document')?.textContent).toBe(
      'Evaluering av KI-piloter i statenEvalueringDigitaliseringsdirektoratet · 2024 · 52 sider',
    );
    fireEvent.click(first);
    expect(changed).toEqual([['1', false]]);
  });

  it('narrows the list by title or organisation as the reader types', () => {
    render(
      <DocumentsInScope
        count={2}
        corpus={kudos}
        documents={documents}
        onIncludedChange={() => {}}
      />,
    );
    fireEvent.change(screen.getByRole('searchbox', { name: 'Søk i dokumentene som blir med' }), {
      target: { value: 'datatilsynet' },
    });
    const list = screen.getByRole('list', { name: 'Dokumentene som blir med' });
    expect(
      within(list)
        .getAllByRole('checkbox')
        .map((box) => box.getAttribute('value') ?? ''),
    ).toHaveLength(1);
    expect(within(list).getByText('Tilsyn med automatiserte vedtak')).toBeTruthy();
  });

  it('keeps the ticks still without a handler, so no tick seems to work that does not', () => {
    render(<DocumentsInScope count={2} corpus={kudos} documents={documents} />);
    expect(screen.getAllByRole('checkbox').every((box) => (box as HTMLInputElement).disabled)).toBe(
      true,
    );
  });
});

// The platform's list (issue 1593): the host lists a page at a time, searches, and counts the rest.
describe('DocumentsInScope with the host’s pages', () => {
  const pageOf = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      id: String(n + 1),
      title: `Årsrapport ${n + 1}`,
      organisation: 'Digitaliseringsdirektoratet',
      year: 2024,
      included: true,
    }));
  const status = () =>
    screen.getAllByRole('status').find((line) => line.matches('.uib-documents-scope-status'))
      ?.textContent;

  it('says politely how many of the documents that match are listed, and to narrow for the rest', () => {
    render(
      <DocumentsInScope
        count={8781}
        total={45778}
        corpus={kudos}
        documents={pageOf(25)}
        onIncludedChange={() => {}}
        query=""
        onQueryChange={() => {}}
        matching={8781}
        onShowMore={() => {}}
      />,
    );
    expect(status()).toBe('Viser 25 av 8 781. Snevre inn for å se alt.');
    expect(screen.getByText('Fjern haken for å ta ut et dokument.')).toBeTruthy();
    expect(screen.queryByText(/Mest relevante først/)).toBeNull();
  });

  it('asks the host for more with «Vis 25 til», and offers only as many as are left', () => {
    let asked = 0;
    const { rerender } = render(
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(25)}
        onIncludedChange={() => {}}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={() => (asked += 1)}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Vis 25 til' }));
    expect(asked).toBe(1);
    rerender(
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(50)}
        onIncludedChange={() => {}}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={() => (asked += 1)}
      />,
    );
    expect(screen.getByRole('button', { name: 'Vis 10 til' })).toBeTruthy();
    rerender(
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(60)}
        onIncludedChange={() => {}}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={() => (asked += 1)}
      />,
    );
    expect(screen.queryByRole('button', { name: /^Vis \d+ til$/ })).toBeNull();
    expect(status()).toBe('Viser 60 av 60.');
  });

  it('says to narrow only where «Vis … til» cannot list the rest at once, or there is none', () => {
    const box = (listed: number, more?: () => void) => (
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(listed)}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={more}
      />
    );
    const { rerender } = render(box(25, () => {}));
    expect(status()).toBe('Viser 25 av 60. Snevre inn for å se alt.');
    rerender(box(50, () => {}));
    expect(screen.getByRole('button', { name: 'Vis 10 til' })).toBeTruthy();
    expect(status()).toBe('Viser 50 av 60.');
    rerender(box(50));
    expect(status()).toBe('Viser 50 av 60. Snevre inn for å se alt.');
  });

  it('hands the focus to the first new document once the last «Vis … til» goes, and leaves it on the button while it stays', () => {
    const box = (listed: number) => (
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(listed)}
        onIncludedChange={() => {}}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={() => {}}
      />
    );
    const { rerender } = render(box(25));
    const more = screen.getByRole('button', { name: 'Vis 25 til' });
    more.focus();
    fireEvent.click(more);
    rerender(box(50));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Vis 10 til' }));
    fireEvent.click(screen.getByRole('button', { name: 'Vis 10 til' }));
    rerender(box(60));
    expect(screen.queryByRole('button', { name: /^Vis \d+ til$/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getAllByRole('checkbox')[50]);
    expect(document.activeElement?.closest('li')?.textContent).toContain('Årsrapport 51');
  });

  it('leaves the focus where the reader moved it while the last page of «Vis … til» loaded', () => {
    const box = (listed: number) => (
      <>
        <DocumentsInScope
          corpus={kudos}
          documents={pageOf(listed)}
          onIncludedChange={() => {}}
          onQueryChange={() => {}}
          matching={60}
          onShowMore={() => {}}
        />
        <textarea aria-label="Spørsmål" />
      </>
    );
    const { rerender } = render(box(50));
    const more = screen.getByRole('button', { name: 'Vis 10 til' });
    more.focus();
    fireEvent.click(more);
    const question = screen.getByRole('textbox', { name: 'Spørsmål' });
    question.focus();
    rerender(box(60));
    expect(screen.queryByRole('button', { name: /^Vis \d+ til$/ })).toBeNull();
    expect(document.activeElement).toBe(question);
  });

  it('asks nothing more while a page is on its way', () => {
    let asked = 0;
    render(
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(25)}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={() => (asked += 1)}
        listing="loading"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Vis 25 til' }));
    expect(asked).toBe(0);
  });

  it('hands the typed search to the host, says under it that it matches a title or a value in the filter, and narrows nothing itself', () => {
    const typed: string[] = [];
    render(
      <DocumentsInScope
        corpus={kudos}
        documents={documents}
        onIncludedChange={() => {}}
        query="tilsyn"
        onQueryChange={(query) => typed.push(query)}
        matching={2}
      />,
    );
    const search = screen.getByRole('searchbox', { name: 'Søk i dokumentene som blir med' });
    expect((search as HTMLInputElement).value).toBe('tilsyn');
    expect((search as HTMLInputElement).placeholder).toBe('Søk i lista');
    const hint = document.getElementById(search.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('Søk på tittel eller en verdi i filteret.');
    expect(hint?.closest('p')?.textContent).toBe(
      'Fjern haken for å ta ut et dokument. Søk på tittel eller en verdi i filteret.',
    );
    fireEvent.change(search, { target: { value: 'datatilsynet' } });
    expect(typed).toEqual(['datatilsynet']);
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('draws its search with no document listed, and says why the list is empty', () => {
    const { rerender } = render(
      <DocumentsInScope corpus={kudos} documents={[]} onQueryChange={() => {}} listing="loading" />,
    );
    expect(screen.getByRole('searchbox')).toBeTruthy();
    expect(screen.getByText('Henter dokumentene …')).toBeTruthy();
    rerender(
      <DocumentsInScope corpus={kudos} documents={[]} onQueryChange={() => {}} matching={0} />,
    );
    expect(screen.getByText('Ingen dokumenter er med i utvalget.')).toBeTruthy();
    rerender(
      <DocumentsInScope
        corpus={kudos}
        documents={[]}
        query="xyz"
        onQueryChange={() => {}}
        matching={0}
      />,
    );
    expect(screen.getByText('Ingen dokumenter i lista passer med søket.')).toBeTruthy();
  });

  it('says the list could not be had, and asks again with «Prøv igjen»', () => {
    let retried = 0;
    render(
      <DocumentsInScope
        corpus={kudos}
        documents={[]}
        onQueryChange={() => {}}
        listing="failed"
        onRetry={() => (retried += 1)}
      />,
    );
    expect(screen.getByText('Fikk ikke hentet dokumentene.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(retried).toBe(1);
  });

  it('says the host’s reason for a list it cannot have, and offers no «Prøv igjen» without a way to ask again', () => {
    render(
      <DocumentsInScope
        corpus={kudos}
        documents={[]}
        onQueryChange={() => {}}
        listing="failed"
        failure="Dokumenttyper har for mange valg."
      />,
    );
    expect(screen.getByText('Dokumenttyper har for mange valg.')).toBeTruthy();
    expect(screen.queryByText('Fikk ikke hentet dokumentene.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Prøv igjen' })).toBeNull();
  });

  it('keeps the pages listed when a later page fails, with «Prøv igjen» under them and no «Vis 25 til»', () => {
    render(
      <DocumentsInScope
        corpus={kudos}
        documents={pageOf(25)}
        onIncludedChange={() => {}}
        onQueryChange={() => {}}
        matching={60}
        onShowMore={() => {}}
        listing="failed"
        onRetry={() => {}}
      />,
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(25);
    expect(screen.getByText('Fikk ikke hentet dokumentene.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Prøv igjen' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Vis \d+ til$/ })).toBeNull();
  });

  it('keeps a tick once the most documents that may be left out are, marks each ticked box aria-disabled and points it to the note that says why', () => {
    const changed: [string, boolean][] = [];
    const page = pageOf(2).map((document) => ({ ...document, included: document.id === '1' }));
    render(
      <DocumentsInScope
        corpus={kudos}
        documents={page}
        onIncludedChange={(id, included) => changed.push([id, included])}
        onQueryChange={() => {}}
        matching={2}
        leftOut={500}
        maxLeftOut={500}
      />,
    );
    const ticked = screen.getByRole('checkbox', { name: /Årsrapport 1/ });
    const unticked = screen.getByRole('checkbox', { name: /Årsrapport 2/ });
    fireEvent.click(ticked);
    fireEvent.click(unticked);
    expect(changed).toEqual([['2', true]]);
    expect(ticked.getAttribute('aria-disabled')).toBe('true');
    expect(unticked.hasAttribute('aria-disabled')).toBe(false);
    const note = document.getElementById(ticked.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe(
      'Du har tatt ut 500 dokumenter, som er det meste. Huk av et igjen for å ta ut et annet.',
    );
    expect(unticked.getAttribute('aria-describedby') ?? '').not.toContain(note?.id ?? '-');
    expect(status()).toBe(
      'Viser 2 av 2. Du har tatt ut 500 dokumenter, som er det meste. Huk av et igjen for å ta ut et annet.',
    );
  });
});
