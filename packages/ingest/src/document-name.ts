import { extractTitleFromFileName } from './folder.js';

const single = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * A file name made readable, as datasets name a file without a title: no folder, no extension, no
 * underscores or dashes, single spaces (#1377). A name that would be left empty stays as it was.
 */
export const cleanFileName = (fileName: string): string =>
  single(extractTitleFromFileName(fileName)) || fileName;

/** The kinds of files a PDF tool names its output after, as a Title that is a file name ends. */
const fileExtension =
  /\.(pdf|docx?|dotx?|odt|rtf|txt|md|markdown|csv|json|pptx?|ppsx?|odp|xlsx?|ods|indd|qxp|pages|key)$/i;

/** «Microsoft Word - …», the prefix Office's PDF printer writes before the document's file name. */
const toolPrefix = /^(microsoft\s+)?(word|powerpoint|excel|outlook|office)\s+-\s/i;

/**
 * One word joined by underscores, as a scanner or a system names a file: «SKM_C30819062408470».
 * Read without a regular expression, which would backtrack on a long run of underscores.
 */
const isFileToken = (text: string) => text.includes('_') && !/\s/.test(text);

/**
 * Titles a tool or a letter template writes when the author gave none, matched on the whole title,
 * in bokmål and English: «Untitled», «Uten tittel», «Document1», «Dokument 2», «PowerPoint
 * Presentation», and from real hearing responses «TIL», «Vår dato», «Mal blank norsk» and «Xxx».
 * Only the template forms: a tool's number has at most two digits, so «Presentasjon 2024» is kept,
 * and «Mal for risikovurdering» and «Åpent brev» are real titles.
 */
const placeholder =
  /^(untitled|uten\s+tittel|ingen\s+tittel|no\s+title|title|tittel|(microsoft\s+)?(word\s+)?(document|dokument)\s*\d{0,2}|powerpoint[\s-]+(presentation|presentasjon)|(presentation|presentasjon)\s*\d{0,2}|new\s+document|nytt\s+dokument|template|mal|mal\s+blank(\s.*)?|brev(mal)?|til|to|fra|from|dato|date|(vår|deres)\s+(dato|ref|referanse)|x{2,})$/i;

/** An organisation's letter template, named by its short form in capitals: «NIM brev». */
const letterTemplate = /^\p{Lu}{2,6}\s+brev(mal)?$/u;

/** A title made comparable to a cleaned file name, without cutting it at a dot: «Rapport 2.1». */
const comparableTitle = (title: string) => single(title.replace(/[-_]+/g, ' '));

/**
 * The file's own name, compared after cleaning both and with case: a file named from its title in
 * lower case, «digdirs-arsrapport-2024.pdf», keeps «Digdirs årsrapport 2024» (#1377 Q3's list).
 */
const sameName = (title: string, fileName: string) =>
  comparableTitle(title) === cleanFileName(fileName);

/**
 * Whether a PDF's Title is one a PDF tool wrote rather than a real title (#1377 Q2): empty or with
 * no letters, the file's own name with or without its extension, any file name or a tool's prefix,
 * or a placeholder word. A refused title is not salvaged: the file is named by its cleaned name.
 */
export const isJunkTitle = (title: string, fileName: string): boolean => {
  const text = single(title);
  if (!/\p{L}/u.test(text)) return true;
  if (sameName(text, fileName)) return true;
  if (fileExtension.test(text) || toolPrefix.test(text) || isFileToken(text)) return true;
  return placeholder.test(text) || letterTemplate.test(text);
};

/**
 * The name a conversation file is shown and cited by (#1377): its PDF's Title when it is a real one,
 * otherwise its cleaned file name. The same on every path: a fresh question, an earlier turn, a
 * searched file and its hits, and the builder's playground.
 */
export const documentNameOf = (file: { fileName: string; title?: string | undefined }): string =>
  file.title !== undefined && !isJunkTitle(file.title, file.fileName)
    ? single(file.title)
    : cleanFileName(file.fileName);

/**
 * A searched conversation file's name as its row holds it: readable since #1377, or its file name
 * from before, which is cleaned so an old row reads like a new one.
 */
export const storedDocumentName = (name: string): string =>
  fileExtension.test(name.trim()) ? cleanFileName(name) : name;
