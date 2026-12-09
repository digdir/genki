import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { format, resolveConfig } from 'prettier';
import ts from 'typescript';

const repo = join(import.meta.dirname, '..');

export const baselinePath = join(repo, 'docs/security/cbom-baseline.json');
export const tablePath = join(repo, 'docs/security/cbom.md');
export const acceptCommand = 'node scripts/cbom.ts --accept';

export type Primitive =
  | 'drbg'
  | 'mac'
  | 'block-cipher'
  | 'stream-cipher'
  | 'signature'
  | 'hash'
  | 'pke'
  | 'xof'
  | 'kdf'
  | 'key-agree'
  | 'kem'
  | 'ae'
  | 'combiner'
  | 'other'
  | 'unknown';

export type Quantum = 'quantum-safe' | 'classical' | 'weak' | 'unknown';

export interface Algorithm {
  name: string;
  family: string;
  description: string;
  primitive: Primitive;
  quantum: Quantum;
  parameterSetIdentifier?: string;
  curve?: string;
  mode?: string;
  padding?: string;
  nistQuantumSecurityLevel?: number;
}

export interface Finding {
  algorithm: Algorithm;
  location: string;
  line: number;
  symbol: string;
  library: string;
  purpose: string;
}

export interface Occurrence {
  location: string;
  line?: number;
  symbol?: string;
  additionalContext?: string;
}

export interface Property {
  name: string;
  value: string;
}

export interface Component {
  type: string;
  'bom-ref': string;
  name: string;
  version?: string;
  description?: string;
  cryptoProperties?: {
    assetType: 'algorithm';
    algorithmProperties: {
      primitive: Primitive;
      parameterSetIdentifier?: string;
      curve?: string;
      mode?: string;
      padding?: string;
      cryptoFunctions?: string[];
      nistQuantumSecurityLevel?: number;
    };
  };
  evidence?: { occurrences: Occurrence[] };
  properties?: Property[];
}

export interface Cbom {
  bomFormat: 'CycloneDX';
  specVersion: '1.6';
  serialNumber?: string;
  version: number;
  metadata: {
    component: { type: string; 'bom-ref': string; name: string; version?: string };
    tools: { components: { type: string; name: string }[] };
  };
  components: Component[];
}

const pk = (
  name: string,
  family: string,
  description: string,
  primitive: Primitive,
  extra: Partial<Algorithm> = {},
): Algorithm => ({
  name,
  family,
  description,
  primitive,
  quantum: 'classical',
  nistQuantumSecurityLevel: 0,
  ...extra,
});

const pq = (
  name: string,
  family: string,
  description: string,
  primitive: Primitive,
  parameterSetIdentifier: string,
  nistQuantumSecurityLevel: number,
): Algorithm => ({
  name,
  family,
  description,
  primitive,
  quantum: 'quantum-safe',
  parameterSetIdentifier,
  nistQuantumSecurityLevel,
});

const unknownAlgorithm = (raw: string): Algorithm => ({
  name: raw,
  family: raw,
  description: `${raw}, not in the scanner's catalogue`,
  primitive: 'unknown',
  quantum: 'unknown',
});

export const unresolved = (library: string): Algorithm => ({
  name: `unresolved (${library})`,
  family: 'unresolved',
  description: 'chosen at run time or from a value the scanner cannot follow',
  primitive: 'unknown',
  quantum: 'unknown',
});

interface Hash {
  name: string;
  bits: number;
  level?: number;
  weak?: boolean;
}

const hashes: Record<string, Hash> = {
  md5: { name: 'MD5', bits: 128, weak: true },
  sha1: { name: 'SHA-1', bits: 160, weak: true },
  sha224: { name: 'SHA-224', bits: 224, level: 1 },
  sha256: { name: 'SHA-256', bits: 256, level: 2 },
  sha384: { name: 'SHA-384', bits: 384, level: 4 },
  sha512: { name: 'SHA-512', bits: 512, level: 5 },
  sha3224: { name: 'SHA3-224', bits: 224, level: 1 },
  sha3256: { name: 'SHA3-256', bits: 256, level: 2 },
  sha3384: { name: 'SHA3-384', bits: 384, level: 4 },
  sha3512: { name: 'SHA3-512', bits: 512, level: 5 },
};

const hashOf = (raw: string): Hash | undefined =>
  hashes[
    raw
      .toLowerCase()
      .replace(/^rsa-/, '')
      .replace(/[^a-z0-9]/g, '')
  ];

export const hashAlgorithm = (raw: string): Algorithm => {
  const hash = hashOf(raw);
  if (!hash) return unknownAlgorithm(raw);
  return {
    name: hash.name,
    family: hash.name.startsWith('SHA3') ? 'SHA-3' : hash.weak ? hash.name : 'SHA-2',
    description: `${hash.name} hash`,
    primitive: 'hash',
    quantum: hash.weak ? 'weak' : 'quantum-safe',
    parameterSetIdentifier: String(hash.bits),
    ...(hash.level === undefined ? {} : { nistQuantumSecurityLevel: hash.level }),
  };
};

const keyed = (kind: 'HMAC' | 'HKDF' | 'PBKDF2', primitive: Primitive, raw: string) => {
  const hash = hashOf(raw);
  if (!hash) return unknownAlgorithm(`${kind}-${raw}`);
  return {
    name: `${kind}-${hash.name.replace('-', '')}`,
    family: kind,
    description: `${kind} with ${hash.name}`,
    primitive,
    quantum: hash.weak ? 'weak' : 'quantum-safe',
    parameterSetIdentifier: String(hash.bits),
  } satisfies Algorithm;
};

export const hmacAlgorithm = (raw: string) => keyed('HMAC', 'mac', raw);
export const hkdfAlgorithm = (raw: string) => keyed('HKDF', 'kdf', raw);
export const pbkdf2Algorithm = (raw: string) => keyed('PBKDF2', 'kdf', raw);

const aesLevel: Record<string, number> = { '128': 1, '192': 3, '256': 5 };
const aeadModes = new Set(['gcm', 'ccm', 'ocb', 'siv', 'gcm-siv']);

