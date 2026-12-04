import type { ChatPart, InputLimits } from '../../api/blocks';

const byExtension: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const shortNames: Record<string, string> = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word (.docx)',
  'text/plain': 'TXT',
  'text/markdown': 'Markdown',
  'text/csv': 'CSV',
  'application/json': 'JSON',
  'audio/mpeg': 'MP3',
  'audio/mp4': 'M4A',
  'audio/wav': 'WAV',
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
};

export const extensionOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';

/** The file's bare media type, without parameters such as `;charset=utf-8`, in lower case. */
export const mediaTypeOf = (file: Pick<File, 'name' | 'type'>) =>
  file.type.split(';')[0]?.trim().toLowerCase() || byExtension[extensionOf(file.name)] || '';

/** The `input_audio` format the API reads back as this media type (`mp3` for `audio/mpeg`). */
export const audioFormatOf = (type: string) =>
  type === 'audio/mpeg' ? 'mp3' : (type.split('/')[1] ?? '');

export const typeName = (type: string) => shortNames[type] ?? type;

export const typeList = (limits: InputLimits) => limits.accepts.map(typeName).join(', ');

export const fileProblem = (file: Pick<File, 'name' | 'type' | 'size'>, limits: InputLimits) =>
  !limits.accepts.includes(mediaTypeOf(file))
    ? ('type' as const)
    : file.size > limits.max_bytes
      ? ('size' as const)
      : undefined;

export const dataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });

/** The file's content as base64, without the data URL's prefix. */
export const base64Of = async (file: Blob) => {
  const url = await dataUrl(file);
  return url.slice(url.indexOf(',') + 1);
};

export const filePart = async (file: File, audio: boolean): Promise<ChatPart> => {
  const data = await base64Of(file);
  const type = mediaTypeOf(file);
  return audio
    ? { type: 'input_audio', input_audio: { data, format: audioFormatOf(type) } }
    : { type: 'file', file: { filename: file.name, file_data: `data:${type};base64,${data}` } };
};
