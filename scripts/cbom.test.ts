import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  baselinePath,
  buildCbom,
  json,
  probeImage,
  readCbom,
  renderedTable,
  renderTable,
  scan,
  tablePath,
} from './cbom.ts';

const dirs: string[] = [];

const scanFiles = (files: Record<string, string>) => {
  const root = mkdtempSync(join(tmpdir(), 'genki-cbom-'));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return scan(root, Object.keys(files));
};

const names = (files: Record<string, string>) =>
  [...new Set(scanFiles(files).map((finding) => finding.algorithm.name))].sort();

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the CBOM scanner', () => {
  it('finds an algorithm by its call when the name comes from a policy module', () => {
    const findings = scanFiles({
      'packages/policy/src/index.ts': [
        "export const hmacs = { webhook: 'sha512' } as const;",
        "export const signing = 'ML-DSA-87';",
      ].join('\n'),
      'apps/api/src/use.ts': [
        "import { createHmac as mac } from 'node:crypto';",
        "import * as jose from 'jose';",
        "import { hmacs, signing } from '../../../packages/policy/src/index.ts';",
        "export const tag = (key: string) => mac(hmacs.webhook, key).digest('hex');",
        'export const token = () => new jose.SignJWT({}).setIssuedAt().setProtectedHeader({ alg: signing });',
      ].join('\n'),
    });
    expect(
      findings.map((finding) => [finding.algorithm.name, finding.location, finding.line]),
    ).toEqual([
      ['HMAC-SHA512', 'apps/api/src/use.ts', 4],
      ['ML-DSA-87', 'apps/api/src/use.ts', 5],
    ]);
    expect(findings[1]?.algorithm.quantum).toBe('quantum-safe');
  });

  it('counts every algorithm a union-typed setting allows, not the type it is cast to', () => {
    expect(
      names({
        'a.ts': [
          "import { createCipheriv, type CipherGCMTypes } from 'node:crypto';",
          "interface Suite { cipher: 'aes-256-gcm' | 'chacha20-poly1305' }",
          'export const seal = (suite: Suite, key: Buffer, iv: Buffer) =>',
          '  createCipheriv(suite.cipher as CipherGCMTypes, key, iv);',
        ].join('\n'),
      }),
    ).toEqual(['AES-256-GCM', 'ChaCha20-Poly1305']);
  });

  it('follows an algorithm passed through a wrapper in the same file', () => {
    expect(
      names({
        'a.ts': [
          "import { createHash } from 'node:crypto';",
          'const digest = (algorithm: string, text: string) => createHash(algorithm).update(text).digest();',
          "export const a = (text: string) => digest('sha256', text);",
          "export const b = (text: string) => digest('sha1', text);",
        ].join('\n'),
      }),
    ).toEqual(['SHA-1', 'SHA-256']);
  });

  it('reports a token verification without an algorithm list as unresolved', () => {
    expect(
      names({
        'a.ts': [
          "import { jwtVerify } from 'jose';",
          'export const check = (token: string, key: Uint8Array) => jwtVerify(token, key, { issuer: "x" });',
        ].join('\n'),
      }),
    ).toEqual(['unresolved (jose)']);
  });

  it('reads key size, padding and web crypto parameters', () => {
    expect(
      names({
        'a.ts': [
          "import { constants, generateKeyPairSync, publicEncrypt } from 'node:crypto';",
          "const OAEP = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };",
          "export const pair = () => generateKeyPairSync('rsa', { modulusLength: 3072 });",
          'export const wrap = (key: string, data: Buffer) => publicEncrypt({ key, ...OAEP }, data);',
          "export const sign = (key: CryptoKey, data: Uint8Array) => crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-384' }, key, data);",
          "export const gen = () => globalThis.crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);",
        ].join('\n'),
      }),
    ).toEqual(['ECDSA', 'ECDSA-P-256', 'RSA-3072', 'RSA-OAEP-SHA256']);
  });

  it('finds crypto in worker source kept in a template string', () => {
    const findings = scanFiles({
      'a.ts': [
        'export const workerSource = `',
        "const crypto = require('node:crypto');",
        "crypto.createHmac('sha384', key);",
        '`;',
      ].join('\n'),
    });
    expect(findings.map((finding) => [finding.algorithm.name, finding.line])).toEqual([
      ['HMAC-SHA384', 3],
    ]);
  });

  it('ignores names that only look like crypto', () => {
    expect(
      names({
        'a.ts': [
          'const createHash = (name: string) => name;',
          "export const x = createHash('md5');",
          "export const y = { verify: (alg: string) => alg }.verify('RS256');",
        ].join('\n'),
      }),
    ).toEqual([]);
  });
});