export const cipherAlgorithm = (raw: string): Algorithm => {
  const lower = raw.toLowerCase();
  const aes = /^(?:id-)?aes-?(128|192|256)-?([a-z0-9-]+)?$/.exec(lower);
  if (aes) {
    const bits = aes[1] ?? '';
    const mode = aes[2] ?? 'other';
    const ae = aeadModes.has(mode);
    return {
      name: `AES-${bits}-${mode.toUpperCase()}`,
      family: 'AES',
      description: `AES with a ${bits}-bit key in ${mode.toUpperCase()} mode`,
      primitive: ae ? 'ae' : 'block-cipher',
      quantum: 'quantum-safe',
      parameterSetIdentifier: bits,
      mode: ['cbc', 'ecb', 'ccm', 'gcm', 'cfb', 'ofb', 'ctr'].includes(mode) ? mode : 'other',
      ...(aesLevel[bits] === undefined ? {} : { nistQuantumSecurityLevel: aesLevel[bits] }),
    };
  }
  if (lower === 'chacha20-poly1305')
    return {
      name: 'ChaCha20-Poly1305',
      family: 'ChaCha20',
      description: 'ChaCha20 stream cipher with Poly1305',
      primitive: 'ae',
      quantum: 'quantum-safe',
      parameterSetIdentifier: '256',
    };
  if (/^(des|rc4|rc2|bf|blowfish|cast)/.test(lower))
    return {
      name: raw.toUpperCase(),
      family: raw.toUpperCase(),
      description: `${raw.toUpperCase()}, a broken cipher`,
      primitive: 'block-cipher',
      quantum: 'weak',
    };
  return unknownAlgorithm(raw);
};

const curves: Record<string, string> = {
  'p-256': 'P-256',
  prime256v1: 'P-256',
  secp256r1: 'P-256',
  'p-384': 'P-384',
  secp384r1: 'P-384',
  'p-521': 'P-521',
  secp521r1: 'P-521',
  secp256k1: 'secp256k1',
};

const curveName = (raw: string) => curves[raw.toLowerCase()] ?? raw;

const mlDsaLevel: Record<string, number> = { '44': 2, '65': 3, '87': 5 };
const mlKemLevel: Record<string, number> = { '512': 1, '768': 3, '1024': 5 };

const postQuantum = (raw: string): Algorithm | undefined => {
  const upper = raw.toUpperCase();
  const dsa = /^ML-?DSA-?(44|65|87)$/.exec(upper);
  if (dsa?.[1])
    return pq(
      `ML-DSA-${dsa[1]}`,
      'ML-DSA',
      `ML-DSA-${dsa[1]} signature (FIPS 204)`,
      'signature',
      dsa[1],
      mlDsaLevel[dsa[1]] ?? 0,
    );
  const kem = /^ML-?KEM-?(512|768|1024)$/.exec(upper);
  if (kem?.[1])
    return pq(
      `ML-KEM-${kem[1]}`,
      'ML-KEM',
      `ML-KEM-${kem[1]} key encapsulation (FIPS 203)`,
      'kem',
      kem[1],
      mlKemLevel[kem[1]] ?? 0,
    );
  const slh = /^SLH-?DSA-?(.+)$/.exec(upper);
  if (slh?.[1])
    return pq(
      `SLH-DSA-${slh[1]}`,
      'SLH-DSA',
      `SLH-DSA-${slh[1]} signature (FIPS 205)`,
      'signature',
      slh[1],
      0,
    );
  const hybrid = /^(X25519|SECP256R1|SECP384R1)MLKEM(768|1024)$/.exec(
    upper.replace(/[^A-Z0-9]/g, ''),
  );
  if (hybrid?.[1])
    return pq(
      raw,
      'hybrid ML-KEM',
      `hybrid ${hybrid[1]} and ML-KEM-${hybrid[2]} key exchange`,
      'kem',
      hybrid[2] ?? '',
      mlKemLevel[hybrid[2] ?? ''] ?? 0,
    );
  return undefined;
};

export const keyTypeAlgorithm = (
  raw: string,
  options: { modulusLength?: string; namedCurve?: string } = {},
): Algorithm => {
  const lower = raw.toLowerCase();
  const quantumSafe = postQuantum(raw);
  if (quantumSafe) return quantumSafe;
  if (lower === 'rsa' || lower === 'rsa-pss') {
    const bits = options.modulusLength;
    const name = `${lower === 'rsa' ? 'RSA' : 'RSA-PSS'}${bits ? `-${bits}` : ''}`;
    return pk(name, 'RSA', `${name} key pair`, lower === 'rsa' ? 'pke' : 'signature', {
      ...(bits ? { parameterSetIdentifier: bits } : {}),
    });
  }
  if (lower === 'ec') {
    const curve = options.namedCurve ? curveName(options.namedCurve) : undefined;
    return pk(`EC${curve ? `-${curve}` : ''}`, 'EC', `elliptic curve key pair`, 'other', {
      ...(curve ? { curve } : {}),
    });
  }
  if (lower === 'ed25519' || lower === 'ed448')
    return pk(
      raw === lower ? `Ed${lower.slice(2)}` : raw,
      'EdDSA',
      `${raw} signature`,
      'signature',
      {
        curve: `Ed${lower.slice(2)}`,
      },
    );
  if (lower === 'x25519' || lower === 'x448')
    return pk(lower.toUpperCase(), 'ECDH', `${lower.toUpperCase()} key agreement`, 'key-agree', {
      curve: lower === 'x25519' ? 'Curve25519' : 'Curve448',
    });
  if (lower === 'dsa') return pk('DSA', 'DSA', 'DSA key pair', 'signature', { quantum: 'weak' });
  if (lower === 'dh') return pk('DH', 'DH', 'finite field Diffie-Hellman', 'key-agree');
  return joseAlgorithm(raw);
};

