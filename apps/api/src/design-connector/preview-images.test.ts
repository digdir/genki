import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { previewImagesFrom } from './preview-images.js';

const token = randomBytes(32).toString('base64url');
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);

describe('pictures from the block preview renderer', () => {
  it('stays off until the renderer address is set', () => {
    expect(previewImagesFrom({})).toBeUndefined();
  });

  it.each([
    'http://renderer.example.com',
    'http://localhost:8099',
    'ftp://renderer',
    'https://user:pass@renderer.example.com',
  ])('refuses the address %s outside dev mode', (address) => {
    expect(() =>
      previewImagesFrom({ GENAI_BLOCK_PREVIEW_URL: address, GENAI_BLOCK_PREVIEW_TOKEN: token }),
    ).toThrow('GENAI_BLOCK_PREVIEW_URL');
  });

  it('takes an app in the same environment over http, and https anywhere', () => {
    for (const address of ['http://genki-block-preview', 'https://renderer.example.com'])
      expect(
        previewImagesFrom({ GENAI_BLOCK_PREVIEW_URL: address, GENAI_BLOCK_PREVIEW_TOKEN: token }),
      ).toBeDefined();
  });

  it('refuses to start without a token of at least 32 characters', () => {
    expect(() =>
      previewImagesFrom({
        GENAI_BLOCK_PREVIEW_URL: 'http://genki-block-preview',
        GENAI_BLOCK_PREVIEW_TOKEN: 'kort',
      }),
    ).toThrow('GENAI_BLOCK_PREVIEW_TOKEN');
  });

  it('sends the page with its token and takes back only a PNG', async () => {
    const sent: { url: string; auth: string | null; body: unknown }[] = [];
    const answer = { body: png as Buffer, type: 'image/png' };
    const shoot = previewImagesFrom(
      { GENAI_BLOCK_PREVIEW_URL: 'http://genki-block-preview', GENAI_BLOCK_PREVIEW_TOKEN: token },
      async (url, init) => {
        sent.push({
          url: String(url),
          auth: new Headers(init?.headers).get('authorization'),
          body: JSON.parse(String(init?.body)),
        });
        return new Response(new Uint8Array(answer.body), {
          headers: { 'content-type': answer.type },
        });
      },
    );

    const picture = await shoot?.('<p>Hei</p>', 375);
    answer.type = 'text/html';
    const html = shoot?.('<p>Hei</p>', 375);
    answer.type = 'image/png';
    answer.body = Buffer.from('<script>alert(1)</script>');
    const fake = shoot?.('<p>Hei</p>', 375);

    expect(picture).toEqual(png);
    expect(sent[0]).toEqual({
      url: 'http://genki-block-preview/render',
      auth: `Bearer ${token}`,
      body: { html: '<p>Hei</p>', width: 375 },
    });
    await expect(html).rejects.toThrow('PNG');
    await expect(fake).rejects.toThrow('PNG');
  });

  it('follows no redirect and takes back no picture over 4 MiB', async () => {
    const inits: RequestInit[] = [];
    const big = Buffer.concat([png, Buffer.alloc(4 * 1024 * 1024)]);
    const shoot = previewImagesFrom(
      { GENAI_BLOCK_PREVIEW_URL: 'http://genki-block-preview', GENAI_BLOCK_PREVIEW_TOKEN: token },
      async (_, init) => {
        if (init) inits.push(init);
        return new Response(new Uint8Array(big), { headers: { 'content-type': 'image/png' } });
      },
    );

    await expect(shoot?.('<p>Hei</p>', 375)).rejects.toThrow('PNG');
    expect(inits[0]?.redirect).toBe('error');
  });
});