describe('the CBOM document', () => {
  it('lists each algorithm once with every use site as evidence', () => {
    const cbom = buildCbom(
      scanFiles({
        'a.ts':
          "import { createHash } from 'node:crypto';\ncreateHash('sha256');\ncreateHash('sha256');",
      }),
    );
    expect(cbom.components).toHaveLength(1);
    expect(cbom.components[0]).toMatchObject({
      type: 'cryptographic-asset',
      name: 'SHA-256',
      cryptoProperties: {
        assetType: 'algorithm',
        algorithmProperties: { primitive: 'hash', parameterSetIdentifier: '256' },
      },
      evidence: {
        occurrences: [
          { location: 'a.ts', line: 2, symbol: 'createHash' },
          { location: 'a.ts', line: 3, symbol: 'createHash' },
        ],
      },
    });
  });

  it('adds the OpenSSL and Node versions an image runs with', () => {
    const calls: string[][] = [];
    const facts = probeImage('reg/genai-api@sha256:abc', (args) => {
      calls.push(args);
      return { status: 0, stdout: '{"node":"24.23.0","openssl":"3.5.4"}\n' };
    });
    const cbom = buildCbom([], facts);
    expect(calls[0]).toContain('reg/genai-api@sha256:abc');
    expect(cbom.metadata.component).toMatchObject({
      type: 'container',
      name: 'reg/genai-api',
      version: 'sha256:abc',
    });
    expect(cbom.components.map((component) => [component.name, component.version])).toEqual([
      ['openssl', '3.5.4'],
      ['node', '24.23.0'],
    ]);
  });

  it('reads the OpenSSL version from nginx when the image has no Node', () => {
    const facts = probeImage('reg/genai-apps@sha256:abc', (args) =>
      args.includes('node')
        ? { status: 127, stdout: '' }
        : {
            status: 0,
            stdout: '',
            stderr: 'nginx version: nginx/1.29.0\nbuilt with OpenSSL 3.5.1 1 Jul 2025\n',
          },
    );
    expect(facts).toEqual({ image: 'reg/genai-apps@sha256:abc', openssl: '3.5.1' });
  });

  const nodeImage = (image: string) =>
    probeImage(image, () => ({ status: 0, stdout: '{"node":"24.23.0","openssl":"3.5.4"}\n' }));

  it('the image CBOM has the fields actions/attest needs to accept it as CycloneDX', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'genki-cbom-')), 'cbom-api.json');
    dirs.push(dirname(out));
    const findings = scanFiles({ 'apps/api/src/a.ts': "createHash('sha256');\n" });
    writeFileSync(out, json(buildCbom(findings, nodeImage('reg/genai-api@sha256:abc'))));
    const written = JSON.parse(readFileSync(out, 'utf8')) as Record<string, unknown>;
    expect(written.bomFormat).toBe('CycloneDX');
    expect(written.specVersion).toBeTruthy();
    expect(written.serialNumber).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
  });

  it('gives the same image and source the same serial number, and another image another one', () => {
    const serial = (image: string) => buildCbom([], nodeImage(image)).serialNumber;
    expect(serial('reg/genai-api@sha256:abc')).toBe(serial('reg/genai-api@sha256:abc'));
    expect(serial('reg/genai-api@sha256:abc')).not.toBe(serial('reg/genai-api@sha256:def'));
  });

  it('marks classical public-key algorithms in the table', () => {
    const cbom = buildCbom(
      scanFiles({
        'apps/api/src/a.ts':
          "import { jwtVerify } from 'jose';\njwtVerify('t', new Uint8Array(), { algorithms: ['RS256'] });",
      }),
    );
    expect(renderTable(cbom)).toContain('| RS256 | `apps/api` | token verification | classical |');
  });

  it('the committed table is the one the committed CBOM gives', async () => {
    expect(readFileSync(tablePath, 'utf8')).toBe(await renderedTable(readCbom(baselinePath)));
  });
});
