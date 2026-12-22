// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { InLocale } from '@genai/i18n/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkFiles, WorkFilesLink, type WorkFile } from './WorkFiles.js';

document.getAnimations ??= () => [];
afterEach(cleanup);

const now = Date.parse('2026-12-01T10:00:00Z');
const files: WorkFile[] = [
  {
    id: 'w1',
    name: 'Digitaliseringstiltak i kunnskapssektoren',
    kind: 'table',
    usedIn: 'Digitaliseringstiltak i kunnskapssektoren',
    changedAt: now - 60_000,
  },
  {
    id: 'w2',
    name: 'Klimatiltak i tildelingsbrevene',
    kind: 'figure',
    changedAt: Date.parse('2026-11-24T12:00:00Z'),
    href: '/arbeidsfiler/w2',
  },
];
const [table, figure] = files as [WorkFile, WorkFile];

describe('«Arbeidsfiler»', () => {
  it('lists each work file with its name, type, where it was used and when it changed', () => {
    render(<WorkFiles files={files} now={now} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Arbeidsfiler' })).toBeTruthy();
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows.map((row) => row.textContent)).toEqual([
      'NavnTypeBrukt iEndret',
      'Digitaliseringstiltak i kunnskapssektorenTabellDigitaliseringstiltak i kunnskapssektorenI dag',
      expect.stringMatching(/^Klimatiltak i tildelingsbreveneFigur24\.11\.2026$/),
    ]);
  });

  it('opens a file from its name: a link where it has an address, else a button', () => {
    const onOpen = vi.fn();
    render(<WorkFiles files={files} now={now} onOpen={onOpen} />);
    expect(screen.getByRole('link', { name: figure.name }).getAttribute('href')).toBe(
      '/arbeidsfiler/w2',
    );
    fireEvent.click(screen.getByRole('button', { name: table.name }));
    expect(onOpen).toHaveBeenCalledWith(table);
  });

  it('draws a name as plain text where there is neither an address nor anything to open it', () => {
    render(<WorkFiles files={files} now={now} />);
    expect(screen.queryByRole('button', { name: table.name })).toBeNull();
    expect(screen.getAllByRole('row')[1]?.firstElementChild?.textContent).toBe(table.name);
  });

  it('empties the search while the list reloads, so no hidden words filter the new rows', () => {
    const { rerender } = render(<WorkFiles files={files} now={now} />);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'klima' } });
    rerender(<WorkFiles files={undefined} now={now} />);
    rerender(<WorkFiles files={files} now={now} />);
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('filters the list by name as the reader types, and says so when nothing matches', () => {
    render(<WorkFiles files={files} now={now} />);
    const search = screen.getByRole('searchbox', { name: 'Søk i arbeidsfilene' });
    fireEvent.change(search, { target: { value: 'klima' } });
    expect(screen.queryByText(table.name)).toBeNull();
    expect(screen.getByText(figure.name)).toBeTruthy();
    fireEvent.change(search, { target: { value: 'finnes ikke' } });
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('Ingen arbeidsfiler passer med søket.')).toBeTruthy();
  });

  it('says what will come here while the reader has no work files, with no search and no table', () => {
    render(<WorkFiles files={[]} now={now} />);
    expect(screen.getByText(/Tabeller og figurer assistenten lager for deg/)).toBeTruthy();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('is busy while the files load, and offers «Prøv igjen» when they could not be read', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<WorkFiles files={undefined} />);
    expect(screen.getByLabelText('Henter arbeidsfilene').getAttribute('aria-busy')).toBe('true');
    rerender(<WorkFiles files={undefined} failed onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Prøv igjen' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('keeps a place under the list for the notes block', () => {
    render(<WorkFiles files={files} now={now} notes={<section aria-label="Notater" />} />);
    const table = screen.getByRole('table');
    const notes = screen.getByRole('region', { name: 'Notater' });
    expect(table.compareDocumentPosition(notes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('speaks English in an English page', () => {
    render(
      <InLocale locale="en">
        <WorkFiles files={files} now={now} />
      </InLocale>,
    );
    expect(screen.getByRole('heading', { name: 'Work files' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Used in' })).toBeTruthy();
  });
});

describe('«Arbeidsfiler» in the side panel', () => {
  it('is one link to the work files page, marked while the reader is on it', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<WorkFilesLink onOpen={onOpen} />);
    const link = () => screen.getByRole('button', { name: 'Arbeidsfiler' });
    expect(link().getAttribute('aria-current')).toBeNull();
    fireEvent.click(link());
    expect(onOpen).toHaveBeenCalled();
    rerender(<WorkFilesLink onOpen={onOpen} current="page" />);
    expect(link().getAttribute('aria-current')).toBe('page');
  });
});