export const joseAlgorithm = (raw: string): Algorithm => {
  const quantumSafe = postQuantum(raw);
  if (quantumSafe) return quantumSafe;
  const match = /^(RS|PS|ES|HS)(256|384|512)$/.exec(raw);
  if (match) {
    const [, kind, bits] = match;
    const hash = `SHA-${bits}`;
    if (kind === 'HS')
      return {
        name: raw,
        family: 'HMAC',
        description: `HMAC with ${hash} (JWS)`,
        primitive: 'mac',
        quantum: 'quantum-safe',
        parameterSetIdentifier: bits ?? '',
      };
    if (kind === 'RS')
      return pk(raw, 'RSA', `RSASSA-PKCS1-v1_5 with ${hash} (JWS)`, 'signature', {
        padding: 'pkcs1v15',
      });
    if (kind === 'PS')
      return pk(raw, 'RSA', `RSASSA-PSS with ${hash} (JWS)`, 'signature', { padding: 'other' });
    const curve = bits === '512' ? 'P-521' : `P-${bits}`;
    return pk(raw, 'ECDSA', `ECDSA on ${curve} with ${hash} (JWS)`, 'signature', { curve });
  }
  if (raw === 'ES256K')
    return pk(raw, 'ECDSA', 'ECDSA on secp256k1 with SHA-256 (JWS)', 'signature', {
      curve: 'secp256k1',
    });
  if (raw === 'EdDSA' || raw === 'Ed25519' || raw === 'Ed448')
    return pk(raw, 'EdDSA', `${raw} signature (JWS)`, 'signature', {
      curve: raw === 'Ed448' ? 'Ed448' : 'Ed25519',
    });
  if (/^RSA-OAEP(-256|-384|-512)?$/.test(raw))
    return pk(raw, 'RSA', `${raw} key encryption (JWE)`, 'pke', { padding: 'oaep' });
  if (raw === 'RSA1_5')
    return pk(raw, 'RSA', 'RSAES-PKCS1-v1_5 key encryption (JWE)', 'pke', {
      padding: 'pkcs1v15',
      quantum: 'weak',
    });
  if (/^ECDH-ES(\+A(128|192|256)KW)?$/.test(raw))
    return pk(raw, 'ECDH', `${raw} key agreement (JWE)`, 'key-agree');
  const wrap = /^A(128|192|256)(KW|GCMKW)$/.exec(raw);
  if (wrap?.[1])
    return {
      name: raw,
      family: 'AES',
      description: `AES-${wrap[1]} key wrap (JWE)`,
      primitive: 'other',
      quantum: 'quantum-safe',
      parameterSetIdentifier: wrap[1],
    };
  const enc = /^A(128|192|256)(GCM|CBC-HS(256|384|512))$/.exec(raw);
  if (enc?.[1])
    return {
      name: raw,
      family: 'AES',
      description: `AES-${enc[1]} content encryption (JWE)`,
      primitive: 'ae',
      quantum: 'quantum-safe',
      parameterSetIdentifier: enc[1],
      mode: enc[2] === 'GCM' ? 'gcm' : 'cbc',
    };
  if (raw === 'dir')
    return {
      name: raw,
      family: 'dir',
      description: 'direct use of a shared symmetric key (JWE)',
      primitive: 'other',
      quantum: 'quantum-safe',
    };
  return unknownAlgorithm(raw);
};

const rsaEncryption = (padding: string | undefined, oaepHash: string | undefined): Algorithm => {
  if (padding === 'RSA_PKCS1_PADDING')
    return pk('RSA-PKCS1v1.5', 'RSA', 'RSAES-PKCS1-v1_5 encryption', 'pke', {
      padding: 'pkcs1v15',
      quantum: 'weak',
    });
  if (padding === 'RSA_NO_PADDING')
    return pk('RSA-raw', 'RSA', 'RSA without padding', 'pke', { padding: 'raw', quantum: 'weak' });
  const hash = hashOf(oaepHash ?? 'sha1')?.name ?? oaepHash ?? 'SHA-1';
  return pk(`RSA-OAEP-${hash.replace('-', '')}`, 'RSA', `RSAES-OAEP with ${hash}`, 'pke', {
    padding: 'oaep',
  });
};

export const webCryptoAlgorithm = (
  raw: string,
  params: { hash?: string; namedCurve?: string; length?: string },
): Algorithm => {
  const upper = raw.toUpperCase();
  const quantumSafe = postQuantum(raw);
  if (quantumSafe) return quantumSafe;
  if (hashOf(raw)) return hashAlgorithm(raw);
  if (upper === 'HMAC') return hmacAlgorithm(params.hash ?? 'unknown');
  if (upper === 'HKDF') return hkdfAlgorithm(params.hash ?? 'unknown');
  if (upper === 'PBKDF2') return pbkdf2Algorithm(params.hash ?? 'unknown');
  const aes = /^AES-(GCM|CBC|CTR|KW)$/.exec(upper);
  if (aes?.[1]) {
    if (aes[1] === 'KW')
      return {
        name: `AES-${params.length ?? ''}-KW`.replace('--', '-'),
        family: 'AES',
        description: 'AES key wrap',
        primitive: 'other',
        quantum: 'quantum-safe',
        ...(params.length ? { parameterSetIdentifier: params.length } : {}),
      };
    return cipherAlgorithm(`aes-${params.length ?? ''}-${aes[1].toLowerCase()}`);
  }
  const hash = params.hash ? (hashOf(params.hash)?.name ?? params.hash) : undefined;
  const withHash = hash ? ` with ${hash}` : '';
  const suffix = hash ? `-${hash.replace('-', '')}` : '';
  if (upper === 'RSASSA-PKCS1-V1_5')
    return pk(`RSASSA-PKCS1-v1_5${suffix}`, 'RSA', `RSASSA-PKCS1-v1_5${withHash}`, 'signature', {
      padding: 'pkcs1v15',
    });
  if (upper === 'RSA-PSS')
    return pk(`RSA-PSS${suffix}`, 'RSA', `RSASSA-PSS${withHash}`, 'signature', {
      padding: 'other',
    });
  if (upper === 'RSA-OAEP')
    return pk(`RSA-OAEP${suffix}`, 'RSA', `RSAES-OAEP${withHash}`, 'pke', { padding: 'oaep' });
  if (upper === 'ECDSA' || upper === 'ECDH') {
    const curve = params.namedCurve ? curveName(params.namedCurve) : undefined;
    return pk(
      `${upper}${curve ? `-${curve}` : ''}`,
      upper,
      `${upper}${curve ? ` on ${curve}` : ''}`,
      upper === 'ECDSA' ? 'signature' : 'key-agree',
      curve ? { curve } : {},
    );
  }
  return keyTypeAlgorithm(raw);
};

