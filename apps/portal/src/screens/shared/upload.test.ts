// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { filePart, mediaTypeOf } from './upload';

describe('files sent to a shared service', () => {
  it('sends an audio file with the format its media type names, not its file name', async () => {
    const part = await filePart(new File(['x'], 'opptak.m4a', { type: 'audio/mp4' }), true);
    expect(part).toEqual({ type: 'input_audio', input_audio: { data: btoa('x'), format: 'mp4' } });
  });

  it('builds the data URL from the bare media type', async () => {
    const part = await filePart(
      new File(['hei'], 'notat.txt', { type: 'text/plain;charset=utf-8' }),
      false,
    );
    expect(part).toEqual({
      type: 'file',
      file: { filename: 'notat.txt', file_data: `data:text/plain;base64,${btoa('hei')}` },
    });
  });

  it('reads a file type with parameters or capitals, or none, as its bare media type', () => {
    expect(mediaTypeOf({ name: 'a.txt', type: 'Text/Plain; charset=utf-8' })).toBe('text/plain');
    expect(mediaTypeOf({ name: 'a.csv', type: '' })).toBe('text/csv');
    expect(mediaTypeOf({ name: 'a.json', type: '' })).toBe('application/json');
    expect(mediaTypeOf({ name: 'a.gif', type: '' })).toBe('image/gif');
  });
});
