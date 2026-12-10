import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface AllowEntry {
  file?: string;
  under?: string;
  literal?: string;
  count?: number;
  reason: string;
}

export interface Finding {
  file: string;
  line: number;
  literal: string;
}

export const algorithmName =
  /^(sha-?(1|224|256|384|512)|sha3-(224|256|384|512)|sha512-(224|256)|md[45]|ripemd-?160|(aes|aes-?(128|192|256))(-[a-z0-9]+)?|chacha20(-poly1305)?|rc[24]|des(-ede3?)?(-[a-z]+)?|bf(-[a-z]+)?|(rs|ps|es|hs)(256|384|512)|eddsa|ed(25519|448)|x(25519|448)(mlkem\d+)?|ml-(dsa|kem)(-\d+)?|slh-dsa[-a-z0-9]*|rsa(-oaep(-\d+)?|-pss|ssa-pkcs1-v1_5)?|hmac|hkdf|pbkdf2|scrypt|ecdsa|ecdh|p-(256|384|521)|secp\d+[kr]1|prime256v1)$/i;

const callees = new Set([
  'createHash',
  'createHmac',
  'createCipheriv',
  'createDecipheriv',
  'createSign',
  'createVerify',
  'sign',
  'verify',
  'hash',
  'hkdf',
  'hkdfSync',
  'pbkdf2',
  'pbkdf2Sync',
  'generateKey',
  'generateKeySync',
  'generateKeyPair',
  'generateKeyPairSync',
  'importKey',
  'exportKey',
  'digest',
  'deriveBits',
  'deriveKey',
  'encrypt',
  'decrypt',
  'wrapKey',
  'unwrapKey',
  'importJWK',
  'importSPKI',
  'importPKCS8',
  'importX509',
  'publicEncrypt',
  'privateDecrypt',
  'setProtectedHeader',
]);

const keys =
  /^(alg|algorithm|algorithms|hash|name|namedCurve|cipher|digest|enc|[a-z_]*_alg_values_supported)$/i;

const nameOf = (node: ts.Node): string | undefined => {
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return undefined;
};

const transparent = (node: ts.Node, child: ts.Node) =>
  ts.isParenthesizedExpression(node) ||
  ts.isArrayLiteralExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  (ts.isBinaryExpression(node) &&
    [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(
      node.operatorToken.kind,
    )) ||
  (ts.isConditionalExpression(node) && child !== node.condition);

const embeddedCall =
  /\b(?:createHash|createHmac|createCipheriv|createDecipheriv|hkdfSync|pbkdf2Sync)\(\s*['"]([^'"]+)['"]/g;

const aliasesOf = (tree: ts.SourceFile) => {
  const names = new Set<string>();
  for (const statement of tree.statements)
    if (ts.isImportDeclaration(statement)) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if (element.propertyName && callees.has(nameOf(element.propertyName) ?? ''))
            names.add(element.name.text);
    }
  return names;
};

const inAlgorithmPosition = (literal: ts.Node, aliases: ReadonlySet<string>): boolean => {
  let child: ts.Node = literal;
  let parent = literal.parent;
  while (parent && transparent(parent, child)) {
    child = parent;
    parent = parent.parent;
  }
  if (!parent) return false;
  if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && child !== parent.expression) {
    const callee = nameOf(parent.expression);
    return callee !== undefined && (callees.has(callee) || aliases.has(callee));
  }
  if (ts.isPropertyAssignment(parent) && child === parent.initializer) {
    const key = nameOf(parent.name);
    return key !== undefined && keys.test(key);
  }
  if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent))
    return child === parent.initializer;
  if (ts.isParameter(parent) || ts.isBindingElement(parent)) return child === parent.initializer;
  return false;
};

export const algorithmLiterals = (file: string, source: string): Finding[] => {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Finding[] = [];
  const aliases = aliasesOf(tree);
  const lineOf = (position: number) => tree.getLineAndCharacterOfPosition(position).line + 1;
  const visit = (node: ts.Node) => {
    if (ts.isTypeNode(node)) return;
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      algorithmName.test(node.text) &&
      inAlgorithmPosition(node, aliases)
    )
      found.push({ file, line: lineOf(node.getStart(tree)), literal: node.text });
    if (
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isStringLiteral(node)
    )
      for (const match of node.text.matchAll(embeddedCall))
        if (algorithmName.test(match[1] as string))
          found.push({
            file,
            line: lineOf(node.getStart(tree) + 1 + (match.index ?? 0)),
            literal: match[1] as string,
          });
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
};

export const policyPackage = 'packages/crypto-policy/';

export const scanned = (file: string) =>
  /^(apps|packages)\/[^/]+\/src\//.test(file) &&
  /\.tsx?$/.test(file) &&
  !/\.test(-utils)?\.tsx?$/.test(file) &&
  !/\.d\.ts$/.test(file) &&
  !file.startsWith(policyPackage);

const sourceFiles = (root: string, dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory())
      return ['node_modules', 'dist'].includes(entry.name) ? [] : sourceFiles(root, path);
    return scanned(path) ? [path] : [];
  });

const allowedBy = (entry: AllowEntry, finding: Finding) =>
  (entry.file === finding.file || (entry.under && finding.file.startsWith(entry.under))) &&
  (entry.literal === undefined || entry.literal === finding.literal);

export const unallowed = (findings: Finding[], allowlist: AllowEntry[]): Finding[] => {
  const left: Finding[] = [];
  const used = new Map<AllowEntry, number>();
  for (const finding of findings) {
    const entry = allowlist.find((e) => allowedBy(e, finding));
    const count = entry ? (used.get(entry) ?? 0) + 1 : 0;
    if (entry && (entry.count === undefined || count <= entry.count)) used.set(entry, count);
    else left.push(finding);
  }
  return left;
};

export const checkAllowlist = (allowlist: AllowEntry[]): string[] =>
  allowlist.flatMap((entry, i) => [
    ...(!entry.reason?.trim() ? [`entry ${i} has no reason`] : []),
    ...(!entry.file === !entry.under ? [`entry ${i} needs exactly one of file and under`] : []),
    ...(entry.file && (entry.literal === undefined || entry.count === undefined)
      ? [`entry ${i} for ${entry.file} needs a literal and a count`]
      : []),
  ]);

export const repoRoot = fileURLToPath(new URL('..', import.meta.url));
export const allowlistPath = join(repoRoot, 'scripts/crypto-lint.json');

export const lintRepository = (root = repoRoot) => {
  const allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8')) as AllowEntry[];
  const problems = checkAllowlist(allowlist);
  const files = ['apps', 'packages'].flatMap((dir) => sourceFiles(root, dir));
  const findings = files.flatMap((file) =>
    algorithmLiterals(file, readFileSync(join(root, file), 'utf8')),
  );
  return { problems, left: unallowed(findings, allowlist), files: files.length };
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { problems, left, files } = lintRepository();
  for (const problem of problems) console.error(`scripts/crypto-lint.json: ${problem}`);
  for (const f of left)
    console.error(
      `${relative(process.cwd(), join(repoRoot, f.file))}:${f.line}: algorithm '${f.literal}' outside ${policyPackage}; use a helper from @genai/crypto-policy or add it to scripts/crypto-lint.json with a reason`,
    );
  if (problems.length > 0 || left.length > 0) process.exit(1);
  console.log(`crypto lint: ${files} files, no algorithm outside ${policyPackage}`);
}