const strip = (node: ts.Expression): ts.Expression => {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isTypeAssertionExpression(current)
  )
    current = current.expression;
  return current;
};

interface Context {
  checker: ts.TypeChecker;
  depth: number;
}

const declarationOf = (context: Context, node: ts.Node): ts.Declaration | undefined => {
  let symbol = context.checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = context.checker.getAliasedSymbol(symbol);
  if (ts.isShorthandPropertyAssignment(node.parent ?? node) && symbol?.valueDeclaration)
    return symbol.valueDeclaration;
  return symbol?.valueDeclaration ?? symbol?.declarations?.[0];
};

const literalsOfType = (type: ts.Type): string[] | undefined => {
  if (type.isStringLiteral()) return [type.value];
  if (type.isUnion()) {
    const values = type.types.map((member) =>
      member.isStringLiteral() ? member.value : undefined,
    );
    if (values.every((value) => value !== undefined)) return values as string[];
  }
  return undefined;
};

const initializerOf = (declaration: ts.Declaration | undefined): ts.Expression | undefined => {
  if (!declaration) return undefined;
  if (ts.isVariableDeclaration(declaration)) {
    const list = declaration.parent;
    if (ts.isVariableDeclarationList(list) && list.flags & ts.NodeFlags.Const)
      return declaration.initializer;
    return undefined;
  }
  if (ts.isPropertyAssignment(declaration)) return declaration.initializer;
  if (ts.isShorthandPropertyAssignment(declaration)) return declaration.name;
  if (ts.isEnumMember(declaration)) return declaration.initializer;
  return undefined;
};

const functionName = (fn: ts.SignatureDeclaration): ts.Identifier | undefined => {
  if (ts.isFunctionDeclaration(fn)) return fn.name;
  const parent = fn.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name))
    return parent.name;
  return undefined;
};

const argumentsForParameter = (context: Context, parameter: ts.ParameterDeclaration) => {
  const fn = parameter.parent;
  const name = functionName(fn);
  if (!name) return undefined;
  const target = context.checker.getSymbolAtLocation(name);
  const index = fn.parameters.indexOf(parameter);
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name.text &&
      context.checker.getSymbolAtLocation(node.expression) === target
    ) {
      const argument = node.arguments[index];
      if (argument) found.push(argument);
    }
    ts.forEachChild(node, visit);
  };
  visit(fn.getSourceFile());
  return found.length > 0 ? found : undefined;
};

const deeper = (context: Context): Context => ({ ...context, depth: context.depth + 1 });

export const stringsOf = (
  context: Context,
  node: ts.Expression | undefined,
): (string | undefined)[] => {
  if (!node || context.depth > 8) return [undefined];
  const expression = strip(node);
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression))
    return [expression.text];
  if (ts.isNumericLiteral(expression)) return [expression.text];
  if (ts.isConditionalExpression(expression))
    return [
      ...stringsOf(deeper(context), expression.whenTrue),
      ...stringsOf(deeper(context), expression.whenFalse),
    ];
  if (
    ts.isBinaryExpression(expression) &&
    (expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      expression.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  )
    return [
      ...stringsOf(deeper(context), expression.left),
      ...stringsOf(deeper(context), expression.right),
    ];
  if (
    ts.isIdentifier(expression) ||
    ts.isPropertyAccessExpression(expression) ||
    ts.isElementAccessExpression(expression)
  ) {
    const declaration = declarationOf(context, expression);
    if (declaration && ts.isParameter(declaration)) {
      const passed = argumentsForParameter(context, declaration);
      if (passed) return passed.flatMap((argument) => stringsOf(deeper(context), argument));
    }
    const initializer = initializerOf(declaration);
    if (initializer) {
      const values = stringsOf(deeper(context), initializer);
      if (values.every((value) => value !== undefined)) return values;
    }
    const literals = literalsOfType(context.checker.getTypeAtLocation(expression));
    if (literals) return literals;
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.name)) {
      const owner = expression.expression.getText();
      if (owner === 'constants' || owner.endsWith('.constants')) return [expression.name.text];
    }
  }
  return [undefined];
};

const objectOf = (
  context: Context,
  node: ts.Expression | undefined,
): ts.ObjectLiteralExpression | undefined => {
  if (!node || context.depth > 8) return undefined;
  const expression = strip(node);
  if (ts.isObjectLiteralExpression(expression)) return expression;
  if (ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression))
    return objectOf(deeper(context), initializerOf(declarationOf(context, expression)));
  return undefined;
};

export const propertyOf = (
  context: Context,
  node: ts.Expression | undefined,
  name: string,
): ts.Expression | undefined => {
  const object = objectOf(context, node);
  if (!object) {
    if (!node) return undefined;
    const type = context.checker.getTypeAtLocation(strip(node));
    const member = type.getProperty(name);
    const declaration = member?.valueDeclaration;
    if (
      declaration &&
      (ts.isPropertyAssignment(declaration) || ts.isShorthandPropertyAssignment(declaration))
    )
      return initializerOf(declaration);
    return undefined;
  }
  for (const property of [...object.properties].reverse()) {
    if (ts.isSpreadAssignment(property)) {
      const found = propertyOf(deeper(context), property.expression, name);
      if (found) return found;
      continue;
    }
    const key = property.name;
    if (!key || !(ts.isIdentifier(key) || ts.isStringLiteral(key)) || key.text !== name) continue;
    if (ts.isPropertyAssignment(property)) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property)) return property.name;
  }
  return undefined;
};

const listOf = (context: Context, node: ts.Expression | undefined): (string | undefined)[] => {
  if (!node || context.depth > 8) return [undefined];
  const expression = strip(node);
  if (ts.isArrayLiteralExpression(expression))
    return expression.elements.flatMap((element) =>
      ts.isSpreadElement(element)
        ? listOf(deeper(context), element.expression)
        : stringsOf(deeper(context), element),
    );
  const initializer =
    ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)
      ? initializerOf(declarationOf(context, expression))
      : undefined;
  if (initializer) {
    const values = listOf(deeper(context), initializer);
    if (values.every((value) => value !== undefined)) return values;
  }
  const type = context.checker.getTypeAtLocation(expression);
  const element =
    context.checker.isArrayType(type) || context.checker.isTupleType(type)
      ? context.checker.getTypeArguments(type as ts.TypeReference)
      : [];
  const values = element.flatMap((member) => literalsOfType(member) ?? [undefined]);
  return values.length > 0 ? values : [undefined];
};

