import { intlLocale, type Locale } from '@genai/i18n';

/** A size limit in words, in mebibytes like the host's check. */
export const limitText = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** A file size in decimal units, as file managers count; empty for a size that is not one. */
export const fileSize = (bytes: number, locale: Locale): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1000) return `${Math.round(bytes)} B`;

  const kilobytes = bytes / 1000;
  if (kilobytes < 1000) return `${Math.round(kilobytes)} kB`;

  const megabytes = kilobytes / 1000;
  const unit = megabytes < 1000 ? 'MB' : 'GB';
  const value = megabytes < 1000 ? megabytes : megabytes / 1000;
  return `${value.toLocaleString(intlLocale(locale), { maximumFractionDigits: 1 })} ${unit}`;
};

const typeNames: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word',
  'text/markdown': 'Markdown',
  'text/plain': 'TXT',
  'text/html': 'HTML',
  'application/xhtml+xml': 'HTML',
};
const endingNames: Record<string, string> = {
  pdf: 'PDF',
  docx: 'Word',
  md: 'Markdown',
  txt: 'TXT',
  html: 'HTML',
  htm: 'HTML',
  xhtml: 'HTML',
};

/** A file's type as a reader writes it, «PDF» or «Word», from its media type or else its name. */
export const fileType = (mediaType: string, name: string): string => {
  const known = typeNames[mediaType.split(';')[0]?.trim().toLowerCase() ?? ''];
  if (known) return known;
  const ending = /\.([a-z0-9]{1,8})$/iu.exec(name)?.[1]?.toLowerCase() ?? '';
  return endingNames[ending] ?? ending.toUpperCase();
};

/** The files genki keeps as a person's own documents: PDF, Word, HTML and text (ADR 0077, #1527). */
export const keptAccept = [
  '.pdf',
  '.docx',
  '.html',
  '.htm',
  '.xhtml',
  '.txt',
  '.md',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'text/markdown',
].join(',');
