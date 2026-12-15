import { createDecipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { aeadOpen, aeadSeal, sessionSeal } from '@genai/crypto-policy/node';
import { InMemoryBffSessions } from './sessions.js';

const sessionKey = Buffer.alloc(32, 4);
const aad = Buffer.from('bff:991825827:tokens');
const sealedBeforeThePolicy = 'BgYGBgYGBgYGBgYGJXzkht6qz41s8xr6kvhI0k25-bacZ3EI';

describe('the in-memory BFF session sealing', () => {
  it('refuses a sealed value whose authentication tag is cut short', async () => {
    const sessions = new InMemoryBffSessions();
    const sealed = Buffer.from(await sessions.seal('991825827', 'tokens', ''), 'base64url');
    expect(await sessions.open('991825827', 'tokens', sealed.toString('base64url'))).toBe('');
    const shortTag = sealed.subarray(0, 16).toString('base64url');
    expect(await sessions.open('991825827', 'tokens', shortTag)).toBeUndefined();
  });

  it('opens a sealed value only for the tenant and purpose it was sealed for', async () => {
    const sessions = new InMemoryBffSessions();
    const sealed = await sessions.seal('991825827', 'tokens', 'hemmelig');
    expect(await sessions.open('991825827', 'tokens', sealed)).toBe('hemmelig');
    expect(await sessions.open('889640782', 'tokens', sealed)).toBeUndefined();
    expect(await sessions.open('991825827', 'other', sealed)).toBeUndefined();
  });
});

describe('the session sealing layout', () => {
  it('opens a fixed value sealed the way sessions were sealed before the crypto policy', () => {
    expect(
      aeadOpen(
        sessionSeal,
        sessionKey,
        Buffer.from(sealedBeforeThePolicy, 'base64url'),
        aad,
      ).toString(),
    ).toBe('hemmelig');
  });

  it('seals as iv, then a 16 byte tag, then the ciphertext', () => {
    const sealed = aeadSeal(sessionSeal, sessionKey, 'hemmelig', aad);
    const decipher = createDecipheriv('aes-256-gcm', sessionKey, sealed.subarray(0, 12), {
      authTagLength: 16,
    });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(12, 28));
    expect(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString()).toBe(
      'hemmelig',
    );
  });
});