interface Binding {
  library: 'node:crypto' | 'jose';
  name?: string;
}

const libraryOf = (specifier: string): Binding['library'] | undefined => {
  if (specifier === 'crypto' || specifier === 'node:crypto') return 'node:crypto';
  if (specifier === 'jose') return 'jose';
  return undefined;
};

const bindingsOf = (file: ts.SourceFile) => {
  const bindings = new Map<string, Binding>();
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const library = libraryOf(node.moduleSpecifier.text);
      const clause = node.importClause;
      if (library && clause && !clause.isTypeOnly) {
        if (clause.name) bindings.set(clause.name.text, { library });
        const named = clause.namedBindings;
        if (named && ts.isNamespaceImport(named)) bindings.set(named.name.text, { library });
        if (named && ts.isNamedImports(named))
          for (const element of named.elements)
            if (!element.isTypeOnly)
              bindings.set(element.name.text, {
                library,
                name: (element.propertyName ?? element.name).text,
              });
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === 'require'
    ) {
      const specifier = node.initializer.arguments[0];
      const library =
        specifier && ts.isStringLiteral(specifier) ? libraryOf(specifier.text) : undefined;
      if (library && ts.isIdentifier(node.name)) bindings.set(node.name.text, { library });
      if (library && ts.isObjectBindingPattern(node.name))
        for (const element of node.name.elements)
          if (ts.isIdentifier(element.name))
            bindings.set(element.name.text, {
              library,
              name:
                element.propertyName && ts.isIdentifier(element.propertyName)
                  ? element.propertyName.text
                  : element.name.text,
            });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return bindings;
};

interface Call {
  library: 'node:crypto' | 'jose' | 'webcrypto';
  name: string;
}

const isWebCryptoHolder = (node: ts.Expression, bindings: Map<string, Binding>): boolean => {
  const expression = strip(node);
  if (ts.isIdentifier(expression)) {
    if (expression.text === 'crypto' && !bindings.has('crypto')) return true;
    const binding = bindings.get(expression.text);
    return binding?.library === 'node:crypto' && binding.name === 'webcrypto';
  }
  if (ts.isPropertyAccessExpression(expression)) {
    const owner = strip(expression.expression);
    if (expression.name.text === 'crypto' && ts.isIdentifier(owner))
      return ['globalThis', 'window', 'self'].includes(owner.text);
    if (expression.name.text === 'webcrypto' && ts.isIdentifier(owner))
      return bindings.get(owner.text)?.library === 'node:crypto' && !bindings.get(owner.text)?.name;
  }
  return false;
};

const isSubtle = (node: ts.Expression, bindings: Map<string, Binding>, checker: ts.TypeChecker) => {
  const expression = strip(node);
  if (ts.isPropertyAccessExpression(expression) && expression.name.text === 'subtle')
    return isWebCryptoHolder(expression.expression, bindings);
  if (ts.isIdentifier(expression)) {
    const binding = bindings.get(expression.text);
    if (binding?.library === 'node:crypto' && binding.name === 'subtle') return true;
    return checker.getTypeAtLocation(expression).getSymbol()?.name === 'SubtleCrypto';
  }
  return false;
};

const joseClasses = new Set([
  'SignJWT',
  'CompactSign',
  'FlattenedSign',
  'GeneralSign',
  'EncryptJWT',
  'CompactEncrypt',
  'FlattenedEncrypt',
  'GeneralEncrypt',
]);

const joseClassOf = (
  node: ts.Expression,
  bindings: Map<string, Binding>,
  checker: ts.TypeChecker,
): string | undefined => {
  let current = strip(node);
  while (true) {
    if (ts.isNewExpression(current)) {
      const callee = strip(current.expression);
      if (ts.isIdentifier(callee)) {
        const binding = bindings.get(callee.text);
        if (binding?.library === 'jose' && binding.name && joseClasses.has(binding.name))
          return binding.name;
      }
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
        const binding = bindings.get(callee.expression.text);
        if (binding?.library === 'jose' && !binding.name && joseClasses.has(callee.name.text))
          return callee.name.text;
      }
      return undefined;
    }
    if (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
      current = strip(current.expression.expression);
      continue;
    }
    const name = checker.getTypeAtLocation(current).getSymbol()?.name;
    return name && joseClasses.has(name) ? name : undefined;
  }
};

const callOf = (
  node: ts.CallExpression,
  bindings: Map<string, Binding>,
  checker: ts.TypeChecker,
): Call | undefined => {
  const callee = strip(node.expression);
  if (ts.isIdentifier(callee)) {
    const binding = bindings.get(callee.text);
    if (binding?.name) return { library: binding.library, name: binding.name };
    return undefined;
  }
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  const method = callee.name.text;
  const owner = strip(callee.expression);
  if (isSubtle(owner, bindings, checker)) return { library: 'webcrypto', name: `subtle.${method}` };
  if (ts.isIdentifier(owner)) {
    const binding = bindings.get(owner.text);
    if (binding && !binding.name) return { library: binding.library, name: method };
  }
  if (method === 'setProtectedHeader') {
    const joseClass = joseClassOf(owner, bindings, checker);
    if (joseClass) return { library: 'jose', name: `${joseClass}.setProtectedHeader` };
  }
  return undefined;
};

interface Use {
  algorithms: Algorithm[];
  purpose: string;
}

const each = (values: (string | undefined)[], library: string, map: (raw: string) => Algorithm) =>
  values.map((value) => (value === undefined ? unresolved(library) : map(value)));

const joseVerify = (
  context: Context,
  options: ts.Expression | undefined,
  purpose: string,
): Use => ({
  algorithms: each(
    propertyOf(context, options, 'algorithms')
      ? listOf(context, propertyOf(context, options, 'algorithms'))
      : [undefined],
    'jose',
    joseAlgorithm,
  ),
  purpose,
});

