import { describe, expect, it } from 'vitest';
import { cleanFileName, documentNameOf, isJunkTitle } from './document-name.js';
import realTitles from './fixtures/pdf-titles.json' with { type: 'json' };

describe('naming a conversation file (#1377)', () => {
  it('a conversation file is named by its PDF title when it has a real one', () => {
    expect(
      documentNameOf({
        fileName: 'Eidsiva_-_Innspill_til_Nasjonal_KI_Strategi.pdf',
        title: 'Innspill til nasjonal strategi for kunstig intelligens',
      }),
    ).toBe('Innspill til nasjonal strategi for kunstig intelligens');
  });

  it('a file with no PDF title is named by its cleaned file name', () => {
    expect(documentNameOf({ fileName: 'Eidsiva_-_Innspill_til_Nasjonal_KI_Strategi.pdf' })).toBe(
      'Eidsiva Innspill til Nasjonal KI Strategi',
    );
  });

  it('a cleaned file name has no extension, no underscores and single spaces', () => {
    expect(cleanFileName('arsrapport__2025_.pdf')).toBe('arsrapport 2025');
    expect(cleanFileName('notat.md')).toBe('notat');
    expect(cleanFileName('.pdf')).toBe('.pdf');
  });

  it('a PDF title keeps its own words, with its spaces made single', () => {
    expect(documentNameOf({ fileName: 'x.pdf', title: '  Årsrapport   2025 \n Digdir ' })).toBe(
      'Årsrapport 2025 Digdir',
    );
  });

  describe('a junk PDF title falls back to the cleaned file name', () => {
    const fileName = 'Innspill_KI-strategi.pdf';
    const cases: [kind: string, title: string][] = [
      ['empty', ''],
      ['only spaces', '   '],
      ['no letters', '2024-03-01 / 12'],
      ['the file name itself', 'Innspill_KI-strategi.pdf'],
      ['the file name without its extension', 'Innspill_KI-strategi'],
      ['the file name cleaned', 'Innspill KI strategi'],
      ["a scanner's file name", 'SKM_C30819062408470'],
      ['a letter template', 'Mal blank norsk'],
      ['a letter field', 'Vår dato'],
      ['another file name', 'Høringssvar endelig v3.docx'],
      ['a file name with a path', 'C:\\Users\\Dokumenter\\svar.doc'],
      ['a Word prefix', 'Microsoft Word - Høringssvar KI.docx'],
      ['a PowerPoint prefix', 'Microsoft PowerPoint - Presentasjon'],
      ['Untitled', 'Untitled'],
      ['Uten tittel', 'Uten tittel'],
      ['Document1', 'Document1'],
      ['Dokument 2', 'Dokument 2'],
      ['PowerPoint Presentation', 'PowerPoint Presentation'],
      ['Title', 'Title'],
      ['Tittel', 'Tittel'],
    ];
    it.each(cases)('%s', (_kind, title) => {
      expect(isJunkTitle(title, fileName)).toBe(true);
      expect(documentNameOf({ fileName, title })).toBe('Innspill KI strategi');
    });

    it('a placeholder word inside a real title is not junk', () => {
      expect(isJunkTitle('Untitled-prosjektet: sluttrapport', fileName)).toBe(false);
      expect(isJunkTitle('Dokumentasjon av fellesløsninger', fileName)).toBe(false);
      expect(isJunkTitle('Brev til departementet om KI', fileName)).toBe(false);
    });

    it('a real title that starts like a template or ends in a number is kept', () => {
      expect(isJunkTitle('Mal for risikovurdering', fileName)).toBe(false);
      expect(isJunkTitle('Åpent brev', fileName)).toBe(false);
      expect(isJunkTitle('Presentasjon 2024', fileName)).toBe(false);
      expect(isJunkTitle('Dokumentasjon 2024', fileName)).toBe(false);
    });

    it('a title of many underscores is judged at once, not by backtracking', () => {
      const title = `${'_'.repeat(30_000)} x`;
      const start = performance.now();

      expect(isJunkTitle(title, fileName)).toBe(false);
      expect(performance.now() - start).toBeLessThan(200);
    });

    it('a title is compared with its file name without cutting it at a dot', () => {
      expect(isJunkTitle('Rapport 2.1', 'Rapport 2.pdf')).toBe(false);
      expect(isJunkTitle('Rapport 2', 'Rapport 2.pdf')).toBe(true);
    });
  });

  it('a title that is its file name in other letter case is kept as the author wrote it', () => {
    expect(isJunkTitle('Digdirs årsrapport 2024', 'digdirs-arsrapport-2024.pdf')).toBe(false);
    expect(isJunkTitle('Innspill fra Sikt', 'innspill-fra-sikt.pdf')).toBe(false);
  });

  // Titles read once from 35 public PDFs on regjeringen.no, digdir.no and kudos.dfo.no (#1377 Q3).
  it('every title read from real public PDFs is judged as the list says', () => {
    expect(realTitles.length).toBeGreaterThanOrEqual(20);
    const wrong = realTitles.filter(
      (row) => isJunkTitle(row.title ?? '', row.fileName) !== (row.kind === 'junk'),
    );
    expect(wrong.map((row) => `${row.kind}: ${row.title ?? '(no title)'}`)).toEqual([]);
  });
});
