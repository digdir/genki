import { isDevMode } from '@genai/composition';

export type Shoot = (html: string, width: number) => Promise<Buffer>;

export const imageLimits = { bytes: 4 * 1024 * 1024, timeoutMs: 20_000 } as const;

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const localhost = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
const internalHost = (url: URL) =>
  url.hostname !== '' &&
  !url.hostname.includes('.') &&
  !url.hostname.includes(':') &&
  !localhost(url);

export const previewImagesFrom = (
  env: NodeJS.ProcessEnv,
  send: typeof fetch = fetch,
): Shoot | undefined => {
  const given = env.GENAI_BLOCK_PREVIEW_URL?.trim();
  if (!given) return undefined;
  const url = URL.canParse(given) ? new URL(given) : undefined;
  if (
    !url ||
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && (internalHost(url) || (localhost(url) && isDevMode(env))))
    )
  )
    throw new Error(
      'GENAI_BLOCK_PREVIEW_URL must be https, http to an app in the same environment, or http on localhost in dev mode',
    );
  const token = env.GENAI_BLOCK_PREVIEW_TOKEN ?? '';
  if (token.length < 32)
    throw new Error('GENAI_BLOCK_PREVIEW_TOKEN must be set, at least 32 characters');
  const target = new URL('/render', url);
  return async (html, width) => {
    const response = await send(target, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ html, width }),
      signal: AbortSignal.timeout(imageLimits.timeoutMs),
    });
    if (!response.ok) throw new Error(`the renderer answered ${response.status}`);
    if (response.headers.get('content-type') !== 'image/png')
      throw new Error('the renderer answered something else than a PNG');
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > imageLimits.bytes) throw new Error('the image is too large');
    const png = Buffer.from(await response.arrayBuffer());
    if (png.length > imageLimits.bytes || !png.subarray(0, 8).equals(pngSignature))
      throw new Error('the renderer answered something else than a PNG');
    return png;
  };
};