const webCryptoParams = (context: Context, node: ts.Expression | undefined) => {
  const string = (name: string) => {
    const value = propertyOf(context, node, name);
    if (!value) return undefined;
    const hashObject = propertyOf(context, value, 'name');
    return stringsOf(context, hashObject ?? value)[0];
  };
  const hash = string('hash');
  const namedCurve = string('namedCurve');
  const length = string('length');
  return {
    ...(hash ? { hash } : {}),
    ...(namedCurve ? { namedCurve } : {}),
    ...(length ? { length } : {}),
  };
};

const webCryptoUse = (context: Context, node: ts.Expression | undefined, purpose: string): Use => {
  if (!node) return { algorithms: [unresolved('webcrypto')], purpose };
  const named = propertyOf(context, node, 'name');
  const names = stringsOf(context, named ?? node);
  const params = named ? webCryptoParams(context, node) : {};
  return {
    algorithms: each(names, 'webcrypto', (raw) => webCryptoAlgorithm(raw, params)),
    purpose,
  };
};

const webCryptoArguments: Record<string, [number, string]> = {
  digest: [0, 'hashing'],
  sign: [0, 'signing'],
  verify: [0, 'signature verification'],
  encrypt: [0, 'encryption'],
  decrypt: [0, 'encryption'],
  generateKey: [0, 'key generation'],
  importKey: [2, 'key import'],
  deriveBits: [0, 'key derivation'],
  deriveKey: [0, 'key derivation'],
  wrapKey: [3, 'key wrapping'],
  unwrapKey: [3, 'key wrapping'],
};

const useOf = (context: Context, call: Call, node: ts.CallExpression): Use | undefined => {
  const args = node.arguments;
  const strings = (index: number) => stringsOf(context, args[index]);
  if (call.library === 'webcrypto') {
    const entry = webCryptoArguments[call.name.replace('subtle.', '')];
    return entry ? webCryptoUse(context, args[entry[0]], entry[1]) : undefined;
  }
  if (call.library === 'node:crypto') {
    const lib = 'node:crypto';
    switch (call.name) {
      case 'createHash':
      case 'hash':
        return {
          algorithms: each(strings(0), lib, hashAlgorithm),
          purpose: 'hashing',
        };
      case 'createHmac':
        return {
          algorithms: each(strings(0), lib, hmacAlgorithm),
          purpose: 'message authentication',
        };
      case 'createCipheriv':
      case 'createDecipheriv':
        return { algorithms: each(strings(0), lib, cipherAlgorithm), purpose: 'encryption' };
      case 'hkdf':
      case 'hkdfSync':
        return { algorithms: each(strings(0), lib, hkdfAlgorithm), purpose: 'key derivation' };
      case 'pbkdf2':
      case 'pbkdf2Sync':
        return { algorithms: each(strings(4), lib, pbkdf2Algorithm), purpose: 'key derivation' };
      case 'scrypt':
      case 'scryptSync':
        return {
          algorithms: [
            {
              name: 'scrypt',
              family: 'scrypt',
              description: 'scrypt password hashing',
              primitive: 'kdf',
              quantum: 'quantum-safe',
            },
          ],
          purpose: 'key derivation',
        };
      case 'generateKeyPair':
      case 'generateKeyPairSync': {
        const modulusLength = stringsOf(context, propertyOf(context, args[1], 'modulusLength'))[0];
        const namedCurve = stringsOf(context, propertyOf(context, args[1], 'namedCurve'))[0];
        return {
          algorithms: each(strings(0), lib, (raw) =>
            keyTypeAlgorithm(raw, {
              ...(modulusLength ? { modulusLength } : {}),
              ...(namedCurve ? { namedCurve } : {}),
            }),
          ),
          purpose: 'key generation',
        };
      }
      case 'createSign':
      case 'createVerify':
        return {
          algorithms: each(strings(0), lib, (raw) => {
            const hash = hashOf(raw);
            return pk(
              `signature-${hash?.name ?? raw}`,
              'signature',
              `signature with ${hash?.name ?? raw}, key type from the key`,
              'signature',
            );
          }),
          purpose: call.name === 'createSign' ? 'signing' : 'signature verification',
        };
      case 'sign':
      case 'verify':
        return {
          algorithms: [unresolved(lib)],
          purpose: call.name === 'sign' ? 'signing' : 'signature verification',
        };
      case 'publicEncrypt':
      case 'privateDecrypt':
      case 'privateEncrypt':
      case 'publicDecrypt': {
        const padding = stringsOf(context, propertyOf(context, args[0], 'padding'))[0];
        const oaepHash = stringsOf(context, propertyOf(context, args[0], 'oaepHash'))[0];
        return { algorithms: [rsaEncryption(padding, oaepHash)], purpose: 'key wrapping' };
      }
      case 'createECDH':
        return {
          algorithms: each(strings(0), lib, (raw) =>
            webCryptoAlgorithm('ECDH', { namedCurve: raw }),
          ),
          purpose: 'key agreement',
        };
      case 'diffieHellman':
      case 'createDiffieHellman':
      case 'getDiffieHellman':
        return { algorithms: [keyTypeAlgorithm('dh')], purpose: 'key agreement' };
      default:
        return undefined;
    }
  }
  const lib = 'jose';
  switch (call.name) {
    case 'jwtVerify':
    case 'compactVerify':
    case 'flattenedVerify':
    case 'generalVerify':
      return joseVerify(context, args[2], 'token verification');
    case 'jwtDecrypt':
    case 'compactDecrypt':
    case 'flattenedDecrypt':
    case 'generalDecrypt': {
      const keys = propertyOf(context, args[2], 'keyManagementAlgorithms');
      const content = propertyOf(context, args[2], 'contentEncryptionAlgorithms');
      return {
        algorithms: [
          ...each(keys ? listOf(context, keys) : [undefined], lib, joseAlgorithm),
          ...(content ? each(listOf(context, content), lib, joseAlgorithm) : []),
        ],
        purpose: 'token decryption',
      };
    }
    case 'generateKeyPair':
    case 'generateSecret':
      return { algorithms: each(strings(0), lib, joseAlgorithm), purpose: 'key generation' };
    case 'importJWK': {
      const values = args[1] ? strings(1) : stringsOf(context, propertyOf(context, args[0], 'alg'));
      return { algorithms: each(values, lib, joseAlgorithm), purpose: 'key import' };
    }
    case 'importPKCS8':
    case 'importSPKI':
    case 'importX509':
      return { algorithms: each(strings(1), lib, joseAlgorithm), purpose: 'key import' };
    default:
      break;
  }
  if (call.name.endsWith('.setProtectedHeader')) {
    const signing = /Sign/.test(call.name);
    const values = stringsOf(context, propertyOf(context, args[0], 'alg'));
    const enc = signing ? [] : stringsOf(context, propertyOf(context, args[0], 'enc'));
    return {
      algorithms: [...each(values, lib, joseAlgorithm), ...each(enc, lib, joseAlgorithm)],
      purpose: signing ? 'token signing' : 'token encryption',
    };
  }
  return undefined;
};

export const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  customConditions: ['source'],
  allowImportingTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  jsx: ts.JsxEmit.ReactJSX,
  types: [],
  strict: true,
};

const embeddedCrypto = /require\(\s*['"](node:)?crypto['"]\s*\)|from\s+['"](node:)?crypto['"]/;

const templateText = (node: ts.TemplateLiteral) =>
  ts.isNoSubstitutionTemplateLiteral(node)
    ? node.text
    : node.head.text + node.templateSpans.map((span) => `undefined${span.literal.text}`).join('');

const scanSource = (
  source: ts.SourceFile,
  checker: ts.TypeChecker,
  location: string,
  lineOffset: number,
  findings: Finding[],
) => {
  const bindings = bindingsOf(source);
  const embedded: { text: string; line: number }[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) &&
      embeddedCrypto.test(node.getText(source))
    )
      embedded.push({
        text: templateText(node),
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line,
      });
    if (ts.isCallExpression(node)) {
      const call = callOf(node, bindings, checker);
      const use = call && useOf({ checker, depth: 0 }, call, node);
      if (call && use) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        for (const algorithm of use.algorithms)
          findings.push({
            algorithm,
            location,
            line: line + lineOffset,
            symbol: call.name,
            library: call.library,
            purpose: use.purpose,
          });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const part of embedded) scanEmbedded(part.text, location, lineOffset + part.line, findings);
};

const scanEmbedded = (text: string, location: string, lineOffset: number, findings: Finding[]) => {
  const name = '/embedded.js';
  const host = ts.createCompilerHost({ allowJs: true, noLib: true });
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (file, version) =>
    file === name
      ? ts.createSourceFile(name, text, version, true, ts.ScriptKind.JS)
      : read(file, version);
  const program = ts.createProgram({
    rootNames: [name],
    options: { allowJs: true, noLib: true, noResolve: true, types: [] },
    host,
  });
  const source = program.getSourceFile(name);
  if (source) scanSource(source, program.getTypeChecker(), location, lineOffset, findings);
};

export const scan = (root: string, files: string[]): Finding[] => {
  const program = ts.createProgram({
    rootNames: files.map((file) => join(root, file)),
    options: compilerOptions,
  });
  const checker = program.getTypeChecker();
  const findings: Finding[] = [];
  const wanted = new Set(files.map((file) => join(root, file)));
  for (const source of program.getSourceFiles()) {
    if (!wanted.has(source.fileName) && !wanted.has(source.fileName.split('/').join(sep))) continue;
    if (!/crypto|jose|subtle/.test(source.text)) continue;
    scanSource(source, checker, relative(root, source.fileName).split(sep).join('/'), 0, findings);
  }
  return findings;
};

const ignored = [
  /\.test\.tsx?$/,
  /\.d\.ts$/,
  /\.stories\.tsx$/,
  /(^|\/)testing\//,
  /(^|\/)fixtures\//,
  /(^|\/)e2e\//,
  /(^|\/)__tests__\//,
];

export const sourceFiles = (root: string = repo): string[] => {
  const listed = spawnSync('git', ['ls-files', '-z', '--', '*.ts', '*.tsx'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (listed.status !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
  return listed.stdout
    .split('\0')
    .filter((file) => /^(apps|packages|scripts|examples)\//.test(file))
    .filter((file) => !ignored.some((pattern) => pattern.test(file)))
    .sort();
};

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const cryptoFunction: Record<string, string> = {
  hashing: 'digest',
  'message authentication': 'tag',
  encryption: 'encrypt',
  'key derivation': 'keyderive',
  'key generation': 'keygen',
  signing: 'sign',
  'token signing': 'sign',
  'signature verification': 'verify',
  'token verification': 'verify',
  'key wrapping': 'encrypt',
  'token encryption': 'encrypt',
  'token decryption': 'decrypt',
  'key agreement': 'keyderive',
  'key import': 'other',
};

export interface RuntimeFacts {
  image: string;
  node?: string;
  openssl?: string;
}

const unique = <T>(values: T[]) => [...new Set(values)].sort();

export const buildCbom = (findings: Finding[], runtime?: RuntimeFacts): Cbom => {
  const byName = new Map<string, Finding[]>();
  for (const finding of findings) {
    const list = byName.get(finding.algorithm.name) ?? [];
    list.push(finding);
    byName.set(finding.algorithm.name, list);
  }
  const components: Component[] = [...byName.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, uses]) => {
      const algorithm = (uses[0] as Finding).algorithm;
      const seen = new Set<string>();
      const occurrences = uses
        .map((use) => ({
          location: use.location,
          line: use.line,
          symbol: use.symbol,
          additionalContext: use.library,
        }))
        .filter((occurrence) => {
          const key = `${occurrence.location}:${occurrence.line}:${occurrence.symbol}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort(
          (a, b) =>
            a.location.localeCompare(b.location) ||
            a.line - b.line ||
            a.symbol.localeCompare(b.symbol),
        );
      const purposes = unique(uses.map((use) => use.purpose));
      return {
        type: 'cryptographic-asset',
        'bom-ref': `crypto/algorithm/${slug(name)}`,
        name,
        description: algorithm.description,
        cryptoProperties: {
          assetType: 'algorithm',
          algorithmProperties: {
            primitive: algorithm.primitive,
            ...(algorithm.parameterSetIdentifier
              ? { parameterSetIdentifier: algorithm.parameterSetIdentifier }
              : {}),
            ...(algorithm.curve ? { curve: algorithm.curve } : {}),
            ...(algorithm.mode ? { mode: algorithm.mode } : {}),
            ...(algorithm.padding ? { padding: algorithm.padding } : {}),
            cryptoFunctions: unique(purposes.map((purpose) => cryptoFunction[purpose] ?? 'other')),
            ...(algorithm.nistQuantumSecurityLevel === undefined
              ? {}
              : { nistQuantumSecurityLevel: algorithm.nistQuantumSecurityLevel }),
          },
        },
        evidence: { occurrences },
        properties: [
          { name: 'genki:family', value: algorithm.family },
          { name: 'genki:purpose', value: purposes.join(', ') },
          { name: 'genki:quantum', value: algorithm.quantum },
        ],
      } satisfies Component;
    });
  if (runtime?.openssl)
    components.push({
      type: 'library',
      'bom-ref': 'runtime/openssl',
      name: 'openssl',
      version: runtime.openssl,
      description: 'the OpenSSL the image runs with',
    });
  if (runtime?.node)
    components.push({
      type: 'platform',
      'bom-ref': 'runtime/node',
      name: 'node',
      version: runtime.node,
      description: 'the Node.js runtime in the image',
    });
  const [imageName, digest] = (runtime?.image ?? '').split('@');
  const body = {
    version: 1,
    metadata: {
      component: runtime
        ? {
            type: 'container',
            'bom-ref': 'image',
            name: imageName ?? '',
            ...(digest ? { version: digest } : {}),
          }
        : { type: 'application', 'bom-ref': 'genki', name: 'genki' },
      tools: { components: [{ type: 'application', name: 'genki scripts/cbom.ts' }] },
    },
    components,
  };
  const head = { bomFormat: 'CycloneDX', specVersion: '1.6' } as const;
  return runtime
    ? { ...head, serialNumber: serialNumberOf(JSON.stringify({ ...head, ...body })), ...body }
    : { ...head, ...body };
};

export const serialNumberOf = (content: string) => {
  const bytes = createHash('sha256').update(content).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] as number) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] as number) & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export const propertyValue = (component: Component, name: string) =>
  component.properties?.find((property) => property.name === name)?.value;

export const algorithmsOf = (cbom: Cbom) =>
  cbom.components.filter((component) => component.type === 'cryptographic-asset');

const areaOf = (location: string) => {
  const parts = location.split('/');
  return parts[0] === 'apps' || parts[0] === 'packages' || parts[0] === 'examples'
    ? parts.slice(0, 2).join('/')
    : (parts[0] ?? location);
};

const whereOf = (areas: string[]) => {
  const shown = areas.slice(0, 3).map((area) => `\`${area}\``);
  return areas.length > 3 ? `${shown.join(', ')} and ${areas.length - 3} more` : shown.join(', ');
};

const quantumLabel: Record<string, string> = {
  'quantum-safe': 'quantum-safe',
  classical: 'classical',
  weak: 'weak, not for security',
  unknown: 'unknown',
};

export const renderTable = (cbom: Cbom): string => {
  const rows = algorithmsOf(cbom).map((component) => {
    const areas = unique(
      (component.evidence?.occurrences ?? []).map((occurrence) => areaOf(occurrence.location)),
    );
    const quantum = propertyValue(component, 'genki:quantum') ?? 'unknown';
    return `| ${component.name} | ${whereOf(areas)} | ${propertyValue(component, 'genki:purpose') ?? ''} | ${quantumLabel[quantum] ?? quantum} |`;
  });
  return [
    '# Cryptography bill of materials',
    '',
    `Generated from [cbom-baseline.json](cbom-baseline.json) by \`${acceptCommand}\`; do not edit by hand. CI builds the same CycloneDX CBOM from the source on every pull request and fails when it finds an algorithm, a parameter set, or a new use site of a public-key algorithm that the baseline does not have. Each image built on main carries its CBOM as a signed attestation. An unresolved algorithm is chosen at run time, from a key or a setting; its use sites are gated like those of a public-key algorithm.`,
    '',
    '| Algorithm | Where | Purpose | Quantum |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
};

export const generate = (root: string = repo, runtime?: RuntimeFacts) =>
  buildCbom(scan(root, sourceFiles(root)), runtime);

export const json = (cbom: Cbom) => `${JSON.stringify(cbom, null, 2)}\n`;

export const formatted = async (text: string, path: string) =>
  format(text, { ...(await resolveConfig(path)), filepath: path });

export const renderedTable = (cbom: Cbom) => formatted(renderTable(cbom), tablePath);

type Run = (args: string[]) => { status: number | null; stdout: string; stderr?: string };

const dockerRun: Run = (args) => {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

export const probeImage = (image: string, run: Run = dockerRun): RuntimeFacts => {
  const node = run([
    'run',
    '--rm',
    '--entrypoint',
    'node',
    image,
    '-p',
    'JSON.stringify({ node: process.versions.node, openssl: process.versions.openssl })',
  ]);
  if (node.status === 0) {
    const versions = JSON.parse(node.stdout) as { node: string; openssl: string };
    return { image, node: versions.node, openssl: versions.openssl };
  }
  const nginx = run(['run', '--rm', '--entrypoint', 'nginx', image, '-V']);
  const openssl = /(?:running|built) with OpenSSL ([0-9][^\s]*)/.exec(
    `${nginx.stdout}${nginx.stderr ?? ''}`,
  )?.[1];
  if (nginx.status === 0 && openssl) return { image, openssl };
  throw new Error(`could not read the OpenSSL version in ${image}`);
};

const main = async () => {
  const args = process.argv.slice(2);
  const flag = (name: string) => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };
  if (args.includes('--accept')) {
    const cbom = generate();
    writeFileSync(baselinePath, await formatted(json(cbom), baselinePath));
    writeFileSync(tablePath, await renderedTable(cbom));
    console.log(`Wrote ${relative(repo, baselinePath)} and ${relative(repo, tablePath)}.`);
    return;
  }
  const image = flag('--image');
  const cbom = generate(repo, image ? probeImage(image) : undefined);
  const out = flag('--out');
  if (out) writeFileSync(out, json(cbom));
  else process.stdout.write(json(cbom));
};

export const readCbom = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Cbom;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
